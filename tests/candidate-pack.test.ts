import { describe, expect, it } from "vitest";
import { packCandidateSlots } from "../src/projection/candidatePack";

const measurement = {
  measureText(text: string, kind: "word" | "index" | "badge") {
    // 10px per character is enough to exercise packing deterministically.
    return text.length * (kind === "index" ? 6 : kind === "badge" ? 8 : 10);
  },
  columnWidth: 100,
  horizontalPadding: 16,
  indexGap: 2,
  badgeGap: 2,
  slack: 2,
};

describe("candidate slot packing", () => {
  it("keeps four explicit slots and fills missing candidates with empties", () => {
    const cells = packCandidateSlots(
      [
        { text: "他", indexLabel: "1" },
        { text: "她", indexLabel: "2" },
      ],
      measurement,
    );
    expect(cells.map((cell) => [cell.candidateIndex, cell.span])).toEqual([
      [0, 1],
      [1, 1],
      [null, 1],
      [null, 1],
    ]);
  });

  it("lets a long candidate consume following slots and hides overflow", () => {
    const cells = packCandidateSlots(
      [
        { text: "非常长的候选词语", indexLabel: "1" },
        { text: "她", indexLabel: "2" },
        { text: "它", indexLabel: "3" },
        { text: "其他", indexLabel: "4" },
        { text: "第五个", indexLabel: "5" },
      ],
      measurement,
    );
    expect(cells.map((cell) => cell.candidateIndex)).toEqual([0, 1, 2]);
    expect(cells[0]?.span).toBe(2);
    // Slot occupancy stays contiguous and totals four.
    expect(cells.reduce((sum, cell) => sum + cell.span, 0)).toBe(4);
  });

  it("includes the optional default badge width", () => {
    const withoutBadge = packCandidateSlots(
      [{ text: "候选词候选词语", indexLabel: "1" }],
      measurement,
    );
    const withBadge = packCandidateSlots(
      [{ text: "候选词候选词语", indexLabel: "1", badge: "D" }],
      measurement,
    );
    expect(withoutBadge[0]?.span).toBe(1);
    expect(withBadge[0]?.span).toBe(2);
  });

  it("returns four empty slots when nothing is available", () => {
    expect(
      packCandidateSlots([], measurement).map((cell) => cell.candidateIndex),
    ).toEqual([null, null, null, null]);
  });
});
