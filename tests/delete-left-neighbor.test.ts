import { describe, expect, it } from "vitest";
import { StateRuntime } from "../src/kernel";

function runtime(text: string, cursor = text.length): StateRuntime {
  return new StateRuntime({
    text,
    cursor,
    config: {},
    settings: { errorMode: "normal", protectCount: 0 },
  });
}

describe("deleteLeftNeighborCharacter (Alt+Backspace)", () => {
  it("deletes 魍 from 魍魉| while keeping 魉, with one-step undo/redo", () => {
    const value = runtime("魍魉");
    expect(value.deleteLeftNeighborCharacter()).toBe(true);
    expect(value.text).toBe("魉");
    expect(value.cursor).toBe(1);
    expect(value.deleteLeftNeighborCharacter()).toBe(false);
    expect(value.undo()).toBe(true);
    expect(value.text).toBe("魍魉");
    expect(value.redo()).toBe(true);
    expect(value.text).toBe("魉");
  });

  it("removes the char left of the current char in the middle/end of text", () => {
    const value = runtime("abc");
    expect(value.deleteLeftNeighborCharacter()).toBe(true);
    expect(value.text).toBe("ac");
    expect(value.cursor).toBe(2);
    const atB = runtime("abc", 1);
    expect(atB.deleteLeftNeighborCharacter()).toBe(false);
    expect(atB.text).toBe("abc");
  });

  it("treats emoji grapheme clusters as one character", () => {
    const value = runtime("😀a");
    expect(value.deleteLeftNeighborCharacter()).toBe(true);
    expect(value.text).toBe("a");
    expect(value.cursor).toBe(1);
  });

  it("is a no-op with a selection, fewer than two left graphemes, or high-miss state", () => {
    const selected = runtime("魍魉");
    selected.setSelection(0, 2);
    expect(selected.deleteLeftNeighborCharacter()).toBe(false);
    expect(selected.text).toBe("魍魉");
    expect(runtime("").deleteLeftNeighborCharacter()).toBe(false);
    expect(runtime("魍").deleteLeftNeighborCharacter()).toBe(false);
    const high = new StateRuntime({
      text: "魍魉",
      cursor: 2,
      config: {},
      settings: { errorMode: "high", protectCount: 0 },
    });
    // High mode starts with a tail sentinel (no fence opened yet).
    expect(high.tailSentinel !== null).toBe(true);
    expect(high.deleteLeftNeighborCharacter()).toBe(false);
    expect(high.text).toBe("魍魉");
  });
});
