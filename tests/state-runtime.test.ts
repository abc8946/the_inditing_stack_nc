import { describe, expect, it } from "vitest";
import { tokenizeText } from "../src/kernel/tokenizer";
import {
  StateRuntime,
  type StateContainer,
  type StateContainerOps,
  type StateElement,
} from "../src/kernel/stateRuntime";

function token(start: number, end: number): StateElement {
  return { kind: "token", start, end };
}

function gap(start: number, end: number): StateElement {
  return { kind: "gap", start, end };
}

function container(
  kind: StateContainer["kind"],
  elements: StateElement[],
  ops?: StateContainerOps,
  lifecycle?: StateContainer["lifecycle"],
): StateContainer {
  return { kind, elements, ops, lifecycle };
}

function highMissWindow(
  text: string,
  backspaceSuite: "token-boundary" | "range-overwrite" = "range-overwrite",
): StateRuntime {
  const runtime = new StateRuntime({
    settings: { errorMode: "high", backspaceSuite, protectCount: 0 },
  });
  let current = "";
  for (const character of text) {
    current += character;
    runtime.adoptTextFromUI(current, current.length, current.length);
  }
  const report = runtime.dispatch({ kind: "key-press", key: "Space" });
  expect(report.handledBy).toBe("state.window-fence-control");
  return runtime;
}

describe("StateRuntime container model", () => {
  it("counts only top-level ordinary containers in cap", () => {
    const groups = [
      container("token", [token(0, 2)]),
      container("group", [token(2, 4), token(4, 6)]),
      container("sentinel", []),
    ];
    const runtime = new StateRuntime({ text: "甲乙丙", containers: groups });

    expect(runtime.cap).toBe(2);
  });

  it("default fall_E replaces only a token-focused T text entry at its left boundary", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 0,
    });
    const focus = { container: tokenContainer, elementIndex: 0 };

    expect(runtime.fallEAction(tokenContainer, focus, "text-input")).toBe(
      "replace-focused-element",
    );
    expect(runtime.fallEAction(tokenContainer, focus, "mouse")).toBe("noop");
    expect(runtime.fallEAction(tokenContainer, focus, "program")).toBe("noop");

    runtime.cursor = 1;
    expect(runtime.fallEAction(tokenContainer, focus, "text-input")).toBe("noop");

    runtime.cursor = 0;
    runtime.settings.entryReplaceEnabled = false;
    expect(runtime.fallEAction(tokenContainer, focus, "text-input")).toBe("noop");
  });

  it("does not replace a gap element or a group's non-token element", () => {
    const gapContainer = container("gap", [gap(0, 1)]);
    const outside = new StateRuntime({ text: "，", containers: [gapContainer], cursor: 0 });
    expect(
      outside.fallEAction(
        gapContainer,
        { container: gapContainer, elementIndex: 0 },
        "text-input",
      ),
    ).toBe("noop");

    const group = container("group", [token(0, 2), gap(2, 3)]);
    const groupRuntime = new StateRuntime({ text: "甲乙，", containers: [group], cursor: 2 });
    expect(
      groupRuntime.fallEAction(
        group,
        { container: group, elementIndex: 1 },
        "text-input",
      ),
    ).toBe("noop");
  });

  it("lets a container's ops override the default fall_E policy", () => {
    const calls: string[] = [];
    const ops: StateContainerOps = {
      fall_E(_runtime, _container, _focus, cause) {
        calls.push(cause);
        return "noop";
      },
    };
    const tokenContainer = container("token", [token(0, 2)], ops);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 0,
    });

    expect(
      runtime.fallEAction(
        tokenContainer,
        { container: tokenContainer, elementIndex: 0 },
        "text-input",
      ),
    ).toBe("noop");
    expect(calls).toEqual(["text-input"]);
  });

  it("enters E with active container and focus, returning the fall_E action", () => {
    const group = container("group", [token(0, 2), token(2, 4)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [group], cursor: 2 });

    const action = runtime.enterE(group, 1, "text-input");

    expect(action).toBe("replace-focused-element");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(group);
    expect(runtime.focus).toEqual({ container: group, elementIndex: 1 });
  });

  it("rejects an out-of-range element index", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer] });

    expect(() => runtime.enterE(tokenContainer, 1)).toThrow(RangeError);
  });

  it("calls exit_T on E→T and preserves window lifecycle state", () => {
    const calls: { cause: string; lifecycle: string | undefined }[] = [];
    const windowContainer = container(
      "window-group",
      [token(0, 2)],
      {
        exit_T(_runtime, self, cause) {
          calls.push({ cause, lifecycle: self.lifecycle });
        },
      },
      "window",
    );
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [windowContainer],
      cursor: 0,
    });

    runtime.enterE(windowContainer, 0);
    runtime.exitToT("explicit");

    expect(calls).toEqual([{ cause: "explicit", lifecycle: "window" }]);
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(runtime.focus).toBeNull();
    expect(windowContainer.lifecycle).toBe("window");
  });

  it("does not call exit_T when already in T", () => {
    const calls: string[] = [];
    const tokenContainer = container(
      "token",
      [token(0, 2)],
      {
        exit_T() {
          calls.push("exit");
        },
      },
    );
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer] });

    runtime.exitToT("explicit");
    expect(calls).toEqual([]);
  });

  it("exits E from T via a mouse press outside the focus element", () => {
    const causes: string[] = [];
    const group = container("group", [token(0, 2), token(2, 4)], {
      exit_T(_runtime, _container, cause) {
        causes.push(cause);
      },
    });
    const runtime = new StateRuntime({ text: "甲乙", containers: [group], cursor: 0 });
    runtime.enterE(group, 0);

    expect(runtime.mousePress(1)).toBe(false);
    expect(runtime.mode).toBe("E");

    expect(runtime.mousePress(3)).toBe(true);
    expect(causes).toEqual(["mouse"]);
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(runtime.focus).toBeNull();
  });

  it("mouse press at the exclusive focus end leaves E", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer] });
    runtime.enterE(tokenContainer, 0);

    expect(runtime.mousePress(2)).toBe(true);
    expect(runtime.mode).toBe("T");
  });

  it("mouse press in T does not enter/exit E by itself", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer] });

    expect(runtime.mousePress(1)).toBe(false);
    expect(runtime.mode).toBe("T");
  });

  it("tracks token-left-boundary state for the current cursor", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer], cursor: 0 });
    const focus = { container: tokenContainer, elementIndex: 0 };

    expect(runtime.isAtTokenLeftBoundary(tokenContainer, focus)).toBe(true);
    runtime.cursor = 1;
    expect(runtime.isAtTokenLeftBoundary(tokenContainer, focus)).toBe(false);
  });
});

describe("StateRuntime selection state", () => {
  it("normalizes and clamps selection ranges", () => {
    const runtime = new StateRuntime({ text: "甲乙" });

    runtime.setSelection(5, 1);
    expect(runtime.getSelectionRange()).toEqual([1, 2]);
    expect(runtime.cursor).toBe(2);
    expect(runtime.selectionAnchor).toBe(1);

    runtime.setSelection(0, 2, true);
    expect(runtime.getSelectionRange()).toEqual([0, 2]);
    expect(runtime.cursor).toBe(0);
    expect(runtime.selectionAnchor).toBe(2);

    runtime.setSelection(1, 1);
    expect(runtime.getSelectionRange()).toEqual([1, 1]);
    expect(runtime.cursor).toBe(1);
    expect(runtime.selectionAnchor).toBeNull();
  });

  it("clears selection on an internal text edit", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 1,
    });
    runtime.setSelection(0, 2);
    runtime.enterE(tokenContainer, 0);

    runtime.dispatch({ kind: "text-input", text: "X" });

    expect(runtime.selectionAnchor).toBeNull();
  });
});

