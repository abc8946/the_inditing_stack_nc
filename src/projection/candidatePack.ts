export interface CandidatePackItem {
  text: string;
  /** Display number from the configured target order, e.g. "1". */
  indexLabel: string;
  /** Optional badge such as the D alias-default marker. */
  badge?: string;
}

export interface CandidatePackMeasurement {
  measureText(text: string, kind: "word" | "index" | "badge"): number;
  /** One 12ch table column. */
  columnWidth: number;
  /** Left + right cell padding. */
  horizontalPadding: number;
  indexGap: number;
  badgeGap: number;
  /** Small slack so canvas and DOM hinting do not cause clipping. */
  slack?: number;
}

export interface PackedCandidateSlot {
  /** Zero-based grid slot where this candidate (or empty cell) starts. */
  slot: number;
  /** Number of 12ch columns occupied by the candidate or empty cell. */
  span: number;
  /** Index into the candidate list, or null for an empty slot. */
  candidateIndex: number | null;
}

/**
 * Pack candidates into four fixed table slots. A candidate's content may
 * consume multiple slots when needed; candidates that no longer fit are
 * hidden (never truncated or scrolled). Empty slots remain explicitly visible.
 */
export function packCandidateSlots(
  candidates: readonly CandidatePackItem[],
  measurement: CandidatePackMeasurement,
  slots = 4,
): PackedCandidateSlot[] {
  if (slots <= 0) {
    return [];
  }

  const cells: PackedCandidateSlot[] = [];
  let cursor = 0;
  const slack = measurement.slack ?? 2;

  for (let index = 0; index < candidates.length && cursor < slots; index += 1) {
    const candidate = candidates[index];
    if (!candidate) {
      continue;
    }

    const required =
      measurement.horizontalPadding +
      measurement.measureText(candidate.indexLabel, "index") +
      measurement.indexGap +
      measurement.measureText(candidate.text, "word") +
      (candidate.badge
        ? measurement.badgeGap + measurement.measureText(candidate.badge, "badge")
        : 0) +
      slack;
    const span = Math.max(1, Math.ceil(required / measurement.columnWidth));

    if (span > slots - cursor) {
      continue;
    }

    cells.push({ slot: cursor, span, candidateIndex: index });
    cursor += span;
  }

  while (cursor < slots) {
    cells.push({ slot: cursor, span: 1, candidateIndex: null });
    cursor += 1;
  }

  return cells;
}
