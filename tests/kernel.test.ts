import { describe, expect, it } from "vitest";
import {
  InputStackSession,
  buildPinyinStream,
  parseReplacementConfig,
  ReplacementConfigError,
  tokenizeText,
} from "../src/kernel";

const emptyY1 = {
  active: false,
  keptSide: null,
  boundary: null,
};

const baseConfig = {
  ta: { kind: "alias", targets: ["他", "她", "它"] },
  "zhang,san": { targets: ["张三", "张叁"] },
  "ta,men": { targets: ["他们", "她们", "它们"] },
};

function createSessionBase(overrides: Record<string, unknown> = {}) {
  return new InputStackSession({
    config: baseConfig,
    errorMode: "normal",
    editMode: "token",
    ...overrides,
  });
}

const createSession = createSessionBase;

describe("replacement configuration", () => {
  it("normalizes pinyin keys and preserves candidate order", () => {
    const config = parseReplacementConfig({
      "zhāng,sàn": { targets: ["张三", "张叁"] },
      tā: { kind: "alias", targets: ["他", "她", "它"] },
    });
    expect(config.items.map((item) => item.key)).toEqual(["zhang,san", "ta"]);
    expect(config.items[0]?.targets).toEqual(["张三", "张叁"]);
    expect(config.items[1]?.kind).toBe("alias");
  });

  it("rejects malformed and duplicated entries", () => {
    expect(parseReplacementConfig([])).toEqual({ items: [] });
    expect(() =>
      parseReplacementConfig({
        ta: { targets: ["他"] },
        "tā": { targets: ["她"] },
      }),
    ).toThrow(/重复/);
    expect(() => parseReplacementConfig({ ta: { targets: [] } })).toThrow(/targets/);
  });

  it("accepts raw Chinese replacement arrays and groups homophones by derived pinyin", () => {
    const config = parseReplacementConfig({
      replacements: ["张三", "张叁", "張三", "李四", "李肆", "王五"],
      aliases: {
        他: ["他", "她", "它"],
        某: ["甲", "乙", "丙"],
      },
    });
    expect(config.items.map((item) => item.key)).toEqual([
      "zhang,san",
      "li,si",
      "wang,wu",
      "ta",
      "mou",
    ]);
    expect(config.items[0]?.sourceText).toBe("张三");
    expect(config.items[0]?.targets).toEqual(["张三", "张叁", "張三"]);
    expect(config.items[3]?.kind).toBe("alias");
    expect(config.items[3]?.targets).toEqual(["他", "她", "它"]);
    expect(config.items[4]?.key).toBe("mou");
    expect(config.items[4]?.kind).toBe("alias");
  });

  it("accepts a top-level flat Chinese string array", () => {
    const config = parseReplacementConfig(["张三", "张叁", "李四", "王五"]);
    expect(config.items.map((item) => item.targets)).toEqual([
      ["张三", "张叁"],
      ["李四"],
      ["王五"],
    ]);
    expect(parseReplacementConfig({ replacements: [], aliases: {} })).toEqual({ items: [] });
    expect(() => parseReplacementConfig({ replacements: ["abc"], aliases: {} })).toThrow(/汉字/);
    expect(() =>
      parseReplacementConfig({ replacements: ["张三"], aliases: { 张叁: ["张叁"] } }),
    ).toThrow(/重复/);
  });

  it("matches raw-source entries through the same pinyin scanner", () => {
    const session = createSession({
      config: {
        replacements: ["张三", "张叁", "張三", "李四", "李肆"],
        aliases: { 他: ["他", "她", "它"] },
      },
    });
    session.insertText("张三他");
    const matches = session.getState().matches;
    expect(matches.map((match) => match.text)).toEqual(["张三", "他"]);
    expect(matches[1]?.item.key).toBe("ta");
  });
});