describe("StateRuntime T token navigation", () => {
  it("moves right by one token and left by four tokens", () => {
    const containers = [
      container("token", [token(0, 2)]),
      container("token", [token(2, 4)]),
      container("token", [token(4, 6)]),
      container("token", [token(6, 8)]),
      container("token", [token(8, 10)]),
    ];
    const runtime = new StateRuntime({
      text: "甲乙丙丁戊己庚辛壬癸",
      containers,
      cursor: 0,
    });

    const right = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(right.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(2);

    runtime.cursor = 10;
    const left = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(left.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(2);
  });

  it("keeps T ArrowRight moving through a trailing gap and a gap-only frame", () => {
    const trailing = new StateRuntime({ text: "你好，", cursor: 2 });
    trailing.retokenize();
    expect(trailing.mode).toBe("T");
    // cursor 2 is the start of the trailing comma gap (the previous token tail)
    trailing.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(trailing.cursor).toBe(3);
    const stays = trailing.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(stays.handledBy).toBeNull();
    expect(trailing.cursor).toBe(3);

    const punctuation = new StateRuntime({ text: "，，，", cursor: 0 });
    punctuation.retokenize();
    expect(punctuation.containers).toHaveLength(1);
    expect(punctuation.containers[0]?.kind).toBe("gap");
    const positions: number[] = [];
    for (let step = 0; step < 4; step += 1) {
      punctuation.dispatch({ kind: "key-press", key: "ArrowRight" });
      positions.push(punctuation.cursor);
    }
    expect(positions).toEqual([1, 2, 3, 3]);
  });

  it("skips a non-empty gap and lands on the next token start", () => {
    const containers = [
      container("token", [token(0, 2)]),
      container("gap", [gap(2, 3)]),
      container("token", [token(3, 5)]),
    ];
    const runtime = new StateRuntime({
      text: "甲乙，丙丁",
      containers,
      cursor: 2,
    });

    // From the gap start, ArrowRight skips the gap and lands on 丙's start (3),
    // not on the previous token tail (2) or the following token tail (5).
    const fromGap = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(fromGap.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(3);

    // From the token start before the gap, ArrowRight also skips the gap and
    // lands on 丙's start instead of the previous token's tail (2).
    runtime.setSelection(0, 0);
    const fromTokenStart = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(fromTokenStart.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(3);

    const left = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(left.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(0);
  });

  it("maps the reported comma-gap sequence 8 -> 11 -> 13 and gap 10 -> 11", () => {
    const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
    const runtime = new StateRuntime({ text, cursor: 8 });
    runtime.retokenize();
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(8);

    const first = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(first.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(11);

    const second = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(second.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(13);

    runtime.setSelection(10, 10);
    const fromGap = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(fromGap.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(11);
  });

  it("skips a multi-symbol gap and lands on the following token start", () => {
    const runtime = new StateRuntime({ text: "你好，，你好", cursor: 0 });
    runtime.retokenize();
    expect(runtime.mode).toBe("T");

    const steps: number[] = [];
    for (const start of [0, 1, 2, 3, 4, 5]) {
      runtime.setSelection(start, start);
      runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
      steps.push(runtime.cursor);
    }
    // 0->1 (next protected char), 1->4, 2->4, 3->4 (skip the two-char gap),
    // 4->5 (next protected char), 5->6 (last token tail).
    expect(steps).toEqual([1, 4, 4, 4, 5, 6]);
  });

  it("exits E at the left focus boundary and applies T four-token left movement", () => {
    const exitCauses: string[] = [];
    const containers = [
      container("token", [token(0, 2)]),
      container("token", [token(2, 4)]),
      container("token", [token(4, 6)]),
      container("token", [token(6, 8)]),
      container("token", [token(8, 10)], {
        exit_T(_runtime, _container, cause) {
          exitCauses.push(cause);
        },
      }),
    ];
    const runtime = new StateRuntime({
      text: "甲乙丙丁戊己庚辛壬癸",
      containers,
      cursor: 6,
    });
    runtime.enterE(containers[4]!, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });

    expect(exitCauses).toEqual(["arrow"]);
    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("T");
    // Tail protection makes the last four characters single-char tokens.
    // Leaving the protected block at 6 lets T move four tokens to the start.
    expect(runtime.cursor).toBe(0);
  });

  it("exits E at the right focus boundary and applies T one-token right movement", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
    });
    runtime.enterE(first, 0);

    // All four characters are in the protected tail block: the first two
    // ArrowRight presses remain character-level E movement inside that block.
    const firstRight = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(firstRight.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(3);
    const secondRight = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(secondRight.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(4);

    const pastEnd = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(pastEnd.handledBy).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(4);
  });
});

describe("StateRuntime T token deletion", () => {
  it("deletes a preceding gap character from a token left boundary", () => {
    const first = container("token", [token(0, 2)]);
    const gapContainer = container("gap", [gap(2, 3)]);
    const second = container("token", [token(3, 5)]);
    const runtime = new StateRuntime({
      text: "甲乙，丙丁",
      containers: [first, gapContainer, second],
      cursor: 3,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲乙丙丁");
    expect(runtime.cursor).toBe(2);
    expect(runtime.containers).toEqual([first, second]);
    expect(second.elements[0]).toEqual({ kind: "token", start: 2, end: 4 });
  });

  it("deletes a trailing gap character before the previous token", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const gapContainer = container("gap", [gap(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙，。",
      containers: [tokenContainer, gapContainer],
      cursor: 4,
    });

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("甲乙，");
    expect(runtime.cursor).toBe(3);
    expect(runtime.containers).toEqual([tokenContainer, gapContainer]);

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("甲乙");
    expect(runtime.cursor).toBe(2);
    expect(runtime.containers).toEqual([tokenContainer]);

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("");
    expect(runtime.cursor).toBe(0);
  });

  it("deletes the previous token when no gap precedes the cursor", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("丙丁");
    expect(runtime.cursor).toBe(0);
    expect(runtime.containers).toEqual([second]);
    expect(second.elements[0]).toEqual({ kind: "token", start: 0, end: 2 });
  });

  it("deletes the next token on T Delete", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Delete" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("丙丁");
    expect(runtime.cursor).toBe(0);
    expect(runtime.containers).toEqual([second]);
    expect(second.elements[0]).toEqual({ kind: "token", start: 0, end: 2 });
  });

  it("deletes one gap character on T Delete inside a gap", () => {
    const first = container("token", [token(0, 2)]);
    const gapContainer = container("gap", [gap(2, 3)]);
    const second = container("token", [token(3, 5)]);
    const runtime = new StateRuntime({
      text: "甲乙，丙丁",
      containers: [first, gapContainer, second],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Delete" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲乙丙丁");
    expect(runtime.cursor).toBe(2);
    expect(runtime.containers).toEqual([first, second]);
    expect(second.elements[0]).toEqual({ kind: "token", start: 2, end: 4 });
  });

  it("does nothing on T Backspace at the frame start", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBeNull();
    expect(runtime.text).toBe("甲乙");
    expect(runtime.cursor).toBe(0);
  });

  it("exits E at the right boundary on Delete and deletes the next token in T", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
    });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Delete" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲乙丁");
    expect(runtime.mode).toBe("T");
    // E exit retokenizes with tail protection: all four single-character
    // tokens are protected, and Delete removes only the next character 丙.
    expect(
      runtime.containers.map((entry) =>
        entry.elements.map((element) => ({ ...element })),
      ),
    ).toEqual([
      [{ kind: "token", start: 0, end: 1, forcedByProtection: true }],
      [{ kind: "token", start: 1, end: 2, forcedByProtection: true }],
      [{ kind: "token", start: 2, end: 3, forcedByProtection: true }],
    ]);
    expect(runtime.cursor).toBe(2);
  });
});

describe("StateRuntime selection movement and deletion", () => {
  it("extends T selection by one token per Shift+Arrow", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
    });

    const right = runtime.dispatch({
      kind: "key-press",
      key: "ArrowRight",
      extend: true,
    });

    expect(right.handledBy).toBe("state.t-default");
    expect(runtime.getSelectionRange()).toEqual([0, 2]);
    expect(runtime.selectionAnchor).toBe(0);
    expect(runtime.cursor).toBe(2);

    const rightAgain = runtime.dispatch({
      kind: "key-press",
      key: "ArrowRight",
      extend: true,
    });
    expect(rightAgain.handledBy).toBe("state.t-default");
    expect(runtime.getSelectionRange()).toEqual([0, 4]);

    const left = runtime.dispatch({
      kind: "key-press",
      key: "ArrowLeft",
      extend: true,
    });
    expect(left.handledBy).toBe("state.t-default");
    expect(runtime.getSelectionRange()).toEqual([0, 2]);
  });

  it("extends E selection by characters inside the focus", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({
      kind: "key-press",
      key: "ArrowRight",
      extend: true,
    });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.getSelectionRange()).toEqual([0, 1]);
    expect(runtime.cursor).toBe(1);
    expect(runtime.selectionAnchor).toBe(0);
  });

  it("exits E at the focus boundary and continues Shift selection in T", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
    });
    runtime.enterE(first, 0);

    // Extend character-by-character inside the four-char protected block,
    // then leave to T when the block's right edge is crossed.
    const firstExtend = runtime.dispatch({
      kind: "key-press",
      key: "ArrowRight",
      extend: true,
    });
    expect(firstExtend.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.getSelectionRange()).toEqual([2, 3]);

    const secondExtend = runtime.dispatch({
      kind: "key-press",
      key: "ArrowRight",
      extend: true,
    });
    expect(secondExtend.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.getSelectionRange()).toEqual([2, 4]);

    const report = runtime.dispatch({
      kind: "key-press",
      key: "ArrowRight",
      extend: true,
    });
    // At the end there is no next token: E still exits to T, but T cannot
    // extend the selection further, so the final report is unhandled.
    expect(report.handledBy).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(4);
    expect(runtime.getSelectionRange()).toEqual([2, 4]);
  });

  it("deletes the T selection before applying Backspace", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const third = container("token", [token(4, 6)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁戊己",
      containers: [first, second, third],
      cursor: 0,
    });
    runtime.setSelection(2, 4);

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲乙戊己");
    expect(runtime.cursor).toBe(2);
    expect(runtime.selectionAnchor).toBeNull();
    expect(runtime.containers).toEqual([first, third]);
    expect(third.elements[0]).toEqual({ kind: "token", start: 2, end: 4 });
  });

  it("deletes the E selection inside the focus", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 2 });
    runtime.setSelection(0, 2);
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("");
    expect(runtime.cursor).toBe(0);
    expect(runtime.selectionAnchor).toBeNull();
    expect(runtime.mode).toBe("E");
  });

  it("collapses a T selection on an unshifted arrow", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
    });
    runtime.setSelection(0, 4);

    const report = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.getSelectionRange()).toEqual([0, 0]);
    expect(runtime.cursor).toBe(0);
  });
});

describe("StateRuntime compatibility retokenize", () => {
  it("rebuilds token and gap containers from plain text", () => {
    const runtime = new StateRuntime({
      text: "abc，def",
      cursor: 0,
      settings: { protectCount: 0 },
    });

    expect(runtime.retokenize()).toBe(true);
    expect(runtime.containers.map((entry) => entry.kind)).toEqual([
      "token",
      "gap",
      "token",
    ]);
    expect(runtime.containers.map((entry) => entry.elements[0]?.kind)).toEqual([
      "token",
      "gap",
      "token",
    ]);
    expect(runtime.containers[0]?.elements[0]).toMatchObject({
      start: 0,
      end: 3,
    });
    expect(runtime.containers[1]?.elements[0]).toMatchObject({
      start: 3,
      end: 4,
    });
    expect(runtime.containers[2]?.elements[0]).toMatchObject({
      start: 4,
      end: 7,
    });
    expect(runtime.mode).toBe("T");
  });

  it("maps protection single-character tokens into forcedByProtection elements", () => {
    const runtime = new StateRuntime({
      text: "张三很饿",
      cursor: 4,
      settings: { protectCount: 4 },
    });

    runtime.retokenize();

    const protectedTexts = runtime.containers
      .flatMap((entry) => entry.elements)
      .filter((element) => element.forcedByProtection)
      .map((element) => runtime.text.slice(element.start, element.end));
    expect(protectedTexts).toEqual(["张", "三", "很", "饿"]);
  });

  it("preserves the tail sentinel while retokenizing high-miss text", () => {
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "abc",
      containers: [sentinel],
      cursor: 3,
    });

    expect(runtime.retokenize()).toBe(true);
    expect(runtime.tailSentinel).toBe(sentinel);
    expect(runtime.containers.map((entry) => entry.kind)).toEqual([
      "token",
      "sentinel",
    ]);
    expect(runtime.containers[0]?.elements[0]?.forcedByProtection).toBe(false);
  });

  it("retokenizes ordinary containers when leaving E", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 4,
    });
    runtime.enterE(second, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(4);
    expect(runtime.containers).not.toContain(first);
    expect(runtime.containers).not.toContain(second);
    expect(runtime.containers).toHaveLength(4);
    expect(
      runtime.containers.every(
        (entry) => entry.elements[0]?.forcedByProtection === true,
      ),
    ).toBe(true);
  });

  it("can disable retokenization on E exit for legacy callers", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
      settings: { retokenizeOnExit: false },
    });
    runtime.enterE(first, 0);

    runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(runtime.mode).toBe("T");
    expect(runtime.containers).toEqual([first]);
  });

  it("refuses to retokenize while a fence or window is active", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 0,
    });

    expect(runtime.retokenize()).toBe(false);
    expect(runtime.containers).toEqual([fence, sentinel]);
  });
});

