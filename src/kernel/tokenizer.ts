import { findMarkers, overlapsMarker } from "./markers";
import type { Gap, MarkerInfo, Token, TokenizeOptions } from "./types";

interface CodePointRange {
  start: number;
  end: number;
  char: string;
}

interface Range {
  start: number;
  end: number;
}

const PROTECTABLE_CHARACTER = /[\p{Script=Han}A-Za-z]/u;
/**
 * Word-token characters in the V2 model: Han, ASCII Latin letters and ASCII
 * digits only. Every other code point (including full-width letters/digits,
 * accented Latin, kana, Hangul, Cyrillic, Arabic, emoji and punctuation) is a
 * symbol and is grouped into symbol tokens (`gaps` in the legacy shape).
 */
const WORD_CHARACTER = /[\p{Script=Han}A-Za-z0-9]/u;

let cachedSegmenter: Intl.Segmenter | null | undefined;

function getSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) {
    return cachedSegmenter;
  }
  try {
    cachedSegmenter = new Intl.Segmenter("zh-Hans", { granularity: "word" });
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

export function splitCodePoints(text: string): CodePointRange[] {
  const result: CodePointRange[] = [];
  let offset = 0;
  for (const char of text) {
    result.push({ start: offset, end: offset + char.length, char });
    offset += char.length;
  }
  return result;
}

function subtractRanges(ranges: readonly Range[], excluded: readonly Range[]): Range[] {
  if (excluded.length === 0) {
    return ranges.map((range) => ({ ...range }));
  }

  const sortedExcluded = [...excluded].sort((a, b) => a.start - b.start);
  const result: Range[] = [];

  for (const range of ranges) {
    let cursor = range.start;
    for (const excludedRange of sortedExcluded) {
      if (excludedRange.end <= cursor) {
        continue;
      }
      if (excludedRange.start >= range.end) {
        break;
      }
      if (excludedRange.start > cursor) {
        const end = Math.min(excludedRange.start, range.end);
        if (end > cursor) {
          result.push({ start: cursor, end });
        }
      }
      cursor = Math.max(cursor, Math.min(excludedRange.end, range.end));
    }
    if (cursor < range.end) {
      result.push({ start: cursor, end: range.end });
    }
  }

  return result;
}

function rawWordRanges(text: string): Range[] {
  const segmenter = getSegmenter();
  if (!segmenter) {
    // Basic fallback for environments without Intl.Segmenter.
    return splitCodePoints(text)
      .filter((unit) => WORD_CHARACTER.test(unit.char))
      .map((unit) => ({ start: unit.start, end: unit.end }));
  }

  const ranges: Range[] = [];
  for (const segment of segmenter.segment(text)) {
    if (!segment.isWordLike) {
      continue;
    }
    // Intl's word-like classification includes many scripts and full-width
    // forms that are not word characters in our Chinese-creation model.
    // Keep only maximal runs of Han/ASCII-letter/ASCII-digit characters.
    const allowedRuns: Range[] = [];
    let runStart: number | null = null;
    let offset = segment.index;
    for (const char of segment.segment) {
      const charStart = offset;
      const charEnd = offset + char.length;
      offset = charEnd;
      if (WORD_CHARACTER.test(char)) {
        if (runStart === null) {
          runStart = charStart;
        }
      } else if (runStart !== null) {
        allowedRuns.push({ start: runStart, end: charStart });
        runStart = null;
      }
    }
    if (runStart !== null) {
      allowedRuns.push({ start: runStart, end: offset });
    }

    for (const run of allowedRuns) {
      // A mixed allowed run may contain several Han words and/or an ASCII
      // word. Re-run the word segmenter on the allowed-only substring so the
      // token boundaries stay language-aware; fall back to the whole run if
      // the segmenter reports nothing usable.
      const runText = text.slice(run.start, run.end);
      let refined = false;
      for (const sub of segmenter.segment(runText)) {
        if (!sub.isWordLike) {
          continue;
        }
        const subStart = run.start + sub.index;
        const subEnd = subStart + sub.segment.length;
        if (subEnd > subStart) {
          ranges.push({ start: subStart, end: subEnd });
          refined = true;
        }
      }
      if (!refined && run.end > run.start) {
        ranges.push({ start: run.start, end: run.end });
      }
    }
  }
  return ranges;
}

function protectedRanges(
  text: string,
  cursor: number,
  protectCount: number,
  markers: readonly MarkerInfo[],
  anchor: "cursor" | "tail",
): Range[] {
  if (protectCount <= 0) {
    return [];
  }

  const result: Range[] = [];
  const units = splitCodePoints(text);

  // The state runtime anchors protection at the frame tail: the last
  // up-to-four protectable characters stay single-character tokens (and are
  // the only characters without an underline). It must not slide with cursor
  // movement; stable tokens make the T movement unit predictable and the
  // display stable. Legacy keeps the old cursor-left anchor.
  for (let index = units.length - 1; index >= 0 && result.length < protectCount; index -= 1) {
    const unit = units[index];
    if (!unit) {
      continue;
    }
    if (anchor === "cursor" && unit.end > cursor) {
      continue;
    }
    if (overlapsMarker(unit.start, unit.end, markers)) {
      continue;
    }
    if (!PROTECTABLE_CHARACTER.test(unit.char)) {
      continue;
    }
    result.push({ start: unit.start, end: unit.end });
  }

  return result.sort((a, b) => a.start - b.start);
}

function splitAroundForcedRanges(
  range: Range,
  forced: readonly Range[],
): { normal: Range[]; forced: Range[] } {
  const normal: Range[] = [];
  const used: Range[] = [];
  let cursor = range.start;

  for (const forcedRange of forced) {
    if (forcedRange.end <= range.start || forcedRange.start >= range.end) {
      continue;
    }
    if (forcedRange.start > cursor) {
      normal.push({
        start: cursor,
        end: Math.min(forcedRange.start, range.end),
      });
    }
    used.push(forcedRange);
    cursor = Math.max(cursor, Math.min(forcedRange.end, range.end));
  }

  if (cursor < range.end) {
    normal.push({ start: cursor, end: range.end });
  }

  return { normal, forced: used };
}

/**
 * Build token/gap ranges for the frame.
 *
 * Token/gap itself does not depend on the editing mode. The mode only chooses
 * navigation/deletion units in Session. Protection (normal mode only) is
 * anchored at the frame tail and promotes the last up-to-four Han/Latin
 * characters to single-character tokens; moving the cursor does not change
 * those tokens or the underline display.
 */
export function tokenizeText(text: string, options: TokenizeOptions): {
  tokens: Token[];
  gaps: Gap[];
  markers: MarkerInfo[];
} {
  const markers = findMarkers(text);
  const markerRanges = markers.map((marker) => ({ start: marker.start, end: marker.end }));

  const rawTokens = subtractRanges(rawWordRanges(text), markerRanges);

  const forced =
    options.errorMode === "normal"
      ? protectedRanges(
          text,
          options.cursor,
          options.protectCount,
          markers,
          options.protectAnchor ?? "cursor",
        )
      : [];

  const normalRanges: Range[] = [];

  for (const tokenRange of rawTokens) {
    const split = splitAroundForcedRanges(tokenRange, forced);
    normalRanges.push(...split.normal);
  }

  const tokens: Token[] = [];

  for (const range of normalRanges) {
    if (range.end > range.start) {
      tokens.push({
        start: range.start,
        end: range.end,
        text: text.slice(range.start, range.end),
        forcedByProtection: false,
      });
    }
  }

  // A protected character is normally inside a word-like segment. If the
  // segmenter classified a lone protected character as a gap, still force it.
  for (const forcedRange of forced) {
    tokens.push({
      start: forcedRange.start,
      end: forcedRange.end,
      text: text.slice(forcedRange.start, forcedRange.end),
      forcedByProtection: true,
    });
  }

  tokens.sort((a, b) => a.start - b.start || a.end - b.end);

  // Remove any accidental overlap (should not happen with the split above).
  const deduped: Token[] = [];
  let lastEnd = -1;
  for (const token of tokens) {
    if (token.start < lastEnd) {
      continue;
    }
    deduped.push(token);
    lastEnd = token.end;
  }

  const gaps: Gap[] = [];
  let gapStart = 0;
  for (const token of deduped) {
    if (token.start > gapStart) {
      gaps.push({
        start: gapStart,
        end: token.start,
        text: text.slice(gapStart, token.start),
      });
    }
    gapStart = Math.max(gapStart, token.end);
  }
  if (gapStart < text.length) {
    gaps.push({
      start: gapStart,
      end: text.length,
      text: text.slice(gapStart),
    });
  }

  return { tokens: deduped, gaps, markers };
}