describe("pinyin scanning", () => {
  it("matches across punctuation, gaps, newlines and markers", () => {
    const session = createSession({
      config: {
        ta: { kind: "alias", targets: ["他", "她", "它"] },
        "ta,ta": { targets: ["跨段"] },
        "zhang,san": { targets: ["张三"] },
      },
    });
    session.insertText("他。她");
    expect(session.getState().matches.map((match) => match.text)).toEqual(["他。她"]);

    const withMarker = createSession({
      config: { "ta,ta": { targets: ["跨段"] } },
    });
    withMarker.insertText("他\n⟦⟦N1⟧⟧她");
    expect(withMarker.getState().matches.map((match) => match.text)).toEqual([
      "他\n⟦⟦N1⟧⟧她",
    ]);
  });

  it("uses longest match at a position and does not overlap", () => {
    const session = createSession();
    session.insertText("他张，三。他们");
    const matches = session.getState().matches;
    expect(matches.map((match) => match.text)).toEqual(["他", "张，三", "他们"]);
    expect(matches.at(-1)?.text).toBe("他们");
    expect(session.getState().focusMatchId).toBe(matches.at(-1)?.id);
  });

  it("shows all matches and focuses the last one", () => {
    const session = createSession();
    session.insertText("他 她 它");
    const state = session.getState();
    expect(state.matches).toHaveLength(3);
    expect(state.focusMatchId).toBe(state.matches.at(-1)?.id);
    expect(session.getFocusCandidateInfo()?.match.text).toBe("它");
  });
});

describe("candidate semantics", () => {
  it("uses the current character when no alias default is set", () => {
    const session = createSession();
    session.insertText("他");
    expect(session.getFocusCandidateInfo()).toMatchObject({
      defaultTarget: "他",
      cycleOrder: ["她", "它", "他"],
    });

    // Down without Up replaces with self and clears only that match.
    expect(session.confirmReplacement()).toBe(true);
    expect(session.getState().text).toBe("他");
    expect(session.getState().matches).toHaveLength(0);
  });

  it("cycles from the candidate after the session default", () => {
    const session = createSession();
    session.insertText("他");

    session.selectNextCandidate();
    expect(session.getFocusCandidateInfo()?.selectedTarget).toBe("她");
    session.persistAliasDefault();
    expect(session.getState().aliasDefault).toBe("她");

    // D=她 => Up cycle is 它 → 他 → 她.
    expect(session.getFocusCandidateInfo()).toMatchObject({
      defaultTarget: "她",
      cycleOrder: ["它", "他", "她"],
    });
    session.selectNextCandidate();
    expect(session.getFocusCandidateInfo()?.selectedTarget).toBe("它");
    session.confirmReplacement();
    expect(session.getState().text).toBe("它");
    expect(session.getState().aliasDefault).toBe("她");
  });

  it("Down without Up after persisted default replaces with D", () => {
    const session = createSession();
    session.insertText("他");
    session.selectNextCandidate();
    session.persistAliasDefault();
    expect(session.confirmReplacement()).toBe(true);
    expect(session.getState().text).toBe("她");
    expect(session.getState().aliasDefault).toBe("她");
  });

  it("normal items default to the first target and cycle the rest", () => {
    const session = createSession({
      config: { "zhang,san": { targets: ["张三", "张叁"] } },
    });
    session.insertText("张三");
    expect(session.getFocusCandidateInfo()?.cycleOrder).toEqual(["张叁", "张三"]);
    session.selectNextCandidate();
    expect(session.getFocusCandidateInfo()?.selectedTarget).toBe("张叁");
    session.confirmReplacement();
    expect(session.getState().text).toBe("张叁");
  });

  it("right-click always uses the default target", () => {
    const session = createSession({
      config: { "zhang,san": { targets: ["张叁", "张三"] } },
    });
    session.insertText("张三");
    const match = session.getState().matches[0];
    expect(match).toBeDefined();
    expect(session.rightClickMatch(match!.id)).toBe(true);
    expect(session.getState().text).toBe("张叁");
  });

  it("focuses the last remaining hit after a replacement", () => {
    const session = createSession({
      config: { "zhang,san": { targets: ["张三"] } },
    });
    session.insertText("张三张三");
    expect(session.getState().matches).toHaveLength(2);
    session.confirmReplacement();
    const state = session.getState();
    expect(state.text).toBe("张三张三");
    expect(state.matches).toHaveLength(1);
    expect(state.focusMatchId).toBe(state.matches[0]?.id);
  });
});

