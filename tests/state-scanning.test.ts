import { describe, expect, it } from "vitest";
import { StateRuntime, type StateContainer } from "../src/kernel";
import { createStateFormalView } from "../src/projection/stateView";

describe("StateRuntime compatibility scanning", () => {
  it("scans configured pinyin and projects matches and candidate queue", () => {
    const runtime = new StateRuntime({
      text: "张三",
      config: {
        "zhang,san": { targets: ["张三", "张叁"] },
      },
    });

    expect(runtime.matches.map((match) => match.text)).toEqual(["张三"]);
    expect(runtime.focusMatchId).toBe(runtime.matches[0]?.id ?? null);

    const view = createStateFormalView(runtime);
    expect(view.state.matches.map((match) => match.text)).toEqual(["张三"]);
    expect(view.state.focusMatchId).toBe(runtime.focusMatchId);
    expect(view.queue).toHaveLength(1);
    expect(view.queue[0]).toMatchObject({
      slot: "A",
      defaultTarget: "张三",
      candidates: ["张三", "张叁"],
      selectedTargetIndex: null,
    });
  });

  it("cycles alias candidates and persists an alias default", () => {
    const runtime = new StateRuntime({
      text: "他",
      config: {
        ta: { kind: "alias", targets: ["他", "她", "它"] },
      },
    });

    expect(runtime.getFocusCandidateInfo()).toMatchObject({
      defaultTarget: "他",
      selectedTarget: null,
      selectedTargetIndex: null,
      cycleOrder: ["她", "它", "他"],
    });

    expect(runtime.selectNextCandidate()).toBe(true);
    expect(runtime.candidateTargetIndex).toBe(1);
    expect(runtime.getFocusCandidateInfo()).toMatchObject({
      selectedTarget: "她",
      selectedTargetIndex: 1,
    });

    expect(runtime.persistAliasDefault()).toBe(true);
    expect(runtime.aliasDefault).toBe("她");
    expect(runtime.candidateTargetIndex).toBeNull();
    expect(runtime.getFocusCandidateInfo()).toMatchObject({
      defaultTarget: "她",
      cycleOrder: ["它", "他", "她"],
    });
    expect(runtime.getCandidateQueue()[0]).toMatchObject({
      defaultTarget: "她",
      selectedTargetIndex: null,
    });
  });

  it("rescans after dispatched text edits", () => {
    const runtime = new StateRuntime({
      text: "他",
      config: {
        ta: { kind: "alias", targets: ["他", "她", "它"] },
      },
      cursor: 1,
    });

    runtime.dispatch({ kind: "text-input", text: "她" });

    expect(runtime.text).toBe("他她");
    expect(runtime.matches.map((match) => match.text)).toEqual(["他", "她"]);
    expect(runtime.focusMatchId).toBe(runtime.matches.at(-1)?.id ?? null);
  });

  it("replaces the focused match with the default target and supports undo", () => {
    const runtime = new StateRuntime({
      text: "他",
      config: { ta: { targets: ["它", "他"] } },
    });

    expect(runtime.matches.map((match) => match.text)).toEqual(["他"]);
    expect(runtime.confirmReplacement()).toBe(true);
    expect(runtime.text).toBe("它");
    expect(runtime.matches).toEqual([]);
    expect(runtime.focusMatchId).toBeNull();
    expect(runtime.canUndo).toBe(true);

    expect(runtime.undo()).toBe(true);
    expect(runtime.text).toBe("他");
    expect(runtime.matches.map((match) => match.text)).toEqual(["他"]);
  });

  it("preserves E mode and focus across a replacement when possible", () => {
    const first: StateContainer = {
      kind: "token",
      elements: [{ kind: "token", start: 0, end: 1 }],
    };
    const runtime = new StateRuntime({
      text: "他",
      containers: [first],
      config: { ta: { targets: ["它", "他"] } },
      cursor: 0,
    });
    runtime.enterE(first, 0);

    expect(runtime.confirmReplacement()).toBe(true);

    expect(runtime.text).toBe("它");
    expect(runtime.mode).toBe("E");
    expect(runtime.active?.kind).toBe("token");
    expect(runtime.focus?.elementIndex).toBe(0);
    expect(runtime.focus?.container.elements[0]).toMatchObject({ start: 0, end: 1 });
  });

  it("supports right-click alias replacement with the persisted default", () => {
    const runtime = new StateRuntime({
      text: "他",
      config: { ta: { kind: "alias", targets: ["他", "她", "它"] } },
    });
    runtime.selectNextCandidate();
    runtime.persistAliasDefault();
    const matchId = runtime.matches[0]?.id;
    expect(matchId).toBeDefined();

    expect(runtime.rightClickMatch(matchId ?? "")).toBe(true);
    expect(runtime.text).toBe("她");
    expect(runtime.aliasDefault).toBe("她");
    expect(runtime.matches).toEqual([]);
  });

  it("replaces a candidate inside an active window without retokenizing", () => {
    const fence: StateContainer = {
      kind: "fence",
      elements: [{ kind: "token", start: 0, end: 1 }],
      lifecycle: "window",
      fenceStart: 0,
    };
    const sentinel: StateContainer = { kind: "sentinel", elements: [] };
    const runtime = new StateRuntime({
      text: "他",
      containers: [fence, sentinel],
      config: { ta: { kind: "alias", targets: ["他", "她", "它"] } },
    });

    expect(runtime.selectNextCandidate()).toBe(true);
    expect(runtime.confirmReplacement()).toBe(true);
    expect(runtime.text).toBe("她");
    expect(runtime.activeFence).toBe(fence);
    expect(fence.lifecycle).toBe("window");
    expect(fence.elements[0]).toEqual({ kind: "token", start: 0, end: 1 });
    expect(runtime.matches).toEqual([]);
    expect(runtime.canUndo).toBe(true);
  });

  it("setConfig reparses and rescans, clearing history", () => {
    const runtime = new StateRuntime({
      text: "他",
      config: { ta: { kind: "alias", targets: ["他", "她", "它"] } },
    });
    expect(runtime.matches).toHaveLength(1);

    runtime.setConfig({ "zhang,san": { targets: ["张三"] } });

    expect(runtime.matches).toEqual([]);
    expect(runtime.focusMatchId).toBeNull();
    expect(runtime.canUndo).toBe(false);
    expect(runtime.canRedo).toBe(false);
  });
});
