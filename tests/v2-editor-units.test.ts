import { describe, expect, it } from "vitest";
import {
  StateRuntime,
  advanceGraphemes,
  graphemeBoundaries,
  graphemeRanges,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  tokenizeText,
} from "../src/kernel";

function runtime(
  text: string,
  options: {
    cursor?: number;
    anchor?: number | null;
    editMode?: "token" | "character";
    protectCount?: number;
  } = {},
): StateRuntime {
  return new StateRuntime({
    text,
    cursor: options.cursor ?? text.length,
    selectionAnchor: options.anchor ?? null,
    settings: {
      errorMode: "normal",
      editMode: options.editMode ?? "character",
      protectCount: options.protectCount ?? 0,
    },
  });
}

describe("V2 grapheme helpers", () => {
  it("keeps ZWJ emoji and combining sequences as single grapheme clusters", () => {
    const family = "👨‍👩‍👧‍👦";
    const combining = "e\u0301";
    const text = `你${family}${combining}好`;
    const boundaries = graphemeBoundaries(text);
    expect(boundaries[0]).toBe(0);
    expect(boundaries[boundaries.length - 1]).toBe(text.length);
    expect(graphemeRanges(text).map((range) => range.text)).toEqual([
      "你",
      family,
      combining,
      "好",
    ]);
    expect(previousGraphemeBoundary(text, text.length)).toBe(
      text.length - "好".length,
    );
    expect(nextGraphemeBoundary(text, 0)).toBe("你".length);
    expect(advanceGraphemes(text, 0, 3, text.length)).toBe(
      "你".length + family.length + combining.length,
    );
  });

  it("handles a text consisting of exactly one multi-code-unit grapheme", () => {
    for (const text of ["e\u0301", "👨‍👩‍👧‍👦"]) {
      expect(graphemeBoundaries(text)).toEqual([0, text.length]);
      expect(graphemeRanges(text)).toHaveLength(1);
      const value = runtime(text, { cursor: text.length, protectCount: 0 });
      expect(value.moveByUnit("char", -1)).toBe(true);
      expect(value.cursor).toBe(0);
    }
  });

  it("moves and deletes by grapheme in character editing", () => {
    const text = "你👨‍👩‍👧‍👦好";
    const value = runtime(text, { cursor: text.length });
    value.moveByUnit("char", -1);
    expect(value.cursor).toBe(text.length - "好".length);
    value.moveByUnit("char", -1);
    expect(value.cursor).toBe("你".length);
    value.deleteBackwardInCharacterMode();
    expect(value.text).toBe("👨‍👩‍👧‍👦好");
    expect(value.cursor).toBe(0);
  });
});

describe("V2 word/symbol tokenizer units", () => {
  function tokenTexts(text: string): string[] {
    return tokenizeText(text, {
      errorMode: "normal",
      cursor: 0,
      protectCount: 0,
      protectAnchor: "tail",
    }).tokens.map((token) => token.text);
  }
  function gapTexts(text: string): string[] {
    return tokenizeText(text, {
      errorMode: "normal",
      cursor: 0,
      protectCount: 0,
      protectAnchor: "tail",
    }).gaps.map((gap) => gap.text);
  }

  it("groups consecutive arbitrary symbols and spaces into one symbol run", () => {
    expect(tokenTexts("你好，，世界")).toEqual(["你好", "世界"]);
    expect(gapTexts("你好，，世界")).toEqual(["，，"]);
    expect(gapTexts("你好……世界！？")).toEqual(["……", "！？"]);
    expect(gapTexts("我 在 写")).toEqual([" ", " "]);
    expect(tokenTexts("abc123")).toEqual(["abc123"]);
  });

  it("only Han and ASCII letters/digits are word characters", () => {
    expect(tokenTexts("abcمرحباdef")).toEqual(["abc", "def"]);
    expect(gapTexts("abcمرحباdef")).toEqual(["مرحبا"]);
    expect(tokenTexts("café")).toEqual(["caf"]);
    expect(gapTexts("café")).toEqual(["é"]);
    expect(tokenTexts("こんにちは")).toEqual([]);
    expect(gapTexts("ＡＢＣ１２３")).toEqual(["ＡＢＣ１２３"]);
  });

  it("uses the tokenizer's actual boundaries (Intl may split a name)", () => {
    // This is why V2 examples use words such as 你好/世界 for stable tokens;
    // an Intl word segmenter splits 李四 into 李 + 四 in this context.
    expect(tokenTexts("你好，世界")).toEqual(["你好", "世界"]);
    expect(tokenTexts("张三，李四")).toEqual(["张三", "李", "四"]);
  });
});

