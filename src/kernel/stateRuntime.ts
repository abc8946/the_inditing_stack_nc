import { parseReplacementConfig } from "./config";
import { EventDispatcher, type DispatchReport } from "./eventDispatcher";
import {
  advanceGraphemes as advanceCodePoints,
  graphemeBoundaries,
  nextGraphemeBoundary as nextCodePointBoundary,
  previousGraphemeBoundary as previousCodePointBoundary,
} from "./graphemes";
import { buildPinyinStream } from "./pinyin";
import { ReplacementIndex, scanPinyin } from "./scanner";
import { registerStateMachineHandlers, STATE_HANDLER_IDS } from "./stateHandlers";
import { tokenizeText } from "./tokenizer";
import type {
  BackspaceSuite,
  CandidateQueueRow,
  CommitResult,
  EditMode,
  ErrorMode,
  FocusCandidateInfo,
  PinyinChar,
  ReplacementConfig,
  ReplacementItem,
  ReplacementMatch,
  TextRange,
} from "./types";

export type RunMode = "T" | "E";

/** V2 movement/selection granularity selected by the visible edit mode. */
export type StateUnit = "char" | "token";

export type StateElementKind = "token" | "gap";

/**
 * A leaf element of the target container model.
 * The frame text is authoritative; start/end are UTF-16 offsets into it.
 * There is intentionally no owner field on elements.
 */
export interface StateElement {
  kind: StateElementKind;
  start: number;
  end: number;
  /** Compatibility flag from the current tokenizer; target protection containers come later. */
  forcedByProtection?: boolean;
}

export type ContainerKind =
  | "token"
  | "gap"
  | "group"
  | "window-group"
  | "fence"
  | "sentinel"
  | "selection";

export type FenceLifecycle = "open" | "window" | "closed";

/** D4 containers hold leaf elements directly; no nested containers. */
export interface StateContainer {
  kind: ContainerKind;
  elements: StateElement[];
  /** Optional container-specific behavior; dispatcher/handlers are layered later. */
  ops?: StateContainerOps;
  lifecycle?: FenceLifecycle;
  /** High-miss fence/window start (UTF-16 offset) when known. */
  fenceStart?: number;
  /** Diagnostics only; not a business identity requirement. */
  id?: string;
}

export interface ElementFocus {
  container: StateContainer;
  elementIndex: number;
}

interface ElementRef {
  container: StateContainer;
  element: StateElement;
}

interface SerializedContainer {
  kind: ContainerKind;
  elements: StateElement[];
  ops?: StateContainerOps;
  lifecycle?: FenceLifecycle;
  fenceStart?: number;
  id?: string;
}

interface WindowY1State {
  active: boolean;
  keptSide: "left" | "right" | null;
  boundary: number | null;
}

interface RuntimeSnapshot {
  text: string;
  cursor: number;
  selectionAnchor: number | null;
  mode: RunMode;
  /** Editor semantics that must travel with an undo snapshot. */
  settings: Pick<
    RuntimeSettings,
    | "errorMode"
    | "editMode"
    | "backspaceSuite"
    | "backspaceInverted"
    | "entryReplaceEnabled"
    | "y1Enabled"
    | "retokenizeOnExit"
    | "protectCount"
    | "aliasDefaults"
  >;
  containers: SerializedContainer[];
  activeContainerIndex: number | null;
  focus: { containerIndex: number; elementIndex: number } | null;
  matches: ReplacementMatch[];
  focusMatchId: string | null;
  candidateTargetIndex: number | null;
  aliasDefault: string | null;
  windowOldDraftRanges: TextRange[];
  windowOverwriteStarted: boolean;
  windowY1: WindowY1State;
}

export type EntryCause = "text-input" | "mouse" | "selection-replace" | "program";

export type ExitCause =
  | "arrow"
  | "backspace"
  | "delete"
  | "mouse"
  | "explicit"
  | "mode-change"
  | "commit";

export type FallEAction = "noop" | "replace-focused-element";

export interface RuntimeSettings {
  /** Global user switch: default true, only gates destructive token replacement. */
  entryReplaceEnabled: boolean;
  /** Append a trailing newline to insertedText on commit. */
  appendTrailingNewline: boolean;
  /** Compatibility tokenizer protection count (normal mode only). */
  protectCount: number;
  /** Low/high error mode; high mode owns a tail sentinel. */
  errorMode: ErrorMode;
  /** T Backspace/Delete unit; range-overwrite window semantics are still pending. */
  backspaceSuite: BackspaceSuite;
  /** V12: swap Backspace and Ctrl+Backspace roles (default false). */
  backspaceInverted: boolean;
  /**
   * Independent Y1 arrow-boundary switch for high-miss windows. Legacy
   * `range-overwrite` suite users keep Y1 enabled implicitly for compatibility;
   * the V2 Ctrl+Backspace/Delete range trigger does not depend on this flag.
   */
  y1Enabled: boolean;
  /** Token mode uses T/E; character mode is the independent character editor. */
  editMode: EditMode;
  /** Re-tokenize ordinary containers when leaving E (fence/window E exits skip it). */
  retokenizeOnExit: boolean;
  /** V12: per-alias persisted default targets (fallback: pronoun/ta/first target). */
  aliasDefaults: Record<string, string>;
  /** V12: alias keys pinned as bubbles on the function-panel tray, in order. */
  pinnedAliases: string[];
  /** Bubble v2 persistent panel layout, keyed by stable entry identity. */
  bubbleLayout: Record<string, import("./types").BubblePlacement>;
  /** Workspace-wide gate for entries declared implicit with the `_` prefix. */
  implicitMatchesEnabled: boolean;
  /** High-miss window normal-end auto replacement toggle (default true). */
  highMissAutoReplaceEnabled: boolean;
}

export interface StateContainerOps {
  /**
   * Per-container pre-E hook. A custom ops implementation can model replacement
   * behavior; the default implementation is provided by StateRuntime.
   */
  fall_E?(
    runtime: StateRuntime,
    container: StateContainer,
    focus: ElementFocus,
    cause: EntryCause,
  ): FallEAction;

  /** Per-container E→T data-safety/finalization hook. Must not discard content. */
  exit_T?(runtime: StateRuntime, container: StateContainer, cause: ExitCause): void;

  /**
   * Optional T unit deletion override (used by the gap shortcut). Returning
   * true means the ops handled state mutation; returning false falls back to the
   * runtime default.
   */
  delete_unit?(
    runtime: StateRuntime,
    container: StateContainer,
    element: StateElement,
    direction: -1 | 1,
  ): boolean;
}

export type StateEvent =
  | { readonly kind: "mouse-press"; readonly position: number }
  | { readonly kind: "text-input"; readonly text: string }
  | {
      readonly kind: "key-press";
      readonly key:
        | "Space"
        | "Enter"
        | "Backspace"
        | "Delete"
        | "ArrowLeft"
        | "ArrowRight";
      readonly extend?: boolean;
    };

export type FrameCommitResult = CommitResult;

export type AdoptTextRejection =
  | "high-miss-unsupported"
  | "t-mode-unsupported"
  | "not-in-focus";

export type AdoptTextResult =
  | { readonly adopted: true }
  | { readonly adopted: false; readonly reason: AdoptTextRejection };

export interface StateRuntimeOptions {
  text?: string;
  containers?: StateContainer[];
  settings?: Partial<RuntimeSettings>;
  cursor?: number;
  selectionAnchor?: number | null;
  config?: string | unknown;
}

/**
 * First pure-kernel skeleton for the target T/E container model.
 *
 * Not yet included: tokenization, scanning, selection proxy, sentinel chain,
 * event-dispatcher handlers, window lifecycle, undo/redo, and text mutation.
 * Replacement actions returned by fall_E are evaluated but not applied here.
 */
export class StateRuntime {
  public text: string;
  public containers: StateContainer[];
  public mode: RunMode = "T";
  public active: StateContainer | null = null;
  public focus: ElementFocus | null = null;
  public cursor: number;
  /** Selection anchor; null or equal to cursor means a collapsed caret. */
  public selectionAnchor: number | null;
  public settings: RuntimeSettings;
  /** Compatibility scan state (synchronized from text until target scan lands). */
  public matches: ReplacementMatch[] = [];
  public focusMatchId: string | null = null;
  public candidateTargetIndex: number | null = null;
  /**
   * V12 default third-person pronoun. The button only cycles 他/她/它 and the
   * initial glyph is 他; other alias items ignore a default that is not one of
   * their own targets (see getDefaultTargetInfo).
   */
  public aliasDefault: string | null = "他";
  private config: ReplacementConfig;
  private index: ReplacementIndex;
  /** Last committed frame payload in this skeleton (no host insertion yet). */
  public lastCommit: FrameCommitResult | null = null;
  private pendingCommit: FrameCommitResult | null = null;
  private readonly undoStack: RuntimeSnapshot[] = [];
  private readonly redoStack: RuntimeSnapshot[] = [];
  private readonly undoAutoFlags: boolean[] = [];
  private readonly redoAutoFlags: boolean[] = [];
  private autoBatch = false;
  private pendingAutoReplaceHistory = false;
  private suppressHistory = false;
  private historyForce = false;
  private windowOldDraftRanges: TextRange[] = [];
  private windowOverwriteStarted = false;
  private windowY1: WindowY1State = {
    active: false,
    keptSide: null,
    boundary: null,
  };
  /**
   * Visual token currently edited when normal E is still backed by a single
   * frozen element spanning multiple tokenizer tokens. It is sticky while the
   * caret moves inside the token and only recomputed on text/cursor drift.
   */
  private editTokenRange: { start: number; end: number; text: string } | null = null;
  private readonly dispatcher: EventDispatcher<StateEvent, StateRuntime>;

  constructor(options: StateRuntimeOptions = {}) {
    this.text = options.text ?? "";
    this.containers = options.containers ?? [];
    this.cursor = options.cursor ?? 0;
    this.selectionAnchor = options.selectionAnchor ?? null;
    this.settings = {
      entryReplaceEnabled: options.settings?.entryReplaceEnabled ?? true,
      // Match the existing extension/UI default; callers can still set false.
      appendTrailingNewline: options.settings?.appendTrailingNewline ?? true,
      protectCount: options.settings?.protectCount ?? 4,
      errorMode:
        options.settings?.errorMode ??
        (this.containers.some((container) => container.kind === "sentinel")
          ? "high"
          : "normal"),
      backspaceSuite: options.settings?.backspaceSuite ?? "token-boundary",
      backspaceInverted: options.settings?.backspaceInverted ?? false,
      y1Enabled: options.settings?.y1Enabled ?? false,
      editMode: options.settings?.editMode ?? "token",
      retokenizeOnExit: options.settings?.retokenizeOnExit ?? true,
      aliasDefaults: { ...(options.settings?.aliasDefaults ?? {}) },
      pinnedAliases: [...(options.settings?.pinnedAliases ?? [])],
      bubbleLayout: { ...(options.settings?.bubbleLayout ?? {}) },
      implicitMatchesEnabled: options.settings?.implicitMatchesEnabled ?? true,
      highMissAutoReplaceEnabled:
        options.settings?.highMissAutoReplaceEnabled ?? true,
    };
    this.config = parseReplacementConfig(options.config ?? {});
    this.index = new ReplacementIndex(this.config);
    if (
      this.settings.errorMode === "high" &&
      !this.containers.some((container) => container.kind === "sentinel")
    ) {
      this.containers.push({ kind: "sentinel", elements: [] });
    }
    this.dispatcher = new EventDispatcher<StateEvent, StateRuntime>();
    registerStateMachineHandlers(this.dispatcher);
    this.syncHandlerActivation();
    this.rescan();
  }

  /** Number of top-level ordinary containers; sentinel is not counted. */
  get cap(): number {
    return this.containers.filter((container) => container.kind !== "sentinel").length;
  }

  /** The current unused high-miss tail sentinel, if any. */
  get tailSentinel(): StateContainer | null {
    for (let index = this.containers.length - 1; index >= 0; index -= 1) {
      const container = this.containers[index];
      if (container?.kind === "sentinel") {
        return container;
      }
    }
    return null;
  }

  /** The active open fence or window; null in normal mode. */
  get activeFence(): StateContainer | null {
    return (
      this.containers.find(
        (container) =>
          container.kind === "fence" &&
          (container.lifecycle === "open" || container.lifecycle === "window"),
      ) ?? null
    );
  }

  get openFence(): StateContainer | null {
    return (
      this.containers.find(
        (container) => container.kind === "fence" && container.lifecycle === "open",
      ) ?? null
    );
  }

  /**
   * Compatibility tokenizer bridge: rebuild ordinary containers from the frame
   * text using the existing tokenizer so token/gap display and T navigation
   * match the current UI. Fences/windows are left untouched and retokenization
   * is refused while one is active. The sentinel chain is preserved.
   */
  retokenize(): boolean {
    if (this.activeFence || this.pendingCommit) {
      return false;
    }
    const sentinel = this.tailSentinel;
    const entries: Array<{ start: number; container: StateContainer }> = [];

    // Preserve explicit multi-element groups/window-groups and retokenize their
    // contents independently, so window finalization is not undone by a later
    // E exit or character-mode retokenize.
    const groups = this.containers
      .filter(
        (container) =>
          (container.kind === "group" || container.kind === "window-group") &&
          container.elements.length > 0,
      )
      .map((container) => {
        let start = this.text.length;
        let end = 0;
        for (const element of container.elements) {
          start = Math.min(start, element.start);
          end = Math.max(end, element.end);
        }
        return { container, start: clamp(start, 0, this.text.length), end: clamp(end, 0, this.text.length) };
      })
      .sort((left, right) => left.start - right.start || left.end - right.end);

    let overlapping = false;
    for (let index = 1; index < groups.length; index += 1) {
      const previous = groups[index - 1];
      const current = groups[index];
      if (previous && current && current.start < previous.end) {
        overlapping = true;
        break;
      }
    }

    if (groups.length === 0 || overlapping) {
      for (const container of this.buildSegmentContainers(0, this.text.length)) {
        entries.push({ start: container.elements[0]?.start ?? 0, container });
      }
    } else {
      let position = 0;
      for (const group of groups) {
        if (group.start > position) {
          for (const container of this.buildSegmentContainers(position, group.start)) {
            entries.push({ start: container.elements[0]?.start ?? position, container });
          }
        }
        group.container.elements = this.buildSegmentElements(group.start, group.end);
        entries.push({ start: group.start, container: group.container });
        position = Math.max(position, group.end);
      }
      if (position < this.text.length) {
        for (const container of this.buildSegmentContainers(position, this.text.length)) {
          entries.push({ start: container.elements[0]?.start ?? position, container });
        }
      }
    }

    entries.sort((left, right) => left.start - right.start);
    this.containers = entries.map((entry) => entry.container);
    if (sentinel) {
      this.containers.push(sentinel);
    }

    this.mode = "T";
    this.active = null;
    this.focus = null;
    this.syncHandlerActivation();
    this.rescan();
    return true;
  }