describe("scan lifecycle", () => {
  it("replaces locally, then allows re-detection after the next input", () => {
    const session = createSession();
    session.insertText("他");
    session.selectNextCandidate();
    session.persistAliasDefault();
    session.confirmReplacement();
    expect(session.getState().matches).toHaveLength(0);

    session.insertText("x");
    expect(session.getState().text).toBe("她x");
    expect(session.getState().matches.map((match) => match.text)).toEqual(["她"]);
  });

  it("Ctrl+Z restores a replacement's text, scan state and focus", () => {
    const session = createSession();
    session.insertText("他");
    session.selectNextCandidate();
    session.confirmReplacement();
    expect(session.getState().text).toBe("她");
    expect(session.getState().matches).toHaveLength(0);

    expect(session.undo()).toBe(true);
    const state = session.getState();
    expect(state.text).toBe("他");
    expect(state.matches).toHaveLength(1);
    expect(state.focusMatchId).toBe(state.matches[0]?.id);
  });

  it("does not rescan on candidate selection keys", () => {
    const session = createSession();
    session.insertText("他");
    const before = session.getState().matches.map((match) => match.id);
    session.selectNextCandidate();
    expect(session.getState().matches.map((match) => match.id)).toEqual(before);
  });
});

describe("tokenization and protection", () => {
  it("forces the last four Han/Latin characters left of the cursor into single-char tokens in normal mode", () => {
    const text = "张三很饿，他看到街边有嗯";
    const normal = tokenizeText(text, {
      errorMode: "normal",
      cursor: 4,
      protectCount: 4,
    });
    const first = normal.tokens.slice(0, 4);
    expect(first.map((token) => token.text)).toEqual(["张", "三", "很", "饿"]);
    expect(first.every((token) => token.forcedByProtection)).toBe(true);

    const high = tokenizeText(text, {
      errorMode: "high",
      cursor: 4,
      protectCount: 4,
    });
    expect(high.tokens.slice(0, 4).map((token) => token.text)).not.toEqual([
      "张",
      "三",
      "很",
      "饿",
    ]);
  });

  it("ignores punctuation when counting protection characters", () => {
    const result = tokenizeText("a，b，c，d", {
      errorMode: "normal",
      cursor: 7,
      protectCount: 4,
    });
    const protectedTexts = result.tokens
      .filter((token) => token.forcedByProtection)
      .map((token) => token.text);
    expect(protectedTexts).toEqual(["a", "b", "c", "d"]);
  });

  it("filters markers out of tokens", () => {
    const result = tokenizeText("⟦⟦N1⟧⟧张三", {
      errorMode: "normal",
      cursor: 8,
      protectCount: 4,
    });
    expect(result.tokens.map((token) => token.text)).not.toContain("⟦⟦N1⟧⟧");
    expect(result.markers).toHaveLength(1);
  });
});

describe("editing units", () => {
  it("navigates with left=4 units and right=1 unit in token mode", () => {
    const session = createSession({ config: {}, errorMode: "high" });
    session.insertText("alpha beta gamma delta epsilon");
    // High mode may have created a fence; navigation itself is unaffected.
    session.setSelection(session.getState().text.length, session.getState().text.length);
    session.moveCursor(-1, false);
    expect(session.getState().cursor).toBe("alpha beta gamma delta epsilon".indexOf("beta"));

    session.setSelection(0, 0);
    session.moveCursor(1, false);
    expect(session.getState().cursor).toBe(5);
  });

  it("uses character units in character mode", () => {
    const session = createSession({ config: {}, errorMode: "high", editMode: "character" });
    session.insertText("abcdef");
    session.setSelection(6, 6);
    session.moveCursor(-1, false);
    expect(session.getState().cursor).toBe(2);
    session.setSelection(0, 0);
    session.moveCursor(1, false);
    expect(session.getState().cursor).toBe(1);
  });

  it("deletes one unit with Backspace and restores with undo", () => {
    const session = createSession({ config: {}, errorMode: "high" });
    session.insertText("alpha beta");
    session.deleteBackward();
    expect(session.getState().text).toBe("alpha ");
    session.undo();
    expect(session.getState().text).toBe("alpha beta");

    session.setEditMode("character");
    session.setBackspaceSuite("character");
    session.deleteBackward();
    expect(session.getState().text).toBe("alpha bet");
  });

  it("supports selection deletion", () => {
    const session = createSession({ config: {}, errorMode: "high" });
    session.insertText("abcdef");
    session.setSelection(1, 4);
    session.deleteBackward();
    expect(session.getState().text).toBe("aef");
  });
});