describe("V2 move-unit", () => {
  it("token units include symbol tokens and stop on them", () => {
    const value = runtime("你好，，世界", { cursor: 0 });
    expect(value.moveByUnit("token", 1)).toBe(true);
    expect(value.cursor).toBe(2);
    expect(value.moveByUnit("token", 1)).toBe(true);
    expect(value.cursor).toBe(4);
    expect(value.moveByUnit("token", 1)).toBe(true);
    expect(value.cursor).toBe(6);
    expect(value.moveByUnit("token", -1)).toBe(true);
    expect(value.cursor).toBe(4);
    expect(value.moveByUnit("token", -1)).toBe(true);
    expect(value.cursor).toBe(2);
  });

  it("Token mode gives token movement on plain and character movement on Ctrl", () => {
    const value = runtime("你好，，世界", { cursor: 6, editMode: "token" });
    value.moveByUnit("token", -1);
    expect(value.cursor).toBe(4);
    value.moveByUnit("char", -1);
    expect(value.cursor).toBe(3);
    value.moveByUnit("char", 1);
    expect(value.cursor).toBe(4);
  });

  it("Shift-equivalent movement is always character-level, even in Token mode", () => {
    const value = runtime("你好世界", {
      cursor: 4,
      editMode: "token",
      // protection is disabled for the unit example; see protection tests below
      protectCount: 0,
    });
    expect(value.moveByUnit("char", -1, true)).toBe(true);
    expect(value.getSelectionRange()).toEqual([3, 4]);
    expect(value.moveByUnit("char", -1, true)).toBe(true);
    expect(value.getSelectionRange()).toEqual([2, 4]);
    // Non-extending movement collapses a selection to its edge.
    expect(value.moveByUnit("char", 1, false)).toBe(true);
    expect(value.getSelectionRange()).toEqual([4, 4]);
  });

  it("protected tail characters remain single-character token units", () => {
    // `张三，李四` are all protectable Han chars; with the default protection
    // count they are split into single-character tokens. This is the current
    // V12 protection rule; P examples use protectCount: 0.
    const protectedRuntime = runtime("张三，李四", {
      cursor: 4,
      protectCount: 4,
    });
    protectedRuntime.moveByUnit("token", -1);
    expect(protectedRuntime.cursor).toBe(3);
  });
});

describe("V2 grab-move (P model)", () => {
  it("swaps a token with the adjacent symbol token (你好，世界 -> 你好世界，)", () => {
    const value = runtime("你好，世界", { cursor: 4 });
    expect(value.grabMove(-1)).toBe(true);
    expect(value.text).toBe("你好世界，");
    expect(value.cursor).toBe(3);
    expect(value.selectionAnchor).toBeNull();

    // A second grab keeps following the moved block (世界).
    expect(value.grabMove(-1)).toBe(true);
    expect(value.text).toBe("世界你好，");
    expect(value.cursor).toBe(1);

    // Undo is one step per grab; first undo restores the first result.
    expect(value.undo()).toBe(true);
    expect(value.text).toBe("你好世界，");
    expect(value.undo()).toBe(true);
    expect(value.text).toBe("你好，世界");
    expect(value.cursor).toBe(4);
  });

  it("selection [二，三] moves one adjacent token per step; second step is 二，三一，", () => {
    const value = runtime("一，二，三", {
      cursor: 5,
      anchor: 2,
    });
    expect(value.grabMove(-1)).toBe(true);
    expect(value.text).toBe("一二，三，");
    expect(value.getSelectionRange()).toEqual([1, 4]);
    expect(value.cursor).toBe(4);
    expect(value.selectionAnchor).toBe(1);

    expect(value.grabMove(-1)).toBe(true);
    expect(value.text).toBe("二，三一，");
    expect(value.getSelectionRange()).toEqual([0, 3]);
    expect(value.cursor).toBe(3);
    expect(value.selectionAnchor).toBe(0);

    // At the left boundary the block cannot move further.
    expect(value.grabMove(-1)).toBe(false);
    expect(value.text).toBe("二，三一，");
  });

  it("moves a selection that splits tokens as one transient block", () => {
    const value = runtime("你好世界", { cursor: 3, anchor: 1 });
    expect(value.grabMove(-1)).toBe(true);
    expect(value.text).toBe("好世你界");
    expect(value.getSelectionRange()).toEqual([0, 2]);

    const single = runtime("你好", { cursor: 2, anchor: 1 });
    expect(single.grabMove(-1)).toBe(true);
    expect(single.text).toBe("好你");
    expect(single.getSelectionRange()).toEqual([0, 1]);
  });

  it("keeps a multi-symbol token atomic and swaps it as a whole", () => {
    const value = runtime("你好，，世界", { cursor: 5 });
    expect(value.grabMove(-1)).toBe(true);
    expect(value.text).toBe("你好世界，，");
    expect(value.cursor).toBe(3);
  });

  it("moves right and follows the moved token", () => {
    const value = runtime("你好，世界", { cursor: 1 });
    expect(value.grabMove(1)).toBe(true);
    expect(value.text).toBe("，你好世界");
    expect(value.cursor).toBe(2);
    expect(value.grabMove(1)).toBe(true);
    expect(value.text).toBe("，世界你好");
    expect(value.cursor).toBe(4);
  });

  it("is a no-op at the boundaries and does not record history", () => {
    const left = runtime("你好，世界", { cursor: 0 });
    expect(left.grabMove(-1)).toBe(false);
    expect(left.text).toBe("你好，世界");
    expect(left.canUndo).toBe(false);

    const right = runtime("你好，世界", { cursor: 5 });
    expect(right.grabMove(1)).toBe(false);
    expect(right.text).toBe("你好，世界");
    expect(right.canUndo).toBe(false);
  });

  it("re-tokenizes after a split-token move and supports right selection movement", () => {
    const value = runtime("你好世界", { cursor: 3, anchor: 1 });
    expect(value.grabMove(1)).toBe(true);
    expect(value.text).toBe("你界好世");
    expect(value.getSelectionRange()).toEqual([2, 4]);
    // Tokenize again after the move: units now cover the moved block.
    value.cursor = 3;
    value.selectionAnchor = null;
    expect(value.moveByUnit("token", -1)).toBe(true);
    expect(value.cursor).toBe(2);
  });
});