describe("StateRuntime mode and frame controls", () => {
  it("entering high mode adds a sentinel and routes frame-end commit through it", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });
    expect(runtime.settings.errorMode).toBe("normal");
    expect(runtime.tailSentinel).toBeNull();

    runtime.setErrorMode("high");

    expect(runtime.settings.errorMode).toBe("high");
    expect(runtime.tailSentinel).not.toBeNull();
    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(report.handledBy).toBe("state.tail-sentinel");
    expect(runtime.commitPending).toBe(true);
  });

  it("exits E and rebuilds protection-free containers when switching normal to high", () => {
    const first = container("token", [token(0, 4)]);
    const runtime = new StateRuntime({
      text: "张三很饿",
      containers: [first],
      cursor: 4,
    });
    runtime.enterE(first, 0);
    expect(runtime.mode).toBe("E");

    runtime.setErrorMode("high");

    expect(runtime.settings.errorMode).toBe("high");
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(runtime.focus).toBeNull();
    expect(runtime.tailSentinel).not.toBeNull();
    expect(runtime.containers).not.toContain(first);
    expect(
      runtime.containers.every((entry) =>
        entry.elements.every((element) => element.forcedByProtection !== true),
      ),
    ).toBe(true);

    // One input after the switch auto-opens a fence; no extra E exit required.
    const result = runtime.adoptTextFromUI("张三很饿X", 5, 5);
    expect(result).toEqual({ adopted: true });
    expect(runtime.activeFence?.lifecycle).toBe("open");
    expect(runtime.mode).toBe("E");
    expect(runtime.text).toBe("张三很饿X");
  });

  it("exits E immediately and keeps the window group when switching high to normal", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", backspaceSuite: "range-overwrite" },
    });
    runtime.adoptTextFromUI("甲乙", 2, 2);
    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.mode).toBe("E");
    expect(runtime.activeFence?.lifecycle).toBe("window");

    runtime.setErrorMode("normal");

    expect(runtime.settings.errorMode).toBe("normal");
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(runtime.focus).toBeNull();
    expect(runtime.activeFence).toBeNull();
    expect(runtime.tailSentinel).toBeNull();
    expect(runtime.containers[0]?.kind).toBe("window-group");
  });

  it("leaving high mode finalizes an active window and removes sentinels", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });
    expect(runtime.settings.errorMode).toBe("high");

    runtime.setErrorMode("normal");

    expect(runtime.settings.errorMode).toBe("normal");
    expect(runtime.activeFence).toBeNull();
    expect(fence.kind).toBe("window-group");
    expect(runtime.containers.some((entry) => entry.kind === "sentinel")).toBe(false);
    expect(runtime.tailSentinel).toBeNull();
    expect(runtime.mode).toBe("T");
  });

  it("clearFrame clears text, containers and history", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });
    runtime.dispatch({ kind: "text-input", text: "丙" });
    expect(runtime.canUndo).toBe(true);

    expect(runtime.clearFrame()).toBe(true);

    expect(runtime.text).toBe("");
    expect(runtime.containers).toEqual([]);
    expect(runtime.cursor).toBe(0);
    expect(runtime.mode).toBe("T");
    expect(runtime.canUndo).toBe(false);
    expect(runtime.canRedo).toBe(false);
  });

  it("refuses clearFrame while a commit is pending", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    expect(runtime.beginCommit()).not.toBeNull();

    expect(runtime.clearFrame()).toBe(false);
    expect(runtime.text).toBe("甲乙");
    expect(runtime.cancelCommit()).toBe(true);
  });

  it("toggles trailing newline in later commit results", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });

    runtime.setAppendTrailingNewline(false);
    expect(runtime.beginCommit()).toMatchObject({ withNewline: false, insertedText: "甲乙" });
    expect(runtime.cancelCommit()).toBe(true);

    runtime.setAppendTrailingNewline(true);
    expect(runtime.beginCommit()).toMatchObject({ withNewline: true, insertedText: "甲乙\n" });
  });
});

describe("StateRuntime gap shortcut ops and leave-fence", () => {
  it("routes gap-shortcut Backspace through the gap container delete_unit ops", () => {
    const calls: string[] = [];
    const first = container("token", [token(0, 2)]);
    const gapContainer = container("gap", [gap(2, 3)], {
      delete_unit(runtime, targetContainer, element, direction) {
        calls.push(`${targetContainer.kind}:${direction}`);
        return runtime.deleteCodePointInElement(targetContainer, element, direction);
      },
    });
    const second = container("token", [token(3, 5)]);
    const runtime = new StateRuntime({
      text: "甲乙，丙丁",
      containers: [first, gapContainer, second],
      cursor: 3,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(calls).toEqual(["gap:-1"]);
    expect(runtime.text).toBe("甲乙丙丁");
    expect(runtime.cursor).toBe(2);
    expect(runtime.containers).toEqual([first, second]);
    expect(second.elements[0]).toEqual({ kind: "token", start: 2, end: 4 });
  });

  it("cancels an open fence into an ordinary group and keeps the sentinel", () => {
    const fence = container("fence", [token(0, 2)], undefined, "open");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });

    expect(runtime.leaveFence()).toBe(true);

    expect(fence.kind).toBe("group");
    expect(fence.lifecycle).toBeUndefined();
    expect(runtime.activeFence).toBeNull();
    expect(runtime.tailSentinel).toBe(sentinel);
    expect(runtime.text).toBe("甲乙");
  });

  it("does not cancel a formed window", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });

    expect(runtime.leaveFence()).toBe(false);
    expect(fence.kind).toBe("fence");
    expect(fence.lifecycle).toBe("window");
  });

  it("exits E before cancelling an open fence", () => {
    const exits: string[] = [];
    const fence = container(
      "fence",
      [token(0, 2)],
      {
        exit_T(_runtime, _container, cause) {
          exits.push(cause);
        },
      },
      "open",
    );
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });
    runtime.enterE(fence, 0);

    expect(runtime.leaveFence()).toBe(true);
    expect(exits).toEqual(["explicit"]);
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(fence.kind).toBe("group");
  });
});