describe("display queue and fence range", () => {
  it("returns A/B/C rows from recent hits with configured candidate order", () => {
    const session = createSession();
    session.insertText("他 她 它");
    const queue = session.getCandidateQueue();

    expect(queue.map((row) => row.slot)).toEqual(["A", "B", "C"]);
    expect(queue.map((row) => row.match.text)).toEqual(["它", "她", "他"]);
    expect(queue[0]?.candidates).toEqual(["他", "她", "它"]);
    // Alias default is still unset, so the current character is the default.
    expect(queue[0]).toMatchObject({
      defaultTarget: "它",
      defaultTargetIndex: 2,
      selectedTargetIndex: null,
    });
    expect(queue[1]?.selectedTargetIndex).toBeNull();
  });

  it("marks the selected target only on the focused A row", () => {
    const session = createSession();
    session.insertText("他 她");
    session.selectNextCandidate();
    const queue = session.getCandidateQueue(1);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      slot: "A",
      selectedTargetIndex: 2,
      defaultTargetIndex: 1,
    });
  });

  it("reports the fence range and caret location", () => {
    const session = createSession({ config: {} });
    session.insertText("ab");
    session.setErrorMode("high");
    session.insertText("c");
    expect(session.getFenceDisplayRange()).toEqual({ start: 2, end: 3 });
    expect(session.getCursorInFence()).toBe(true);

    session.setSelection(0, 0);
    expect(session.getCursorInFence()).toBe(false);

    session.setSelection(2, 2);
    expect(session.getCursorInFence()).toBe(true);
    session.leaveFence();
    expect(session.getFenceDisplayRange()).toBeNull();
    expect(session.getCursorInFence()).toBe(false);
  });

  it("keeps an empty fence at its caret as an in-range red caret", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("a");
    session.deleteBackward();
    expect(session.getFenceDisplayRange()).toEqual({ start: 0, end: 0 });
    expect(session.getCursorInFence()).toBe(true);
  });
});

