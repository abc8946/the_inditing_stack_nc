import { describe, expect, it } from "vitest";
import { InputStackSession } from "../src/kernel";
import { createFormalView } from "../src/projection/formalView";
import { buildEditorModel } from "../src/projection/editorModel";

const emptyY1 = {
  active: false,
  keptSide: null,
  boundary: null,
};

const config = {
  ta: { kind: "alias", targets: ["他", "她", "它"] },
  "zhang,san": { targets: ["张三", "张叁"] },
};

describe("formal view projection", () => {
  it("packages queue and fence display facts without rescanning", () => {
    const session = new InputStackSession({ config, errorMode: "high" });
    session.insertText("他她");
    const view = createFormalView(session, 4);

    expect(view.revision).toBe(4);
    expect(view.queue[0]).toMatchObject({
      slot: "A",
      match: { text: "她" },
      candidates: ["他", "她", "它"],
    });
    expect(view.queue[1]).toMatchObject({
      slot: "B",
      match: { text: "他" },
    });
    expect(view.fenceRange).toEqual({ start: 0, end: 2 });
    expect(view.cursorInFence).toBe(true);
    expect(view.state.fence).toEqual({ start: 0, state: "open" });
  });

  it("reports an empty fence at the caret and no fence after leave", () => {
    const session = new InputStackSession({ config: {}, errorMode: "high" });
    session.insertText("a");
    session.deleteBackward();
    expect(createFormalView(session).cursorInFence).toBe(true);
    session.leaveFence();
    expect(createFormalView(session).fenceRange).toBeNull();
    expect(createFormalView(session).cursorInFence).toBe(false);
  });

  it("projects pending old-draft ranges for the editor underlay", () => {
    const session = new InputStackSession({
      config: {},
      errorMode: "high",
      backspaceSuite: "range-overwrite",
    });
    session.insertText("abcd");
    session.pressSpace();
    session.deleteBackward();

    let view = createFormalView(session);
    expect(view.oldDraftRanges).toEqual([{ start: 0, end: 4 }]);
    expect(view.state.window).toEqual({
      overwriteStarted: true,
      y1: emptyY1,
      oldDraftRanges: [{ start: 0, end: 4 }],
    });
    expect(buildEditorModel(view).oldDraftRanges).toEqual([
      { start: 0, end: 4 },
    ]);

    session.pressEnter();
    view = createFormalView(session);
    expect(view.oldDraftRanges).toEqual([]);
    expect(view.state.window).toBeNull();
    expect(buildEditorModel(view).oldDraftRanges).toEqual([]);
  });
});

describe("editor model projection", () => {
  it("alternates token tones, skips protected characters, and keeps gaps", () => {
    const session = new InputStackSession({ config: {}, errorMode: "normal" });
    session.insertText("张三很饿，他");
    session.setSelection(6, 6);
    const model = buildEditorModel(createFormalView(session));

    expect(model.segments.map((segment) => segment.text)).toEqual([
      "张",
      "三",
      "很",
      "饿",
      "，",
      "他",
    ]);
    const tokens = model.segments.filter((segment) => segment.kind === "token");
    const unprotected = tokens.filter(
      (segment) => segment.kind === "token" && !segment.protected,
    );
    expect(unprotected.map((segment) => segment.text)).toEqual(["张"]);
    expect(unprotected[0]).toMatchObject({ tone: "a" });
    expect(
      tokens
        .filter((segment) => segment.kind === "token" && segment.protected)
        .every((segment) => segment.kind === "token" && segment.tone === null),
    ).toBe(true);
  });

  it("marks hit focus and fence display range without splitting segments", () => {
    const session = new InputStackSession({ config, errorMode: "high" });
    session.insertText("他她");
    const model = buildEditorModel(createFormalView(session));

    expect(model.hits.map((hit) => ({ id: hit.focus, start: hit.start, end: hit.end }))).toEqual([
      { id: false, start: 0, end: 1 },
      { id: true, start: 1, end: 2 },
    ]);
    expect(model.fence).toEqual({ start: 0, end: 2, state: "open" });
    expect(model.cursorInFence).toBe(true);
  });
});
