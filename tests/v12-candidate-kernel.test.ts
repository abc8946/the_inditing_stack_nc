import { describe, expect, it } from "vitest";
import { StateRuntime } from "../src/kernel";
import { applyStateKernelCommand } from "../src/bridge/stateKernelCommands";

const CONFIG = {
  "zhang,san": { targets: ["张三", "张叁", "張三"] },
  ta: { kind: "alias" as const, targets: ["他", "她", "它"] },
  "ta,men": { targets: ["他们", "她们", "它们"] },
};

function runtime(text = "张三他"): StateRuntime {
  return new StateRuntime({
    text,
    cursor: text.length,
    config: CONFIG,
    settings: { errorMode: "normal", protectCount: 0 },
  });
}

describe("V12 candidate/default-pronoun kernel commands", () => {
  it("keeps ordinary anchors out of the visible alias candidate queue", () => {
    const value = runtime("张三他");
    expect(value.matches.map((match) => match.item.kind)).toEqual(["normal", "alias"]);
    expect(value.getCandidateQueue(3)).toHaveLength(2);
    expect(value.getAliasCandidateQueue(3).map((row) => [row.slot, row.match.text])).toEqual([
      ["A", "他"],
    ]);
    const anchorsOnly = new StateRuntime({
      text: "张三李四",
      config: { replacements: ["张三", "李四", "王五"], aliases: { 他: ["他", "她", "它"] } },
    });
    expect(anchorsOnly.getAliasCandidateQueue(3)).toEqual([]);
    expect(anchorsOnly.matches.every((match) => match.item.kind === "normal")).toBe(true);
  });

  it("starts with the default pronoun 他 and normalizes other matches safely", () => {
    const value = runtime("她");
    expect(value.aliasDefault).toBe("他");
    expect(value.getFocusCandidateInfo()).toMatchObject({
      defaultTarget: "他",
      selectedTarget: null,
      cycleOrder: ["她", "它", "他"],
    });

    // An alias whose targets do not contain the pronoun default falls back to
    // one of its own targets instead of producing an invalid replacement.
    const other = new StateRuntime({
      text: "他",
      config: { ta: { kind: "alias", targets: ["她", "它"] } },
    });
    expect(other.getFocusCandidateInfo()?.defaultTarget).toBe("她");
    expect(other.getFocusCandidateInfo()?.cycleOrder).toEqual(["它", "她"]);
  });

  it("focuses a match by id and resets only that candidate selection when focus changes", () => {
    const value = runtime();
    const [first, second] = value.matches;
    expect(first?.text).toBe("张三");
    expect(second?.text).toBe("他");
    expect(value.focusMatchId).toBe(second?.id);

    expect(value.focusMatch(first!.id)).toBe(true);
    expect(value.focusMatchId).toBe(first?.id);
    expect(value.candidateTargetIndex).toBeNull();
    expect(value.selectNextCandidate()).toBe(true);
    expect(value.candidateTargetIndex).toBe(1);

    expect(value.focusMatch(second!.id)).toBe(true);
    expect(value.candidateTargetIndex).toBeNull();
    expect(value.focusMatch("missing")).toBe(false);
    expect(value.focusMatch(null)).toBe(true);
    expect(value.focusMatchId).toBeNull();
  });

  it("chooses any candidate in any row directly, with one-step undo", () => {
    const value = runtime();
    const first = value.matches[0]!;
    value.focusMatch(first.id);
    expect(value.chooseCandidate(first.id, 1)).toBe(true);
    expect(value.text).toBe("张叁他");
    expect(value.matches.map((match) => match.text)).toEqual(["他"]);
    expect(value.focusMatchId).toBe(value.matches[0]?.id);
    expect(value.canUndo).toBe(true);

    expect(value.undo()).toBe(true);
    expect(value.text).toBe("张三他");
    expect(value.matches.map((match) => match.text)).toEqual(["张三", "他"]);
    expect(value.focusMatchId).toBe(first.id);
    expect(value.chooseCandidate("missing", 0)).toBe(false);
    expect(value.chooseCandidate(first.id, 99)).toBe(false);
  });

  it("supports F4 next and Shift+F4 previous on the focused match", () => {
    const value = runtime();
    const first = value.matches[0]!;
    value.focusMatch(first.id);

    // default is index 0; cycle order is [1,2,0].
    expect(value.selectNextCandidate()).toBe(true);
    expect(value.candidateTargetIndex).toBe(1);
    expect(value.getFocusCandidateInfo()?.selectedTarget).toBe("张叁");
    expect(value.selectNextCandidate()).toBe(true);
    expect(value.candidateTargetIndex).toBe(2);
    expect(value.selectPreviousCandidate()).toBe(true);
    expect(value.candidateTargetIndex).toBe(1);
    expect(value.selectPreviousCandidate()).toBe(true);
    expect(value.candidateTargetIndex).toBe(0);
    expect(value.selectPreviousCandidate()).toBe(true);
    expect(value.candidateTargetIndex).toBe(2);
  });

  it("cycles 他 → 她 → 它 → 他 with undo/redo and B-row default following", () => {
    const value = runtime("他");
    expect(value.aliasDefault).toBe("他");
    expect(value.getCandidateQueue()[0]).toMatchObject({ defaultTarget: "他" });

    expect(value.cycleDefaultPronoun()).toBe(true);
    expect(value.aliasDefault).toBe("她");
    expect(value.getCandidateQueue()[0]).toMatchObject({ defaultTarget: "她" });
    expect(value.canUndo).toBe(true);
    expect(value.text).toBe("他");

    expect(value.cycleDefaultPronoun()).toBe(true);
    expect(value.aliasDefault).toBe("它");
    expect(value.cycleDefaultPronoun()).toBe(true);
    expect(value.aliasDefault).toBe("他");

    // Undo default changes as history steps (text unchanged).
    expect(value.undo()).toBe(true);
    expect(value.aliasDefault).toBe("它");
    expect(value.undo()).toBe(true);
    expect(value.aliasDefault).toBe("她");
    expect(value.undo()).toBe(true);
    expect(value.aliasDefault).toBe("他");
    expect(value.redo()).toBe(true);
    expect(value.aliasDefault).toBe("她");
  });

  it("resets a pending candidate selection when cycling the pronoun", () => {
    const value = runtime("他");
    expect(value.selectNextCandidate()).toBe(true);
    expect(value.candidateTargetIndex).not.toBeNull();
    expect(value.cycleDefaultPronoun()).toBe(true);
    expect(value.candidateTargetIndex).toBeNull();
    expect(value.getFocusCandidateInfo()?.defaultTarget).toBe("她");
  });

  it("bridges the V12 commands without depending on legacy InputStackSession", () => {
    const value = runtime();
    const first = value.matches[0]!;
    applyStateKernelCommand(value, { type: "focus-match", matchId: first.id });
    expect(value.focusMatchId).toBe(first.id);
    applyStateKernelCommand(value, { type: "select-next-candidate" });
    expect(value.candidateTargetIndex).toBe(1);
    applyStateKernelCommand(value, { type: "select-previous-candidate" });
    expect(value.candidateTargetIndex).toBe(0);
    applyStateKernelCommand(value, {
      type: "choose-candidate",
      matchId: first.id,
      targetIndex: 1,
    });
    expect(value.text).toBe("张叁他");

    applyStateKernelCommand(value, { type: "cycle-default-pronoun" });
    expect(value.aliasDefault).toBe("她");
  });
});
