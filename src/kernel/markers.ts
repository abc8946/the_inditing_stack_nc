import type { MarkerInfo } from "./types";

const MARKER_PATTERN = /⟦⟦[\s\S]*?⟧⟧|⟦TS⟧/g;

/**
 * Markers are inline metadata. They stay in the frame text (so they can be
 * committed with the text) but are excluded from tokens and pinyin matching.
 *
 * V1 only recognizes the marker formats already agreed in the contract.
 */
export function findMarkers(text: string): MarkerInfo[] {
  const result: MarkerInfo[] = [];
  for (const match of text.matchAll(MARKER_PATTERN)) {
    const value = match[0];
    const start = match.index ?? 0;
    result.push({
      start,
      end: start + value.length,
      text: value,
      kind: value === "⟦TS⟧" ? "bookmark" : "marker",
    });
  }
  return result;
}

export function overlapsMarker(
  start: number,
  end: number,
  markers: readonly MarkerInfo[],
): boolean {
  return markers.some((marker) => start < marker.end && end > marker.start);
}