describe("V2 undo across modes and window range overwrite", () => {
  it("mode switches do not clear undo and undo restores the prior settings", () => {
    const value = new StateRuntime({
      text: "",
      settings: { errorMode: "normal", editMode: "character", protectCount: 0 },
    });
    value.dispatch({ kind: "text-input", text: "甲" });
    expect(value.text).toBe("甲");
    expect(value.canUndo).toBe(true);

    value.setErrorMode("high");
    expect(value.canUndo).toBe(true);
    expect(value.settings.errorMode).toBe("high");

    expect(value.undo()).toBe(true);
    expect(value.text).toBe("");
    expect(value.settings.errorMode).toBe("normal");
  });

  it("Ctrl+Backspace/Delete mark old draft to the fence boundary without a suite", () => {
    const value = new StateRuntime({
      settings: { errorMode: "high", backspaceSuite: "character", protectCount: 0 },
    });
    for (const prefix of ["a", "ab", "abc", "abcd"]) {
      value.adoptTextFromUI(prefix, prefix.length, prefix.length);
    }
    value.dispatch({ kind: "key-press", key: "Space" });
    expect(value.activeFence?.lifecycle).toBe("window");
    expect(value.getWindowInfo()?.overwriteStarted).toBe(false);

    // Cursor at frame end (4): Ctrl+Backspace marks the whole window as old draft.
    value.setSelection(2, 2);
    expect(value.windowRangeOverwrite(-1)).toBe(true);
    expect(value.text).toBe("abcd");
    expect(value.cursor).toBe(0);
    expect(value.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 2 }],
    });
  });

  it("Ctrl+Delete marks from the caret to the right fence boundary", () => {
    const value = new StateRuntime({
      settings: { errorMode: "high", backspaceSuite: "token-boundary", protectCount: 0 },
    });
    for (const prefix of ["a", "ab", "abc", "abcd"]) {
      value.adoptTextFromUI(prefix, prefix.length, prefix.length);
    }
    value.dispatch({ kind: "key-press", key: "Space" });
    value.setSelection(1, 1);
    expect(value.windowRangeOverwrite(1)).toBe(true);
    expect(value.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 1, end: 4 }],
    });
    expect(value.cursor).toBe(1);
  });

  it("normal mode ignores windowRangeOverwrite", () => {
    const value = runtime("abcd", { cursor: 2 });
    expect(value.windowRangeOverwrite(-1)).toBe(false);
    expect(value.windowRangeOverwrite(1)).toBe(false);
    expect(value.text).toBe("abcd");
    expect(value.canUndo).toBe(false);
  });

  it("y1Enabled activates legacy window arrow boundaries without the old suite", () => {
    const value = new StateRuntime({
      settings: {
        errorMode: "high",
        backspaceSuite: "character",
        editMode: "character",
        protectCount: 0,
        y1Enabled: true,
      },
    });
    for (const prefix of ["a", "ab", "abc", "abcd"]) {
      value.adoptTextFromUI(prefix, prefix.length, prefix.length);
    }
    value.dispatch({ kind: "key-press", key: "Space" });
    expect(value.activeFence?.lifecycle).toBe("window");
    expect(value.windowY1Active()).toBe(true);
    const report = value.dispatch({ kind: "key-press", key: "ArrowLeft", extend: false });
    expect(report.handledBy).not.toBeNull();
    expect(value.getWindowInfo()?.y1).toMatchObject({ active: true, keptSide: "left" });
    expect(value.cursor).toBe(0);
    expect(value.settings.backspaceSuite).toBe("character");
  });
});
