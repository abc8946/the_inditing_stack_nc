import type {
  PinyinChar,
  ReplacementConfig,
  ReplacementItem,
  ReplacementMatch,
} from "./types";

interface TrieNode {
  children: Map<string, TrieNode>;
  item: ReplacementItem | null;
}

function createNode(): TrieNode {
  return { children: new Map(), item: null };
}

/**
 * Internal pinyin index.
 *
 * The public contract only requires persistent pinyin entries; the concrete
 * index is an implementation detail. A syllable trie gives deterministic
 * longest-match-at-current-position behavior and avoids scanning every
 * configuration key at every character.
 */
export class ReplacementIndex {
  private readonly root: TrieNode;
  readonly items: readonly ReplacementItem[];

  constructor(config: ReplacementConfig) {
    this.root = createNode();
    this.items = config.items;

    for (const item of config.items) {
      let node = this.root;
      for (const syllable of item.syllables) {
        let child = node.children.get(syllable);
        if (!child) {
          child = createNode();
          node.children.set(syllable, child);
        }
        node = child;
      }
      node.item = item;
    }
  }

  /**
   * Find this position's longest configured pinyin sequence.
   * Returns null when no key starts at `startIndex`.
   */
  matchAt(
    stream: readonly PinyinChar[],
    startIndex: number,
  ): { item: ReplacementItem; syllableCount: number } | null {
    let node: TrieNode | undefined = this.root;
    let best: { item: ReplacementItem; syllableCount: number } | null = null;

    for (let index = startIndex; index < stream.length; index += 1) {
      const syllable = stream[index]?.syllable;
      if (syllable === undefined) {
        break;
      }

      node = node?.children.get(syllable);
      if (!node) {
        break;
      }

      if (node.item) {
        best = {
          item: node.item,
          syllableCount: index - startIndex + 1,
        };
      }
    }

    return best;
  }
}

/**
 * Scan a frame's runtime pinyin stream.
 *
 * Implementation policy (not stored in the external contract):
 * - scan left-to-right;
 * - at each position choose the longest configured sequence;
 * - consume the matched syllables and continue, so returned segments do not
 *   overlap;
 * - equal-length alternatives are impossible because normalized keys are
 *   unique.
 *
 * Matches may span punctuation, gaps, newlines and markers because those
 * characters do not contribute entries to the pinyin stream. The returned
 * start/end span the full text between the first and last matched Han
 * character.
 */
export function scanPinyin(
  text: string,
  stream: readonly PinyinChar[],
  index: ReplacementIndex,
): ReplacementMatch[] {
  const matches: ReplacementMatch[] = [];
  let cursor = 0;

  while (cursor < stream.length) {
    const found = index.matchAt(stream, cursor);
    if (!found) {
      cursor += 1;
      continue;
    }

    const last = stream[cursor + found.syllableCount - 1];
    const first = stream[cursor];
    if (!first || !last) {
      cursor += 1;
      continue;
    }

    const start = first.start;
    const end = last.end;
    const matchText = text.slice(start, end);

    matches.push({
      id: `${found.item.key}:${start}-${end}`,
      item: found.item,
      start,
      end,
      text: matchText,
    });

    cursor += found.syllableCount;
  }

  return matches;
}
