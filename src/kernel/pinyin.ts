import { pinyin } from "pinyin-pro";
import { findMarkers } from "./markers";
import type { PinyinChar } from "./types";

const TONE_MARKS = /[\u0300-\u036f]/g;

/**
 * Canonical form for both configured pinyin keys and runtime pinyin:
 * lower-case, no tone marks, no tone digits, ü represented as v.
 *
 * The runtime side uses pinyin-pro's `v: true` output. Normalizing both sides
 * keeps hand-written configuration compatible with either ü or v spelling.
 */
export function normalizePinyinSyllable(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[ǖǘǚǜü]/g, "v")
      .replace(/u:/g, "v")
      .replace(/[1-5]/g, "")
      .normalize("NFD")
      .replace(TONE_MARKS, "")
      .replace(/[^a-z]/g, "")
  );
}

/**
 * Build the runtime pinyin stream for a frame.
 *
 * Only Han characters participate. Punctuation, Latin letters, newlines and
 * markers are deliberately skipped; this is what makes pinyin matching span
 * gaps, punctuation and line breaks as required by the frozen contract.
 *
 * pinyin-pro is asked to process the whole text so contextual polyphone
 * choices (e.g. 重庆) are based on the full frame.
 */
export function buildPinyinStream(text: string): PinyinChar[] {
  if (text.length === 0) {
    return [];
  }

  // Markers are inline metadata and must not contribute pinyin characters.
  // Masking them with spaces preserves all UTF-16 offsets while leaving the
  // surrounding Han context stable enough for pinyin-pro.
  let masked = text;
  for (const marker of findMarkers(text)) {
    masked =
      masked.slice(0, marker.start) +
      " ".repeat(marker.end - marker.start) +
      masked.slice(marker.end);
  }

  const chars = pinyin(masked, {
    type: "all",
    toneType: "none",
    v: true,
  });

  const stream: PinyinChar[] = [];
  let offset = 0;

  for (const item of chars) {
    const start = offset;
    const end = start + item.origin.length;
    offset = end;

    if (!item.isZh || item.pinyin.length === 0) {
      continue;
    }

    const syllable = normalizePinyinSyllable(item.pinyin);
    if (syllable.length === 0) {
      continue;
    }

    stream.push({
      char: item.origin,
      syllable,
      start,
      end,
    });
  }

  return stream;
}
