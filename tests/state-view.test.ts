import { describe, expect, it } from "vitest";
import {
  StateRuntime,
  type StateContainer,
  type StateElement,
} from "../src/kernel";
import { createStateFormalView } from "../src/projection/stateView";
import { createStateCard } from "../src/projection/stateCard";

function token(start: number, end: number): StateElement {
  return { kind: "token", start, end };
}

function gap(start: number, end: number): StateElement {
  return { kind: "gap", start, end };
}

function container(
  kind: StateContainer["kind"],
  elements: StateElement[],
  lifecycle?: StateContainer["lifecycle"],
): StateContainer {
  return { kind, elements, lifecycle };
}

describe("createStateFormalView", () => {
  it("builds a debug state card with mode, fence, window Y1 and containers", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        backspaceSuite: "range-overwrite",
        protectCount: 0,
      },
    });
    runtime.adoptTextFromUI("abcd", 4, 4);
    runtime.dispatch({ kind: "key-press", key: "Space" });
    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    runtime.dispatch({ kind: "key-press", key: "Backspace" });

    const card = createStateCard(runtime);

    expect(card).toMatchObject({
      mode: "E",
      errorMode: "high",
      editMode: "token",
      backspaceSuite: "range-overwrite",
      text: "abcd",
      cursor: 0,
      selectionAnchor: null,
      selectionRange: [0, 0],
      tailSentinel: true,
    });
    expect(card.activeFence).toMatchObject({
      kind: "fence",
      lifecycle: "window",
      fenceStart: 0,
    });
    expect(card.window).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 4 }],
      y1: { active: false, keptSide: null, boundary: null },
    });
    expect(card.containers.map((container) => container.kind)).toEqual([
      "fence",
      "sentinel",
    ]);
    expect(card.focus).toMatchObject({
      containerIndex: 0,
      containerKind: "fence",
      elementIndex: 0,
      elementStart: 0,
      elementEnd: 4,
      text: "abcd",
    });
  });

  it("projects live token/protection underlines while E containers stay frozen", () => {
    const first = container("token", [token(0, 4)]);
    const runtime = new StateRuntime({
      text: "张三很饿",
      containers: [first],
      cursor: 4,
    });
    runtime.enterE(first, 0);

    const view = createStateFormalView(runtime);

    expect(view.tokens.map((entry) => entry.text)).toEqual(["张", "三", "很", "饿"]);
    expect(view.tokens.every((entry) => entry.forcedByProtection)).toBe(true);
    expect(view.state.text).toBe("张三很饿");
    // Runtime containers stay frozen while E is active.
    expect(runtime.containers).toEqual([first]);
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 4 });
  });

  it("projects markers and protection flags from retokenized text", () => {
    const runtime = new StateRuntime({
      text: "⟦⟦N1⟧⟧张三很饿",
      cursor: 10,
      settings: { protectCount: 4 },
    });
    runtime.retokenize();

    const view = createStateFormalView(runtime);

    expect(view.markers.length).toBeGreaterThan(0);
    expect(view.markers[0]?.kind).toBe("marker");
    expect(view.tokens.some((entry) => entry.forcedByProtection)).toBe(true);
  });

  it("projects tokens, gaps and basic state from StateRuntime", () => {
    const first = container("token", [token(0, 2)]);
    const gapContainer = container("gap", [gap(2, 3)]);
    const second = container("token", [token(3, 5)]);
    const runtime = new StateRuntime({
      text: "甲乙，丙丁",
      containers: [first, gapContainer, second],
      cursor: 1,
    });
    runtime.setSelection(1, 3);

    const view = createStateFormalView(runtime, 7);

    expect(view.revision).toBe(7);
    expect(view.state.text).toBe("甲乙，丙丁");
    expect(view.state.cursor).toBe(3);
    expect(view.state.selectionAnchor).toBe(1);
    expect(view.state.errorMode).toBe("normal");
    expect(view.state.fence).toBeNull();
    expect(view.state.window).toBeNull();
    expect(view.state.matches).toEqual([]);
    expect(view.state.canUndo).toBe(false);
    expect(view.tokens).toEqual([
      { start: 0, end: 2, text: "甲乙", forcedByProtection: false },
      { start: 3, end: 5, text: "丙丁", forcedByProtection: false },
    ]);
    expect(view.gaps).toEqual([{ start: 2, end: 3, text: "，" }]);
    expect(view.queue).toEqual([]);
    expect(view.markers).toEqual([]);
    expect(view.fenceRange).toBeNull();
    expect(view.oldDraftRanges).toEqual([]);
    expect(view.cursorInFence).toBe(false);
  });

  it("projects high-miss window old draft and Y1 state", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", backspaceSuite: "range-overwrite", protectCount: 0 },
    });
    let current = "";
    for (const character of "abcd") {
      current += character;
      runtime.adoptTextFromUI(current, current.length, current.length);
    }
    runtime.dispatch({ kind: "key-press", key: "Space" });
    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    runtime.dispatch({ kind: "key-press", key: "Backspace" });

    const view = createStateFormalView(runtime, 3);

    expect(view.state.fence).toEqual({ start: 0, state: "window" });
    expect(view.state.window).toEqual({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 4 }],
      y1: { active: false, keptSide: null, boundary: null },
    });
    expect(view.oldDraftRanges).toEqual([{ start: 0, end: 4 }]);
    expect(view.fenceRange).toEqual({ start: 0, end: 4 });
    expect(view.cursorInFence).toBe(true);
    expect(view.state.text).toBe("abcd");
    expect(view.state.cursor).toBe(0);
  });

  it("projects group child tokens in order", () => {
    const group = container("group", [token(0, 2), token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [group],
      cursor: 2,
    });

    const view = createStateFormalView(runtime);

    expect(view.tokens.map((entry) => entry.text)).toEqual(["甲乙", "丙丁"]);
    expect(view.tokens.every((entry) => entry.forcedByProtection === false)).toBe(true);
  });

  it("projects high-miss fence and window state without old-draft data", () => {
    const fence = container("fence", [token(0, 2)], "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 1,
    });

    const view = createStateFormalView(runtime);

    expect(view.state.errorMode).toBe("high");
    expect(view.state.fence).toEqual({ start: 0, state: "window" });
    expect(view.state.window).not.toBeNull();
    expect(view.state.window?.oldDraftRanges).toEqual([]);
    expect(view.fenceRange).toEqual({ start: 0, end: 2 });
    expect(view.oldDraftRanges).toEqual([]);
    expect(view.cursorInFence).toBe(true);
    expect(view.tokens).toEqual([
      { start: 0, end: 2, text: "甲乙", forcedByProtection: false },
    ]);
  });

  it("reports cursorInFence false when the cursor is outside the fence", () => {
    const before = container("token", [token(0, 1)]);
    const fence = container("fence", [token(1, 3)], "open");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲，乙",
      containers: [before, fence, sentinel],
      cursor: 0,
    });

    const view = createStateFormalView(runtime);

    expect(view.state.fence).toEqual({ start: 1, state: "open" });
    expect(view.fenceRange).toEqual({ start: 1, end: 3 });
    expect(view.cursorInFence).toBe(false);
  });
});
