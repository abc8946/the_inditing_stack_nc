/**
 * Grapheme-cluster boundary helpers.
 *
 * The editor's default character unit is the user-perceived character
 * (grapheme cluster), not a UTF-16 code unit or even a Unicode code point.
 * Cursors and selections stay at UTF-16 offsets, but all character movement
 * and deletion goes through these helpers so emoji ZWJ sequences, combining
 * marks and other multi-code-point clusters behave as one character.
 */

interface GraphemeSegmenter {
  segment(input: string): Iterable<{ index: number; segment: string }>;
}

let cachedSegmenter: GraphemeSegmenter | null | undefined;

function getGraphemeSegmenter(): GraphemeSegmenter | null {
  if (cachedSegmenter !== undefined) {
    return cachedSegmenter;
  }
  try {
    const Segmenter = (
      Intl as unknown as {
        Segmenter?: new (
          locales?: string | string[],
          options?: { granularity: "grapheme" },
        ) => GraphemeSegmenter;
      }
    ).Segmenter;
    cachedSegmenter = Segmenter
      ? new Segmenter("zh-Hans", { granularity: "grapheme" })
      : null;
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

/**
 * Return all grapheme boundaries of `text`, starting with 0 and ending with
 * `text.length`. Always sorted and deduplicated.
 */
export function graphemeBoundaries(text: string): number[] {
  const boundaries: number[] = [0];
  const segmenter = getGraphemeSegmenter();
  let usedSegmenter = false;
  if (segmenter) {
    try {
      for (const segment of segmenter.segment(text)) {
        if (segment.index > 0) {
          boundaries.push(segment.index);
        }
      }
      usedSegmenter = true;
    } catch {
      // Fall through to the code-point fallback below.
      boundaries.length = 1;
    }
  }
  if (!usedSegmenter) {
    let offset = 0;
    for (const char of text) {
      offset += char.length;
      boundaries.push(offset);
    }
    // The loop above already includes text.length for non-empty strings.
    if (text.length === 0) {
      return [0];
    }
  }
  if (boundaries[boundaries.length - 1] !== text.length) {
    boundaries.push(text.length);
  }
  // Deduplicate defensively (some segmenters may repeat end offsets).
  return boundaries.filter((value, index) => index === 0 || value !== boundaries[index - 1]);
}

export function isGraphemeBoundary(text: string, position: number): boolean {
  if (position <= 0 || position >= text.length) {
    return true;
  }
  return graphemeBoundaries(text).includes(position);
}

/**
 * Snap an arbitrary UTF-16 offset to a grapheme boundary.
 * `bias` chooses the boundary before or after an offset inside a cluster.
 */
export function snapToGraphemeBoundary(
  text: string,
  position: number,
  bias: "previous" | "next" = "previous",
): number {
  const clamped = Math.max(0, Math.min(text.length, Math.trunc(position)));
  if (clamped <= 0 || clamped >= text.length) {
    return clamped;
  }
  const boundaries = graphemeBoundaries(text);
  if (boundaries.includes(clamped)) {
    return clamped;
  }
  if (bias === "previous") {
    let previous = 0;
    for (const boundary of boundaries) {
      if (boundary < clamped) {
        previous = boundary;
      } else {
        break;
      }
    }
    return previous;
  }
  for (const boundary of boundaries) {
    if (boundary > clamped) {
      return boundary;
    }
  }
  return text.length;
}

/** Previous grapheme boundary before `position` (or 0 at the start). */
export function previousGraphemeBoundary(text: string, position: number): number {
  if (position <= 0) {
    return 0;
  }
  const clamped = Math.min(text.length, position);
  const boundaries = graphemeBoundaries(text);
  for (let index = boundaries.length - 1; index >= 0; index -= 1) {
    const boundary = boundaries[index];
    if (boundary !== undefined && boundary < clamped) {
      return boundary;
    }
  }
  return 0;
}

/** Next grapheme boundary after `position` (or text.length at the end). */
export function nextGraphemeBoundary(text: string, position: number): number {
  if (position >= text.length) {
    return text.length;
  }
  const clamped = Math.max(0, position);
  const boundaries = graphemeBoundaries(text);
  for (const boundary of boundaries) {
    if (boundary > clamped) {
      return boundary;
    }
  }
  return text.length;
}

/**
 * Advance by whole grapheme clusters, never crossing `limit`. `count` may be
 * positive (forward) or negative (backward). Mirrors the old
 * `advanceCodePoints` helper used by high-miss overwrite consumption, but on
 * grapheme boundaries.
 */
export function advanceGraphemes(
  text: string,
  position: number,
  count: number,
  limit: number,
): number {
  let cursor = Math.max(0, Math.min(text.length, position));
  const clampedLimit = Math.max(0, Math.min(text.length, limit));
  let remaining = Math.abs(Math.trunc(count));
  const forward = count >= 0;
  while (remaining > 0) {
    if (forward) {
      if (cursor >= clampedLimit) {
        break;
      }
      const next = Math.min(nextGraphemeBoundary(text, cursor), clampedLimit);
      if (next === cursor) {
        break;
      }
      cursor = next;
    } else {
      const previous = previousGraphemeBoundary(text, cursor);
      if (previous === cursor || previous < clampedLimit) {
        cursor = Math.max(previous, clampedLimit);
        break;
      }
      cursor = previous;
    }
    remaining -= 1;
  }
  return cursor;
}

/** Grapheme ranges covering the whole text, in UTF-16 offsets. */
export function graphemeRanges(
  text: string,
): Array<{ start: number; end: number; text: string }> {
  const boundaries = graphemeBoundaries(text);
  const ranges: Array<{ start: number; end: number; text: string }> = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (start !== undefined && end !== undefined && end > start) {
      ranges.push({ start, end, text: text.slice(start, end) });
    }
  }
  return ranges;
}