describe("high-error fence and commit", () => {
  it("places the fence marker on the first tail input, Space enters the window, Enter exits it", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("你好");
    expect(session.getState().fence).toEqual({ start: 0, state: "open" });

    expect(session.pressSpace()).toBe(true);
    expect(session.getState().fence).toEqual({ start: 0, state: "window" });
    expect(session.getState().text).toBe("你好");

    const result = session.pressEnter();
    expect(result).toEqual({ kind: "window-closed" });
    expect(session.getState().fence).toBeNull();
    expect(session.getState().text).toBe("你好");
  });

  it("does not place a fence when only moving to the tail", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abc");
    session.leaveFence();
    session.setSelection(3, 3);
    expect(session.getState().fence).toBeNull();
    session.moveCursor(-1, false);
    session.setSelection(3, 3);
    expect(session.getState().fence).toBeNull();
  });

  it("does not start a fence for input away from the tail", () => {
    const session = createSession({ config: {} });
    session.insertText("abc");
    session.leaveFence();
    session.setErrorMode("high");
    session.setSelection(0, 0);
    session.insertText("x");
    expect(session.getState().fence).toBeNull();
  });

  it("leaving destroys state but not text", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abc");
    session.leaveFence();
    expect(session.getState().fence).toBeNull();
    expect(session.getState().text).toBe("abc");
  });

  it("Enter in an open fence cancels the fence without committing", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abc");
    const result = session.pressEnter();
    expect(result).toEqual({ kind: "fence-cancelled" });
    expect(session.getState().text).toBe("abc");
    expect(session.getState().fence).toBeNull();
  });

  it("commits frame text with the configured trailing newline and clears the frame", () => {
    const session = createSession({ config: {} });
    session.insertText("你好");
    const result = session.pressEnter();
    expect(result).toEqual({
      kind: "commit",
      commit: { text: "你好", insertedText: "你好\n", withNewline: true },
    });
    expect(session.getState().text).toBe("");

    const noNewline = createSession({
      config: {},
      appendTrailingNewline: false,
    });
    noNewline.insertText("你好");
    const second = noNewline.pressEnter();
    expect(second).toEqual({
      kind: "commit",
      commit: { text: "你好", insertedText: "你好", withNewline: false },
    });
  });

  it("delays clearing until finishCommit and rejects duplicate transactions", () => {
    const session = createSession({ config: {} });
    session.insertText("你好");
    expect(session.getState().canUndo).toBe(true);

    const commit = session.beginCommit();
    expect(commit).toEqual({
      text: "你好",
      insertedText: "你好\n",
      withNewline: true,
    });
    let state = session.getState();
    expect(state.text).toBe("你好");
    expect(state.commitPending).toBe(true);
    expect(state.canUndo).toBe(true);

    expect(session.beginCommit()).toBeNull();
    expect(session.pressEnter()).toEqual({ kind: "noop" });
    expect(session.commitFrame()).toBeNull();

    expect(session.finishCommit()).toBe(true);
    state = session.getState();
    expect(state.text).toBe("");
    expect(state.commitPending).toBe(false);
    expect(state.canUndo).toBe(false);
    expect(session.finishCommit()).toBe(false);
  });

  it("cancels a commit transaction without losing the frame or history", () => {
    const session = createSession({ config: {} });
    session.insertText("保留");
    expect(session.beginCommit()).not.toBeNull();

    expect(session.cancelCommit()).toBe(true);
    let state = session.getState();
    expect(state.text).toBe("保留");
    expect(state.commitPending).toBe(false);
    expect(state.canUndo).toBe(true);
    expect(session.cancelCommit()).toBe(false);

    expect(session.pressEnter()).toMatchObject({ kind: "commit" });
    expect(session.getState().text).toBe("");
  });

  it("does not begin a target commit while a high-miss fence is active", () => {
    const session = createSession({ config: {}, errorMode: "high" });
    session.insertText("abc");
    expect(session.beginCommit()).toBeNull();
    expect(session.getState().commitPending).toBe(false);
    expect(session.getState().text).toBe("abc");
  });

  it("accepts native input path and starts a tail fence", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.adoptTextFromUI("你", 1, 1);
    expect(session.getState().text).toBe("你");
    expect(session.getState().fence).toEqual({ start: 0, state: "open" });
  });

  it("uses Space as the gate: opens a window and exits an active window", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    expect(session.pressSpace()).toBe(false);
    expect(session.getState().text).toBe("");
    expect(session.getState().fence).toBeNull();

    session.insertText("abc");
    expect(session.pressSpace()).toBe(true);
    expect(session.getState().text).toBe("abc");
    expect(session.getState().fence?.state).toBe("window");
    expect(session.pressSpace()).toBe(true);
    expect(session.getState().text).toBe("abc");
    expect(session.getState().fence).toBeNull();
    expect(session.getState().window).toBeNull();
  });

  it("resets the fence when switching back to low-error mode", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abc");
    // Leaving high mode destroys the state object but keeps the text.
    session.setErrorMode("normal");
    expect(session.getState().fence).toBeNull();
    expect(session.getState().text).toBe("abc");
  });

  it("restores a replacement's focus with Undo, including a right-click replacement", () => {
    const session = createSession({
      config: { "zhang,san": { targets: ["张叁", "张三"] } },
    });
    session.insertText("张三");
    const match = session.getState().matches[0];
    expect(match).toBeDefined();
    session.rightClickMatch(match!.id);
    expect(session.getState().text).toBe("张叁");
    expect(session.undo()).toBe(true);
    expect(session.getState().text).toBe("张三");
    expect(session.getState().focusMatchId).toBeDefined();
  });

  it("keeps the session alias default across commit and clear", () => {
    const session = createSession();
    session.insertText("他");
    session.selectNextCandidate();
    session.persistAliasDefault();
    expect(session.getState().aliasDefault).toBe("她");
    session.commitFrame();
    expect(session.getState().text).toBe("");
    expect(session.getState().aliasDefault).toBe("她");

    session.insertText("他");
    session.confirmReplacement();
    expect(session.getState().text).toBe("她");
  });

  it("keeps an empty fence after typed text is deleted", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("a");
    expect(session.getState().fence).toEqual({ start: 0, state: "open" });
    session.deleteBackward();
    expect(session.getState().text).toBe("");
    expect(session.getState().fence).toEqual({ start: 0, state: "open" });
  });

  it("keeps an empty fence when the user types into it again", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("a");
    session.deleteBackward();
    session.insertText("b");
    expect(session.getState().text).toBe("b");
    expect(session.getState().fence).toEqual({ start: 0, state: "open" });
    expect(session.getFenceDisplayRange()).toEqual({ start: 0, end: 1 });

    session.insertText("c");
    expect(session.getState().fence).toEqual({ start: 0, state: "open" });
    expect(session.getFenceDisplayRange()).toEqual({ start: 0, end: 2 });
  });
});