  /**
   * Tokenize one contiguous text segment into the flat token/gap elements used
   * by a group/window-group, with absolute UTF-16 ranges.
   */
  private buildSegmentElements(start: number, end: number): StateElement[] {
    const segment = this.text.slice(start, end);
    if (segment.length === 0) {
      return [];
    }
    const result = tokenizeText(segment, {
      errorMode: this.settings.errorMode,
      cursor: clamp(this.cursor - start, 0, segment.length),
      // Protection is anchored at the frame tail, so only the segment that
      // actually reaches the frame end owns the protected last characters.
      protectCount: end === this.text.length ? this.settings.protectCount : 0,
      protectAnchor: "tail",
    });
    const elements: StateElement[] = [];
    for (const token of result.tokens) {
      elements.push({
        kind: "token",
        start: start + token.start,
        end: start + token.end,
        forcedByProtection: token.forcedByProtection,
      });
    }
    for (const gap of result.gaps) {
      elements.push({
        kind: "gap",
        start: start + gap.start,
        end: start + gap.end,
      });
    }
    elements.sort((left, right) => left.start - right.start || left.end - right.end);
    return elements;
  }

  /** Build top-level ordinary token/gap containers for a text segment. */
  private buildSegmentContainers(start: number, end: number): StateContainer[] {
    const elements = this.buildSegmentElements(start, end);
    return elements.map((element) => ({
      kind: element.kind,
      elements: [element],
    }));
  }

  /** Set the selection; focusAtStart keeps the caret at the left edge. */
  setSelection(start: number, end: number, focusAtStart = false): void {
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    let left = clamp(start, 0, this.text.length);
    let right = clamp(end, 0, this.text.length);
    if (left > right) {
      [left, right] = [right, left];
    }
    if (left === right) {
      this.cursor = left;
      this.selectionAnchor = null;
      return;
    }
    if (focusAtStart) {
      this.cursor = left;
      this.selectionAnchor = right;
    } else {
      this.cursor = right;
      this.selectionAnchor = left;
    }
  }

  /**
   * Selection updates coming from the editor DOM (mouse/drag/native selection).
   * If an E focus exists and the new selection leaves that focused element,
   * exit to T first; the selection itself is then applied in T.
   */
  setSelectionFromUI(start: number, end: number, focusAtStart = false): void {
    if (this.mode === "E" && this.focus) {
      const element = this.elementAt(this.focus);
      const range = this.usesVisualTokenScope()
        ? this.ensureEditTokenRange()
        : element;
      const left = clamp(Math.min(start, end), 0, this.text.length);
      const right = clamp(Math.max(start, end), 0, this.text.length);
      if (!range || left < range.start || right > range.end) {
        this.exitToT("mouse");
      }
    }
    this.setSelection(start, end, focusAtStart);
  }

  getSelectionRange(): [number, number] {
    if (this.selectionAnchor === null || this.selectionAnchor === this.cursor) {
      return [this.cursor, this.cursor];
    }
    return this.selectionAnchor < this.cursor
      ? [this.selectionAnchor, this.cursor]
      : [this.cursor, this.selectionAnchor];
  }

  /** Compatibility scan over the current text using the existing pinyin scanner. */
  rescan(): void {
    const stream = buildPinyinStream(this.text);
    this.matches = scanPinyin(this.text, stream, this.index).flatMap((match) => {
      const effective = this.effectiveItemForActivation(match.item);
      return effective ? [{ ...match, item: effective }] : [];
    });
    this.focusMatchId = this.matches.at(-1)?.id ?? null;
    this.candidateTargetIndex = null;
  }

  private effectiveItemForActivation(item: ReplacementItem): ReplacementItem | null {
    if (!this.config.managedActivation) {
      return item;
    }
    const layout = this.settings.bubbleLayout;
    if (item.kind === "alias") {
      if (item.enabled === false) {
        return null;
      }
      const identity = `alias:${item.sourceText ?? item.key}`;
      const onPanel = Object.prototype.hasOwnProperty.call(layout, identity);
      if (!onPanel && !(item.implicit === true && this.settings.implicitMatchesEnabled)) {
        return null;
      }
      return item;
    }
    const anchors =
      item.anchors ??
      item.targets.map((text) => ({ text, enabled: true, implicit: false }));
    const active = anchors.filter(
      (anchor) =>
        anchor.enabled &&
        (Object.prototype.hasOwnProperty.call(layout, `normal:${anchor.text}`) ||
          (anchor.implicit && this.settings.implicitMatchesEnabled)),
    );
    if (active.length === 0) {
      return null;
    }
    // Bubble anchors are always promoted ahead of config order for this
    // pinyin group; implicit config-only anchors keep their relative order.
    const ordered = [
      ...active.filter((anchor) =>
        Object.prototype.hasOwnProperty.call(layout, `normal:${anchor.text}`),
      ),
      ...active.filter(
        (anchor) =>
          !Object.prototype.hasOwnProperty.call(layout, `normal:${anchor.text}`),
      ),
    ];
    const targets = ordered.map((anchor) => anchor.text);
    return { ...item, targets, anchors: ordered, sourceText: targets[0] ?? item.sourceText };
  }

  setBubbleLayout(layout: Record<string, import("./types").BubblePlacement>): void {
    this.settings.bubbleLayout = { ...layout };
    this.rescan();
  }

  setImplicitMatchesEnabled(enabled: boolean): void {
    this.settings.implicitMatchesEnabled = enabled;
    this.rescan();
  }

  setHighMissAutoReplaceEnabled(enabled: boolean): void {
    this.settings.highMissAutoReplaceEnabled = enabled;
  }

  /** Toggle one configured entry's enabled state (trash / re-enable). */
  setBubbleEntryEnabled(identity: string, enabled: boolean): boolean {
    if (identity.startsWith("normal:")) {
      const text = identity.slice("normal:".length);
      for (const item of this.config.items) {
        if (item.kind !== "normal") continue;
        const anchors = item.anchors as
          | Array<{ text: string; enabled: boolean; implicit: boolean }>
          | undefined;
        const anchor = anchors?.find((entry) => entry.text === text);
        if (!anchor) continue;
        anchor.enabled = enabled;
        this.rescan();
        return true;
      }
      return false;
    }
    if (identity.startsWith("alias:")) {
      const text = identity.slice("alias:".length);
      const item = this.config.items.find(
        (candidate) =>
          candidate.kind === "alias" &&
          (candidate.sourceText ?? candidate.key) === text,
      );
      if (!item) return false;
      (item as { enabled?: boolean }).enabled = enabled;
      this.rescan();
      return true;
    }
    return false;
  }

  getPinyinStream(): PinyinChar[] {
    return buildPinyinStream(this.text);
  }

  get managedActivation(): boolean {
    return this.config.managedActivation === true;
  }

  getCandidateQueue(limit = 3): CandidateQueueRow[] {
    return this.buildCandidateQueue(this.matches, limit);
  }

  /**
   * V12: only aliases participate in the visible candidate queue/bubbles.
   * Ordinary replacements are anchors: they highlight pinyin matches and are
   * applied through the right-click context menu, never through this queue.
   */
  getAliasCandidateQueue(limit = 3): CandidateQueueRow[] {
    return this.buildCandidateQueue(
      this.matches.filter((match) => match.item.kind === "alias"),
      limit,
    );
  }

  private buildCandidateQueue(
    matches: readonly ReplacementMatch[],
    limit = 3,
  ): CandidateQueueRow[] {
    const count = clamp(Math.floor(limit), 0, 3);
    if (count === 0) {
      return [];
    }
    const slots = ["A", "B", "C"] as const;
    return matches
      .slice(-count)
      .reverse()
      .map((match, index) => {
        const defaultInfo = this.getDefaultTargetInfo(match);
        return {
          slot: slots[index] ?? "C",
          match: { ...match },
          candidates: [...match.item.targets],
          defaultTarget: defaultInfo.target,
          defaultTargetIndex: defaultInfo.index,
          selectedTargetIndex:
            match.id === this.focusMatchId ? this.candidateTargetIndex : null,
        };
      });
  }

  getFocusCandidateInfo(): FocusCandidateInfo | null {
    const match = this.getFocusMatch();
    if (!match) {
      return null;
    }
    const defaultInfo = this.getDefaultTargetInfo(match);
    const cycleTargetIndices = this.getCycleOrderIndices(match, defaultInfo.index);
    return {
      match,
      defaultTarget: defaultInfo.target,
      selectedTarget:
        this.candidateTargetIndex !== null
          ? (match.item.targets[this.candidateTargetIndex] ?? null)
          : null,
      selectedTargetIndex: this.candidateTargetIndex,
      cycleOrder: cycleTargetIndices.map((index) => match.item.targets[index] ?? ""),
    };
  }

  selectNextCandidate(): boolean {
    const match = this.getFocusMatch();
    if (!match) {
      return false;
    }
    const defaultInfo = this.getDefaultTargetInfo(match);
    const cycleIndices = this.getCycleOrderIndices(match, defaultInfo.index);
    if (cycleIndices.length === 0) {
      return false;
    }
    if (this.candidateTargetIndex === null) {
      this.candidateTargetIndex = cycleIndices[0] ?? null;
      return this.candidateTargetIndex !== null;
    }
    const currentPosition = cycleIndices.indexOf(this.candidateTargetIndex);
    const nextPosition =
      currentPosition === -1 ? 0 : (currentPosition + 1) % cycleIndices.length;
    this.candidateTargetIndex = cycleIndices[nextPosition] ?? null;
    return this.candidateTargetIndex !== null;
  }

  confirmReplacement(): boolean {
    const match = this.getFocusMatch();
    if (!match) {
      return false;
    }
    const info = this.getFocusCandidateInfo();
    if (!info) {
      return false;
    }
    return this.applyMatchReplacement(match.id, info.selectedTarget ?? info.defaultTarget);
  }

  rightClickMatch(matchId: string): boolean {
    const match = this.matches.find((candidate) => candidate.id === matchId);
    if (!match) {
      return false;
    }
    if (match.item.kind !== "alias") {
      return this.applyMatchReplacement(
        match.id,
        match.item.targets[0] ?? match.text,
      );
    }
    const defaultInfo = this.getDefaultTargetInfo(match);
    return this.applyMatchReplacement(match.id, defaultInfo.target);
  }

  private applyMatchReplacement(matchId: string, target: string): boolean {
    const match = this.matches.find((candidate) => candidate.id === matchId);
    if (!match || this.pendingCommit) {
      return false;
    }

    const before = this.captureSnapshot();
    const wasE = this.mode === "E";
    const start = match.start;
    const end = match.end;
    const insertedLength = target.length;
    const delta = insertedLength - (end - start);

    this.text = this.text.slice(0, start) + target + this.text.slice(end);

    const remaining: ReplacementMatch[] = [];
    for (const candidate of this.matches) {
      if (candidate.id === match.id) {
        continue;
      }
      let nextStart = candidate.start;
      let nextEnd = candidate.end;
      if (nextStart >= end) {
        nextStart += delta;
        nextEnd += delta;
      } else if (nextEnd <= start) {
        // unchanged
      } else {
        continue;
      }
      remaining.push({
        ...candidate,
        start: nextStart,
        end: nextEnd,
        id: `${candidate.item.key}:${nextStart}-${nextEnd}`,
      });
    }
    remaining.sort((left, right) => left.start - right.start || left.end - right.end);

    const mappedCursor = clamp(
      mapPosition(this.cursor, start, end, insertedLength),
      0,
      this.text.length,
    );
    const mappedAnchor =
      this.selectionAnchor === null
        ? null
        : clamp(
            mapPosition(this.selectionAnchor, start, end, insertedLength),
            0,
            this.text.length,
          );

    const activeFence = this.activeFence;
    if (activeFence) {
      // Fence/window E exits keep tokenization frozen; update existing element
      // ranges in place instead of rebuilding containers.
      this.applyImmediateReplacement(start, end, insertedLength);
      if (activeFence.lifecycle === "window") {
        this.windowOldDraftRanges = transformRangesForEdit(
          this.windowOldDraftRanges,
          start,
          end,
          insertedLength,
          this.text.length,
        );
        this.windowY1 = { active: false, keptSide: null, boundary: null };
      }
    } else {
      this.retokenize();
    }
    this.matches = remaining;
    this.focusMatchId = remaining.at(-1)?.id ?? null;
    this.candidateTargetIndex = null;
    this.cursor = mappedCursor;
    this.selectionAnchor = mappedAnchor === mappedCursor ? null : mappedAnchor;

    if (wasE) {
      const focus = this.findFocusForRestore(mappedCursor);
      if (focus) {
        this.enterE(focus.container, focus.elementIndex, "program");
      }
    }

    if (!this.autoBatch) {
      this.recordHistory(before);
    }
    return true;
  }

  /**
   * High-miss window normal-end hook implementation: replace every match in
   * the active window whose pinyin group has an enabled row-2 (third row)
   * bubble target. Called only from the Space/window normal-end path right
   * before finalizeFence(false); the outer dispatch records one undo step.
   */
  autoReplaceInWindow(): boolean {
    if (
      !this.settings.highMissAutoReplaceEnabled ||
      this.activeFence?.lifecycle !== "window"
    ) {
      return false;
    }
    const fence = this.activeFence;
    const start = this.windowStartOf(fence);
    const layout = this.settings.bubbleLayout;
    const targets = new Map<string, string>();
    for (const entry of this.getBubbleEntries()) {
      const placement = layout[entry.identity];
      if (!placement || placement.row !== 2 || !entry.enabled) continue;
      const key = `${entry.kind}:${entry.itemKey}`;
      if (targets.has(key)) continue;
      targets.set(key, entry.kind === "normal" ? entry.text : entry.target);
    }
    if (targets.size === 0) return false;
    const planned = this.matches
      .filter(
        (match) =>
          match.start >= start &&
          match.end <= this.text.length &&
          targets.has(`${match.item.kind}:${match.item.key}`),
      )
      .sort((left, right) => right.start - left.start);
    if (planned.length === 0) return false;
    this.autoBatch = true;
    try {
      for (const match of planned) {
        const target = targets.get(`${match.item.kind}:${match.item.key}`);
        if (target !== undefined) {
          this.applyMatchReplacement(match.id, target);
        }
      }
    } finally {
      this.autoBatch = false;
    }
    this.pendingAutoReplaceHistory = true;
    return true;
  }