describe("StateRuntime high-miss old draft and Y1", () => {
  it("marks, consumes and finalizes old draft in a range-overwrite window", () => {
    const runtime = highMissWindow("abcd");
    expect(runtime.getWindowInfo()).toEqual({
      overwriteStarted: false,
      oldDraftRanges: [],
      y1: { active: false, keptSide: null, boundary: null },
    });
    expect(runtime.activeFence?.fenceStart).toBe(0);

    const marked = runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(marked.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("abcd");
    expect(runtime.cursor).toBe(0);
    expect(runtime.mode).toBe("E");
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 4 }],
    });
    expect(runtime.canUndo).toBe(true);

    runtime.adoptTextFromUI("xabcd", 1, 1);
    expect(runtime.text).toBe("xbcd");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 1, end: 4 }]);

    runtime.adoptTextFromUI("xybcd", 2, 2);
    expect(runtime.text).toBe("xycd");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 2, end: 4 }]);

    runtime.adoptTextFromUI("xyecd", 3, 3);
    expect(runtime.text).toBe("xyed");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 3, end: 4 }]);

    runtime.adoptTextFromUI("xyefd", 4, 4);
    expect(runtime.text).toBe("xyef");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([]);

    runtime.adoptTextFromUI("xyefg", 5, 5);
    runtime.adoptTextFromUI("xyefgh", 6, 6);
    expect(runtime.text).toBe("xyefgh");
    expect(runtime.getWindowInfo()?.overwriteStarted).toBe(true);

    const finalized = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(finalized.handledBy).toBe("state.window-fence-control");
    expect(runtime.text).toBe("xyefgh");
    expect(runtime.getWindowInfo()).toBeNull();
    expect(runtime.activeFence).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(6);
    expect(runtime.lastCommit).toBeNull();
  });

  it("splits a finalized window into token/gap elements and preserves the group on retokenize", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", protectCount: 0 },
    });
    let current = "";
    for (const character of "甲乙，丙丁") {
      current += character;
      runtime.adoptTextFromUI(current, current.length, current.length);
    }
    runtime.dispatch({ kind: "key-press", key: "Space" });
    const fence = runtime.activeFence;
    expect(fence?.lifecycle).toBe("window");

    runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(fence?.kind).toBe("window-group");
    expect(runtime.activeFence).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(5);
    expect(
      fence?.elements
        .filter((element) => element.kind === "token")
        .map((element) => runtime.text.slice(element.start, element.end)),
    ).toEqual(["甲乙", "丙丁"]);
    expect(
      fence?.elements
        .filter((element) => element.kind === "gap")
        .map((element) => runtime.text.slice(element.start, element.end)),
    ).toEqual(["，"]);

    // Explicit retokenize and E-exit retokenize must not flatten this group.
    runtime.retokenize();
    expect(runtime.containers[0]).toBe(fence);
    expect(fence?.kind).toBe("window-group");
    expect(
      fence?.elements.filter((element) => element.kind === "token").length,
    ).toBe(2);

    // T Backspace deletes the last token (丙丁), then the trailing gap (，),
    // then the remaining token.
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("甲乙，");
    expect(runtime.cursor).toBe(3);
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("甲乙");
    expect(runtime.cursor).toBe(2);
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("");
    expect(runtime.cursor).toBe(0);
  });

  it("drops unconsumed old draft on finalize and restores it with undo", () => {
    const runtime = highMissWindow("wxyz");
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    runtime.adoptTextFromUI("Qwxyz", 1, 1);
    expect(runtime.text).toBe("Qxyz");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 1, end: 4 }]);

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.text).toBe("Q");
    expect(runtime.getWindowInfo()).toBeNull();
    expect(runtime.mode).toBe("T");

    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("Qxyz");
    expect(runtime.mode).toBe("E");
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 1, end: 4 }],
    });

    expect(runtime.redo()).toBe(true);
    expect(runtime.text).toBe("Q");
    expect(runtime.activeFence).toBeNull();
  });

  it("finalizes the window on Space and keeps the mapped cursor", () => {
    const runtime = highMissWindow("abcd");
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    runtime.adoptTextFromUI("Qabcd", 1, 1);
    expect(runtime.text).toBe("Qbcd");

    const report = runtime.dispatch({ kind: "key-press", key: "Space" });

    expect(report.handledBy).toBe("state.window-fence-control");
    expect(runtime.text).toBe("Q");
    expect(runtime.cursor).toBe(1);
    expect(runtime.mode).toBe("T");
    expect(runtime.activeFence).toBeNull();
  });

  it("handles Y1 left boundary, exits on the second left, and undo restores Y1", () => {
    const runtime = highMissWindow("abcd");

    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(runtime.cursor).toBe(0);
    expect(runtime.getWindowInfo()?.y1).toEqual({
      active: true,
      keptSide: "left",
      boundary: 0,
    });

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 4 }],
    });
    expect(runtime.getWindowInfo()?.y1).toEqual({
      active: false,
      keptSide: null,
      boundary: null,
    });

    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("abcd");
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: false,
      oldDraftRanges: [],
      y1: { active: true, keptSide: "left", boundary: 0 },
    });
    expect(runtime.activeFence?.lifecycle).toBe("window");

    const left = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(left.handledBy).toBe("state.active-container");
    expect(runtime.activeFence).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.text).toBe("abcd");
    expect(runtime.cursor).toBe(0);
  });

  it("replaces a candidate inside a window and transforms the old draft", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        backspaceSuite: "range-overwrite",
        protectCount: 0,
      },
      config: { ta: { kind: "alias", targets: ["他", "她", "它"] } },
    });
    runtime.adoptTextFromUI("他", 1, 1);
    runtime.dispatch({ kind: "key-press", key: "Space" });
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 1 }],
    });
    expect(runtime.selectNextCandidate()).toBe(true);

    expect(runtime.confirmReplacement()).toBe(true);

    expect(runtime.text).toBe("她");
    expect(runtime.mode).toBe("E");
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.activeFence?.elements[0]).toEqual({
      kind: "token",
      start: 0,
      end: 1,
    });
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [],
    });
    expect(runtime.matches).toEqual([]);
    expect(runtime.cursor).toBe(0);
  });

  it("consumes and finalizes old draft in character mode inside a window", () => {
    const runtime = highMissWindow("abcd");
    runtime.setEditMode("character");
    expect(runtime.mode).toBe("T");
    expect(runtime.activeFence?.lifecycle).toBe("window");

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 4 }],
    });
    expect(runtime.cursor).toBe(0);

    runtime.adoptTextFromUI("xabcd", 1, 1);
    expect(runtime.text).toBe("xbcd");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 1, end: 4 }]);
    expect(runtime.cursor).toBe(1);
    expect(runtime.mode).toBe("T");
    // Frozen tokenization must still cover the inserted replacement text.
    expect(
      runtime.activeFence?.elements.map((element) =>
        runtime.text.slice(element.start, element.end),
      ),
    ).toEqual(["xbcd"]);

    runtime.adoptTextFromUI("xybcd", 2, 2);
    expect(runtime.text).toBe("xycd");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 2, end: 4 }]);
    expect(runtime.cursor).toBe(2);

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.text).toBe("xy");
    expect(runtime.activeFence).toBeNull();
    expect(runtime.mode).toBe("T");
  });

  it("supports Y1 navigation in character mode inside a window", () => {
    const runtime = highMissWindow("abcd");
    runtime.setEditMode("character");

    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(runtime.cursor).toBe(0);
    expect(runtime.getWindowInfo()?.y1).toEqual({
      active: true,
      keptSide: "left",
      boundary: 0,
    });

    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(runtime.activeFence).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.text).toBe("abcd");
    expect(runtime.cursor).toBe(0);
  });

  it("moves the Y1 boundary by one character after the initial edge jump", () => {
    const runtime = highMissWindow("abcd");

    runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(runtime.cursor).toBe(4);
    expect(runtime.getWindowInfo()?.y1).toEqual({
      active: true,
      keptSide: "right",
      boundary: 4,
    });

    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.cursor).toBe(3);
    expect(runtime.getWindowInfo()?.y1.boundary).toBe(3);

    runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.cursor).toBe(2);
    expect(runtime.getWindowInfo()?.y1.boundary).toBe(2);

    runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.cursor).toBe(3);
    expect(runtime.getWindowInfo()?.y1.boundary).toBe(3);
  });

  it("deletes tokenizer token units in high-miss E when suite is token-boundary", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", protectCount: 0 },
    });
    let current = "";
    for (const character of "甲乙，丙丁") {
      current += character;
      runtime.adoptTextFromUI(current, current.length, current.length);
    }
    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.mode).toBe("E");

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("甲乙，");
    expect(runtime.cursor).toBe(3);
    expect(runtime.mode).toBe("E");

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("甲乙");
    expect(runtime.cursor).toBe(2);
    expect(runtime.mode).toBe("E");

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("");
    expect(runtime.cursor).toBe(0);
    expect(runtime.mode).toBe("T");
    expect(runtime.activeFence?.lifecycle).toBe("window");
  });

  it("keeps the character suite as character deletion in high-miss E", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        backspaceSuite: "character",
        protectCount: 0,
      },
    });
    runtime.adoptTextFromUI("abcd", 4, 4);
    expect(runtime.activeFence?.lifecycle).toBe("open");
    expect(runtime.mode).toBe("E");

    runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(runtime.text).toBe("abc");
    expect(runtime.mode).toBe("E");
  });

  it("uses tokenizer units for token-boundary even in character edit mode", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        editMode: "character",
        protectCount: 0,
      },
    });
    runtime.adoptTextFromUI("abcd", 4, 4);
    expect(runtime.activeFence?.lifecycle).toBe("open");

    runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(runtime.text).toBe("");
    expect(runtime.mode).toBe("T");
    expect(runtime.activeFence?.lifecycle).toBe("open");
  });

  it("keeps Y1 at the right edge and uses keptSide right for old draft", () => {
    const runtime = highMissWindow("abcd");

    runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(runtime.cursor).toBe(4);
    expect(runtime.getWindowInfo()?.y1).toEqual({
      active: true,
      keptSide: "right",
      boundary: 4,
    });

    runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.cursor).toBe(4);

    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 4 }],
      y1: { active: false, keptSide: null, boundary: null },
    });
    expect(runtime.cursor).toBe(0);
  });
});

describe("StateRuntime character edit mode", () => {
  it("inserts text directly, retokenizes and never enters E", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
      settings: { editMode: "character", protectCount: 0 },
    });

    const report = runtime.dispatch({ kind: "text-input", text: "丙" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("甲乙丙");
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.cursor).toBe(3);
    expect(runtime.containers.length).toBeGreaterThan(0);
  });

  it("deletes one character at a token boundary instead of a token", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
      settings: { editMode: "character", protectCount: 0 },
    });

    runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(runtime.text).toBe("甲丙丁");
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(1);
  });

  it("moves and selects by characters", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
      settings: { editMode: "character" },
    });

    runtime.dispatch({ kind: "key-press", key: "ArrowRight", extend: true });

    expect(runtime.getSelectionRange()).toEqual([0, 1]);
    expect(runtime.cursor).toBe(1);
    expect(runtime.selectionAnchor).toBe(0);
    expect(runtime.mode).toBe("T");
  });

  it("moves the cursor on mouse press without entering E", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
      settings: { editMode: "character" },
    });

    runtime.dispatch({ kind: "mouse-press", position: 2 });

    expect(runtime.cursor).toBe(2);
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
  });

  it("adopts native text directly in character mode as one undo step", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
      settings: { editMode: "character", protectCount: 0 },
    });

    const result = runtime.adoptTextFromUI("甲X乙", 2, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲X乙");
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.cursor).toBe(2);
    expect(runtime.canUndo).toBe(true);
    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("甲乙");
    expect(runtime.canUndo).toBe(false);
  });

  it("opens a high-miss fence from character-mode native tail input", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        editMode: "character",
        protectCount: 0,
      },
    });

    const result = runtime.adoptTextFromUI("甲", 1, 1);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲");
    expect(runtime.mode).toBe("T");
    expect(runtime.activeFence?.lifecycle).toBe("open");
    expect(runtime.activeFence?.fenceStart).toBe(0);
    expect(runtime.activeFence?.elements[0]).toEqual({
      kind: "token",
      start: 0,
      end: 1,
    });
    expect(runtime.containers.map((entry) => entry.kind)).toEqual([
      "fence",
      "sentinel",
    ]);

    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.activeFence).toBeNull();
    expect(runtime.text).toBe("甲");
    expect(runtime.lastCommit).toBeNull();
    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit?.insertedText).toBe("甲\n");
  });

  it("opens a high-miss fence from a direct character-mode text event", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        editMode: "character",
        protectCount: 0,
      },
    });

    const report = runtime.dispatch({ kind: "text-input", text: "甲" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("甲");
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.activeFence?.lifecycle).toBe("open");
    expect(runtime.containers.map((entry) => entry.kind)).toEqual([
      "fence",
      "sentinel",
    ]);
  });

  it("runs character-mode auto-fence window overwrite end to end", () => {
    const runtime = new StateRuntime({
      settings: {
        errorMode: "high",
        editMode: "character",
        backspaceSuite: "range-overwrite",
        protectCount: 0,
      },
    });
    runtime.adoptTextFromUI("a", 1, 1);
    runtime.adoptTextFromUI("ab", 2, 2);
    expect(runtime.activeFence?.lifecycle).toBe("open");
    expect(runtime.text).toBe("ab");

    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.getWindowInfo()).toMatchObject({
      overwriteStarted: true,
      oldDraftRanges: [{ start: 0, end: 2 }],
    });
    expect(runtime.cursor).toBe(0);

    runtime.adoptTextFromUI("xab", 1, 1);
    expect(runtime.text).toBe("xb");
    expect(runtime.getWindowInfo()?.oldDraftRanges).toEqual([{ start: 1, end: 2 }]);
    expect(runtime.cursor).toBe(1);
    expect(runtime.mode).toBe("T");

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.text).toBe("x");
    expect(runtime.activeFence).toBeNull();
    expect(runtime.lastCommit).toBeNull();
  });

  it("exits E through exit_T before switching to character mode", () => {
    const exits: string[] = [];
    const first = container("token", [token(0, 2)], {
      exit_T(_runtime, _container, cause) {
        exits.push(cause);
      },
    });
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
    });
    runtime.enterE(first, 0);

    runtime.setEditMode("character");

    expect(exits).toEqual(["mode-change"]);
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(runtime.settings.editMode).toBe("character");
  });
});