describe("high-miss processing window overwrite", () => {
  const createSession = (overrides: Record<string, unknown> = {}) =>
    createSessionBase({
      backspaceSuite: "range-overwrite",
      ...overrides,
    });

  it("Backspace marks the whole window as old draft and moves to its start", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();

    expect(session.deleteBackward()).toBe(true);
    const state = session.getState();
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(0);
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 0, end: 4 }],
    });
  });

  it("typing longer text than the old draft stays in the window", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();

    session.insertText("abcdef");
    let state = session.getState();
    expect(state.text).toBe("abcdef");
    expect(state.cursor).toBe(6);
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [],
    });

    expect(session.pressEnter()).toEqual({ kind: "window-closed" });
    state = session.getState();
    expect(state.text).toBe("abcdef");
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
  });

  it("Enter discards leftovers and Undo restores the active window", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    session.insertText("xy");

    let state = session.getState();
    expect(state.text).toBe("xycd");
    expect(state.cursor).toBe(2);
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 2, end: 4 }],
    });

    expect(session.pressEnter()).toEqual({ kind: "window-closed" });
    state = session.getState();
    expect(state.text).toBe("xy");
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();

    expect(session.undo()).toBe(true);
    state = session.getState();
    expect(state.text).toBe("xycd");
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 2, end: 4 }],
    });
  });

  it("typing before the window finalizes it and applies the input outside", () => {
    const session = createSession({ config: {} });
    session.insertText("前");
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    session.setSelection(0, 0);

    session.insertText("X");
    const state = session.getState();
    expect(state.text).toBe("X前");
    expect(state.cursor).toBe(1);
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
  });

  it("evaluates the native input path in the same window semantics", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();

    session.adoptTextFromUI("xabcd", 1, 1);
    const state = session.getState();
    expect(state.text).toBe("xbcd");
    expect(state.cursor).toBe(1);
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 1, end: 4 }],
    });
    expect(state.fence).toEqual({ start: 0, state: "window" });
  });

  it("native input before the window also finalizes the old draft", () => {
    const session = createSession({ config: {} });
    session.insertText("前");
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    session.setSelection(0, 0);

    session.adoptTextFromUI("X前abcd", 1, 1);
    const state = session.getState();
    expect(state.text).toBe("X前");
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
  });

  it("cleans the scan and candidate queue when old draft is discarded", () => {
    const session = createSession();
    session.setErrorMode("high");
    session.insertText("他她");
    expect(session.getState().matches).toHaveLength(2);
    session.pressSpace();
    session.deleteBackward();
    session.insertText("阿");
    expect(session.getState().text).toBe("阿她");
    expect(session.getState().matches.map((match) => match.text)).toContain("她");

    session.pressEnter();
    const state = session.getState();
    expect(state.text).toBe("阿");
    expect(state.matches).toHaveLength(0);
    expect(state.focusMatchId).toBeNull();
  });

  it("Undo after Backspace removes the pending old-draft marking", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    expect(session.getState().window?.oldDraftRanges).toEqual([
      { start: 0, end: 4 },
    ]);

    expect(session.undo()).toBe(true);
    const state = session.getState();
    expect(state.text).toBe("abcd");
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.window).toEqual({
      overwriteStarted: false,
      y1: emptyY1,
      oldDraftRanges: [],
    });
  });

  it("pointer/focus leave does not finalize a processing window", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    session.leaveFence();

    const state = session.getState();
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.text).toBe("abcd");
    expect(state.window?.oldDraftRanges).toEqual([{ start: 0, end: 4 }]);
  });

  it("leaving high-miss mode finalizes pending old draft", () => {
    const session = createSession({ config: {} });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    session.insertText("xy");
    expect(session.getState().text).toBe("xycd");

    session.setErrorMode("normal");
    const state = session.getState();
    expect(state.text).toBe("xy");
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
  });
});