  /** Right-click bubble undo (A): only when the auto replacement is the latest step. */
  undoLastAutoReplacement(): boolean {
    if (this.undoStack.length === 0 || this.undoAutoFlags.at(-1) !== true) {
      return false;
    }
    return this.undo();
  }

  /**
   * Update existing element and fence ranges for a text replacement without
   * retokenizing. Used when a fence/window freezes container rebuilding.
   */
  private applyImmediateReplacement(
    start: number,
    end: number,
    insertedLength: number,
  ): void {
    const delta = insertedLength - (end - start);
    for (const container of this.containers) {
      const next: StateElement[] = [];
      for (const element of container.elements) {
        let nextStart = element.start;
        let nextEnd = element.end;
        if (element.end <= start) {
          // unchanged
        } else if (element.start >= end) {
          nextStart += delta;
          nextEnd += delta;
        } else {
          nextStart = element.start < start ? element.start : start;
          nextEnd =
            element.end > end ? element.end + delta : start + insertedLength;
        }
        if (nextEnd > nextStart) {
          element.start = nextStart;
          element.end = nextEnd;
          next.push(element);
        }
      }
      container.elements = next;
      if (container.fenceStart !== undefined) {
        if (container.fenceStart >= end) {
          container.fenceStart += delta;
        } else if (container.fenceStart > start) {
          container.fenceStart = start;
        }
      }
    }
    this.syncHandlerActivation();
  }

  private findFocusForRestore(position: number): ElementFocus | null {
    const direct = this.findFocusAtPosition(position);
    if (direct) {
      return direct;
    }
    return position > 0 ? this.findFocusAtPosition(position - 1) : null;
  }

  persistAliasDefault(): boolean {
    const match = this.getFocusMatch();
    if (!match || match.item.kind !== "alias") {
      return false;
    }
    const info = this.getFocusCandidateInfo();
    if (!info) {
      return false;
    }
    this.aliasDefault = info.selectedTarget ?? info.defaultTarget;
    this.candidateTargetIndex = null;
    return true;
  }

  /**
   * V12: cycle the default third-person pronoun 他 → 她 → 它 → 他.
   * Only these three glyphs are allowed. The change is an undoable history
   * step (Ctrl+Z restores the prior default and candidate selection); text,
   * tokenization and matches are unchanged.
   */
  cycleDefaultPronoun(): boolean {
    const pronouns = ["他", "她", "它"] as const;
    const current =
      this.aliasDefault && (pronouns as readonly string[]).includes(this.aliasDefault)
        ? this.aliasDefault
        : "他";
    const next = pronouns[(pronouns.indexOf(current as (typeof pronouns)[number]) + 1) % pronouns.length]!;
    if (next === this.aliasDefault) {
      return false;
    }
    const before = this.captureSnapshot();
    this.aliasDefault = next;
    this.settings.aliasDefaults = { ...this.settings.aliasDefaults, ta: next };
    this.candidateTargetIndex = null;
    this.historyForce = true;
    this.recordHistory(before);
    return true;
  }

  /**
   * V12: cycle one configured alias's default bubble target in its configured
   * targets order. Undoable like the special pronoun default.
   */
  cycleAliasDefault(aliasKey: string): boolean {
    const item = this.config.items.find(
      (candidate) => candidate.kind === "alias" && candidate.key === aliasKey,
    );
    if (!item || item.targets.length === 0) {
      return false;
    }
    const current = this.effectiveAliasDefault(item.key, item.targets);
    const currentIndex = item.targets.indexOf(current);
    const next = item.targets[(currentIndex + 1) % item.targets.length] ?? null;
    if (next === null || next === current) {
      return false;
    }
    const before = this.captureSnapshot();
    this.settings.aliasDefaults = {
      ...this.settings.aliasDefaults,
      [aliasKey]: next,
    };
    if (aliasKey === "ta") {
      this.aliasDefault = next;
    }
    this.historyForce = true;
    this.recordHistory(before);
    return true;
  }

  setAliasDefaults(defaults: Record<string, string>): void {
    this.settings.aliasDefaults = { ...defaults };
  }

  setPinnedAliases(keys: readonly string[]): void {
    this.settings.pinnedAliases = [...keys];
  }

  /** V12 projection for pinned alias bubbles and per-alias effective defaults. */
  getAliasItems(): Array<{
    key: string;
    targets: readonly string[];
    defaultTarget: string;
    defaultIndex: number;
  }> {
    return this.config.items
      .filter((item) => item.kind === "alias")
      .map((item) => {
        const defaultTarget = this.effectiveAliasDefault(item.key, item.targets);
        return {
          key: item.key,
          targets: [...item.targets],
          defaultTarget,
          defaultIndex: item.targets.indexOf(defaultTarget),
        };
      });
  }

  getBubbleEntries(): Array<{
    identity: string;
    kind: "normal" | "alias";
    text: string;
    target: string;
    enabled: boolean;
    implicit: boolean;
    itemKey: string;
    targets: readonly string[];
    defaultTargetIndex: number;
  }> {
    const result: Array<{
      identity: string;
      kind: "normal" | "alias";
      text: string;
      target: string;
      enabled: boolean;
      implicit: boolean;
      itemKey: string;
      targets: readonly string[];
      defaultTargetIndex: number;
    }> = [];
    for (const item of this.config.items) {
      if (item.kind === "normal") {
        const anchors =
          item.anchors ??
          item.targets.map((text) => ({ text, enabled: true, implicit: false }));
        for (const anchor of anchors) {
          result.push({
            identity: `normal:${anchor.text}`,
            kind: "normal",
            text: anchor.text,
            target: anchor.text,
            enabled: anchor.enabled,
            implicit: anchor.implicit,
            itemKey: item.key,
            targets: [anchor.text],
            defaultTargetIndex: 0,
          });
        }
      } else {
        const source = item.sourceText ?? item.key;
        const target = this.effectiveAliasDefault(item.key, item.targets);
        result.push({
          identity: `alias:${source}`,
          kind: "alias",
          text: source,
          target,
          enabled: item.enabled !== false,
          implicit: item.implicit === true,
          itemKey: item.key,
          targets: [...item.targets],
          defaultTargetIndex: item.targets.indexOf(target),
        });
      }
    }
    return result;
  }

  private effectiveAliasDefault(key: string, targets: readonly string[]): string {
    const configured = this.settings.aliasDefaults[key];
    if (configured && targets.includes(configured)) {
      return configured;
    }
    if (key === "ta" && this.aliasDefault && targets.includes(this.aliasDefault)) {
      return this.aliasDefault;
    }
    const pronouns = ["他", "她", "它"];
    if (targets.some((target) => pronouns.includes(target))) {
      return pronouns.find((pronoun) => targets.includes(pronoun)) ?? targets[0] ?? "";
    }
    return targets[0] ?? "";
  }

  /** V12: focus a match by id (clicking a token in the editor). */
  focusMatch(matchId: string | null): boolean {
    if (matchId === null) {
      this.focusMatchId = null;
      this.candidateTargetIndex = null;
      return true;
    }
    const match = this.matches.find((candidate) => candidate.id === matchId);
    if (!match) {
      return false;
    }
    if (this.focusMatchId !== matchId) {
      this.focusMatchId = matchId;
      this.candidateTargetIndex = null;
    }
    return true;
  }

  /**
   * V12: click a candidate cell in any A/B/C row. The candidate is applied to
   * that row's match directly, not only to the currently focused match.
   */
  chooseCandidate(matchId: string, targetIndex: number): boolean {
    const match = this.matches.find((candidate) => candidate.id === matchId);
    if (!match || !Number.isInteger(targetIndex)) {
      return false;
    }
    const target = match.item.targets[targetIndex];
    if (target === undefined) {
      return false;
    }
    return this.applyMatchReplacement(matchId, target);
  }

  /**
   * Remove one match entry from the current candidate queue only. Text,
   * candidate configuration and replacement history are not modified; a later
   * text input/rescan may discover the same match again naturally.
   */
  dismissMatch(matchId: string): boolean {
    const index = this.matches.findIndex((match) => match.id === matchId);
    if (index < 0) {
      return false;
    }
    this.matches.splice(index, 1);
    if (this.focusMatchId === matchId) {
      this.focusMatchId = this.matches.at(-1)?.id ?? null;
      this.candidateTargetIndex = null;
    }
    return true;
  }

  /** V12: Shift+F4 / previous candidate for the focused match. */
  selectPreviousCandidate(): boolean {
    const match = this.getFocusMatch();
    if (!match) {
      return false;
    }
    const defaultInfo = this.getDefaultTargetInfo(match);
    const cycleIndices = this.getCycleOrderIndices(match, defaultInfo.index);
    if (cycleIndices.length === 0) {
      return false;
    }
    if (this.candidateTargetIndex === null) {
      this.candidateTargetIndex = cycleIndices[cycleIndices.length - 1] ?? null;
      return this.candidateTargetIndex !== null;
    }
    const currentPosition = cycleIndices.indexOf(this.candidateTargetIndex);
    const previousPosition =
      currentPosition === -1
        ? cycleIndices.length - 1
        : (currentPosition - 1 + cycleIndices.length) % cycleIndices.length;
    this.candidateTargetIndex = cycleIndices[previousPosition] ?? null;
    return this.candidateTargetIndex !== null;
  }

  setConfig(input: string | unknown): void {
    this.config = parseReplacementConfig(input);
    this.index = new ReplacementIndex(this.config);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.undoAutoFlags.length = 0;
    this.redoAutoFlags.length = 0;
    this.candidateTargetIndex = null;
    this.rescan();
  }

  setAppendTrailingNewline(enabled: boolean): void {
    this.settings.appendTrailingNewline = enabled;
  }

  setEntryReplaceEnabled(enabled: boolean): void {
    this.settings.entryReplaceEnabled = enabled;
    this.syncHandlerActivation();
  }

  setY1Enabled(enabled: boolean): void {
    this.settings.y1Enabled = enabled;
  }

  setBackspaceSuite(suite: BackspaceSuite): void {
    this.settings.backspaceSuite = suite;
  }

  setBackspaceInverted(enabled: boolean): void {
    this.settings.backspaceInverted = enabled;
  }

  /** Character mode is independent; leaving E happens through exit_T first. */
  setEditMode(mode: EditMode): void {
    if (mode === this.settings.editMode) {
      return;
    }
    if (mode === "character" && this.mode === "E") {
      this.exitToT("mode-change");
    }
    this.settings.editMode = mode;
    this.syncHandlerActivation();
  }

  setCursorFromMouse(position: number): void {
    this.cursor = clamp(position, 0, this.text.length);
    this.selectionAnchor = null;
  }