describe("StateRuntime backspace suite", () => {
  it("deletes one character backward in character suite", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
      settings: { backspaceSuite: "character" },
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲丙丁");
    expect(runtime.cursor).toBe(1);
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 1, end: 3 });
    expect(runtime.containers).toHaveLength(2);
  });

  it("deletes one character forward in character suite", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
      settings: { backspaceSuite: "character" },
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Delete" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("乙丙丁");
    expect(runtime.cursor).toBe(0);
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 1, end: 3 });
  });

  it("keeps token-boundary behavior when the suite is not character", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
      settings: { backspaceSuite: "range-overwrite" },
    });

    runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(runtime.text).toBe("丙丁");
    expect(runtime.containers).toEqual([second]);
  });
});

describe("StateRuntime undo and redo", () => {
  it("undoes and redoes a dispatched text edit, including containers and mode", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });

    runtime.dispatch({ kind: "text-input", text: "丙" });
    expect(runtime.text).toBe("甲乙丙");
    expect(runtime.containers).toHaveLength(2);
    expect(runtime.mode).toBe("E");
    expect(runtime.canUndo).toBe(true);

    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("甲乙");
    expect(runtime.containers).toEqual([first]);
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(2);
    expect(runtime.canUndo).toBe(false);
    expect(runtime.canRedo).toBe(true);

    expect(runtime.redo()).toBe(true);
    expect(runtime.text).toBe("甲乙丙");
    expect(runtime.containers).toHaveLength(2);
    expect(runtime.mode).toBe("E");
    expect(runtime.canUndo).toBe(true);
    expect(runtime.canRedo).toBe(false);
  });

  it("does not record pure selection or navigation events", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
    });

    runtime.setSelection(0, 2);
    runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    runtime.dispatch({ kind: "mouse-press", position: 1 });

    expect(runtime.canUndo).toBe(false);
    expect(runtime.undo()).toBe(false);
  });

  it("records adopt-text as one undo step and restores the pre-adopt state", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "张三很饿",
      containers: [first, second],
      cursor: 0,
    });

    runtime.adoptTextFromUI("李张三很饿", 1, 1);
    expect(runtime.text).toBe("李很饿");
    expect(runtime.canUndo).toBe(true);

    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("张三很饿");
    expect(
      runtime.containers.map((entry) =>
        entry.elements.map((element) => ({ ...element })),
      ),
    ).toEqual([
      [{ kind: "token", start: 0, end: 2 }],
      [{ kind: "token", start: 2, end: 4 }],
    ]);
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(0);
    expect(runtime.focus).toBeNull();
    expect(runtime.canUndo).toBe(false);
  });

  it("clears redo after a new edit and clears history on finishCommit", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });

    runtime.dispatch({ kind: "text-input", text: "丙" });
    runtime.undo();
    expect(runtime.canRedo).toBe(true);

    runtime.dispatch({ kind: "text-input", text: "丁" });
    expect(runtime.canRedo).toBe(false);
    expect(runtime.canUndo).toBe(true);

    expect(runtime.beginCommit()).not.toBeNull();
    expect(runtime.finishCommit()).toBe(true);
    expect(runtime.canUndo).toBe(false);
    expect(runtime.canRedo).toBe(false);
  });
});

describe("StateRuntime adopt-text compatibility", () => {
  it("adopts same-text native selection changes", () => {
    const runtime = new StateRuntime({ text: "甲乙" });

    const result = runtime.adoptTextFromUI("甲乙", 0, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.getSelectionRange()).toEqual([0, 2]);
  });

  it("adopts a native insertion inside the focused token", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 1 });
    runtime.enterE(first, 0);

    const result = runtime.adoptTextFromUI("甲X乙", 2, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲X乙");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(runtime.cursor).toBe(2);
    expect(runtime.selectionAnchor).toBeNull();
    expect(runtime.mode).toBe("E");
  });

  it("adopts a native deletion inside the focused token", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 2 });
    runtime.enterE(first, 0);

    const result = runtime.adoptTextFromUI("甲", 1, 1);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(runtime.cursor).toBe(1);
  });

  it("adopts a native replacement of the whole focused token", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 1 });
    runtime.enterE(first, 0);

    const result = runtime.adoptTextFromUI("丙", 1, 1);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("丙");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(runtime.cursor).toBe(1);
  });

  it("rejects T-mode edits that are not a pure insertion at the current cursor", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });

    const result = runtime.adoptTextFromUI("甲X乙", 2, 2);

    expect(result).toEqual({ adopted: false, reason: "t-mode-unsupported" });
    expect(runtime.text).toBe("甲乙");
    expect(runtime.mode).toBe("T");
  });

  it("adopts T-mode insertion at token start through fall_E replacement", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "张三很饿",
      containers: [first, second],
      cursor: 0,
    });

    const result = runtime.adoptTextFromUI("李张三很饿", 1, 1);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("李很饿");
    expect(runtime.mode).toBe("E");
    expect(runtime.focus).toEqual({ container: first, elementIndex: 0 });
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 1, end: 3 });
    expect(runtime.getSelectionRange()).toEqual([1, 1]);
  });

  it("adopts T-mode insertion at the frame tail and enters E", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });

    const result = runtime.adoptTextFromUI("甲乙丙", 3, 3);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲乙丙");
    expect(runtime.mode).toBe("E");
    expect(runtime.containers).toHaveLength(2);
    expect(runtime.containers[1]).toMatchObject({
      kind: "token",
      elements: [{ kind: "token", start: 2, end: 3 }],
    });
    expect(runtime.getSelectionRange()).toEqual([3, 3]);
  });

  it("adopts T-mode insertion inside a token without replacing it", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 1,
    });

    const result = runtime.adoptTextFromUI("甲X乙", 2, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲X乙");
    expect(runtime.mode).toBe("E");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(runtime.getSelectionRange()).toEqual([2, 2]);
  });

  it("adopts T-mode selection replacement as one undo step", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    runtime.setSelection(0, 2);

    const result = runtime.adoptTextFromUI("丙", 1, 1);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("丙");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(1);
    expect(runtime.getSelectionRange()).toEqual([1, 1]);
    expect(runtime.canUndo).toBe(true);

    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("甲乙");
    expect(runtime.mode).toBe("T");
    expect(runtime.canUndo).toBe(false);
  });

  it("does not apply fall_E again after T-mode selection replacement", () => {
    const containers = [
      container("token", [token(0, 1)]),
      container("token", [token(1, 2)]),
      container("token", [token(2, 3)]),
      container("token", [token(3, 4)]),
    ];
    const runtime = new StateRuntime({
      text: "你好世界",
      containers,
      cursor: 0,
    });
    runtime.setSelection(1, 3);

    const result = runtime.adoptTextFromUI("你X界", 2, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("你X界");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(2);
    expect(runtime.getSelectionRange()).toEqual([2, 2]);
  });

  it("adopts T-mode selection deletion", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    runtime.setSelection(0, 2);

    const result = runtime.adoptTextFromUI("", 0, 0);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("");
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(0);
    expect(runtime.containers).toEqual([]);
  });

  it("disambiguates repeated-character insertion using the known cursor", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "aa",
      containers: [first],
      cursor: 1,
    });

    const result = runtime.adoptTextFromUI("aaa", 2, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("aaa");
    expect(runtime.mode).toBe("E");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(runtime.getSelectionRange()).toEqual([2, 2]);
  });

  it("rejects edits outside the focused element without mutating state", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
    });
    runtime.enterE(first, 0);

    const result = runtime.adoptTextFromUI("甲乙丙X丁", 4, 4);

    expect(result).toEqual({ adopted: false, reason: "not-in-focus" });
    expect(runtime.text).toBe("甲乙丙丁");
    expect(runtime.mode).toBe("E");
    expect(runtime.focus).toEqual({ container: first, elementIndex: 0 });
  });

  it("adopts a high-miss window E edit without old-draft semantics", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 0,
    });
    runtime.enterE(fence, 0);

    const result = runtime.adoptTextFromUI("甲X乙", 2, 2);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("甲X乙");
    expect(runtime.mode).toBe("E");
    expect(fence.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
  });

  it("rejects high-miss T selection replacement while a window is active", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });
    runtime.setSelection(0, 2);

    const result = runtime.adoptTextFromUI("丙", 1, 1);

    expect(result).toEqual({ adopted: false, reason: "high-miss-unsupported" });
    expect(runtime.text).toBe("甲乙");
    expect(runtime.mode).toBe("T");
  });

  it("starts a high-miss open fence from a native tail insertion", () => {
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({ text: "", containers: [sentinel], cursor: 0 });

    const result = runtime.adoptTextFromUI("你", 1, 1);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("你");
    expect(runtime.mode).toBe("E");
    expect(runtime.cap).toBe(1);
    expect(runtime.containers).toHaveLength(2);
    const fence = runtime.containers[0];
    expect(fence).toMatchObject({ kind: "fence", lifecycle: "open" });
    expect(fence?.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(runtime.active).toBe(fence);
    expect(runtime.focus).toEqual({ container: fence, elementIndex: 0 });
    expect(runtime.tailSentinel).toBe(runtime.containers[1]);
    expect(runtime.getSelectionRange()).toEqual([1, 1]);
  });
});

