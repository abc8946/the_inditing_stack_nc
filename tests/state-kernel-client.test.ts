import { describe, expect, it } from "vitest";
import {
  StateRuntime,
  type CommitResult,
  type StateContainer,
  type StateElement,
} from "../src/kernel";
import { StateKernelClient } from "../src/ui/formal/bridge/stateKernelClient";

function token(start: number, end: number): StateElement {
  return { kind: "token", start, end };
}

function container(
  kind: StateContainer["kind"],
  elements: StateElement[],
  lifecycle?: StateContainer["lifecycle"],
): StateContainer {
  return { kind, elements, lifecycle };
}

describe("StateKernelClient", () => {
  it("builds the initial FormalView and publishes selection updates", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first] });
    const client = new StateKernelClient(runtime);
    const updates: number[] = [];
    client.subscribe((view) => updates.push(view.revision));

    const initial = await client.getInitialView();
    expect(initial.revision).toBe(0);
    expect(initial.state.text).toBe("甲乙");
    expect(initial.tokens).toEqual([
      { start: 0, end: 2, text: "甲乙", forcedByProtection: false },
    ]);

    client.send({ type: "set-selection", start: 0, end: 2, focusAtStart: true });
    expect(updates).toEqual([1]);
    const view = await client.getInitialView();
    expect(view.state.cursor).toBe(0);
    expect(view.state.selectionAnchor).toBe(2);
  });

  it("routes insert-text through T default and updates the projected tokens", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });
    const client = new StateKernelClient(runtime);

    client.send({ type: "insert-text", text: "丙" });

    const view = await client.getInitialView();
    expect(runtime.text).toBe("甲乙丙");
    expect(view.state.text).toBe("甲乙丙");
    // E keeps its containers frozen, but the formal projection tokenizes the
    // current text live so underlines/protection do not stay continuous.
    expect(view.tokens.map((entry) => entry.text)).toEqual(["甲", "乙", "丙"]);
    expect(view.revision).toBe(1);
  });

  it("adopts native text with fall_E semantics and exposes the kernel result", async () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "张三很饿",
      containers: [first, second],
      cursor: 0,
    });
    const client = new StateKernelClient(runtime);

    client.send({ type: "adopt-text", text: "李张三很饿", start: 1, end: 1 });

    const view = await client.getInitialView();
    expect(view.state.text).toBe("李很饿");
    expect(view.tokens.map((entry) => entry.text).join("")).toBe("李很饿");
  });

  it("maps move/extend to T selection and reports no commit", async () => {
    const first = container("token", [token(0, 2)]);
    const second = container("token", [token(2, 4)]);
    const runtime = new StateRuntime({
      text: "甲乙丙丁",
      containers: [first, second],
      cursor: 0,
    });
    const client = new StateKernelClient(runtime);

    client.send({ type: "move", direction: 1, extend: true });

    const view = await client.getInitialView();
    expect(view.state.cursor).toBe(2);
    expect(view.state.selectionAnchor).toBe(0);
  });

  it("supports undo and redo and exposes canUndo/canRedo in the view", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });
    const client = new StateKernelClient(runtime);

    client.send({ type: "insert-text", text: "丙" });
    let view = await client.getInitialView();
    expect(view.state.text).toBe("甲乙丙");
    expect(view.state.canUndo).toBe(true);
    expect(view.state.canRedo).toBe(false);

    client.send({ type: "undo" });
    view = await client.getInitialView();
    expect(view.state.text).toBe("甲乙");
    expect(view.state.canUndo).toBe(false);
    expect(view.state.canRedo).toBe(true);

    client.send({ type: "redo" });
    view = await client.getInitialView();
    expect(view.state.text).toBe("甲乙丙");
    expect(view.state.canUndo).toBe(true);
    expect(view.state.canRedo).toBe(false);
  });

  it("projects set-backspace-suite state", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 2 });
    const client = new StateKernelClient(runtime);

    client.send({ type: "set-backspace-suite", suite: "character" });

    const view = await client.getInitialView();
    expect(view.state.backspaceSuite).toBe("character");
  });

  it("projects set-edit-mode state", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    const client = new StateKernelClient(runtime);

    client.send({ type: "set-edit-mode", mode: "character" });

    const view = await client.getInitialView();
    expect(view.state.editMode).toBe("character");
  });

  it("reports rejected adopt-text through onError without changing the view", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({ text: "甲乙", containers: [first], cursor: 0 });
    const errors: unknown[] = [];
    const updates: number[] = [];
    const client = new StateKernelClient(runtime, {
      onError(error) {
        errors.push(error);
      },
    });
    client.subscribe((view) => updates.push(view.revision));

    client.send({ type: "adopt-text", text: "甲X乙", start: 2, end: 2 });

    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toMatch(/adopt-text rejected: t-mode-unsupported/);
    expect(updates).toEqual([]);
    const view = await client.getInitialView();
    expect(view.state.text).toBe("甲乙");
  });

  it("emits CommitResult for frame-end press-enter but leaves frame clearing to the host", async () => {
    const first = container("token", [token(0, 2)]);
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [first],
      cursor: 2,
    });
    const commits: CommitResult[] = [];
    const client = new StateKernelClient(runtime, {
      onCommit(commit) {
        commits.push(commit);
      },
    });

    client.send({ type: "press-enter" });

    expect(commits).toEqual([
      { text: "甲乙", insertedText: "甲乙\n", withNewline: true },
    ]);
    expect(client.lastCommit).toEqual(commits[0]);
    expect(client.commitPending).toBe(true);
    const view = await client.getInitialView();
    // The old host clears the frame after a successful target write; this
    // compatibility client reports the commit and exposes finishCommit().
    expect(view.state.text).toBe("甲乙");

    expect(client.finishCommit()).toBe(true);
    expect(client.commitPending).toBe(false);
    const cleared = await client.getInitialView();
    expect(cleared.state.text).toBe("");
    expect(cleared.tokens).toEqual([]);
  });
});