  /** Character-mode insertion at the cursor; immediately retokenizes/scans. */
  insertTextInCharacterMode(text: string): boolean {
    if (text.length === 0) {
      return false;
    }
    const position = this.cursor;
    if (
      this.activeFence?.lifecycle === "window" &&
      this.windowOverwriteStarted &&
      this.windowOldDraftRanges.length > 0
    ) {
      const range = this.windowOldDraftRanges.find(
        (candidate) => position >= candidate.start && position < candidate.end,
      );
      if (range) {
        const consumeEnd = advanceCodePoints(
          this.text,
          position,
          Array.from(text).length,
          range.end,
        );
        if (consumeEnd > position) {
          const newLength =
            this.text.length - (consumeEnd - position) + text.length;
          this.windowOldDraftRanges = transformRangesForEdit(
            this.windowOldDraftRanges,
            position,
            consumeEnd,
            text.length,
            newLength,
          );
          this.deleteTextRange(position, consumeEnd);
          this.cursor = position;
          this.selectionAnchor = null;
        }
      }
    }
    this.text = this.text.slice(0, position) + text + this.text.slice(position);
    const delta = text.length;
    let fenceTarget: StateElement | null = null;
    if (this.activeFence) {
      // Tokenization is frozen inside a fence/window, so the inserted text must
      // be covered by an existing element or the projection would drop it.
      fenceTarget =
        this.activeFence.elements.find(
          (element) => element.start <= position && position <= element.end,
        ) ?? null;
      if (!fenceTarget) {
        fenceTarget = { kind: "token", start: position, end: position + delta };
        this.activeFence.elements.push(fenceTarget);
      } else {
        fenceTarget.end += delta;
      }
    }
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element === fenceTarget) {
          continue;
        }
        if (element.start >= position) {
          element.start += delta;
          element.end += delta;
        } else if (element.end > position) {
          element.end += delta;
        }
      }
    }
    this.cursor = position + delta;
    this.selectionAnchor = null;
    if (!this.retokenize()) {
      this.rescan();
    }
    return true;
  }

  deleteBackwardInCharacterMode(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInCharacterMode();
    }
    if (this.cursor <= 0) {
      return false;
    }
    const from = previousCodePointBoundary(this.text, this.cursor);
    this.deleteTextRange(from, this.cursor);
    this.cursor = from;
    this.selectionAnchor = null;
    if (!this.retokenize()) {
      this.pruneEmptyElements();
      this.rescan();
    }
    return true;
  }

  /**
   * Alt+Backspace (V12): with a collapsed caret in ordinary mode, remove the
   * grapheme immediately to the left of the character currently left of the
   * caret. Example: "魍魉|" → "魉|" (the 魍 is removed, 魉 stays).
   *
   * Selection, E mode, high-miss fence/window/tail sentinel, non-boundary
   * cursor and fewer than two left graphemes are deliberate no-ops so this
   * shortcut never leaks into selection/IME/high-miss semantics.
   */
  deleteLeftNeighborCharacter(): boolean {
    if (
      this.mode !== "T" ||
      this.activeFence !== null ||
      this.tailSentinel !== null
    ) {
      return false;
    }
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return false;
    }
    if (!graphemeBoundaries(this.text).includes(this.cursor)) {
      return false;
    }
    const currentLeftStart = previousCodePointBoundary(this.text, this.cursor);
    const targetEnd = currentLeftStart;
    const targetStart = previousCodePointBoundary(this.text, targetEnd);
    if (targetEnd <= targetStart) {
      return false;
    }
    const before = this.captureSnapshot();
    this.deleteTextRange(targetStart, targetEnd);
    this.selectionAnchor = null;
    if (!this.retokenize()) {
      this.pruneEmptyElements();
      this.rescan();
    }
    this.recordHistory(before);
    return true;
  }

  deleteForwardInCharacterMode(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInCharacterMode();
    }
    if (this.cursor >= this.text.length) {
      return false;
    }
    const to = nextCodePointBoundary(this.text, this.cursor);
    this.deleteTextRange(this.cursor, to);
    this.selectionAnchor = null;
    if (!this.retokenize()) {
      this.pruneEmptyElements();
      this.rescan();
    }
    return true;
  }

  private deleteSelectionInCharacterMode(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart === selectionEnd) {
      return false;
    }
    this.deleteTextRange(selectionStart, selectionEnd);
    this.cursor = selectionStart;
    this.selectionAnchor = null;
    if (!this.retokenize()) {
      this.pruneEmptyElements();
      this.rescan();
    }
    return true;
  }

  moveCursorInCharacter(direction: -1 | 1, extend = false): boolean {
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (!extend) {
      if (selectionStart !== selectionEnd) {
        this.cursor = direction < 0 ? selectionStart : selectionEnd;
        this.selectionAnchor = null;
        return true;
      }
      if (direction < 0) {
        if (this.cursor <= 0) {
          return false;
        }
        this.cursor = previousCodePointBoundary(this.text, this.cursor);
      } else {
        if (this.cursor >= this.text.length) {
          return false;
        }
        this.cursor = nextCodePointBoundary(this.text, this.cursor);
      }
      this.selectionAnchor = null;
      return true;
    }

    if (this.selectionAnchor === null) {
      this.selectionAnchor = this.cursor;
    }
    if (direction < 0) {
      if (this.cursor <= 0) {
        return false;
      }
      this.cursor = previousCodePointBoundary(this.text, this.cursor);
    } else {
      if (this.cursor >= this.text.length) {
        return false;
      }
      this.cursor = nextCodePointBoundary(this.text, this.cursor);
    }
    if (this.selectionAnchor === this.cursor) {
      this.selectionAnchor = null;
    }
    return true;
  }

  /**
   * Switch low/high error mode. Entering high mode adds one tail sentinel;
   * leaving high mode finalizes an active fence/window and removes sentinels.
   */
  setErrorMode(mode: ErrorMode): void {
    if (mode === this.settings.errorMode) {
      return;
    }
    if (mode === "high") {
      // Mode switching is an explicit exit: do not keep the user in a normal-E
      // token where high-miss input would be absorbed without opening a fence.
      if (this.mode === "E") {
        this.exitToT("mode-change");
      }
      if (!this.tailSentinel) {
        this.containers.push({ kind: "sentinel", elements: [] });
      }
      this.settings.errorMode = "high";
      this.resetWindowState();
      // Rebuild the frame with the new mode's tokenizer so normal-mode
      // protected tokens do not leak into high-miss container generation.
      this.retokenize();
      this.syncHandlerActivation();
      return;
    }

    if (this.activeFence) {
      this.finalizeFence();
    } else if (this.mode === "E") {
      this.exitToT("mode-change");
    }
    this.settings.errorMode = "normal";
    this.resetWindowState();
    this.containers = this.containers.filter((container) => container.kind !== "sentinel");
    this.retokenize();
    this.syncHandlerActivation();
  }

  /** Clear the frame and history; refused while a target commit is pending. */
  clearFrame(): boolean {
    if (this.pendingCommit) {
      return false;
    }
    this.resetFrameState();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.undoAutoFlags.length = 0;
    this.redoAutoFlags.length = 0;
    return true;
  }

  private getFocusMatch(): ReplacementMatch | null {
    if (this.focusMatchId === null) {
      return null;
    }
    return this.matches.find((match) => match.id === this.focusMatchId) ?? null;
  }

  private getDefaultTargetInfo(match: ReplacementMatch): { target: string; index: number } {
    if (match.item.kind === "normal") {
      return { target: match.item.targets[0] ?? match.text, index: 0 };
    }
    const targets = match.item.targets;
    const target =
      this.effectiveAliasDefault(match.item.key, targets) || match.text;
    return { target, index: targets.indexOf(target) };
  }

  private getCycleOrderIndices(match: ReplacementMatch, defaultIndex: number): number[] {
    const targets = match.item.targets;
    if (targets.length === 0) {
      return [];
    }
    if (defaultIndex < 0) {
      return targets.map((_, index) => index);
    }
    const order: number[] = [];
    for (let offset = 1; offset <= targets.length; offset += 1) {
      order.push((defaultIndex + offset) % targets.length);
    }
    return order;
  }

  /**
   * Compatibility entry for the controlled contenteditable UI: native input
   * has already produced newText and a selection. The kernel adopts the edit
   * using the target T/E semantics; the resulting kernel text may differ from
   * newText (for example T token-start fall_E replacement), in which case the
   * UI must redraw from kernel state.
   *
   * Current scope:
   * - same-text selection sync;
   * - normal-mode T pure insertion at the current collapsed cursor, routed
   *   through the same text-input dispatch as keyboard entry;
   * - normal-mode E single edit inside the focus element (including selection
   *   replacement inside focus).
   * High-miss state, T selection replacement, and edits outside focus are
   * rejected without mutating state until their reconciliation rules land.
   */
  adoptTextFromUI(
    newText: string,
    selectionStart: number,
    selectionEnd: number,
  ): AdoptTextResult {
    const before = this.captureSnapshot();
    const previousSuppress = this.suppressHistory;
    this.suppressHistory = true;
    let result: AdoptTextResult;
    try {
      result = this.adoptTextFromUICore(newText, selectionStart, selectionEnd);
    } finally {
      this.suppressHistory = previousSuppress;
    }
    if (result.adopted) {
      if (before.text !== this.text) {
        this.windowY1 = { active: false, keptSide: null, boundary: null };
        this.rescan();
      }
      this.recordHistory(before);
    }
    return result;
  }

  private adoptTextFromUICore(
    newText: string,
    selectionStart: number,
    selectionEnd: number,
  ): AdoptTextResult {
    if (newText === this.text) {
      this.setSelection(selectionStart, selectionEnd);
      return { adopted: true };
    }

    if (this.settings.editMode === "character") {
      const edit = inferTextEdit(
        this.text,
        newText,
        this.cursor,
        this.getSelectionRange(),
      );
      if (
        this.settings.errorMode === "high" &&
        this.tailSentinel !== null &&
        !this.activeFence &&
        this.cursor === this.text.length &&
        edit.start === this.text.length &&
        edit.end === this.text.length &&
        edit.replacement.length > 0
      ) {
        // High-miss auto-fence also applies to character mode: the first
        // character typed at the frame tail opens a fence before insertion.
        this.useTailSentinel();
      }
      const windowOverwrite =
        this.activeFence?.lifecycle === "window" && this.windowOverwriteStarted;
      if (
        windowOverwrite &&
        (edit.start !== edit.end || edit.replacement.length === 0)
      ) {
        const newLength =
          this.text.length - (edit.end - edit.start) + edit.replacement.length;
        this.windowOldDraftRanges = transformRangesForEdit(
          this.windowOldDraftRanges,
          edit.start,
          edit.end,
          edit.replacement.length,
          newLength,
        );
      }
      this.deleteTextRange(edit.start, edit.end);
      this.cursor = edit.start;
      if (edit.replacement.length > 0) {
        this.insertTextInCharacterMode(edit.replacement);
      } else if (!this.retokenize()) {
        this.pruneEmptyElements();
        this.rescan();
      }
      if (windowOverwrite) {
        this.setSelection(this.cursor, this.cursor);
      } else {
        this.setSelection(selectionStart, selectionEnd);
      }
      return { adopted: true };
    }

    const highMiss = this.tailSentinel !== null || this.activeFence !== null;
    if (this.mode === "T") {
      if (highMiss) {
        if (this.activeFence) {
          return this.adoptHighMissTWindowChange(
            newText,
            selectionStart,
            selectionEnd,
          );
        }
        return this.adoptHighMissTInsertion(newText, selectionStart, selectionEnd);
      }
      return this.adoptTTextChange(newText, selectionStart, selectionEnd);
    }
    if (!this.focus) {
      return { adopted: false, reason: "not-in-focus" };
    }
    return this.adoptEChange(newText, selectionStart, selectionEnd);
  }

  private adoptEChange(
    newText: string,
    selectionStart: number,
    selectionEnd: number,
  ): AdoptTextResult {
    if (!this.focus) {
      return { adopted: false, reason: "not-in-focus" };
    }
    const element = this.elementAt(this.focus);
    const edit = inferTextEdit(
      this.text,
      newText,
      this.cursor,
      this.getSelectionRange(),
    );
    if (edit.start < element.start || edit.end > element.end) {
      return { adopted: false, reason: "not-in-focus" };
    }

    let effectiveEnd = edit.end;
    let overwriteConsumed = false;
    const windowOverwrite =
      this.activeFence?.lifecycle === "window" && this.windowOverwriteStarted;
    if (
      windowOverwrite &&
      edit.replacement.length > 0 &&
      edit.start === edit.end &&
      this.windowOldDraftRanges.length > 0
    ) {
      const range = this.windowOldDraftRanges.find(
        (candidate) =>
          edit.start >= candidate.start && edit.start < candidate.end,
      );
      if (range) {
        const count = Array.from(edit.replacement).length;
        const consumeEnd = advanceCodePoints(
          this.text,
          edit.start,
          count,
          range.end,
        );
        if (consumeEnd > edit.start) {
          effectiveEnd = consumeEnd;
          overwriteConsumed = true;
        }
      }
    }

    const newTextLength =
      this.text.length - (effectiveEnd - edit.start) + edit.replacement.length;
    if (windowOverwrite) {
      this.windowOldDraftRanges = transformRangesForEdit(
        this.windowOldDraftRanges,
        edit.start,
        effectiveEnd,
        edit.replacement.length,
        newTextLength,
      );
    }

    this.deleteTextRange(edit.start, effectiveEnd);
    this.cursor = edit.start;
    this.insertTextInFocus(edit.replacement);
    if (overwriteConsumed) {
      this.setSelection(this.cursor, this.cursor);
    } else {
      this.setSelection(selectionStart, selectionEnd);
    }
    return { adopted: true };
  }

  /**
   * High-miss T native input while a fence/window is active: T text input
   * implicitly enters E inside the existing fence, then reuses the E adoption
   * path (including old-draft consumption when a window overwrite is active).
   */
  private adoptHighMissTWindowChange(
    newText: string,
    selectionStart: number,
    selectionEnd: number,
  ): AdoptTextResult {
    const fence = this.activeFence;
    if (!fence || this.selectionAnchor !== null) {
      return { adopted: false, reason: "high-miss-unsupported" };
    }

    let focus = this.findFocusAtPosition(this.cursor);
    if (!focus) {
      let index = -1;
      for (let candidate = fence.elements.length - 1; candidate >= 0; candidate -= 1) {
        const element = fence.elements[candidate];
        if (
          element &&
          element.start <= this.cursor &&
          this.cursor <= element.end
        ) {
          index = candidate;
          break;
        }
      }
      if (index < 0 && this.cursor === this.text.length) {
        fence.elements.push({
          kind: "token",
          start: this.cursor,
          end: this.cursor,
        });
        index = fence.elements.length - 1;
      }
      if (index < 0) {
        return { adopted: false, reason: "high-miss-unsupported" };
      }
      focus = { container: fence, elementIndex: index };
    }

    this.enterE(focus.container, focus.elementIndex, "text-input");
    return this.adoptEChange(newText, selectionStart, selectionEnd);
  }

  /**
   * Direct T text input at a fence/window tail (keyboard event path): enter E
   * on the tail element (or a fresh element inside the fence) and apply the
   * same E adoption, including old-draft consumption.
   */
  insertTextAtWindowTail(text: string): boolean {
    const fence = this.activeFence;
    if (
      !fence ||
      this.cursor !== this.text.length ||
      this.selectionAnchor !== null ||
      text.length === 0
    ) {
      return false;
    }
    let index = -1;
    for (let candidate = fence.elements.length - 1; candidate >= 0; candidate -= 1) {
      const element = fence.elements[candidate];
      if (
        element &&
        element.start <= this.cursor &&
        this.cursor <= element.end
      ) {
        index = candidate;
        break;
      }
    }
    if (index < 0) {
      fence.elements.push({
        kind: "token",
        start: this.cursor,
        end: this.cursor,
      });
      index = fence.elements.length - 1;
    }
    this.enterE(fence, index, "text-input");
    const result = this.adoptEChange(
      this.text + text,
      this.text.length + text.length,
      this.text.length + text.length,
    );
    return result.adopted;
  }

  /**
   * High-miss T native insertion at frame tail: use the unused sentinel to open
   * a fence, add the new token element inside it, and enter E. This does not yet
   * model window old-draft consumption or full fence/window adoption.
   */
  private adoptHighMissTInsertion(
    newText: string,
    selectionStart: number,
    selectionEnd: number,
  ): AdoptTextResult {
    const [oldStart, oldEnd] = this.getSelectionRange();
    if (
      oldStart !== oldEnd ||
      oldStart !== this.cursor ||
      this.cursor !== this.text.length ||
      selectionStart !== selectionEnd
    ) {
      return { adopted: false, reason: "high-miss-unsupported" };
    }

    const edit = inferTextEdit(
      this.text,
      newText,
      this.cursor,
      this.getSelectionRange(),
    );
    if (
      edit.start !== this.cursor ||
      edit.end !== this.cursor ||
      edit.replacement.length === 0
    ) {
      return { adopted: false, reason: "high-miss-unsupported" };
    }

    const start = this.text.length;
    const fence = this.useTailSentinel();
    if (!fence) {
      return { adopted: false, reason: "high-miss-unsupported" };
    }

    fence.elements.push({ kind: "token", start, end: start });
    this.cursor = start;
    this.enterE(fence, fence.elements.length - 1, "text-input");
    this.insertTextInFocus(edit.replacement);
    this.setSelection(this.cursor, this.cursor);
    return { adopted: true };
  }

  private adoptTTextChange(
    newText: string,
    selectionStart: number,
    selectionEnd: number,
  ): AdoptTextResult {
    const [oldStart, oldEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return { adopted: false, reason: "t-mode-unsupported" };
    }

    if (oldStart !== oldEnd) {
      const edit = inferTextEdit(
        this.text,
        newText,
        this.cursor,
        this.getSelectionRange(),
      );
      if (edit.start !== oldStart || edit.end !== oldEnd) {
        return { adopted: false, reason: "t-mode-unsupported" };
      }
      if (!this.deleteSelectionInT()) {
        return { adopted: false, reason: "t-mode-unsupported" };
      }
      this.cursor = oldStart;
      this.selectionAnchor = null;
      if (edit.replacement.length > 0) {
        // Selection replacement deletes the selection first and the
        // replacement text must not trigger a second token-start fall_E
        // replacement of the following token.
        if (!this.insertTSelectionReplacement(edit.replacement)) {
          return { adopted: false, reason: "t-mode-unsupported" };
        }
      }
      this.setSelection(this.cursor, this.cursor);
      return { adopted: true };
    }

    if (oldStart !== this.cursor) {
      return { adopted: false, reason: "t-mode-unsupported" };
    }

    const edit = inferTextEdit(
      this.text,
      newText,
      this.cursor,
      this.getSelectionRange(),
    );
    if (
      edit.start !== this.cursor ||
      edit.end !== this.cursor ||
      edit.replacement.length === 0
    ) {
      return { adopted: false, reason: "t-mode-unsupported" };
    }

    const report = this.dispatch({ kind: "text-input", text: edit.replacement });
    if (report.handledBy === null) {
      return { adopted: false, reason: "t-mode-unsupported" };
    }

    // T text entry entered E and already placed the kernel cursor. Do not use
    // the DOM selection here: fall_E replacement may have made the kernel text
    // shorter than newText.
    this.setSelection(this.cursor, this.cursor);
    return { adopted: true };
  }

  /**
   * Insert replacement text after a T selection was already deleted. Unlike
   * ordinary T text entry, this must not run fall_E and replace the following
   * token a second time.
   */
  private insertTSelectionReplacement(text: string): boolean {
    let focus = this.findFocusAtPosition(this.cursor);
    if (!focus) {
      const starting = this.findTokenStartingAt(this.cursor);
      if (starting) {
        focus = {
          container: starting.container,
          elementIndex: starting.container.elements.indexOf(starting.element),
        };
      }
    }
    if (!focus && this.cursor > 0) {
      focus = this.findFocusAtPosition(this.cursor - 1);
    }
    if (focus) {
      this.enterE(focus.container, focus.elementIndex, "text-input");
      this.insertTextInFocus(text);
      return true;
    }
    if (this.cursor === this.text.length) {
      const container = this.createTokenContainerAtTail();
      this.enterE(container, 0, "text-input");
      this.insertTextInFocus(text);
      return true;
    }
    return false;
  }

  /** Find the element containing a UTF-16 text position. */
  findFocusAtPosition(position: number): ElementFocus | null {
    for (const container of this.containers) {
      for (let elementIndex = 0; elementIndex < container.elements.length; elementIndex += 1) {
        const element = container.elements[elementIndex];
        if (element && position >= element.start && position < element.end) {
          return { container, elementIndex };
        }
      }
    }
    return null;
  }

  /** Create an empty token container at the frame tail (before any sentinel). */
  createTokenContainerAtTail(): StateContainer {
    const start = this.text.length;
    const container: StateContainer = {
      kind: "token",
      elements: [{ kind: "token", start, end: start }],
    };
    const sentinelIndex = this.containers.findIndex((item) => item.kind === "sentinel");
    if (sentinelIndex >= 0) {
      this.containers.splice(sentinelIndex, 0, container);
    } else {
      this.containers.push(container);
    }
    this.syncHandlerActivation();
    return container;
  }

  /** Insert text at the cursor inside the currently focused element. */
  insertTextInFocus(text: string): boolean {
    if (text.length === 0 || this.mode !== "E" || !this.focus) {
      return false;
    }
    const focus = this.focus;
    const element = this.elementAt(focus);
    if (this.cursor < element.start || this.cursor > element.end) {
      throw new RangeError("Cursor is outside the focused element");
    }

    const insertion = this.cursor;
    const delta = text.length;
    this.text = this.text.slice(0, insertion) + text + this.text.slice(insertion);

    for (const container of this.containers) {
      for (let elementIndex = 0; elementIndex < container.elements.length; elementIndex += 1) {
        const candidate = container.elements[elementIndex];
        if (!candidate) {
          continue;
        }
        if (container === focus.container && elementIndex === focus.elementIndex) {
          candidate.end += delta;
        } else if (candidate.start >= insertion) {
          candidate.start += delta;
          candidate.end += delta;
        } else if (candidate.end > insertion) {
          candidate.end += delta;
        }
      }
    }

    this.cursor += delta;
    this.selectionAnchor = null;
    return true;
  }

  /**
   * Remove the focused element's text while leaving the element in place.
   * Used for the default token-start fall_E replacement before inserting the
   * replacement text.
   */
  deleteFocusedElementText(): boolean {
    if (this.mode !== "E" || !this.focus) {
      return false;
    }
    const focus = this.focus;
    const element = this.elementAt(focus);
    if (element.start === element.end) {
      return false;
    }

    const start = element.start;
    const end = element.end;
    const delta = end - start;
    this.text = this.text.slice(0, start) + this.text.slice(end);

    for (const container of this.containers) {
      for (let elementIndex = 0; elementIndex < container.elements.length; elementIndex += 1) {
        const candidate = container.elements[elementIndex];
        if (!candidate) {
          continue;
        }
        if (container === focus.container && elementIndex === focus.elementIndex) {
          candidate.end = start;
        } else if (candidate.start >= end) {
          candidate.start -= delta;
          candidate.end -= delta;
        } else if (candidate.end > start) {
          candidate.end = Math.max(candidate.start, candidate.end - delta);
        }
      }
    }

    if (this.cursor >= end) {
      this.cursor -= delta;
    } else if (this.cursor > start) {
      this.cursor = start;
    }
    this.selectionAnchor = null;
    return true;
  }

  /** Delete one code point before the cursor, staying inside the focus element. */
  deleteBackwardInFocus(): boolean {
    if (this.mode !== "E" || !this.focus) {
      return false;
    }
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInFocus();
    }
    const element = this.elementAt(this.focus);
    if (this.cursor <= element.start) {
      return false;
    }
    const from = previousCodePointBoundary(this.text, this.cursor);
    this.deleteTextRange(from, this.cursor);
    this.cursor = from;
    this.selectionAnchor = null;
    return true;
  }

  /** Delete one code point after the cursor, staying inside the focus element. */
  deleteForwardInFocus(): boolean {
    if (this.mode !== "E" || !this.focus) {
      return false;
    }
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInFocus();
    }
    const element = this.elementAt(this.focus);
    if (this.cursor >= element.end) {
      return false;
    }
    const to = nextCodePointBoundary(this.text, this.cursor);
    this.deleteTextRange(this.cursor, to);
    this.selectionAnchor = null;
    return true;
  }

  private deleteSelectionInFocus(): boolean {
    if (this.mode !== "E" || !this.focus) {
      return false;
    }
    const element = this.elementAt(this.focus);
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart === selectionEnd) {
      return false;
    }
    if (selectionStart < element.start || selectionEnd > element.end) {
      return false;
    }
    this.deleteTextRange(selectionStart, selectionEnd);
    this.cursor = selectionStart;
    this.selectionAnchor = null;
    return true;
  }

  /**
   * Normal token-mode E is often backed by one frozen element for the whole
   * text. For editing/mouse/selection boundaries we still honour the visible
   * tokenizer token as the E unit, so leaving that token enters T.
   */
  private usesVisualTokenScope(): boolean {
    return (
      this.mode === "E" &&
      this.settings.editMode === "token" &&
      this.settings.errorMode === "normal" &&
      this.activeFence === null &&
      this.active?.kind === "token" &&
      this.focus !== null
    );
  }

  private ensureEditTokenRange(): { start: number; end: number } | null {
    if (!this.usesVisualTokenScope() || !this.focus) {
      return null;
    }
    const element = this.elementAt(this.focus);
    const result = tokenizeText(this.text, {
      errorMode: "normal",
      cursor: this.cursor,
      protectCount: this.settings.protectCount,
      protectAnchor: "tail",
    });
    const innerTokens = result.tokens.filter(
      (token) => token.start >= element.start && token.end <= element.end,
    );
    const innerGaps = result.gaps.filter(
      (gap) => gap.start >= element.start && gap.end <= element.end,
    );
    const elementIsOneToken =
      innerTokens.length === 1 &&
      innerTokens[0]?.start === element.start &&
      innerTokens[0]?.end === element.end &&
      innerGaps.length === 0;
    if (elementIsOneToken) {
      const onlyToken = innerTokens[0];
      if (onlyToken?.forcedByProtection) {
        // All protected tail characters (including gaps between them) form one
        // character-level editing block: every protected character steps by
        // character before E leaves to T.
        const forced = result.tokens.filter((entry) => entry.forcedByProtection);
        const first = forced[0];
        const last = forced[forced.length - 1];
        if (first && last) {
          this.editTokenRange = {
            start: first.start,
            end: last.end,
            text: this.text,
          };
          return this.editTokenRange;
        }
      }
      this.editTokenRange = {
        start: element.start,
        end: element.end,
        text: this.text,
      };
      return this.editTokenRange;
    }
    if (
      this.editTokenRange &&
      this.editTokenRange.text === this.text &&
      this.cursor >= this.editTokenRange.start &&
      this.cursor <= this.editTokenRange.end
    ) {
      return this.editTokenRange;
    }
    const token =
      innerTokens.find(
        (entry) => entry.start <= this.cursor && this.cursor < entry.end,
      ) ?? innerTokens.find((entry) => entry.end === this.cursor);
    if (token?.forcedByProtection) {
      // Starting in any protected character edits the whole protected block
      // (including internal gaps); every ArrowLeft inside it is character-level.
      const forced = result.tokens.filter((entry) => entry.forcedByProtection);
      const first = forced[0];
      const last = forced[forced.length - 1];
      if (first && last) {
        this.editTokenRange = {
          start: first.start,
          end: last.end,
          text: this.text,
        };
        return this.editTokenRange;
      }
    }
    this.editTokenRange = token
      ? { start: token.start, end: token.end, text: this.text }
      : null;
    return this.editTokenRange;
  }

  /**
   * True when a non-extending Backspace/Delete at the current E position would
   * leave the visual token (including a caret parked in a gap). Handlers then
   * exit to T and hand the same key to the T deletion path.
   */
  shouldLeaveEditTokenOnDelete(direction: -1 | 1): boolean {
    if (!this.usesVisualTokenScope() || this.selectionAnchor !== null) {
      return false;
    }
    const range = this.ensureEditTokenRange();
    if (!range) {
      return true;
    }
    return direction < 0
      ? this.cursor <= range.start
      : this.cursor >= range.end;
  }

  /**
   * Move by one code point inside the focus element. With extend, maintain the
   * selection anchor; returning false at the boundary lets the handler exit to
   * T and continue the same selection extension there.
   */
  moveCursorInFocus(direction: -1 | 1, extend = false): boolean {
    if (this.mode !== "E" || !this.focus) {
      return false;
    }
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    const element = this.elementAt(this.focus);
    let elementStart = element.start;
    let elementEnd = element.end;
    if (this.usesVisualTokenScope()) {
      const range = this.ensureEditTokenRange();
      if (!range || this.cursor < range.start || this.cursor > range.end) {
        return false;
      }
      elementStart = range.start;
      elementEnd = range.end;
    }
    const [selectionStart, selectionEnd] = this.getSelectionRange();

    if (!extend) {
      if (selectionStart !== selectionEnd) {
        this.cursor = direction < 0 ? selectionStart : selectionEnd;
        this.selectionAnchor = null;
        return true;
      }
      if (direction < 0) {
        if (this.cursor <= elementStart) {
          return false;
        }
        this.cursor = previousCodePointBoundary(this.text, this.cursor);
        this.selectionAnchor = null;
        return true;
      }
      if (this.cursor >= elementEnd) {
        return false;
      }
      this.cursor = nextCodePointBoundary(this.text, this.cursor);
      this.selectionAnchor = null;
      return true;
    }

    if (this.selectionAnchor === null) {
      this.selectionAnchor = this.cursor;
    }
    if (direction < 0) {
      if (this.cursor <= elementStart) {
        return false;
      }
      this.cursor = previousCodePointBoundary(this.text, this.cursor);
    } else {
      if (this.cursor >= elementEnd) {
        return false;
      }
      this.cursor = nextCodePointBoundary(this.text, this.cursor);
    }
    if (this.selectionAnchor === this.cursor) {
      this.selectionAnchor = null;
    }
    return true;
  }

  /**
   * T-mode token navigation: unshifted left moves 4 token units, right moves
   * 1; Shift extends selection by 1 token unit. Gap containers are skipped;
   * group child tokens count individually.
   */
  moveCursorInT(direction: -1 | 1, extend = false): boolean {
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (!extend) {
      if (selectionStart !== selectionEnd) {
        this.cursor = direction < 0 ? selectionStart : selectionEnd;
        this.selectionAnchor = null;
        return true;
      }
      const steps = direction < 0 ? 4 : 1;
      let moved = false;
      for (let index = 0; index < steps; index += 1) {
        const next =
          direction < 0
            ? this.stepTokenLeft(this.cursor)
            : this.stepTokenRightLanding(this.cursor);
        if (next === this.cursor) {
          break;
        }
        this.cursor = next;
        moved = true;
      }
      this.selectionAnchor = null;
      return moved;
    }

    if (this.selectionAnchor === null) {
      this.selectionAnchor = this.cursor;
    }
    const next =
      direction < 0 ? this.stepTokenLeft(this.cursor) : this.stepTokenRight(this.cursor);
    if (next === this.cursor) {
      return false;
    }
    this.cursor = next;
    if (this.selectionAnchor === this.cursor) {
      this.selectionAnchor = null;
    }
    return true;
  }

  /**
   * V2 high-level movement, independent of the legacy T/E navigation split.
   * `char` steps by grapheme cluster; `token` steps to the next/previous word
   * or symbol token (both are units; gaps are no longer skipped). The caller
   * maps plain/Ctrl/Shift onto (unit, extend); Shift is always handled as
   * `unit: "char"` by the UI.
   */
  moveByUnit(unit: StateUnit, direction: -1 | 1, extend = false): boolean {
    if (this.pendingCommit || this.activeFence) {
      return false;
    }
    // In normal Token mode, typing enters E. V2 navigation never depends on
    // that hidden state: leave E, retokenize, then move by the requested unit.
    if (this.mode === "E") {
      this.exitToT("arrow");
    }
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (!extend) {
      if (selectionStart !== selectionEnd) {
        this.cursor = direction < 0 ? selectionStart : selectionEnd;
        this.selectionAnchor = null;
        return true;
      }
      const target = this.unitStep(this.cursor, direction, unit);
      if (target === this.cursor) {
        return false;
      }
      this.cursor = target;
      this.selectionAnchor = null;
      return true;
    }

    if (this.selectionAnchor === null) {
      this.selectionAnchor = this.cursor;
    }
    const target = this.unitStep(this.cursor, direction, unit);
    if (target === this.cursor) {
      return false;
    }
    this.cursor = target;
    if (this.selectionAnchor === this.cursor) {
      this.selectionAnchor = null;
    }
    return true;
  }

  /**
   * V2 Ctrl+Shift+Left/Right token grab-move (P model).
   *
   * - selection non-empty: the whole selection is a transient block (it may
   *   split tokens); otherwise the token containing the caret is grabbed;
   * - the block swaps with one adjacent token/fragment in the requested
   *   direction; symbols are tokens too; a multi-symbol token is atomic;
   * - the block's selection/caret follows the moved block; the text is
   *   retokenized; one undo snapshot is recorded.
   *
   * First V2 version intentionally allows only normal mode without an active
   * fence/window. Frozen high-miss windows need a separate old-draft/Y1 design.
   */
  grabMove(direction: -1 | 1): boolean {
    if (
      this.pendingCommit ||
      this.activeFence ||
      this.settings.errorMode !== "normal"
    ) {
      return false;
    }

    const [selectionStart, selectionEnd] = this.getSelectionRange();
    const hasSelection = selectionStart !== selectionEnd;
    const units = this.tokenUnitRanges();
    if (units.length === 0) {
      return false;
    }

    let blockStart: number;
    let blockEnd: number;
    if (hasSelection) {
      blockStart = selectionStart;
      blockEnd = selectionEnd;
    } else {
      const caret = this.cursor;
      let unit =
        units.find((candidate) => candidate.start <= caret && caret < candidate.end) ??
        null;
      if (!unit && caret >= this.text.length) {
        unit = units[units.length - 1] ?? null;
      }
      if (!unit && caret <= 0) {
        unit = units[0] ?? null;
      }
      if (!unit) {
        return false;
      }
      blockStart = unit.start;
      blockEnd = unit.end;
    }
    if (blockEnd <= blockStart) {
      return false;
    }

    // Adjacent "token" may be a whole token, or the unselected prefix/suffix
    // fragment when the selection splits a token at that boundary.
    let adjacentStart: number;
    let adjacentEnd: number;
    if (direction < 0) {
      if (blockStart <= 0) {
        return false;
      }
      const previousPosition = blockStart - 1;
      const unit = units.find(
        (candidate) =>
          candidate.start <= previousPosition && previousPosition < candidate.end,
      );
      if (!unit) {
        return false;
      }
      adjacentStart = unit.start;
      adjacentEnd = blockStart;
    } else {
      if (blockEnd >= this.text.length) {
        return false;
      }
      const unit = units.find(
        (candidate) => candidate.start <= blockEnd && blockEnd < candidate.end,
      );
      if (!unit) {
        return false;
      }
      adjacentStart = blockEnd;
      adjacentEnd = unit.end;
    }
    if (adjacentEnd <= adjacentStart) {
      return false;
    }

    const blockText = this.text.slice(blockStart, blockEnd);
    const adjacentText = this.text.slice(adjacentStart, adjacentEnd);
    let nextText: string;
    if (direction < 0) {
      // A = [0, adjacentStart), block, adjacent, C = [blockEnd, ...]
      nextText =
        this.text.slice(0, adjacentStart) +
        blockText +
        adjacentText +
        this.text.slice(blockEnd);
    } else {
      // A = [0, blockStart), adjacent, B = [blockEnd, adjacentStart), block, C
      nextText =
        this.text.slice(0, blockStart) +
        adjacentText +
        this.text.slice(blockEnd, adjacentStart) +
        blockText +
        this.text.slice(adjacentEnd);
    }
    if (nextText === this.text) {
      return false;
    }

    // Left swap: result = A + Block + Adjacent + B + C, so the block starts at
    // adjacentStart. Right swap: A + Adjacent + B + Block + C; A has length
    // blockStart and the block starts after A + Adjacent + B = adjacentEnd -
    // blockText.length.
    const newBlockStart =
      direction < 0 ? adjacentStart : adjacentEnd - blockText.length;
    const newBlockEnd = newBlockStart + blockText.length;
    const focusAtStart = hasSelection && this.cursor === selectionStart;
    const caretOffset = hasSelection
      ? 0
      : Math.max(0, Math.min(blockText.length, this.cursor - blockStart));

    const before = this.captureSnapshot();
    if (this.mode === "E") {
      this.exitToT("explicit");
    }
    this.text = nextText;
    this.rebuildFlatContainers();
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    if (hasSelection) {
      if (focusAtStart) {
        this.cursor = newBlockStart;
        this.selectionAnchor = newBlockEnd;
      } else {
        this.cursor = newBlockEnd;
        this.selectionAnchor = newBlockStart;
      }
    } else {
      this.cursor = newBlockStart + caretOffset;
      this.selectionAnchor = null;
    }
    this.rescan();
    this.recordHistory(before);
    return true;
  }

  private unitStep(
    position: number,
    direction: -1 | 1,
    unit: StateUnit,
  ): number {
    const clamped = clamp(position, 0, this.text.length);
    if (unit === "char") {
      return direction < 0
        ? previousCodePointBoundary(this.text, clamped)
        : nextCodePointBoundary(this.text, clamped);
    }
    const units = this.tokenUnitRanges();
    if (direction < 0) {
      let target = 0;
      for (const candidate of units) {
        if (candidate.start < clamped) {
          target = candidate.start;
        } else {
          break;
        }
      }
      return target;
    }
    let target = this.text.length;
    for (const candidate of units) {
      if (candidate.start > clamped) {
        target = candidate.start;
        break;
      }
    }
    return target;
  }

  /**
   * Token/symbol units covering the whole text: word tokens (including the
   * forced single-character protected tail tokens) plus contiguous symbol
   * runs. Legacy `gap` elements/containers are the symbol tokens in the new
   * model; there are no zero-length units.
   */
  private tokenUnitRanges(): TextRange[] {
    const result = tokenizeText(this.text, {
      errorMode: this.settings.errorMode,
      cursor: this.cursor,
      protectCount: this.settings.protectCount,
      protectAnchor: "tail",
    });
    const units: TextRange[] = [];
    for (const token of result.tokens) {
      if (token.end > token.start) {
        units.push({ start: token.start, end: token.end });
      }
    }
    for (const gap of result.gaps) {
      if (gap.end > gap.start) {
        units.push({ start: gap.start, end: gap.end });
      }
    }
    units.sort((left, right) => left.start - right.start || left.end - right.end);
    return units;
  }

  /**
   * Replace all ordinary containers with a fresh flat token/symbol split.
   * Used by grab-move because a text reorder invalidates old group ranges;
   * group/window-group boundaries are not semantically required after the
   * text itself has been reordered. Sentinel containers are preserved.
   */
  private rebuildFlatContainers(): void {
    const sentinel = this.tailSentinel;
    this.containers = this.buildSegmentContainers(0, this.text.length);
    if (sentinel) {
      this.containers.push(sentinel);
    }
    this.mode = "T";
    this.active = null;
    this.focus = null;
    this.editTokenRange = null;
    this.syncHandlerActivation();
  }

  private tokenElements(): StateElement[] {
    const tokens: StateElement[] = [];
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element.kind === "token") {
          tokens.push(element);
        }
      }
    }
    tokens.sort((left, right) => left.start - right.start || left.end - right.end);
    return tokens;
  }

  private stepTokenLeft(position: number): number {
    const tokens = this.tokenElements();
    let target: StateElement | null = null;
    for (const token of tokens) {
      if (token.start < position) {
        target = token;
      } else {
        break;
      }
    }
    return target ? target.start : previousCodePointBoundary(this.text, position);
  }

  private stepTokenRight(position: number): number {
    const tokens = this.tokenElements();
    for (const token of tokens) {
      if (token.end > position) {
        return token.end;
      }
    }
    return nextCodePointBoundary(this.text, position);
  }

  /**
   * Unshifted T ArrowRight landing: land on the start of the next token,
   * skipping any non-empty gap (single or multi-symbol), instead of landing on
   * the previous token's tail before the gap. For the last token, move to its
   * tail so the frame end is still reachable by ArrowRight.
   * Shift+ArrowRight keeps using stepTokenRight (it selects a whole token).
   */
  private stepTokenRightLanding(position: number): number {
    const tokens = this.tokenElements();
    if (tokens.length === 0) {
      // Gap-only frame: no token landing exists, so move by code point instead
      // of making ArrowRight inert.
      return nextCodePointBoundary(this.text, position);
    }
    let current: StateElement | null = null;
    for (const token of tokens) {
      if (token.start <= position) {
        current = token;
      } else {
        break;
      }
    }
    if (!current) {
      // Leading gap: jump to the first token start.
      const first = tokens[0];
      return first && first.start > position ? first.start : position;
    }
    const next = tokens.find((token) => token.start > current.start);
    if (next) {
      return next.start;
    }
    if (position < current.end) {
      return current.end;
    }
    // Trailing gap after the last token: no next token exists, so move by code
    // point so ArrowRight can still reach the frame tail (and is not inert).
    return nextCodePointBoundary(this.text, position);
  }

  /**
   * T Backspace. At a token left boundary, a preceding gap is shortened by one
   * code point (gap shortcut); otherwise the previous token unit is removed.
   * Selection deletion and high-miss window rules are not part of this helper.
   */
  /**
   * High-miss token-boundary Backspace: the container may still be one token
   * (frozen fence/window or a tokenizer-derived group), but deletion units are
   * defined by the current tokenizer. Preceding gap characters are removed one
   * code point at a time; otherwise the token before the cursor is removed.
   */
  deleteBackwardInHighMissUnit(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInT();
    }
    if (this.cursor <= 0) {
      return false;
    }
    const position = this.cursor;
    const focusElement =
      this.mode === "E" && this.focus
        ? this.focus.container.elements[this.focus.elementIndex]
        : undefined;
    const result = tokenizeText(this.text, {
      errorMode: this.settings.errorMode,
      cursor: position,
      protectCount: this.settings.protectCount,
    });

    const precedingGap =
      result.gaps.find((gap) => gap.end === position) ??
      result.gaps.find((gap) => gap.start <= position && position < gap.end);
    if (precedingGap && precedingGap.start < position) {
      const from = previousCodePointBoundary(this.text, position);
      if (from >= precedingGap.start) {
        this.deleteRangeAndRepairFocus(from, position, focusElement);
        return true;
      }
    }

    let target: { start: number; end: number } | null = null;
    for (const token of result.tokens) {
      if (token.start < position) {
        target = token;
      } else {
        break;
      }
    }
    if (target) {
      this.deleteRangeAndRepairFocus(target.start, target.end, focusElement);
      return true;
    }

    const from = previousCodePointBoundary(this.text, position);
    this.deleteRangeAndRepairFocus(from, position, focusElement);
    return true;
  }

  private deleteRangeAndRepairFocus(
    start: number,
    end: number,
    focusElement: StateElement | undefined,
  ): void {
    if (
      this.activeFence?.lifecycle === "window" &&
      this.windowOverwriteStarted
    ) {
      this.windowOldDraftRanges = transformRangesForEdit(
        this.windowOldDraftRanges,
        start,
        end,
        0,
        this.text.length - (end - start),
      );
    }
    this.deleteTextRange(start, end);
    this.cursor = start;
    this.selectionAnchor = null;
    this.pruneEmptyElements();
    if (this.mode !== "E" || !this.focus) {
      return;
    }
    const index = focusElement
      ? this.focus.container.elements.indexOf(focusElement)
      : -1;
    if (index >= 0) {
      this.focus = { container: this.focus.container, elementIndex: index };
      return;
    }
    // The focused element was emptied and removed; leave E so no stale focus
    // survives. Fence/window lifecycle is preserved.
    this.exitToT("delete");
  }

  deleteBackwardInT(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInT();
    }
    if (this.startWindowOverwrite()) {
      return true;
    }
    const position = this.cursor;
    if (position <= 0) {
      return false;
    }

    const highMissCharacter =
      this.settings.errorMode === "high" &&
      (this.settings.backspaceSuite === "character" ||
        (this.settings.backspaceSuite === "range-overwrite" &&
          this.settings.editMode === "character"));
    if (this.settings.backspaceSuite === "character" || highMissCharacter) {
      const from = previousCodePointBoundary(this.text, position);
      this.deleteTextRange(from, position);
      this.cursor = from;
      this.selectionAnchor = null;
      this.pruneEmptyElements();
      return true;
    }

    if (
      this.settings.errorMode === "high" &&
      (this.settings.backspaceSuite === "token-boundary" ||
        this.settings.backspaceSuite === "range-overwrite")
    ) {
      return this.deleteBackwardInHighMissUnit();
    }

    // Gap shortcut: delete a preceding gap character before falling back to a
    // whole token. This also covers a trailing gap at the frame end (for
    // example a punctuation mark after the last token), not only a gap before
    // a token at its left boundary.
    const precedingGap =
      this.findGapEndingAt(position) ?? this.findGapAt(position);
    if (precedingGap) {
      const custom = precedingGap.container.ops?.delete_unit;
      if (custom) {
        if (custom(this, precedingGap.container, precedingGap.element, -1)) {
          this.syncHandlerActivation();
          return true;
        }
      }
      if (this.deleteCodePointInElement(precedingGap.container, precedingGap.element, -1)) {
        return true;
      }
    }

    const previousToken = this.findLastTokenStartingBefore(position);
    if (previousToken) {
      const from = previousToken.element.start;
      this.deleteTextRange(from, previousToken.element.end);
      this.cursor = from;
      this.selectionAnchor = null;
      this.pruneAfterDeletion(previousToken);
      return true;
    }

    const from = previousCodePointBoundary(this.text, position);
    this.deleteTextRange(from, position);
    this.cursor = from;
    this.selectionAnchor = null;
    return true;
  }

  /**
   * T Delete. A gap under the cursor loses one code point; otherwise the next
   * token unit is removed. Selection deletion and high-miss rules are deferred.
   */
  deleteForwardInT(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      return this.deleteSelectionInT();
    }
    const position = this.cursor;
    if (position >= this.text.length) {
      return false;
    }

    if (this.settings.backspaceSuite === "character") {
      const to = nextCodePointBoundary(this.text, position);
      this.deleteTextRange(position, to);
      this.cursor = position;
      this.selectionAnchor = null;
      this.pruneEmptyElements();
      return true;
    }

    const gap = this.findGapAt(position);
    if (gap) {
      const custom = gap.container.ops?.delete_unit;
      if (custom) {
        if (custom(this, gap.container, gap.element, 1)) {
          this.syncHandlerActivation();
          return true;
        }
      }
      if (this.deleteCodePointInElement(gap.container, gap.element, 1)) {
        return true;
      }
    }

    const nextToken = this.findFirstTokenEndingAfter(position);
    if (nextToken) {
      const from = nextToken.element.start;
      this.deleteTextRange(from, nextToken.element.end);
      this.cursor = from;
      this.selectionAnchor = null;
      this.pruneAfterDeletion(nextToken);
      return true;
    }

    const to = nextCodePointBoundary(this.text, position);
    this.deleteTextRange(position, to);
    this.cursor = position;
    this.selectionAnchor = null;
    return true;
  }

  /**
   * Delete one code point inside an element using the current cursor. Ops
   * delete_unit implementations may call this to delegate to the default
   * gap/token deletion mechanics.
   */
  deleteCodePointInElement(
    container: StateContainer,
    element: StateElement,
    direction: -1 | 1,
  ): boolean {
    if (direction < 0) {
      if (element.start >= this.cursor) {
        return false;
      }
      const end = Math.min(this.cursor, element.end);
      const from = Math.max(element.start, previousCodePointBoundary(this.text, end));
      if (from >= end) {
        return false;
      }
      this.deleteTextRange(from, end);
      this.cursor = from;
    } else {
      if (this.cursor >= element.end) {
        return false;
      }
      const from = Math.max(this.cursor, element.start);
      const to = Math.min(element.end, nextCodePointBoundary(this.text, from));
      if (to <= from) {
        return false;
      }
      this.deleteTextRange(from, to);
    }
    this.selectionAnchor = null;
    this.pruneAfterDeletion({ container, element });
    return true;
  }

  private findTokenStartingAt(position: number): ElementRef | null {
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element.kind === "token" && element.start === position && element.end > element.start) {
          return { container, element };
        }
      }
    }
    return null;
  }

  private findGapEndingAt(position: number): ElementRef | null {
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element.kind === "gap" && element.end === position && element.start < element.end) {
          return { container, element };
        }
      }
    }
    return null;
  }

  private findGapAt(position: number): ElementRef | null {
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element.kind === "gap" && position >= element.start && position < element.end) {
          return { container, element };
        }
      }
    }
    return null;
  }

  private findLastTokenStartingBefore(position: number): ElementRef | null {
    let target: ElementRef | null = null;
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element.kind === "token" && element.start < position) {
          if (!target || element.start > target.element.start) {
            target = { container, element };
          }
        }
      }
    }
    return target;
  }

  private findFirstTokenEndingAfter(position: number): ElementRef | null {
    let target: ElementRef | null = null;
    for (const container of this.containers) {
      for (const element of container.elements) {
        if (element.kind === "token" && element.end > position) {
          if (!target || element.start < target.element.start) {
            target = { container, element };
          }
        }
      }
    }
    return target;
  }

  private deleteSelectionInT(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart === selectionEnd) {
      return false;
    }
    this.deleteTextRange(selectionStart, selectionEnd);
    this.cursor = selectionStart;
    this.selectionAnchor = null;
    this.pruneEmptyElements();
    return true;
  }

  private pruneEmptyElements(): void {
    for (let containerIndex = this.containers.length - 1; containerIndex >= 0; containerIndex -= 1) {
      const container = this.containers[containerIndex];
      if (!container) {
        continue;
      }
      for (let elementIndex = container.elements.length - 1; elementIndex >= 0; elementIndex -= 1) {
        const element = container.elements[elementIndex];
        if (element && element.start === element.end) {
          container.elements.splice(elementIndex, 1);
        }
      }
      if (
        container.elements.length === 0 &&
        container.kind !== "fence" &&
        container.kind !== "window-group" &&
        container.kind !== "sentinel"
      ) {
        this.containers.splice(containerIndex, 1);
      }
    }
    this.syncHandlerActivation();
  }

  private pruneAfterDeletion(target: ElementRef): void {
    if (target.element.start !== target.element.end) {
      return;
    }
    const elementIndex = target.container.elements.indexOf(target.element);
    if (elementIndex >= 0) {
      target.container.elements.splice(elementIndex, 1);
    }
    if (
      target.container.elements.length === 0 &&
      target.container.kind !== "fence" &&
      target.container.kind !== "window-group" &&
      target.container.kind !== "sentinel"
    ) {
      const containerIndex = this.containers.indexOf(target.container);
      if (containerIndex >= 0) {
        this.containers.splice(containerIndex, 1);
      }
    }
    this.syncHandlerActivation();
  }

  isAtTokenLeftBoundary(container: StateContainer, focus: ElementFocus): boolean {
    if (focus.container !== container) {
      return false;
    }
    const element = this.elementAt(focus);
    return element?.kind === "token" && this.cursor === element.start && element.start >= 0;
  }

  /** Evaluate the default fall_E policy for this runtime. */
  defaultFallEAction(
    container: StateContainer,
    focus: ElementFocus,
    cause: EntryCause,
  ): FallEAction {
    if (focus.container !== container) {
      return "noop";
    }
    if (!this.settings.entryReplaceEnabled) {
      return "noop";
    }
    if (cause !== "text-input") {
      return "noop";
    }
    const element = this.elementAt(focus);
    if (!element || element.kind !== "token") {
      return "noop";
    }
    if (this.cursor !== element.start) {
      return "noop";
    }
    return "replace-focused-element";
  }

  /** Evaluate fall_E using container ops when present, otherwise the default. */
  fallEAction(
    container: StateContainer,
    focus: ElementFocus,
    cause: EntryCause = "program",
  ): FallEAction {
    return (
      container.ops?.fall_E?.(this, container, focus, cause) ??
      this.defaultFallEAction(container, focus, cause)
    );
  }

  /**
   * Use the current unused tail sentinel: convert it into an open fence and
   * append a fresh unused sentinel. Returns null if there is no sentinel or an
   * active fence/window already exists.
   */
  useTailSentinel(): StateContainer | null {
    if (this.activeFence) {
      return null;
    }
    const sentinel = this.tailSentinel;
    if (!sentinel) {
      return null;
    }
    sentinel.kind = "fence";
    sentinel.lifecycle = "open";
    sentinel.fenceStart = this.text.length;
    this.resetWindowState();
    this.containers.push({ kind: "sentinel", elements: [] });
    this.syncHandlerActivation();
    return sentinel;
  }

  /**
   * Compatibility leave-fence: cancel an unclosed open fence by turning it into
   * an ordinary group. A formed window is left untouched (target behavior).
   */
  leaveFence(): boolean {
    const fence = this.openFence;
    if (!fence) {
      return false;
    }
    if (this.mode === "E") {
      this.exitToT("explicit");
    }
    fence.kind = "group";
    fence.lifecycle = undefined;
    fence.fenceStart = undefined;
    this.resetWindowState();
    this.syncHandlerActivation();
    return true;
  }

  /** Convert an open fence into a window. */
  openWindowFromFence(): StateContainer | null {
    const fence = this.openFence;
    if (!fence) {
      return null;
    }
    fence.fenceStart = this.windowStartOf(fence);
    fence.lifecycle = "window";
    this.resetWindowState();
    this.syncHandlerActivation();
    return fence;
  }

  /**
   * Explicitly finalize the active open fence/window into an ordinary
   * multi-element group. E is left first when needed so exit_T can run; the
   * window lifecycle is then cleared, leaving the container as window-group.
   */
  finalizeFence(cursorToEnd = true): StateContainer | null {
    const fence = this.activeFence;
    if (!fence) {
      return null;
    }
    const wasWindow = fence.lifecycle === "window";
    const start = this.windowStartOf(fence);
    if (this.mode === "E") {
      this.exitToT("explicit");
    }
    if (wasWindow) {
      this.removeOldDraftRanges();
    }
    fence.kind = "window-group";
    fence.lifecycle = undefined;
    fence.fenceStart = undefined;
    this.resetWindowState();
    // After release the old fence becomes a real multi-element group. Split
    // its text into token/gap elements so T deletion operates on token units
    // and the UI renders separate underlines instead of one continuous token.
    fence.elements = this.buildSegmentElements(start, this.text.length);
    if (cursorToEnd) {
      this.cursor = this.text.length;
    }
    this.syncHandlerActivation();
    return fence;
  }

  private windowStartOf(fence: StateContainer): number {
    if (fence.fenceStart !== undefined) {
      return clamp(fence.fenceStart, 0, this.text.length);
    }
    let minimum = this.text.length;
    for (const element of fence.elements) {
      minimum = Math.min(minimum, element.start);
    }
    return clamp(minimum, 0, this.text.length);
  }

  private resetWindowState(): void {
    this.windowOldDraftRanges = [];
    this.windowOverwriteStarted = false;
    this.windowY1 = { active: false, keptSide: null, boundary: null };
  }

  private removeOldDraftRanges(): boolean {
    if (this.windowOldDraftRanges.length === 0) {
      return false;
    }
    const ranges = normalizeTextRanges(
      this.windowOldDraftRanges,
      this.text.length,
    );
    for (let index = ranges.length - 1; index >= 0; index -= 1) {
      const range = ranges[index];
      if (range) {
        this.deleteTextRange(range.start, range.end);
      }
    }
    this.windowOldDraftRanges = [];
    this.windowOverwriteStarted = false;
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    return ranges.length > 0;
  }

  /**
   * Range-overwrite Backspace: mark old draft without deleting text, move the
   * caret to the overwrite start, and force one undo snapshot.
   */
  startWindowOverwrite(direction?: -1 | 1): boolean {
    // Legacy range-overwrite suite path (no explicit direction) remains for
    // old tests/back-compat; V2 uses explicit direction from Ctrl+Backspace /
    // Ctrl+Delete and does not require a suite selection.
    const legacyRangeSuite = this.settings.backspaceSuite === "range-overwrite";
    if (!legacyRangeSuite && direction === undefined) {
      return false;
    }
    const fence = this.activeFence;
    if (
      !fence ||
      fence.lifecycle !== "window" ||
      this.windowOverwriteStarted ||
      this.selectionAnchor !== null ||
      this.cursor < this.windowStartOf(fence)
    ) {
      return false;
    }

    const start = this.windowStartOf(fence);
    const end = this.text.length;
    let redoStart = start;
    let redoEnd = end;
    let cursor = start;

    if (direction !== undefined) {
      // V2 Ctrl+Backspace / Ctrl+Delete: explicitly mark from the current
      // caret to the requested fence boundary. Direction wins over Y1 kept
      // side so the trigger itself is predictable.
      const caret = clamp(this.cursor, start, end);
      if (direction < 0) {
        redoStart = start;
        redoEnd = caret;
        cursor = start;
      } else {
        redoStart = caret;
        redoEnd = end;
        cursor = caret;
      }
    } else if (this.windowY1.active && this.windowY1.keptSide !== null) {
      const boundary = clamp(
        this.windowY1.boundary ??
          (this.windowY1.keptSide === "left" ? start : end),
        start,
        end,
      );
      if (this.windowY1.keptSide === "left") {
        redoStart = boundary;
        redoEnd = end;
        cursor = boundary;
      } else {
        redoStart = start;
        redoEnd = boundary;
        cursor = start;
      }
    }

    const ranges = normalizeTextRanges([{ start: redoStart, end: redoEnd }], end);
    if (ranges.length === 0) {
      return false;
    }

    this.historyForce = true;
    this.windowOldDraftRanges = ranges;
    this.windowOverwriteStarted = true;
    this.windowY1 = { active: false, keptSide: null, boundary: null };
    this.cursor = cursor;
    this.selectionAnchor = null;
    return true;
  }

  /**
   * V2 window range overwrite trigger. Only an active high-miss window is
   * affected; open fences and ordinary editing ignore it.
   */
  windowRangeOverwrite(direction: -1 | 1): boolean {
    return this.startWindowOverwrite(direction);
  }

  getWindowInfo(): {
    overwriteStarted: boolean;
    oldDraftRanges: TextRange[];
    y1: WindowY1State;
  } | null {
    if (this.activeFence?.lifecycle !== "window") {
      return null;
    }
    return {
      overwriteStarted: this.windowOverwriteStarted,
      oldDraftRanges: this.windowOldDraftRanges.map((range) => ({ ...range })),
      y1: { ...this.windowY1 },
    };
  }

  /**
   * Non-Y1 left arrow in a processing window: leaving through the left edge
   * finalizes the window and lands at the normal left-movement target.
   */
  exitWindowByLeftArrow(): boolean {
    const fence = this.activeFence;
    if (
      !fence ||
      fence.lifecycle !== "window" ||
      this.selectionAnchor !== null ||
      this.cursor < this.windowStartOf(fence)
    ) {
      return false;
    }
    const start = this.windowStartOf(fence);
    let target = this.cursor;
    for (let index = 0; index < 4; index += 1) {
      const next = this.stepTokenLeft(target);
      if (next === target) {
        break;
      }
      target = next;
    }
    if (this.cursor !== start && target >= start) {
      return false;
    }

    const removed = normalizeTextRanges(
      this.windowOldDraftRanges,
      this.text.length,
    );
    this.finalizeFence();
    this.cursor = clamp(
      mapPositionAfterRangesRemoved(target, removed),
      0,
      this.text.length,
    );
    this.selectionAnchor = null;
    return true;
  }

  windowY1Active(): boolean {
    const fence = this.activeFence;
    return (
      (this.settings.y1Enabled ||
        this.settings.backspaceSuite === "range-overwrite") &&
      fence?.lifecycle === "window" &&
      !this.windowOverwriteStarted &&
      this.selectionAnchor === null &&
      this.cursor >= this.windowStartOf(fence)
    );
  }

  /** Y1 boundary navigation in a range-overwrite window. Returns true if handled. */
  moveWindowBoundary(direction: -1 | 1): boolean {
    const fence = this.activeFence;
    if (!fence || !this.windowY1Active()) {
      return false;
    }
    const start = this.windowStartOf(fence);
    const end = this.text.length;

    if (!this.windowY1.active || this.windowY1.keptSide === null) {
      this.windowY1 = {
        active: true,
        keptSide: direction < 0 ? "left" : "right",
        boundary: direction < 0 ? start : end,
      };
      this.cursor = direction < 0 ? start : end;
      this.selectionAnchor = null;
      return true;
    }

    const boundary = clamp(
      this.windowY1.boundary ?? (direction < 0 ? start : end),
      start,
      end,
    );
    if (direction < 0) {
      if (boundary <= start) {
        this.finalizeFence();
        this.cursor = start;
        this.selectionAnchor = null;
        return true;
      }
      // After the first arrow, Y1 moves the boundary by one character, not by
      // the frozen window token (which could make every arrow jump edge to edge).
      const next = clamp(previousCodePointBoundary(this.text, boundary), start, end);
      if (next === boundary) {
        return false;
      }
      this.windowY1.boundary = next;
      this.cursor = next;
      return true;
    }

    if (boundary >= end) {
      return false;
    }
    const next = clamp(nextCodePointBoundary(this.text, boundary), start, end);
    if (next === boundary) {
      return false;
    }
    this.windowY1.boundary = next;
    this.cursor = next;
    return true;
  }

  /**
   * Enter E on the focused element. Returns the fall_E action so the caller can
   * apply a replacement through the later editing layer.
   */
  enterE(
    container: StateContainer,
    elementIndex: number,
    cause: EntryCause = "program",
  ): FallEAction {
    const focus: ElementFocus = { container, elementIndex };
    this.elementAt(focus);
    const action = this.fallEAction(container, focus, cause);
    this.mode = "E";
    this.active = container;
    this.focus = focus;
    this.syncHandlerActivation();
    return action;
  }

  /**
   * Leave E for T. Every path calls the active container's exit_T hook first.
   * The hook is container-owned data safety and must not discard content.
   */
  exitToT(cause: ExitCause = "explicit"): void {
    if (this.mode !== "E" || !this.active) {
      return;
    }
    const active = this.active;
    active.ops?.exit_T?.(this, active, cause);
    this.mode = "T";
    this.active = null;
    this.focus = null;
    this.editTokenRange = null;
    if (this.settings.retokenizeOnExit) {
      this.retokenize();
    }
    this.syncHandlerActivation();
  }

  /** Route an event through the priority-based handler set. */
  dispatch(event: StateEvent): DispatchReport {
    const before = this.captureSnapshot();
    const report = this.dispatcher.dispatch(event, this);
    if (before.text !== this.text) {
      this.windowY1 = { active: false, keptSide: null, boundary: null };
      this.rescan();
    }
    if (!this.suppressHistory) {
      this.recordHistory(before);
    } else {
      this.pendingAutoReplaceHistory = false;
    }
    return report;
  }

  /** True between beginCommit() and finishCommit()/cancelCommit(). */
  get commitPending(): boolean {
    return this.pendingCommit !== null;
  }

  /**
   * Capture the current frame immediately without a host transaction. Event
   * handlers use beginCommit() so the host can write the target editor first.
   */
  commitFrame(): FrameCommitResult | null {
    if (this.pendingCommit) {
      return null;
    }
    if (this.text.length === 0) {
      return null;
    }
    const result = this.createCommitResult();
    this.lastCommit = result;
    return result;
  }

  /**
   * Clean-tail predicate for Enter: collapsed caret at the frame end with no
   * managed high-miss fence/window. E/T itself does not disqualify the frame.
   */
  canCommitOnEnter(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    return (
      !this.pendingCommit &&
      this.activeFence === null &&
      selectionStart === selectionEnd &&
      this.cursor === this.text.length
    );
  }

  /**
   * Enter on a clean tail commits in one press, regardless of E/T. E is exited
   * through the normal exit_T path first. An empty frame is a pure line break
   * request: it commits "\n" even when appendTrailingNewline is disabled.
   */
  beginEnterCommit(): FrameCommitResult | null {
    if (!this.canCommitOnEnter()) {
      return null;
    }
    if (this.mode === "E") {
      this.exitToT("explicit");
    }
    this.cursor = this.text.length;
    this.selectionAnchor = null;
    const result: FrameCommitResult =
      this.text.length === 0
        ? { text: "", insertedText: "\n", withNewline: true }
        : this.createCommitResult();
    this.pendingCommit = result;
    this.lastCommit = result;
    return result;
  }

  /**
   * Start a target-editor commit transaction. The frame is not cleared here:
   * the host calls finishCommit() after a successful target write, or
   * cancelCommit() to keep the frame intact.
   */
  beginCommit(): FrameCommitResult | null {
    if (this.pendingCommit) {
      return null;
    }
    if (this.activeFence) {
      return null;
    }
    if (this.text.length === 0) {
      return null;
    }
    const result = this.createCommitResult();
    this.pendingCommit = result;
    this.lastCommit = result;
    return result;
  }

  /** Clear the frame only after the host's target write succeeds. */
  finishCommit(): boolean {
    if (!this.pendingCommit) {
      return false;
    }
    this.pendingCommit = null;
    this.resetFrameState();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.undoAutoFlags.length = 0;
    this.redoAutoFlags.length = 0;
    return true;
  }

  /** Release the commit lock while keeping the frame intact. */
  cancelCommit(): boolean {
    if (!this.pendingCommit) {
      return false;
    }
    this.pendingCommit = null;
    return true;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) {
      return false;
    }
    const wasAuto = this.undoAutoFlags.pop() === true;
    this.redoStack.push(this.captureSnapshot());
    this.redoAutoFlags.push(wasAuto);
    this.restoreSnapshot(previous);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) {
      return false;
    }
    const wasAuto = this.redoAutoFlags.pop() === true;
    this.undoStack.push(this.captureSnapshot());
    this.undoAutoFlags.push(wasAuto);
    this.restoreSnapshot(next);
    return true;
  }

  private captureSnapshot(): RuntimeSnapshot {
    const activeIndex = this.active ? this.containers.indexOf(this.active) : -1;
    const focusContainerIndex = this.focus
      ? this.containers.indexOf(this.focus.container)
      : -1;
    return {
      text: this.text,
      cursor: this.cursor,
      selectionAnchor: this.selectionAnchor,
      mode: this.mode,
      settings: {
        errorMode: this.settings.errorMode,
        editMode: this.settings.editMode,
        backspaceSuite: this.settings.backspaceSuite,
        backspaceInverted: this.settings.backspaceInverted,
        entryReplaceEnabled: this.settings.entryReplaceEnabled,
        y1Enabled: this.settings.y1Enabled,
        retokenizeOnExit: this.settings.retokenizeOnExit,
        protectCount: this.settings.protectCount,
        aliasDefaults: { ...this.settings.aliasDefaults },
      },
      containers: this.containers.map((container) => ({
        kind: container.kind,
        elements: container.elements.map((element) => ({ ...element })),
        ops: container.ops,
        lifecycle: container.lifecycle,
        fenceStart: container.fenceStart,
        id: container.id,
      })),
      activeContainerIndex: activeIndex >= 0 ? activeIndex : null,
      focus:
        focusContainerIndex >= 0 && this.focus
          ? {
              containerIndex: focusContainerIndex,
              elementIndex: this.focus.elementIndex,
            }
          : null,
      matches: this.matches.map((match) => ({ ...match })),
      focusMatchId: this.focusMatchId,
      candidateTargetIndex: this.candidateTargetIndex,
      aliasDefault: this.aliasDefault,
      windowOldDraftRanges: this.windowOldDraftRanges.map((range) => ({ ...range })),
      windowOverwriteStarted: this.windowOverwriteStarted,
      windowY1: { ...this.windowY1 },
    };
  }

  private restoreSnapshot(snapshot: RuntimeSnapshot): void {
    this.text = snapshot.text;
    this.cursor = snapshot.cursor;
    this.selectionAnchor = snapshot.selectionAnchor;
    this.mode = snapshot.mode;
    Object.assign(this.settings, snapshot.settings);
    this.settings.aliasDefaults = { ...snapshot.settings.aliasDefaults };
    this.editTokenRange = null;
    this.containers = snapshot.containers.map((container) => ({
      kind: container.kind,
      elements: container.elements.map((element) => ({ ...element })),
      ops: container.ops,
      lifecycle: container.lifecycle,
      fenceStart: container.fenceStart,
      id: container.id,
    }));

    const active =
      snapshot.activeContainerIndex !== null
        ? this.containers[snapshot.activeContainerIndex] ?? null
        : null;
    this.active = active;
    const focusContainer = snapshot.focus
      ? this.containers[snapshot.focus.containerIndex] ?? null
      : null;
    this.focus =
      focusContainer && snapshot.focus
        ? { container: focusContainer, elementIndex: snapshot.focus.elementIndex }
        : null;
    this.matches = snapshot.matches.map((match) => ({ ...match }));
    this.focusMatchId = snapshot.focusMatchId;
    this.candidateTargetIndex = snapshot.candidateTargetIndex;
    this.aliasDefault = snapshot.aliasDefault;
    this.windowOldDraftRanges = snapshot.windowOldDraftRanges.map((range) => ({
      ...range,
    }));
    this.windowOverwriteStarted = snapshot.windowOverwriteStarted;
    this.windowY1 = { ...snapshot.windowY1 };
    this.syncHandlerActivation();
  }

  private recordHistory(before: RuntimeSnapshot): void {
    const force = this.historyForce;
    this.historyForce = false;
    const autoReplace = this.pendingAutoReplaceHistory;
    this.pendingAutoReplaceHistory = false;
    if (!force && before.text === this.text) {
      return;
    }
    this.undoStack.push(before);
    this.undoAutoFlags.push(autoReplace);
    this.redoStack.length = 0;
    this.redoAutoFlags.length = 0;
    if (this.undoStack.length > 100) {
      this.undoStack.shift();
      this.undoAutoFlags.shift();
    }
  }

  private createCommitResult(): FrameCommitResult {
    const withNewline = this.settings.appendTrailingNewline;
    return {
      text: this.text,
      insertedText: withNewline ? `${this.text}\n` : this.text,
      withNewline,
    };
  }

  private resetFrameState(): void {
    this.text = "";
    this.cursor = 0;
    this.selectionAnchor = null;
    this.mode = "T";
    this.active = null;
    this.focus = null;
    this.editTokenRange = null;
    this.resetWindowState();
    this.matches = [];
    this.focusMatchId = null;
    this.candidateTargetIndex = null;
    const sentinel =
      this.settings.errorMode === "high"
        ? this.containers.find((container) => container.kind === "sentinel")
        : undefined;
    this.containers = sentinel ? [sentinel] : [];
    this.syncHandlerActivation();
  }

  /**
   * Mouse press outside the current E focus target is an E→T event.
   * A press inside the focus target stays in E. Returns true when E was exited.
   */
  mousePress(position: number): boolean {
    if (this.mode !== "E" || !this.focus) {
      return false;
    }
    const element = this.elementAt(this.focus);
    const range = this.usesVisualTokenScope()
      ? this.ensureEditTokenRange()
      : element;
    if (!range) {
      this.exitToT("mouse");
      return true;
    }
    const inside = position >= range.start && position < range.end;
    if (inside) {
      return false;
    }
    this.exitToT("mouse");
    return true;
  }

  private deleteTextRange(start: number, end: number): void {
    if (end <= start) {
      return;
    }
    const delta = end - start;
    this.text = this.text.slice(0, start) + this.text.slice(end);

    for (const container of this.containers) {
      for (const candidate of container.elements) {
        if (candidate.end <= start) {
          continue;
        }
        if (candidate.start >= end) {
          candidate.start -= delta;
          candidate.end -= delta;
          continue;
        }
        const oldStart = candidate.start;
        const oldEnd = candidate.end;
        candidate.start = oldStart < start ? oldStart : start;
        candidate.end = Math.max(candidate.start, oldEnd > end ? oldEnd - delta : start);
      }
    }

    if (this.cursor >= end) {
      this.cursor -= delta;
    } else if (this.cursor > start) {
      this.cursor = start;
    }
  }

  private syncHandlerActivation(): void {
    this.dispatcher.setActive(
      STATE_HANDLER_IDS.tailSentinel,
      this.mode === "T" && this.tailSentinel !== null,
    );
    this.dispatcher.setActive(
      STATE_HANDLER_IDS.windowFenceControl,
      this.activeFence !== null,
    );
    this.dispatcher.setActive(
      STATE_HANDLER_IDS.activeContainer,
      this.mode === "E" || this.settings.editMode === "character",
    );
  }

  private elementAt(focus: ElementFocus): StateElement {
    if (focus.elementIndex < 0 || focus.elementIndex >= focus.container.elements.length) {
      throw new RangeError(`Element index out of range: ${focus.elementIndex}`);
    }
    const element = focus.container.elements[focus.elementIndex];
    if (!element) {
      throw new RangeError(`Element index out of range: ${focus.elementIndex}`);
    }
    return element;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeTextRanges(
  ranges: readonly TextRange[],
  textLength: number,
): TextRange[] {
  const sorted = ranges
    .map((range) => ({
      start: clamp(range.start, 0, textLength),
      end: clamp(range.end, 0, textLength),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const result: TextRange[] = [];
  for (const range of sorted) {
    const previous = result[result.length - 1];
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      result.push({ ...range });
    }
  }
  return result;
}

function mapPositionAfterRangesRemoved(
  position: number,
  ranges: readonly TextRange[],
): number {
  let removedBefore = 0;
  for (const range of ranges) {
    if (position <= range.start) {
      break;
    }
    if (position >= range.end) {
      removedBefore += range.end - range.start;
      continue;
    }
    return range.start - removedBefore;
  }
  return position - removedBefore;
}

function transformRangesForEdit(
  ranges: readonly TextRange[],
  editStart: number,
  editEnd: number,
  insertedLength: number,
  newTextLength: number,
): TextRange[] {
  const delta = insertedLength - (editEnd - editStart);
  const next: TextRange[] = [];
  for (const range of ranges) {
    const leftEnd = Math.min(range.end, editStart);
    if (range.start < leftEnd) {
      next.push({ start: range.start, end: leftEnd });
    }
    const rightStart = Math.max(range.start, editEnd);
    if (rightStart < range.end) {
      next.push({
        start: rightStart + delta,
        end: range.end + delta,
      });
    }
  }
  return normalizeTextRanges(next, newTextLength);
}

function mapPosition(
  position: number,
  start: number,
  end: number,
  insertedLength: number,
): number {
  if (position <= start) {
    return position;
  }
  if (position >= end) {
    return position + (insertedLength - (end - start));
  }
  return start + insertedLength;
}

function diffText(
  oldText: string,
  newText: string,
): { start: number; end: number; replacement: string } {
  const maxPrefix = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldText.length - prefix &&
    suffix < newText.length - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    start: prefix,
    end: oldText.length - suffix,
    replacement: newText.slice(prefix, newText.length - suffix),
  };
}

/**
 * Prefer the known cursor/selection as the edit location before falling back to
 * a common-prefix/suffix diff. This disambiguates repeated-character insertions
 * (for example inserting "a" inside "aa").
 */
function inferTextEdit(
  oldText: string,
  newText: string,
  cursor: number,
  selection: readonly [number, number],
): { start: number; end: number; replacement: string } {
  const [selectionStart, selectionEnd] = selection;

  if (selectionStart === selectionEnd && selectionStart === cursor) {
    const prefix = oldText.slice(0, cursor);
    const suffix = oldText.slice(cursor);
    if (
      newText.startsWith(prefix) &&
      newText.endsWith(suffix) &&
      newText.length >= prefix.length + suffix.length
    ) {
      return {
        start: cursor,
        end: cursor,
        replacement: newText.slice(cursor, newText.length - suffix.length),
      };
    }
  }

  if (selectionStart < selectionEnd) {
    const prefix = oldText.slice(0, selectionStart);
    const suffix = oldText.slice(selectionEnd);
    if (
      newText.startsWith(prefix) &&
      newText.endsWith(suffix) &&
      newText.length >= prefix.length + suffix.length
    ) {
      return {
        start: selectionStart,
        end: selectionEnd,
        replacement: newText.slice(selectionStart, newText.length - suffix.length),
      };
    }
  }

  return diffText(oldText, newText);
}
