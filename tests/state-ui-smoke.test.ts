import { describe, expect, it } from "vitest";
import { StateRuntime, type CommitResult } from "../src/kernel";
import { StateKernelClient } from "../src/ui/formal/bridge/stateKernelClient";

const aliasConfig = {
  ta: { kind: "alias", targets: ["他", "她", "它"] },
};

describe("StateKernelClient headless UI smoke", () => {
  it("runs native typing, candidate replacement, undo/redo, exit and commit", async () => {
    const runtime = new StateRuntime({ config: aliasConfig });
    const errors: unknown[] = [];
    const commits: CommitResult[] = [];
    const updates: number[] = [];
    const client = new StateKernelClient(runtime, {
      onError(error) {
        errors.push(error);
      },
      onCommit(commit) {
        commits.push(commit);
      },
    });
    client.subscribe((view) => updates.push(view.revision));

    let view = await client.getInitialView();
    expect(view.state.text).toBe("");

    client.send({ type: "adopt-text", text: "他", start: 1, end: 1 });
    view = await client.getInitialView();
    expect(view.state.text).toBe("他");
    expect(view.tokens.map((entry) => entry.text)).toEqual(["他"]);
    expect(view.queue[0]).toMatchObject({
      slot: "A",
      match: { text: "他" },
    });

    client.send({ type: "select-next-candidate" });
    view = await client.getInitialView();
    expect(view.queue[0]?.selectedTargetIndex).toBe(1);

    client.send({ type: "confirm-replacement" });
    view = await client.getInitialView();
    expect(view.state.text).toBe("她");
    expect(view.tokens.map((entry) => entry.text)).toEqual(["她"]);
    expect(view.queue).toEqual([]);

    client.send({ type: "undo" });
    view = await client.getInitialView();
    expect(view.state.text).toBe("他");
    expect(view.queue[0]?.match.text).toBe("他");

    client.send({ type: "redo" });
    view = await client.getInitialView();
    expect(view.state.text).toBe("她");
    expect(view.queue).toEqual([]);

    // Move past the E focus end, which hands the same event to T and exits E.
    client.send({ type: "move", direction: 1, extend: false });
    client.send({ type: "press-enter" });

    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      text: "她",
      insertedText: "她\n",
      withNewline: true,
    });
    expect(client.commitPending).toBe(true);

    expect(client.finishCommit()).toBe(true);
    view = await client.getInitialView();
    expect(view.state.text).toBe("");
    expect(view.tokens).toEqual([]);
    expect(errors).toEqual([]);
    expect(updates.length).toBeGreaterThan(0);
  });

  it("runs the high-miss fence, window, finalize and sentinel commit path", async () => {
    const runtime = new StateRuntime({
      config: {},
      settings: { errorMode: "high" },
    });
    const errors: unknown[] = [];
    const commits: CommitResult[] = [];
    const client = new StateKernelClient(runtime, {
      onError(error) {
        errors.push(error);
      },
      onCommit(commit) {
        commits.push(commit);
      },
    });

    client.send({ type: "adopt-text", text: "你", start: 1, end: 1 });
    let view = await client.getInitialView();
    expect(view.state.text).toBe("你");
    expect(view.state.errorMode).toBe("high");
    expect(view.state.fence).toEqual({ start: 0, state: "open" });
    expect(view.tokens.map((entry) => entry.text)).toEqual(["你"]);
    expect(view.cursorInFence).toBe(true);

    client.send({ type: "press-space" });
    view = await client.getInitialView();
    expect(view.state.fence).toEqual({ start: 0, state: "window" });
    expect(view.state.window).not.toBeNull();

    client.send({ type: "press-enter" });
    view = await client.getInitialView();
    expect(view.state.fence).toBeNull();
    expect(view.state.window).toBeNull();
    expect(view.tokens.map((entry) => entry.text)).toEqual(["你"]);
    expect(commits).toEqual([]);

    client.send({ type: "press-enter" });
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      text: "你",
      insertedText: "你\n",
      withNewline: true,
    });
    expect(client.finishCommit()).toBe(true);
    view = await client.getInitialView();
    expect(view.state.text).toBe("");
    expect(view.tokens).toEqual([]);
    expect(runtime.tailSentinel).not.toBeNull();
    expect(errors).toEqual([]);
  });
});
