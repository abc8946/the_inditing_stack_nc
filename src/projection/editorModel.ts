import type { FormalView } from "./formalView";
import type { TextRange } from "../kernel";

export type EditorTokenTone = "a" | "b";

interface EditorSegmentBase {
  start: number;
  end: number;
  text: string;
}

export interface EditorTokenSegment extends EditorSegmentBase {
  kind: "token";
  tone: EditorTokenTone | null;
  /** Protection characters keep their token boundary but draw no underline. */
  protected: boolean;
}

export interface EditorGapSegment extends EditorSegmentBase {
  kind: "gap";
}

export type EditorSegment = EditorTokenSegment | EditorGapSegment;

export interface EditorHitRange extends TextRange {
  id: string;
  /** True for the current focus match. */
  focus: boolean;
  /** Ordinary entries are anchors (highlight + right-click); aliases own the candidate UI. */
  kind: "normal" | "alias";
}

export interface EditorFenceRange extends TextRange {
  state: "open" | "window";
}

/**
 * Display-only model for the editor surface. Ranges are UTF-16 offsets into
 * view.state.text. No business rule (scanning, candidates, fence lifetime) is
 * recomputed here.
 */
export interface EditorModel {
  text: string;
  segments: EditorSegment[];
  hits: EditorHitRange[];
  fence: EditorFenceRange | null;
  oldDraftRanges: TextRange[];
  cursorInFence: boolean;
}

/**
 * Build foreground token/gap segments and background role ranges. Token tone
 * alternates only for visible underlines, so a protected low-error character
 * does not consume a tone slot.
 */
export function buildEditorModel(view: FormalView): EditorModel {
  const segments: Array<{ segment: EditorSegment; order: number }> = [];
  let toneIndex = 0;
  const aliasDefaults = new Map(
    (view.state.aliasItems ?? []).map((item) => [item.key, item.defaultTarget]),
  );

  for (const token of view.tokens) {
    const protectedToken = token.forcedByProtection;
    const tone: EditorTokenTone | null = protectedToken
      ? null
      : toneIndex++ % 2 === 0
        ? "a"
        : "b";
    segments.push({
      order: token.start,
      segment: {
        kind: "token",
        start: token.start,
        end: token.end,
        text: token.text,
        tone,
        protected: protectedToken,
      },
    });
  }

  for (const gap of view.gaps) {
    segments.push({
      order: gap.start,
      segment: {
        kind: "gap",
        start: gap.start,
        end: gap.end,
        text: gap.text,
      },
    });
  }

  segments.sort((left, right) => {
    return left.order - right.order || left.segment.end - right.segment.end;
  });

  const hits: EditorHitRange[] = view.state.matches
    .map((match) => ({
      start: match.start,
      end: match.end,
      id: match.id,
      kind: match.item.kind,
      // V12: an alias whose current text already equals its effective default
      // word is not highlighted as a pending replacement focus.
      focus:
        match.item.kind === "alias" &&
        match.id === view.state.focusMatchId &&
        !(
          match.item.kind === "alias" &&
          aliasDefaults.get(match.item.key) === match.text
        ),
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end);

  let fence: EditorFenceRange | null = null;
  if (view.fenceRange && view.state.fence) {
    fence = {
      start: view.fenceRange.start,
      end: view.fenceRange.end,
      state: view.state.fence.state,
    };
  }

  return {
    text: view.state.text,
    segments: segments.map((entry) => entry.segment),
    hits,
    fence,
    oldDraftRanges: view.oldDraftRanges.map((range) => ({ ...range })),
    cursorInFence: view.cursorInFence,
  };
}