describe("high-miss Y1 boundary navigation", () => {
  const createSession = (overrides: Record<string, unknown> = {}) =>
    createSessionBase({
      backspaceSuite: "range-overwrite",
      ...overrides,
    });

  it("first arrow jumps to a window edge and remembers the kept side", () => {
    const session = createSession({ config: {}, editMode: "character" });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();

    expect(session.moveCursor(-1, false)).toBe(true);
    let state = session.getState();
    expect(state.cursor).toBe(0);
    expect(state.window?.y1).toEqual({
      active: true,
      keptSide: "left",
      boundary: 0,
    });

    expect(session.moveCursor(1, false)).toBe(true);
    state = session.getState();
    expect(state.cursor).toBe(1);
    expect(state.window?.y1).toEqual({
      active: true,
      keptSide: "left",
      boundary: 1,
    });
  });

  it("jumps relative to the window start, not the frame start", () => {
    const session = createSession({ config: {}, editMode: "character" });
    session.insertText("前");
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();

    session.moveCursor(-1, false);
    let state = session.getState();
    expect(state.cursor).toBe(1);
    expect(state.window?.y1).toEqual({
      active: true,
      keptSide: "left",
      boundary: 1,
    });

    session.moveCursor(1, false);
    state = session.getState();
    expect(state.cursor).toBe(2);
    expect(state.window?.y1.boundary).toBe(2);
  });

  it("exits at the left Y1 boundary but never at the right boundary", () => {
    const left = createSession({ config: {}, editMode: "character" });
    left.setErrorMode("high");
    left.insertText("abcd");
    left.pressSpace();
    left.moveCursor(-1, false);
    expect(left.moveCursor(-1, false)).toBe(true);
    let state = left.getState();
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(0);

    const right = createSession({ config: {}, editMode: "character" });
    right.setErrorMode("high");
    right.insertText("abcd");
    right.pressSpace();
    right.moveCursor(1, false);
    expect(right.moveCursor(1, false)).toBe(false);
    state = right.getState();
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.window?.y1).toEqual({
      active: true,
      keptSide: "right",
      boundary: 4,
    });
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(4);
  });

  it("Backspace keeps the left side and marks the right side", () => {
    const session = createSession({ config: {}, editMode: "character" });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.moveCursor(-1, false);
    session.moveCursor(1, false);
    session.moveCursor(1, false);
    expect(session.getState().window?.y1.boundary).toBe(2);

    expect(session.deleteBackward()).toBe(true);
    let state = session.getState();
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(2);
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 2, end: 4 }],
    });

    session.insertText("XY");
    state = session.getState();
    expect(state.text).toBe("abXY");
    expect(state.window?.oldDraftRanges).toEqual([]);

    expect(session.pressEnter()).toEqual({ kind: "window-closed" });
    expect(session.getState().text).toBe("abXY");
  });

  it("Backspace keeps the right side and marks the left side", () => {
    const session = createSession({ config: {}, editMode: "character" });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.moveCursor(1, false);
    session.moveCursor(-1, false);
    session.moveCursor(-1, false);

    expect(session.deleteBackward()).toBe(true);
    let state = session.getState();
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(0);
    expect(state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 0, end: 2 }],
    });

    session.insertText("X");
    state = session.getState();
    expect(state.text).toBe("Xbcd");
    expect(state.window?.oldDraftRanges).toEqual([{ start: 1, end: 2 }]);

    expect(session.pressEnter()).toEqual({ kind: "window-closed" });
    expect(session.getState().text).toBe("Xcd");
  });

  it("Undo restores the Y1 boundary state after Backspace starts overwrite", () => {
    const session = createSession({ config: {}, editMode: "character" });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.moveCursor(-1, false);
    session.moveCursor(1, false);
    session.moveCursor(1, false);
    expect(session.deleteBackward()).toBe(true);

    expect(session.undo()).toBe(true);
    const state = session.getState();
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(2);
    expect(state.window).toEqual({
      overwriteStarted: false,
      y1: { active: true, keptSide: "left", boundary: 2 },
      oldDraftRanges: [],
    });
  });

  it("explicit selection clears Y1 orientation before Backspace", () => {
    const session = createSession({ config: {}, editMode: "character" });
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();
    session.moveCursor(-1, false);
    expect(session.getState().window?.y1.active).toBe(true);

    session.setSelection(4, 4);
    expect(session.getState().window?.y1.active).toBe(false);
    expect(session.deleteBackward()).toBe(true);
    const state = session.getState();
    expect(state.window?.y1).toEqual(emptyY1);
    expect(state.window?.oldDraftRanges).toEqual([{ start: 0, end: 4 }]);
    expect(state.cursor).toBe(0);
  });
});