describe("StateRuntime event dispatch", () => {
  it("routes a T mouse click inside a token to the T default handler and enters E", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer] });

    const report = runtime.dispatch({ kind: "mouse-press", position: 1 });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(tokenContainer);
    expect(runtime.focus).toEqual({ container: tokenContainer, elementIndex: 0 });
  });

  it("exits E when a UI selection update leaves the focused element", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 1,
      settings: { protectCount: 0 },
    });
    runtime.enterE(first, 0);

    runtime.setSelectionFromUI(3, 3);

    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.active).toBeNull();
    expect(runtime.cursor).toBe(3);
    expect(runtime.selectionAnchor).toBeNull();
  });

  it("stays in E when a UI selection update stays inside the focused element", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 1,
      settings: { protectCount: 0 },
    });
    runtime.enterE(first, 0);

    runtime.setSelectionFromUI(0, 2);

    expect(runtime.mode).toBe("E");
    expect(runtime.focus?.container).toBe(first);
    expect(runtime.getSelectionRange()).toEqual([0, 2]);
  });

  it("exits E and re-enters E on the clicked token with the same mouse event", () => {
    const exits: string[] = [];
    const first = container("token", [token(0, 2)], {
      exit_T(_runtime, _container, cause) {
        exits.push(cause);
      },
    });
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      settings: { protectCount: 0 },
    });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "mouse-press", position: 3 });

    expect(exits).toEqual(["mouse"]);
    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("E");
    // E exit retokenizes; the same mouse event then re-enters E on the token
    // from the refreshed container set (not the original second container).
    expect(runtime.active).not.toBe(second);
    expect(runtime.focus?.container).toBe(runtime.active);
    const activeElement = runtime.active?.elements[0];
    expect(activeElement?.start).toBeLessThanOrEqual(3);
    expect(activeElement?.end).toBeGreaterThan(3);
  });

  it("lets the active container handler own a mouse click inside its focus", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      settings: { protectCount: 0 },
    });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "mouse-press", position: 1 });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(first);
  });

  it("exits E to T when the same mouse click does not hit another token", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first] });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "mouse-press", position: 99 });

    expect(runtime.mode).toBe("T");
    expect(report.handledBy).toBeNull();
    expect(report.trace.some((entry) => entry.handlerId === "state.t-default")).toBe(
      true,
    );
  });

  it("does not enter E from a T mouse click on a gap", () => {
    const gapContainer = container("gap", [gap(0, 1)]);
    const runtime = new StateRuntime({ text: "，", containers: [gapContainer] });

    const report = runtime.dispatch({ kind: "mouse-press", position: 0 });

    expect(report.handledBy).toBeNull();
    expect(runtime.mode).toBe("T");
  });

  it("enters E on a token element inside a multi-element group", () => {
    const group = container("group", [token(0, 2), token(2, 4)]);
    const runtime = new StateRuntime({ text: "甲乙丙丁", containers: [group] });

    const report = runtime.dispatch({ kind: "mouse-press", position: 3 });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(group);
    expect(runtime.focus).toEqual({ container: group, elementIndex: 1 });
  });

  it("leaves no-op T keys unhandled for now", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [tokenContainer] });

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBeNull();
    expect(report.trace).toEqual([
      expect.objectContaining({ handlerId: "state.t-default", status: "unhandled" }),
    ]);
  });
});

describe("StateRuntime high-miss sentinel and window skeleton", () => {
  it("uses the tail sentinel to create a fence and a fresh sentinel", () => {
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({ text: "", containers: [sentinel], cursor: 0 });

    const report = runtime.dispatch({ kind: "text-input", text: "甲" });

    expect(report.handledBy).toBe("state.tail-sentinel");
    expect(runtime.cap).toBe(1);
    expect(runtime.containers).toHaveLength(2);
    expect(runtime.containers[0]).toMatchObject({
      kind: "fence",
      lifecycle: "open",
    });
    expect(runtime.containers[1]).toEqual({ kind: "sentinel", elements: [] });
    expect(runtime.tailSentinel).toBe(runtime.containers[1]);
    expect(runtime.activeFence).toBe(runtime.containers[0]);
    expect(runtime.mode).toBe("T");
  });

  it("refuses to use a second sentinel while a fence is active", () => {
    const fence = container("fence", [], undefined, "open");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "",
      containers: [fence, sentinel],
      cursor: 0,
    });

    expect(runtime.useTailSentinel()).toBeNull();
    expect(runtime.containers).toEqual([fence, sentinel]);
  });

  it("hands a tail Space event from sentinel to open fence and opens the window", () => {
    const fence = container("fence", [], undefined, "open");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "",
      containers: [fence, sentinel],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Space" });

    expect(report.handledBy).toBe("state.window-fence-control");
    expect(fence.lifecycle).toBe("window");
    expect(report.trace.map((entry) => entry.status)).toEqual(["handoff", "handled"]);
  });

  it("lets the window handler handle a non-tail Space after sentinel declines", () => {
    const fence = container("fence", [], undefined, "open");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Space" });

    expect(report.handledBy).toBe("state.window-fence-control");
    expect(fence.lifecycle).toBe("window");
    expect(report.trace.some((entry) => entry.handlerId === "state.tail-sentinel")).toBe(
      true,
    );
  });

  it("routes normal-mode Space to T text input without a tail sentinel", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Space" });

    expect(report.handledBy).toBe("state.t-default");
    expect(report.trace.some((entry) => entry.handlerId === "state.tail-sentinel")).toBe(
      false,
    );
    expect(runtime.text).toBe("甲乙 ");
    expect(runtime.mode).toBe("E");
  });

  it("finalizes an open fence on Enter and converts it to a window-group", () => {
    const fence = container("fence", [token(0, 2)], undefined, "open");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.window-fence-control");
    expect(fence.kind).toBe("window-group");
    expect(fence.lifecycle).toBeUndefined();
    expect(runtime.activeFence).toBeNull();
    expect(runtime.cursor).toBe(2);
    expect(runtime.tailSentinel).toBe(sentinel);
  });

  it("finalizes an active window from E after calling exit_T", () => {
    const exitCauses: string[] = [];
    const fence = container(
      "fence",
      [token(0, 2)],
      {
        exit_T(_runtime, _container, cause) {
          exitCauses.push(cause);
        },
      },
      "window",
    );
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 0,
    });
    runtime.enterE(fence, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(exitCauses).toEqual(["explicit"]);
    expect(report.handledBy).toBe("state.window-fence-control");
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(fence.kind).toBe("window-group");
    expect(fence.lifecycle).toBeUndefined();
    expect(runtime.cursor).toBe(2);
  });

  it("lets tail sentinel hand a frame-end window Enter to the window handler", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.window-fence-control");
    expect(fence.kind).toBe("window-group");
    expect(report.trace.map((entry) => entry.status)).toEqual(["handoff", "handled"]);
  });

  it("re-enters E from T by clicking a token after window finalization", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });
    runtime.finalizeFence();
    expect(fence.kind).toBe("window-group");

    const report = runtime.dispatch({ kind: "mouse-press", position: 1 });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(fence);
    expect(runtime.focus).toEqual({ container: fence, elementIndex: 0 });
  });

  it("re-enters E by clicking a token while the window is still active and in T", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "mouse-press", position: 1 });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(fence);
    expect(runtime.focus).toEqual({ container: fence, elementIndex: 0 });
    expect(runtime.activeFence).toBe(fence);
  });
});

