export type ErrorMode = "normal" | "high";
export type EditMode = "token" | "character";
export type BackspaceSuite = "token-boundary" | "character" | "range-overwrite";
export type ReplacementKind = "normal" | "alias";

export interface MarkerInfo {
  start: number;
  end: number;
  text: string;
  kind: "marker" | "bookmark";
}

export interface ReplacementItem {
  /** Normalized pinyin key, e.g. "zhang,san". */
  key: string;
  /** Normalized syllables, e.g. ["zhang", "san"]. */
  syllables: readonly string[];
  /** Ordered Chinese candidates. */
  targets: readonly string[];
  kind: ReplacementKind;
  /** Configuration order, used as tie-breaker. */
  order: number;
  /** Authoritative raw match name from the new config format. */
  sourceText?: string;
  /** Managed (raw Chinese) config: per-anchor declared state for normal items. */
  anchors?: readonly { text: string; enabled: boolean; implicit: boolean }[];
  /** Managed config aliases: enabled / implicit state from # / _ prefixes. */
  enabled?: boolean;
  implicit?: boolean;
}

export interface BubblePlacement {
  /** 0..2 = the three fixed bubble rows (advanced mode only). */
  row: 0 | 1 | 2;
  /** Horizontal position in CSS pixels relative to the bubble layout area. */
  x: number;
  color?: string;
}

export interface BubbleEntryInfo {
  identity: string;
  kind: "normal" | "alias";
  /** Authoritative canonical raw text (prefix stripped). */
  text: string;
  /** Word displayed on a bubble: anchor text, or alias current default. */
  target: string;
  enabled: boolean;
  implicit: boolean;
  itemKey: string;
  targets: readonly string[];
  defaultTargetIndex: number;
}

export interface ReplacementConfig {
  items: readonly ReplacementItem[];
  /** True for the new raw Chinese format; false for legacy pinyin-key configs. */
  managedActivation?: boolean;
}

export interface PinyinChar {
  char: string;
  syllable: string;
  /** UTF-16 offsets in the source text. */
  start: number;
  end: number;
}

export interface ReplacementMatch {
  id: string;
  item: ReplacementItem;
  start: number;
  end: number;
  text: string;
}

export interface Token {
  start: number;
  end: number;
  text: string;
  /** True when this token was forced by the four-character protection window. */
  forcedByProtection: boolean;
}

export interface Gap {
  start: number;
  end: number;
  text: string;
}

export interface FenceInfo {
  /** Start of the fence range in frame text. */
  start: number;
  state: "open" | "window";
}

/** A half-open [start, end) range over UTF-16 offsets in the frame text. */
export interface TextRange {
  start: number;
  end: number;
}

/**
 * Runtime state of the closed high-miss processing window (the fence/window
 * lifecycle object). The window always extends from its fence start to the
 * current end of the frame while it is active.
 *
 * The old-draft ranges are characters marked by strikethrough for overwrite;
 * they remain in the text until they are overwritten or the window is
 * finalized. `overwriteStarted` is kept separately because it must remain true
 * even after the last old character has been consumed.
 */
export interface HighMissWindowY1Info {
  /** True after the first arrow press in the window. */
  active: boolean;
  /** The side chosen by the first arrow as the retained side. */
  keptSide: "left" | "right" | null;
  /** Current window boundary position in UTF-16 offsets, or null. */
  boundary: number | null;
}

export interface HighMissWindowInfo {
  oldDraftRanges: TextRange[];
  overwriteStarted: boolean;
  /** Y1 boundary state: available only before Backspace starts overwrite. */
  y1: HighMissWindowY1Info;
}

/**
 * One row of the candidate display queue. The kernel owns which matches and
 * which targets are shown; the UI owns layout and pixels.
 */
export interface CandidateQueueRow {
  slot: "A" | "B" | "C";
  match: ReplacementMatch;
  /** Candidate order is the configured target order, not the Up cycle. */
  candidates: readonly string[];
  defaultTarget: string;
  /** Index in candidates, or -1 when the default is not configured. */
  defaultTargetIndex: number;
  /** Only the focused A row can carry an Up-selected target. */
  selectedTargetIndex: number | null;
}

export interface FocusCandidateInfo {
  match: ReplacementMatch;
  /** Target used by Down when Up has not selected anything. */
  defaultTarget: string;
  /** Target selected by the latest Up, or null if Up was not pressed. */
  selectedTarget: string | null;
  /** Target index in item.targets for selectedTarget, or null. */
  selectedTargetIndex: number | null;
  /**
   * Candidate cycle order implied by the current default. The next Up from the
   * default state selects cycleOrder[0].
   */
  cycleOrder: readonly string[];
}

export interface AliasItemInfo {
  key: string;
  targets: readonly string[];
  defaultTarget: string;
  defaultIndex: number;
}

export interface SessionState {
  text: string;
  cursor: number;
  selectionAnchor: number | null;
  errorMode: ErrorMode;
  editMode: EditMode;
  backspaceSuite: BackspaceSuite;
  /** V12 optional inversion of Backspace and Ctrl+Backspace roles. */
  backspaceInverted?: boolean;
  fence: FenceInfo | null;
  /** Present only while the fence is in the closed "window" state. */
  window: HighMissWindowInfo | null;
  matches: readonly ReplacementMatch[];
  focusMatchId: string | null;
  candidateTargetIndex: number | null;
  aliasDefault: string | null;
  /** V12 alias items with their effective default word (for pinned bubbles). */
  aliasItems?: readonly AliasItemInfo[];
  /** V12 workspace-ordered alias keys pinned to the function-panel bubble tray. */
  pinnedAliases?: readonly string[];
  /** Bubble v2 persistent layout and switches. */
  bubbleLayout?: Readonly<Record<string, BubblePlacement>>;
  implicitMatchesEnabled?: boolean;
  highMissAutoReplaceEnabled?: boolean;
  bubbleEntries?: readonly BubbleEntryInfo[];
  managedActivation?: boolean;
  appendTrailingNewline: boolean;
  /** True between beginCommit() and finishCommit()/cancelCommit(). */
  commitPending: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export interface CommitResult {
  /** Committed frame content without the configured trailing newline. */
  text: string;
  /** Exact text the caller should insert into the target editor. */
  insertedText: string;
  withNewline: boolean;
}

export type EnterResult =
  | { kind: "commit"; commit: CommitResult }
  | { kind: "fence-cancelled" }
  | { kind: "window-closed" }
  | { kind: "noop" };

export interface SessionOptions {
  config?: string | unknown;
  errorMode?: ErrorMode;
  editMode?: EditMode;
  backspaceSuite?: BackspaceSuite;
  appendTrailingNewline?: boolean;
  protectCount?: number;
}

export interface TokenizeOptions {
  errorMode: ErrorMode;
  cursor: number;
  protectCount: number;
  /**
   * Where the protected window is anchored. The state runtime uses "tail"
   * so protection never slides with cursor movement; legacy defaults to
   * "cursor" (the old cursor-left behaviour).
   */
  protectAnchor?: "cursor" | "tail";
}