describe("Backspace suites", () => {
  it("defaults to token-boundary deletion even in character edit mode", () => {
    const session = createSession({
      config: {},
      errorMode: "high",
      editMode: "character",
    });
    expect(session.getState().backspaceSuite).toBe("token-boundary");
    session.insertText("alpha beta");
    session.deleteBackward();
    expect(session.getState().text).toBe("alpha ");
  });

  it("uses character deletion when the character suite is selected", () => {
    const session = createSession({
      config: {},
      errorMode: "high",
      editMode: "token",
      backspaceSuite: "character",
    });
    session.insertText("alpha");
    session.deleteBackward();
    expect(session.getState().text).toBe("alph");
  });

  it("only enables window overwrite and Y1 with the range-overwrite suite", () => {
    const session = createSession({
      config: {},
      errorMode: "high",
      editMode: "character",
    });
    session.insertText("alpha beta");
    session.pressSpace();
    session.moveCursor(1, false);
    expect(session.getState().window?.y1.active).toBe(false);

    session.deleteBackward();
    const state = session.getState();
    expect(state.text).toBe("alpha ");
    expect(state.window?.overwriteStarted).toBe(false);
    expect(state.window?.oldDraftRanges).toEqual([]);
  });

  it("falls back to the current edit unit when range-overwrite has no eligible window", () => {
    const session = createSession({
      config: {},
      editMode: "character",
      backspaceSuite: "range-overwrite",
    });
    session.insertText("abc");
    session.deleteBackward();
    expect(session.getState().text).toBe("ab");
  });

  it("switching away from range-overwrite clears Y1 orientation", () => {
    const session = createSession({
      config: {},
      errorMode: "high",
      editMode: "character",
      backspaceSuite: "range-overwrite",
    });
    session.insertText("abcd");
    session.pressSpace();
    session.moveCursor(-1, false);
    expect(session.getState().window?.y1.active).toBe(true);

    session.setBackspaceSuite("character");
    expect(session.getState().window?.y1.active).toBe(false);
    expect(session.getState().window?.overwriteStarted).toBe(false);
  });
});

describe("high-miss window arrow and Space exit", () => {
  it("never exits from the right with normal arrow navigation", () => {
    const session = createSession({
      config: {},
      errorMode: "high",
      editMode: "character",
    });
    session.insertText("abcd");
    session.pressSpace();

    expect(session.moveCursor(1, false)).toBe(false);
    let state = session.getState();
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.window).not.toBeNull();
    expect(state.cursor).toBe(4);

    expect(session.moveCursor(-1, false)).toBe(true);
    state = session.getState();
    expect(state.fence).toEqual({ start: 0, state: "window" });
    expect(state.cursor).toBe(0);

    expect(session.moveCursor(-1, false)).toBe(true);
    state = session.getState();
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
    expect(state.text).toBe("abcd");
    expect(state.cursor).toBe(0);
  });

  it("uses the normal left movement target when leaving the window", () => {
    const session = createSession({
      config: {},
      editMode: "character",
    });
    session.insertText("前");
    session.setErrorMode("high");
    session.insertText("abcd");
    session.pressSpace();

    session.moveCursor(-1, false);
    let state = session.getState();
    expect(state.cursor).toBe(1);
    expect(state.fence).toEqual({ start: 1, state: "window" });

    session.moveCursor(-1, false);
    state = session.getState();
    expect(state.text).toBe("前abcd");
    expect(state.cursor).toBe(0);
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
  });

  it("Space exits the window and settles pending old draft", () => {
    const session = createSession({
      config: {},
      errorMode: "high",
      editMode: "character",
      backspaceSuite: "range-overwrite",
    });
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();
    session.insertText("x");
    expect(session.getState().text).toBe("xbcd");

    expect(session.pressSpace()).toBe(true);
    const state = session.getState();
    expect(state.text).toBe("x");
    expect(state.cursor).toBe(1);
    expect(state.fence).toBeNull();
    expect(state.window).toBeNull();
  });
});