describe("StateRuntime text editing skeleton", () => {
  it("inserts text in E at the cursor and shifts later element ranges", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 1,
    });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "text-input", text: "X" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("甲X乙丙丁");
    expect(runtime.cursor).toBe(2);
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 3, end: 5 });
    expect(runtime.mode).toBe("E");
  });

  it("replaces a token at T text entry when fall_E says replace", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "text-input", text: "李" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("李丙丁");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 1, end: 3 });
    expect(runtime.mode).toBe("E");
    expect(runtime.focus).toEqual({ container: first, elementIndex: 0 });
    expect(runtime.cursor).toBe(1);
  });

  it("edits the existing token start when the global fall_E switch is off", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
      settings: { entryReplaceEnabled: false },
    });

    const report = runtime.dispatch({ kind: "text-input", text: "X" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("X甲乙");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(runtime.mode).toBe("E");
  });

  it("does not replace when T text entry happens inside a token", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 1,
    });

    const report = runtime.dispatch({ kind: "text-input", text: "X" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲X乙");
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(runtime.mode).toBe("E");
  });

  it("creates a token container at the frame tail in normal mode", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "text-input", text: "丙" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲乙丙");
    expect(runtime.cap).toBe(2);
    expect(runtime.containers).toHaveLength(2);
    expect(runtime.containers[1]).toMatchObject({
      kind: "token",
      elements: [{ kind: "token", start: 2, end: 3 }],
    });
    expect(runtime.mode).toBe("E");
    expect(runtime.active).toBe(runtime.containers[1]);
    expect(runtime.cursor).toBe(3);
  });

  it("inserts T text input at an active window tail inside the fence", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "text-input", text: "丙" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲乙丙");
    expect(runtime.containers).toEqual([fence, sentinel]);
    expect(fence.lifecycle).toBe("window");
    expect(fence.elements[0]).toEqual({ kind: "token", start: 0, end: 3 });
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(3);
  });

  it("adopts native T input at a window tail by entering E inside the window", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", protectCount: 0 },
    });
    let current = "";
    for (const character of "abcd") {
      current += character;
      runtime.adoptTextFromUI(current, current.length, current.length);
    }
    runtime.dispatch({ kind: "key-press", key: "Space" });
    runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(runtime.mode).toBe("T");
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.cursor).toBe(4);

    const result = runtime.adoptTextFromUI("abcde", 5, 5);

    expect(result).toEqual({ adopted: true });
    expect(runtime.text).toBe("abcde");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(5);
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.containers.map((entry) => entry.kind)).toEqual([
      "fence",
      "sentinel",
    ]);
    expect(runtime.activeFence?.elements[0]).toEqual({
      kind: "token",
      start: 0,
      end: 5,
    });

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.text).toBe("abcde");
    expect(runtime.activeFence).toBeNull();
    expect(runtime.lastCommit).toBeNull();
  });

  it("inserts T text input into a gap container element", () => {
    const gapContainer = container("gap", [gap(0, 1)]);
    const runtime = new StateRuntime({
      text: "，",
      containers: [gapContainer],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "text-input", text: "甲" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲，");
    expect(gapContainer.elements[0]).toEqual({ kind: "gap", start: 0, end: 2 });
    expect(runtime.mode).toBe("E");
  });
});

describe("StateRuntime in-focus editing keys", () => {
  it("deletes one character backward inside the focused token", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
    });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("甲丙丁");
    expect(runtime.cursor).toBe(1);
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 1, end: 3 });
  });

  it("deletes one character forward inside the focused token", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 1,
    });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Delete" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("甲丙丁");
    expect(runtime.cursor).toBe(1);
    expect(first.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(second.elements[0]).toEqual({ kind: "token", start: 1, end: 3 });
  });

  it("exits E at the left boundary on Backspace and deletes the previous retokenized token in T", () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 2,
    });
    runtime.enterE(second, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("甲丙丁");
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    // E exit retokenizes with tail protection: all four characters are
    // protected single-character tokens, so T Backspace removes only "乙".
    expect(
      runtime.containers.map((entry) =>
        entry.elements.map((element) => ({ ...element })),
      ),
    ).toEqual([
      [{ kind: "token", start: 0, end: 1, forcedByProtection: true }],
      [{ kind: "token", start: 1, end: 2, forcedByProtection: true }],
      [{ kind: "token", start: 2, end: 3, forcedByProtection: true }],
    ]);
    expect(runtime.cursor).toBe(1);
  });

  it("moves inside the focus element and exits to T at its boundary", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    runtime.enterE(first, 0);

    const right = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(right.handledBy).toBe("state.active-container");
    expect(runtime.cursor).toBe(1);
    expect(runtime.mode).toBe("E");

    // Tail protection makes 甲 and 乙 one four-char protected editing block:
    // both right presses stay character-level in E; the third leaves T/block.
    const rightAtEnd = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(rightAtEnd.handledBy).toBe("state.active-container");
    expect(runtime.cursor).toBe(2);
    expect(runtime.mode).toBe("E");

    const pastEnd = runtime.dispatch({ kind: "key-press", key: "ArrowRight" });
    expect(pastEnd.handledBy).toBeNull();
    expect(runtime.cursor).toBe(2);
    expect(runtime.mode).toBe("T");

    const left = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(left.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(0);
  });

  it("inserts a normal-mode Space inside E and stays in E", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 1 });
    runtime.enterE(first, 0);

    const report = runtime.dispatch({ kind: "key-press", key: "Space" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.text).toBe("甲 乙");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(2);
  });

  it("exits E on Enter and locates the frame end before a later commit", () => {
    const exits: string[] = [];
    const first = container("token", [token(0, 2)], {
      exit_T(_runtime, _container, cause) {
        exits.push(cause);
      },
    });
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    runtime.enterE(first, 0);

    const firstEnter = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(firstEnter.handledBy).toBe("state.active-container");
    expect(exits).toEqual(["explicit"]);
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(2);
    expect(runtime.commitPending).toBe(false);
    expect(runtime.lastCommit).toBeNull();

    const secondEnter = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(secondEnter.handledBy).toBe("state.t-default");
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit?.text).toBe("甲乙");
  });

  it("deletes a non-BMP code point as one character", () => {
    const first = container("token", [token(0, 3)]);
    const runtime = new StateRuntime({ text: "😀乙", containers: [first], cursor: 2 });
    runtime.enterE(first, 0);

    // The focus element starts with the non-BMP emoji gap, which is not a
    // protectable Han/Latin character; the cursor is at the protected "乙"
    // token's start, so Backspace leaves E and T deletes the preceding gap
    // code point as a whole.
    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.text).toBe("乙");
    expect(runtime.cursor).toBe(0);
    expect(runtime.mode).toBe("T");
  });
});

describe("StateRuntime visual token boundaries and stable tail protection", () => {
  const repeated = "你好".repeat(9);

  function frozenWholeTextRuntime(): StateRuntime {
    const whole = container("token", [token(0, repeated.length)]);
    const runtime = new StateRuntime({
      text: repeated,
      containers: [whole],
      cursor: repeated.length,
    });
    runtime.enterE(whole, 0);
    return runtime;
  }

  it("leaves frozen E at the visual token boundary and enters T before T moves", () => {
    const runtime = frozenWholeTextRuntime();
    expect(runtime.mode).toBe("E");
    expect(runtime.active?.elements).toHaveLength(1);

    const firstLeft = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(firstLeft.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(17);

    // All four protected characters form one character-level editing block
    // [14,18]: each of the next three ArrowLeft presses must move one char.
    for (const expectedCursor of [16, 15, 14]) {
      const inside = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
      expect(inside.handledBy).toBe("state.active-container");
      expect(runtime.mode).toBe("E");
      expect(runtime.cursor).toBe(expectedCursor);
    }

    // Leaving the protected block at its left edge enters T, then T moves
    // four tokens: 14 -> 12 -> 10 -> 8 -> 6.
    const leavesBlock = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(leavesBlock.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.cursor).toBe(6);

    const protectedTokens = runtime.containers
      .flatMap((entry) => entry.elements)
      .filter((element) => element.forcedByProtection === true)
      .map((element) => runtime.text.slice(element.start, element.end));
    expect(protectedTokens).toEqual(["你", "好", "你", "好"]);
    expect(
      runtime.containers
        .flatMap((entry) => entry.elements)
        .filter((element) => element.kind === "token")
        .map((element) => runtime.text.slice(element.start, element.end)),
    ).toEqual([
      "你好",
      "你好",
      "你好",
      "你好",
      "你好",
      "你好",
      "你好",
      "你",
      "好",
      "你",
      "好",
    ]);

    const nextLeft = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(nextLeft.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(0);
  });

  it("keeps the protected tail tokens fixed while the cursor moves", () => {
    const atEnd = tokenizeText(repeated, {
      errorMode: "normal",
      cursor: repeated.length,
      protectCount: 4,
      protectAnchor: "tail",
    });
    const inMiddle = tokenizeText(repeated, {
      errorMode: "normal",
      cursor: 6,
      protectCount: 4,
      protectAnchor: "tail",
    });
    expect(inMiddle.tokens).toEqual(atEnd.tokens);
    expect(
      atEnd.tokens
        .filter((token) => token.forcedByProtection)
        .map((token) => token.text),
    ).toEqual(["你", "好", "你", "好"]);
  });

  it("enters T when clicking a visual gap inside frozen E", () => {
    const whole = container("token", [token(0, 11)]);
    const runtime = new StateRuntime({
      text: "hello world",
      containers: [whole],
      cursor: 11,
    });
    runtime.enterE(whole, 0);

    const report = runtime.dispatch({ kind: "mouse-press", position: 5 });
    runtime.setSelectionFromUI(5, 5);

    expect(report.handledBy).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.cursor).toBe(5);
  });

  it("re-enters E on the clicked visual token when leaving frozen E by mouse", () => {
    const whole = container("token", [token(0, 11)]);
    const runtime = new StateRuntime({
      text: "hello world",
      containers: [whole],
      cursor: 11,
    });
    runtime.enterE(whole, 0);

    const report = runtime.dispatch({ kind: "mouse-press", position: 2 });
    runtime.setSelectionFromUI(2, 2);

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("E");
    expect(runtime.active).not.toBe(whole);
    expect(runtime.focus?.container).toBe(runtime.active);
    const activeElement = runtime.active?.elements[0];
    expect(activeElement).toMatchObject({
      kind: "token",
      start: 0,
      end: 5,
    });
    expect(runtime.cursor).toBe(2);
  });

  it("steps through all four protected characters when gaps sit between them", () => {
    const gapText = "你好，，你好";
    const whole = container("token", [token(0, gapText.length)]);
    const runtime = new StateRuntime({
      text: gapText,
      containers: [whole],
      cursor: gapText.length,
    });
    runtime.enterE(whole, 0);

    // All four protectable characters are protected; the two-char gap is
    // inside that protected block, so every ArrowLeft is character-level:
    // 6 -> 5 -> 4 -> 3 (gap) -> 2 (gap) -> 1 -> 0, then leaving enters T.
    const positions: number[] = [];
    for (let step = 0; step < 6; step += 1) {
      const report = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
      expect(report.handledBy).toBe("state.active-container");
      expect(runtime.mode).toBe("E");
      positions.push(runtime.cursor);
    }
    expect(positions).toEqual([5, 4, 3, 2, 1, 0]);
    const leaves = runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    expect(leaves.handledBy).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.cursor).toBe(0);
  });

  it("lets keyboard-only E move before an internal comma and insert while preserving it", () => {
    const gapText = "你好，，你好";
    const whole = container("token", [token(0, gapText.length)]);
    const runtime = new StateRuntime({
      text: gapText,
      containers: [whole],
      cursor: gapText.length,
    });
    runtime.enterE(whole, 0);
    for (let step = 0; step < 4; step += 1) {
      runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    }
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(2);

    runtime.dispatch({ kind: "text-input", text: "X" });

    expect(runtime.mode).toBe("E");
    expect(runtime.text).toBe("你好X，，你好");
    expect(runtime.cursor).toBe(3);
  });

  it("deletes character-by-character inside the protected block in E", () => {
    const runtime = frozenWholeTextRuntime();
    for (let step = 0; step < 3; step += 1) {
      runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    }
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(15);

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(14);
    expect(runtime.text).toBe("你好".repeat(7) + "好你好");
  });

  it("exits E on Backspace at the protected-block left edge and deletes in T", () => {
    const runtime = frozenWholeTextRuntime();
    for (let step = 0; step < 4; step += 1) {
      runtime.dispatch({ kind: "key-press", key: "ArrowLeft" });
    }
    expect(runtime.mode).toBe("E");
    expect(runtime.cursor).toBe(14);

    const report = runtime.dispatch({ kind: "key-press", key: "Backspace" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.mode).toBe("T");
    expect(runtime.focus).toBeNull();
    expect(runtime.cursor).toBe(12);
    expect(runtime.text).toBe("你好".repeat(8));
  });
});

describe("StateRuntime frame commit skeleton", () => {
  it("commits T Enter at the frame tail in normal mode", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.lastCommit).toEqual({
      text: "甲乙",
      insertedText: "甲乙\n",
      withNewline: true,
    });
    expect(runtime.commitPending).toBe(true);
    expect(runtime.mode).toBe("T");
  });

  it("commits a normal E tail in one Enter and exits E through the normal path", () => {
    const exits: string[] = [];
    const tokenContainer = container("token", [token(0, 2)], {
      exit_T(_runtime, _container, cause) {
        exits.push(cause);
      },
    });
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 2,
    });
    runtime.enterE(tokenContainer, 0);
    expect(runtime.mode).toBe("E");

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.active-container");
    expect(exits).toEqual(["explicit"]);
    expect(runtime.mode).toBe("T");
    expect(runtime.active).toBeNull();
    expect(runtime.focus).toBeNull();
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit).toEqual({
      text: "甲乙",
      insertedText: "甲乙\n",
      withNewline: true,
    });
  });

  it("requires closing a high-miss open fence before the commit Enter", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", backspaceSuite: "token-boundary" },
    });
    runtime.adoptTextFromUI("甲乙", 2, 2);
    expect(runtime.activeFence?.lifecycle).toBe("open");
    expect(runtime.mode).toBe("E");

    const first = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(first.handledBy).toBe("state.window-fence-control");
    expect(runtime.activeFence).toBeNull();
    expect(runtime.lastCommit).toBeNull();
    expect(runtime.commitPending).toBe(false);
    expect(runtime.mode).toBe("T");

    const second = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(second.handledBy).toBe("state.tail-sentinel");
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit).toEqual({
      text: "甲乙",
      insertedText: "甲乙\n",
      withNewline: true,
    });
  });

  it("does not treat a selection at the tail as clean tail", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 2,
      selectionAnchor: 0,
    });

    const first = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(first.handledBy).toBe("state.t-default");
    expect(runtime.commitPending).toBe(false);
    expect(runtime.lastCommit).toBeNull();
    expect(runtime.cursor).toBe(2);
    expect(runtime.selectionAnchor).toBeNull();

    const second = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(second.handledBy).toBe("state.t-default");
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit?.text).toBe("甲乙");
  });

  it("does not commit from E while a selection is active at the tail", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 0,
    });
    runtime.enterE(tokenContainer, 0);
    runtime.setSelection(0, 2);

    const first = runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(first.handledBy).toBe("state.active-container");
    expect(runtime.mode).toBe("T");
    expect(runtime.commitPending).toBe(false);
    expect(runtime.cursor).toBe(2);
    expect(runtime.selectionAnchor).toBeNull();

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit?.text).toBe("甲乙");
  });

  it("commits an empty normal frame as a newline even when trailing newline is off", () => {
    const runtime = new StateRuntime({
      settings: { appendTrailingNewline: false },
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.commitPending).toBe(true);
    expect(runtime.lastCommit).toEqual({
      text: "",
      insertedText: "\n",
      withNewline: true,
    });
    expect(runtime.text).toBe("");
    expect(runtime.finishCommit()).toBe(true);
    expect(runtime.text).toBe("");
    expect(runtime.commitPending).toBe(false);
  });

  it("commits an empty high-miss frame as a newline through the sentinel", () => {
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      settings: { errorMode: "high", appendTrailingNewline: false },
      containers: [sentinel],
      cursor: 0,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.tail-sentinel");
    expect(runtime.lastCommit).toEqual({
      text: "",
      insertedText: "\n",
      withNewline: true,
    });
    expect(runtime.commitPending).toBe(true);
    expect(runtime.finishCommit()).toBe(true);
    expect(runtime.tailSentinel).toBe(sentinel);
    expect(runtime.mode).toBe("T");
  });

  it("commits an empty character-mode frame as a newline", () => {
    const runtime = new StateRuntime({
      settings: { editMode: "character" },
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.active-container");
    expect(runtime.lastCommit).toEqual({
      text: "",
      insertedText: "\n",
      withNewline: true,
    });
    expect(runtime.commitPending).toBe(true);
  });

  it("turns an empty Enter in a high-miss fence into close-fence, then newline", () => {
    const runtime = new StateRuntime({
      settings: { errorMode: "high", backspaceSuite: "token-boundary" },
    });
    runtime.adoptTextFromUI("甲", 1, 1);
    runtime.dispatch({ kind: "key-press", key: "Backspace" });
    expect(runtime.text).toBe("");
    expect(runtime.activeFence?.lifecycle).toBe("open");

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.activeFence).toBeNull();
    expect(runtime.commitPending).toBe(false);
    expect(runtime.lastCommit).toBeNull();

    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.lastCommit).toEqual({
      text: "",
      insertedText: "\n",
      withNewline: true,
    });
    expect(runtime.commitPending).toBe(true);
  });

  it("locates the frame end on T Enter away from the tail without committing", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer],
      cursor: 1,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(2);
    expect(runtime.lastCommit).toBeNull();
    expect(runtime.commitPending).toBe(false);
  });

  it("locates the frame end on T Enter inside a group without committing", () => {
    const group = container("group", [token(0, 2), token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [group],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(4);
    expect(runtime.mode).toBe("T");
    expect(runtime.lastCommit).toBeNull();
    expect(runtime.containers).toEqual([group]);
  });

  it("commits high-miss T frame-end Enter through the tail sentinel", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer, sentinel],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.tail-sentinel");
    expect(runtime.lastCommit).toEqual({
      text: "甲乙",
      insertedText: "甲乙\n",
      withNewline: true,
    });
    expect(runtime.commitPending).toBe(true);
    expect(runtime.tailSentinel).toBe(sentinel);
  });

  it("locates the frame end on high-miss T Enter away from the tail without committing", () => {
    const tokenContainer = container("token", [token(0, 2)]);
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [tokenContainer, sentinel],
      cursor: 1,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.t-default");
    expect(runtime.cursor).toBe(2);
    expect(runtime.lastCommit).toBeNull();
    expect(runtime.tailSentinel).toBe(sentinel);
  });

  it("finalizes an active window instead of committing on high-miss T tail Enter", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });

    const report = runtime.dispatch({ kind: "key-press", key: "Enter" });

    expect(report.handledBy).toBe("state.window-fence-control");
    expect(fence.kind).toBe("window-group");
    expect(runtime.lastCommit).toBeNull();
  });

  it("locks a beginCommit transaction and releases it on cancel without clearing the frame", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });

    const commit = runtime.beginCommit();
    expect(commit).toEqual({ text: "甲乙", insertedText: "甲乙\n", withNewline: true });
    expect(runtime.commitPending).toBe(true);
    expect(runtime.beginCommit()).toBeNull();
    expect(runtime.commitFrame()).toBeNull();
    expect(runtime.cancelCommit()).toBe(true);
    expect(runtime.commitPending).toBe(false);
    expect(runtime.text).toBe("甲乙");
    expect(runtime.cancelCommit()).toBe(false);
    expect(runtime.finishCommit()).toBe(false);
  });

  it("clears the frame only on finishCommit and resets high-miss to one sentinel", () => {
    const first = container("token", [token(0, 2)]);
    const sentinel = container("sentinel", []);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first, sentinel],
      cursor: 0,
    });

    expect(runtime.beginCommit()).not.toBeNull();
    expect(runtime.finishCommit()).toBe(true);

    expect(runtime.text).toBe("");
    expect(runtime.cursor).toBe(0);
    expect(runtime.selectionAnchor).toBeNull();
    expect(runtime.mode).toBe("T");
    expect(runtime.containers).toEqual([sentinel]);
    expect(runtime.tailSentinel).toBe(sentinel);
    expect(runtime.commitPending).toBe(false);
    expect(runtime.finishCommit()).toBe(false);
  });

  it("rejects beginCommit for an active fence and for an empty frame", () => {
    const fence = container("fence", [token(0, 2)], undefined, "window");
    const sentinel = container("sentinel", []);
    const fenced = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 0,
    });
    expect(fenced.beginCommit()).toBeNull();
    expect(fenced.commitPending).toBe(false);

    const empty = new StateRuntime({ text: "" });
    expect(empty.beginCommit()).toBeNull();
    expect(empty.commitPending).toBe(false);
  });

  it("applies appendTrailingNewline to the commit result", () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 0,
      settings: { appendTrailingNewline: true },
    });

    const commit = runtime.beginCommit();

    expect(commit).toEqual({
      text: "甲乙",
      insertedText: "甲乙\n",
      withNewline: true,
    });
  });
});
