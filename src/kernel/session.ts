import { parseReplacementConfig } from "./config";
import { findMarkers } from "./markers";
import { buildPinyinStream } from "./pinyin";
import { ReplacementIndex, scanPinyin } from "./scanner";
import { tokenizeText } from "./tokenizer";
import type {
  BackspaceSuite,
  CandidateQueueRow,
  CommitResult,
  EditMode,
  EnterResult,
  ErrorMode,
  FenceInfo,
  FocusCandidateInfo,
  Gap,
  HighMissWindowInfo,
  HighMissWindowY1Info,
  MarkerInfo,
  PinyinChar,
  ReplacementConfig,
  ReplacementMatch,
  SessionOptions,
  SessionState,
  TextRange,
  Token,
} from "./types";

interface Snapshot {
  text: string;
  cursor: number;
  selectionAnchor: number | null;
  fence: FenceInfo | null;
  windowInfo: HighMissWindowInfo | null;
  matches: ReplacementMatch[];
  focusMatchId: string | null;
  candidateTargetIndex: number | null;
}

interface EditSpan {
  start: number;
  end: number;
  replacement: string;
}

const HISTORY_LIMIT = 200;
const DEFAULT_PROTECT_COUNT = 4;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function previousCodePoint(text: string, position: number): number {
  if (position <= 0) {
    return 0;
  }
  if (
    position >= 2 &&
    text.charCodeAt(position - 1) >= 0xdc00 &&
    text.charCodeAt(position - 1) <= 0xdfff &&
    text.charCodeAt(position - 2) >= 0xd800 &&
    text.charCodeAt(position - 2) <= 0xdbff
  ) {
    return position - 2;
  }
  return position - 1;
}

function nextCodePoint(text: string, position: number): number {
  if (position >= text.length) {
    return text.length;
  }
  const code = text.codePointAt(position);
  if (code === undefined) {
    return text.length;
  }
  return position + (code > 0xffff ? 2 : 1);
}

function diffText(oldText: string, newText: string): EditSpan {
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix);
  while (
    suffix < maxSuffix &&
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

function mapPosition(position: number, start: number, end: number, insertedLength: number): number {
  if (position <= start) {
    return position;
  }
  if (position >= end) {
    return position + (insertedLength - (end - start));
  }
  return start + insertedLength;
}

function adjustFence(
  fence: FenceInfo,
  editStart: number,
  editEnd: number,
  insertedLength: number,
  newTextLength: number,
): FenceInfo {
  const delta = insertedLength - (editEnd - editStart);
  let start = fence.start;
  if (start > editStart && start < editEnd) {
    start = editStart + insertedLength;
  } else if (
    start === editStart &&
    editStart === editEnd &&
    insertedLength > 0
  ) {
    // Pure insertion exactly at the fence start belongs inside the fence;
    // this is how retyping into an empty fence keeps its red region.
  } else if (start >= editEnd) {
    start += delta;
  }
  return {
    start: clamp(start, 0, newTextLength),
    state: fence.state,
  };
}

function emptyY1Info(): HighMissWindowY1Info {
  return {
    active: false,
    keptSide: null,
    boundary: null,
  };
}

function cloneWindowInfo(
  info: HighMissWindowInfo | null,
): HighMissWindowInfo | null {
  if (!info) {
    return null;
  }
  return {
    oldDraftRanges: info.oldDraftRanges.map((range) => ({ ...range })),
    overwriteStarted: info.overwriteStarted,
    y1: { ...info.y1 },
  };
}

/** Clamp, sort and merge half-open ranges over the current frame text. */
function normalizeRanges(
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

  const merged: TextRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * Map pending old-draft ranges through a text replacement. Old characters
 * inside the replaced span are consumed; insertion strictly inside a pending
 * range splits it into left and right pieces.
 */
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

  return normalizeRanges(next, newTextLength);
}

function removeRangesFromText(
  text: string,
  ranges: readonly TextRange[],
): string {
  let cursor = 0;
  let result = "";
  for (const range of ranges) {
    result += text.slice(cursor, range.start);
    cursor = range.end;
  }
  return result + text.slice(cursor);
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

function advanceCodePoints(
  text: string,
  position: number,
  count: number,
  limit: number,
): number {
  let cursor = position;
  let remaining = count;
  while (remaining > 0 && cursor < limit) {
    const next = Math.min(nextCodePoint(text, cursor), limit);
    if (next === cursor) {
      break;
    }
    cursor = next;
    remaining -= 1;
  }
  return cursor;
}

function pureInsertionDiff(
  oldText: string,
  newText: string,
): { position: number; text: string } | null {
  if (newText.length <= oldText.length) {
    return null;
  }
  const edit = diffText(oldText, newText);
  if (edit.start !== edit.end || edit.replacement.length === 0) {
    return null;
  }
  return { position: edit.start, text: edit.replacement };
}

/**
 * V1 kernel session.
 *
 * The session owns the single input frame, its cursor/selection, the active
 * replacement configuration, scanning state, fence/window lifecycle, runtime
 * alias default and a small undo/redo history. It has no DOM or VS Code
 * dependencies so the same kernel can be wrapped by the test UI or a VS Code
 * webview later.
 */
export class InputStackSession {
  private config: ReplacementConfig;
  private index: ReplacementIndex;
  private text = "";
  private cursor = 0;
  private selectionAnchor: number | null = null;
  private errorMode: ErrorMode;
  private editMode: EditMode;
  private backspaceSuite: BackspaceSuite;
  private fence: FenceInfo | null = null;
  private windowInfo: HighMissWindowInfo | null = null;
  private matches: ReplacementMatch[] = [];
  private focusMatchId: string | null = null;
  private candidateTargetIndex: number | null = null;
  private aliasDefault: string | null = null;
  private appendTrailingNewline: boolean;
  private protectCount: number;
  private readonly undoStack: Snapshot[] = [];
  private readonly redoStack: Snapshot[] = [];
  private pendingCommit: CommitResult | null = null;
  private cachedStreamText: string | null = null;
  private cachedStream: PinyinChar[] = [];

  constructor(options: SessionOptions = {}) {
    this.config = parseReplacementConfig(options.config ?? {});
    this.index = new ReplacementIndex(this.config);
    this.errorMode = options.errorMode ?? "normal";
    this.editMode = options.editMode ?? "token";
    this.backspaceSuite = options.backspaceSuite ?? "token-boundary";
    this.appendTrailingNewline = options.appendTrailingNewline ?? true;
    this.protectCount = options.protectCount ?? DEFAULT_PROTECT_COUNT;
  }

  // -------------------------------------------------------------------------
  // Public state / read-only views
  // -------------------------------------------------------------------------

  getState(): SessionState {
    return {
      text: this.text,
      cursor: this.cursor,
      selectionAnchor: this.selectionAnchor,
      errorMode: this.errorMode,
      editMode: this.editMode,
      backspaceSuite: this.backspaceSuite,
      fence: this.fence ? { ...this.fence } : null,
      window: cloneWindowInfo(this.windowInfo),
      matches: this.matches.map((match) => ({ ...match })),
      focusMatchId: this.focusMatchId,
      candidateTargetIndex: this.candidateTargetIndex,
      aliasDefault: this.aliasDefault,
      appendTrailingNewline: this.appendTrailingNewline,
      commitPending: this.pendingCommit !== null,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
  }

  getConfigItems() {
    return this.config.items;
  }

  getTokens(): { tokens: Token[]; gaps: Gap[]; markers: MarkerInfo[] } {
    return tokenizeText(this.text, {
      errorMode: this.errorMode,
      cursor: this.cursor,
      protectCount: this.protectCount,
    });
  }

  getMarkers(): MarkerInfo[] {
    return findMarkers(this.text);
  }

  getPinyinStream(): PinyinChar[] {
    return this.getStream();
  }

  getFocusCandidateInfo(): FocusCandidateInfo | null {
    const match = this.getFocusMatch();
    if (!match) {
      return null;
    }

    const defaultInfo = this.getDefaultTargetInfo(match);
    const cycleTargetIndices = this.getCycleOrderIndices(match, defaultInfo.index);
    const cycleOrder = cycleTargetIndices.map((index) => match.item.targets[index] ?? "");
    const selectedIndex = this.candidateTargetIndex;
    const selectedTarget =
      selectedIndex !== null ? (match.item.targets[selectedIndex] ?? null) : null;

    return {
      match,
      defaultTarget: defaultInfo.target,
      selectedTarget,
      selectedTargetIndex: selectedIndex,
      cycleOrder,
    };
  }

  /**
   * Candidate display queue: A is the current focus, B/C are earlier hits.
   * The formatter owns rows and labels; the kernel only exposes business data.
   */
  getCandidateQueue(limit = 3): CandidateQueueRow[] {
    const count = clamp(Math.floor(limit), 0, 3);
    if (count === 0) {
      return [];
    }

    const slots = ["A", "B", "C"] as const;
    return this.matches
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

  /**
   * Range painted by the fence/window background. Until the high-error
   * freeze defines a shorter window range, the fence runs to the frame end.
   */
  getFenceDisplayRange(): TextRange | null {
    if (!this.fence) {
      return null;
    }
    return {
      start: clamp(this.fence.start, 0, this.text.length),
      end: this.text.length,
    };
  }

  /**
   * True when the caret is inside the displayed fence/window range. An empty
   * fence still reports true at its zero-length caret position.
   */
  getCursorInFence(): boolean {
    const range = this.getFenceDisplayRange();
    if (!range) {
      return false;
    }
    return this.cursor >= range.start && this.cursor <= range.end;
  }

  // -------------------------------------------------------------------------
  // Configuration / modes
  // -------------------------------------------------------------------------

  setConfig(input: string | unknown): void {
    const parsed = parseReplacementConfig(input);
    this.config = parsed;
    this.index = new ReplacementIndex(parsed);
    this.clearHistory();
    this.scanNow();
  }

  setErrorMode(mode: ErrorMode): void {
    if (mode === this.errorMode) {
      return;
    }
    if (mode === "normal") {
      // Leaving high-miss mode ends an active processing window. Pending old
      // draft is settled first; an unclosed fence has no pending old draft.
      if (this.fence?.state === "window" && this.windowInfo) {
        this.finalizeWindowText();
      }
      this.fence = null;
      this.windowInfo = null;
    }
    this.errorMode = mode;
    this.clearHistory();
  }

  setEditMode(mode: EditMode): void {
    this.editMode = mode;
  }

  setBackspaceSuite(suite: BackspaceSuite): void {
    if (suite === this.backspaceSuite) {
      return;
    }
    this.backspaceSuite = suite;
    this.resetY1State();
  }

  setAppendTrailingNewline(enabled: boolean): void {
    this.appendTrailingNewline = enabled;
  }

  setSelection(start: number, end: number, focusAtStart = false): void {
    this.resetY1State();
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

  // -------------------------------------------------------------------------
  // Cursor / selection movement
  // -------------------------------------------------------------------------

  moveCursor(direction: -1 | 1, extend = false): boolean {
    // Y1 boundary state card: only in a processing window, before overwrite
    // starts, with a collapsed caret inside the window.
    if (
      this.backspaceSuite === "range-overwrite" &&
      !extend &&
      this.fence?.state === "window" &&
      this.windowInfo &&
      !this.windowInfo.overwriteStarted &&
      this.selectionAnchor === null &&
      this.cursor >= this.fence.start
    ) {
      return this.moveWindowBoundary(direction);
    }
    this.resetY1State();

    const hasSelection = this.selectionAnchor !== null && this.selectionAnchor !== this.cursor;

    if (!extend) {
      if (hasSelection) {
        const [start, end] =
          this.selectionAnchor !== null && this.selectionAnchor < this.cursor
            ? [this.selectionAnchor, this.cursor]
            : [this.cursor, this.selectionAnchor ?? this.cursor];
        this.cursor = direction < 0 ? start : end;
        this.selectionAnchor = null;
        return true;
      }
      this.selectionAnchor = null;
    } else if (this.selectionAnchor === null) {
      this.selectionAnchor = this.cursor;
    }

    const steps = extend ? 1 : direction < 0 ? 4 : 1;

    // In an active window, unshifted left-arrow navigation is allowed to
    // leave through the left boundary; once it does, the window ends and the
    // cursor lands at the normal left-movement target. Right-arrow movement
    // never ends the window, so the user can keep the window while reaching
    // its rightmost position.
    if (
      !extend &&
      direction < 0 &&
      this.fence?.state === "window" &&
      this.windowInfo &&
      this.selectionAnchor === null &&
      this.cursor >= this.fence.start
    ) {
      const windowStart = this.fence.start;
      let target = this.cursor;
      for (let index = 0; index < steps; index += 1) {
        const next = this.stepLeft(target);
        if (next === target) {
          break;
        }
        target = next;
      }

      if (this.cursor === windowStart || target < windowStart) {
        this.finalizeWindowText();
        this.cursor = clamp(target, 0, this.text.length);
        this.selectionAnchor = null;
        return true;
      }
    }

    let moved = false;

    for (let index = 0; index < steps; index += 1) {
      const next = direction < 0 ? this.stepLeft(this.cursor) : this.stepRight(this.cursor);
      if (next === this.cursor) {
        break;
      }
      this.cursor = next;
      moved = true;
    }

    if (this.selectionAnchor !== null && this.selectionAnchor === this.cursor) {
      this.selectionAnchor = null;
    }

    return moved;
  }

  private stepLeft(position: number): number {
    if (this.editMode === "character") {
      return previousCodePoint(this.text, position);
    }

    const tokens = this.getTokens().tokens;
    let target: Token | null = null;
    for (const token of tokens) {
      if (token.start < position) {
        target = token;
      } else {
        break;
      }
    }

    if (target) {
      return target.start;
    }

    return previousCodePoint(this.text, position);
  }

  private stepRight(position: number): number {
    if (this.editMode === "character") {
      return nextCodePoint(this.text, position);
    }

    const tokens = this.getTokens().tokens;
    for (const token of tokens) {
      if (token.end > position) {
        return token.end;
      }
    }

    return nextCodePoint(this.text, position);
  }

  // -------------------------------------------------------------------------
  // Text input / editing
  // -------------------------------------------------------------------------

  insertText(input: string): boolean {
    if (input.length === 0) {
      return false;
    }

    const [start, end] = this.getSelectionRange();

    // Typing at a position before the active window is the one text-input
    // action that ends it. The window (and any pending old draft) is settled
    // first, then the input is processed in the restored high-miss context.
    if (
      this.fence?.state === "window" &&
      this.windowInfo &&
      start < this.fence.start
    ) {
      this.finalizeWindowText();
      return this.insertText(input);
    }

    // Inside a window that has begun range overwrite, typing at a pending old
    // character consumes that character. Typing past the last old character is
    // still window input; it never decides by itself to end the window.
    if (
      this.fence?.state === "window" &&
      this.windowInfo?.overwriteStarted &&
      start === end
    ) {
      const consumeEnd = this.oldDraftConsumeEnd(start, input);
      this.applyTextChange(
        start,
        consumeEnd,
        input,
        start + input.length,
        null,
        { scan: true, history: true },
      );
      return true;
    }

    const oldLength = this.text.length;
    const collapsedAtTail =
      this.selectionAnchor === null && this.cursor === oldLength && start === end;

    const createFenceAt =
      this.errorMode === "high" &&
      this.fence === null &&
      collapsedAtTail &&
      start === oldLength
        ? oldLength
        : undefined;

    this.applyTextChange(start, end, input, start + input.length, null, {
      createFenceAt,
      scan: true,
      history: true,
    });
    return true;
  }

  /**
   * Synchronise a native input event from the test UI (typing, IME, paste,
   * browser delete, etc.). The UI may not implement our custom Backspace/arrow
   * keys, so this path takes the resulting text and selection as a fact.
   */
  adoptTextFromUI(newText: string, selectionStart: number, selectionEnd: number): void {
    const oldText = this.text;
    if (newText === oldText) {
      this.setSelection(selectionStart, selectionEnd);
      return;
    }

    const oldLength = oldText.length;
    const oldCursor = this.cursor;
    const oldAnchor = this.selectionAnchor;
    const edit = diffText(oldText, newText);
    const insertion = pureInsertionDiff(oldText, newText);
    const windowStart =
      this.fence?.state === "window" ? this.fence.start : null;

    if (windowStart !== null && insertion) {
      if (insertion.position < windowStart) {
        // Input outside the active window ends it. Settle old draft first,
        // then process the insertion as ordinary high-miss input.
        this.finalizeWindowText();
        this.setSelection(insertion.position, insertion.position);
        this.insertText(insertion.text);
        return;
      }

      const consumeEnd = this.oldDraftConsumeEnd(
        insertion.position,
        insertion.text,
      );
      const cursor = insertion.position + insertion.text.length;
      this.applyTextChange(
        insertion.position,
        consumeEnd,
        insertion.text,
        cursor,
        null,
        { scan: true, history: true },
      );
      this.setSelection(cursor, cursor);
      return;
    }

    if (
      windowStart !== null &&
      edit.start < windowStart &&
      edit.replacement.length > 0
    ) {
      // A native replacement/input outside the window also ends it. Map the
      // native selection and edit range through the old-draft removal, then
      // apply the input to the cleaned text.
      const ranges = normalizeRanges(
        this.windowInfo?.oldDraftRanges ?? [],
        this.text.length,
      );
      const mappedStart = mapPositionAfterRangesRemoved(edit.start, ranges);
      const mappedEnd = mapPositionAfterRangesRemoved(edit.end, ranges);
      const mappedSelectionStart = mapPositionAfterRangesRemoved(
        selectionStart,
        ranges,
      );
      const mappedSelectionEnd = mapPositionAfterRangesRemoved(
        selectionEnd,
        ranges,
      );
      this.finalizeWindowText();
      this.applyTextChange(
        mappedStart,
        mappedEnd,
        edit.replacement,
        mappedSelectionEnd,
        mappedSelectionStart === mappedSelectionEnd
          ? null
          : mappedSelectionStart,
        { scan: true, history: true, preserveAnchors: true },
      );
      this.setSelection(mappedSelectionStart, mappedSelectionEnd);
      return;
    }

    const createFenceAt =
      this.errorMode === "high" &&
      this.fence === null &&
      oldAnchor === null &&
      oldCursor === oldLength &&
      newText.length > oldText.length &&
      newText.startsWith(oldText)
        ? oldLength
        : undefined;

    this.applyTextChange(edit.start, edit.end, edit.replacement, selectionEnd, selectionStart === selectionEnd ? null : selectionStart, {
      createFenceAt,
      scan: true,
      history: true,
      preserveAnchors: true,
    });

    this.setSelection(selectionStart, selectionEnd);
  }

  deleteBackward(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      this.applyTextChange(selectionStart, selectionEnd, "", selectionStart, null, {
        scan: true,
        history: true,
      });
      return true;
    }

    // The range-overwrite suite takes Backspace only in an active window,
    // before overwrite starts, with a collapsed caret inside the window. In
    // every other context it falls back to the current edit unit below.
    if (
      this.backspaceSuite === "range-overwrite" &&
      this.fence?.state === "window" &&
      this.windowInfo &&
      !this.windowInfo.overwriteStarted &&
      this.cursor >= this.fence.start
    ) {
      return this.startWindowOverwrite();
    }

    const unit =
      this.backspaceSuite === "token-boundary"
        ? "token"
        : this.backspaceSuite === "character"
          ? "character"
          : this.editMode;
    return this.deleteBackwardByUnit(unit);
  }

  private deleteBackwardByUnit(unit: "token" | "character"): boolean {
    if (this.cursor === 0) {
      return false;
    }

    if (unit === "character") {
      const start = previousCodePoint(this.text, this.cursor);
      this.applyTextChange(start, this.cursor, "", start, null, {
        scan: true,
        history: true,
      });
      return true;
    }

    const tokens = this.getTokens().tokens;
    let target: Token | null = null;
    for (const token of tokens) {
      if (token.start < this.cursor) {
        target = token;
      } else {
        break;
      }
    }

    if (target) {
      this.applyTextChange(target.start, target.end, "", target.start, null, {
        scan: true,
        history: true,
      });
      return true;
    }

    const start = previousCodePoint(this.text, this.cursor);
    this.applyTextChange(start, this.cursor, "", start, null, {
      scan: true,
      history: true,
    });
    return true;
  }

  deleteForward(): boolean {
    const [selectionStart, selectionEnd] = this.getSelectionRange();
    if (selectionStart !== selectionEnd) {
      this.applyTextChange(selectionStart, selectionEnd, "", selectionStart, null, {
        scan: true,
        history: true,
      });
      return true;
    }

    if (this.cursor >= this.text.length) {
      return false;
    }

    if (this.editMode === "character") {
      const end = nextCodePoint(this.text, this.cursor);
      this.applyTextChange(this.cursor, end, "", this.cursor, null, {
        scan: true,
        history: true,
      });
      return true;
    }

    const tokens = this.getTokens().tokens;
    const target = tokens.find((token) => token.end > this.cursor);
    if (target) {
      this.applyTextChange(target.start, target.end, "", target.start, null, {
        scan: true,
        history: true,
      });
      return true;
    }

    const end = nextCodePoint(this.text, this.cursor);
    this.applyTextChange(this.cursor, end, "", this.cursor, null, {
      scan: true,
      history: true,
    });
    return true;
  }

  // -------------------------------------------------------------------------
  // Enterprise replacement scanning
  // -------------------------------------------------------------------------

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
    const nextPosition = currentPosition === -1 ? 0 : (currentPosition + 1) % cycleIndices.length;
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

    const target = info.selectedTarget ?? info.defaultTarget;
    return this.applyMatchReplacement(match.id, target);
  }

  rightClickMatch(matchId: string): boolean {
    const match = this.matches.find((candidate) => candidate.id === matchId);
    if (!match) {
      return false;
    }

    if (match.item.kind !== "alias") {
      return this.applyMatchReplacement(match.id, match.item.targets[0] ?? match.text);
    }

    const defaultInfo = this.getDefaultTargetInfo(match);
    return this.applyMatchReplacement(match.id, defaultInfo.target);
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

    const target = info.selectedTarget ?? info.defaultTarget;
    this.aliasDefault = target;
    this.candidateTargetIndex = null;
    return true;
  }

  private applyMatchReplacement(matchId: string, target: string): boolean {
    const match = this.matches.find((candidate) => candidate.id === matchId);
    if (!match) {
      return false;
    }

    const oldText = this.text;
    const oldFence = this.fence ? { ...this.fence } : null;
    this.resetY1State();
    const start = match.start;
    const end = match.end;
    const insertedLength = target.length;
    const delta = insertedLength - (end - start);

    this.pushUndo();

    this.text = oldText.slice(0, start) + target + oldText.slice(end);

    if (this.windowInfo) {
      this.windowInfo.oldDraftRanges = transformRangesForEdit(
        this.windowInfo.oldDraftRanges,
        start,
        end,
        insertedLength,
        this.text.length,
      );
    }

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
        // Overlapping matches are not produced by the scanner; ignore a
        // defensive overlap rather than corrupting the state.
        continue;
      }

      remaining.push({
        ...candidate,
        start: nextStart,
        end: nextEnd,
        id: `${candidate.item.key}:${nextStart}-${nextEnd}`,
      });
    }

    this.matches = remaining.sort((a, b) => a.start - b.start || a.end - b.end);
    this.focusMatchId = this.matches.at(-1)?.id ?? null;
    this.candidateTargetIndex = null;

    const mappedAnchor =
      this.selectionAnchor === null
        ? null
        : clamp(mapPosition(this.selectionAnchor, start, end, insertedLength), 0, this.text.length);
    const mappedCursor = clamp(
      mapPosition(this.cursor, start, end, insertedLength),
      0,
      this.text.length,
    );
    this.cursor = mappedCursor;
    this.selectionAnchor = mappedAnchor === mappedCursor ? null : mappedAnchor;

    if (oldFence) {
      this.fence = adjustFence(oldFence, start, end, insertedLength, this.text.length);
    }

    // The replacement command itself does not trigger another full scan. It
    // only removes the current hit from the current scan state.
    return true;
  }

  // -------------------------------------------------------------------------
  // High-error fence/window
  // -------------------------------------------------------------------------

  pressEnter(): EnterResult {
    if (this.pendingCommit) {
      // A target write is in flight; duplicate submissions are rejected.
      return { kind: "noop" };
    }
    if (this.errorMode === "high" && this.fence) {
      const state = this.fence.state;
      if (state === "window") {
        // Enter finalizes the window: unconsumed old draft is discarded,
        // recorded as one undo step, and the frame is rescanned.
        this.finalizeWindowText();
        this.cursor = this.text.length;
        this.selectionAnchor = null;
        return { kind: "window-closed" };
      }

      this.fence = null;
      this.windowInfo = null;
      this.cursor = this.text.length;
      this.selectionAnchor = null;
      return { kind: "fence-cancelled" };
    }

    const commit = this.commitFrame();
    return commit ? { kind: "commit", commit } : { kind: "noop" };
  }

  pressSpace(): boolean {
    if (this.errorMode === "high") {
      if (this.fence?.state === "open") {
        this.fence = {
          ...this.fence,
          state: "window",
        };
        this.windowInfo = {
          oldDraftRanges: [],
          overwriteStarted: false,
          y1: emptyY1Info(),
        };
        this.cursor = this.text.length;
        this.selectionAnchor = null;
        return true;
      }

      if (this.fence?.state === "window" && this.windowInfo) {
        // Space is the explicit window exit while inside the processing
        // window. The window is settled normally; the caret position is kept
        // (mapped through any discarded old draft).
        this.finalizeWindowText();
        return true;
      }

      // In high-error mode Space is the window gate, not ordinary text.
      // Precise spaces belong to low-error mode.
      return false;
    }

    // Low-error / normal mode: Space is an ordinary character.
    this.insertText(" ");
    return false;
  }

  leaveFence(): void {
    if (!this.fence) {
      return;
    }
    // Pointer/focus movement must not finalize a processing window because
    // that would discard pending old draft. It still cancels an unclosed
    // fence, which has no pending old draft.
    if (this.fence.state === "window") {
      return;
    }
    this.fence = null;
    this.windowInfo = null;
  }

  commitFrame(): CommitResult | null {
    if (this.pendingCommit) {
      return null;
    }
    if (this.fence?.state === "window" && this.windowInfo) {
      this.finalizeWindowText();
    }
    if (this.text.length === 0) {
      return null;
    }

    const commit = this.createCommitResult();
    this.resetFrameState();
    return commit;
  }

  /**
   * Start a target-editor commit transaction. The frame is NOT cleared here:
   * the host must call finishCommit() after the target write succeeds, or
   * cancelCommit() when it fails/aborts. While pending, further commit
   * attempts are rejected until the transaction is resolved.
   */
  beginCommit(): CommitResult | null {
    if (this.pendingCommit) {
      return null;
    }
    // Target writes are only started when Enter would commit, i.e. with no
    // unclosed high-miss fence/window. Closing those is a separate transition.
    if (this.errorMode === "high" && this.fence) {
      return null;
    }
    if (this.text.length === 0) {
      return null;
    }

    const commit = this.createCommitResult();
    this.pendingCommit = { ...commit };
    return commit;
  }

  /** Clear the frame only after the pending target write has succeeded. */
  finishCommit(): boolean {
    if (!this.pendingCommit) {
      return false;
    }
    this.pendingCommit = null;
    this.resetFrameState();
    return true;
  }

  /** Release the commit lock while keeping the frame and history intact. */
  cancelCommit(): boolean {
    if (!this.pendingCommit) {
      return false;
    }
    this.pendingCommit = null;
    return true;
  }

  // -------------------------------------------------------------------------
  // Undo / redo
  // -------------------------------------------------------------------------

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) {
      return false;
    }

    this.redoStack.push(this.captureSnapshot());
    this.restoreSnapshot(previous);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) {
      return false;
    }

    this.undoStack.push(this.captureSnapshot());
    this.restoreSnapshot(next);
    return true;
  }

  clearFrame(): void {
    this.resetFrameState();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private createCommitResult(): CommitResult {
    const text = this.text;
    const withNewline = this.appendTrailingNewline;
    return {
      text,
      insertedText: withNewline ? `${text}\n` : text,
      withNewline,
    };
  }

  private resetFrameState(): void {
    this.text = "";
    this.cursor = 0;
    this.selectionAnchor = null;
    this.fence = null;
    this.windowInfo = null;
    this.matches = [];
    this.focusMatchId = null;
    this.candidateTargetIndex = null;
    this.clearHistory();
  }

  private resetY1State(): void {
    if (this.windowInfo) {
      this.windowInfo.y1 = emptyY1Info();
    }
  }

  /**
   * First arrow in the window jumps to that edge and remembers the retained
   * side. Later arrows move the boundary by one current edit unit. Trying to
   * move beyond either window edge exits the processing window.
   */
  private moveWindowBoundary(direction: -1 | 1): boolean {
    const info = this.windowInfo;
    const fence = this.fence;
    if (!info || !fence || fence.state !== "window") {
      return false;
    }

    const start = clamp(fence.start, 0, this.text.length);
    const end = this.text.length;

    if (!info.y1.active || info.y1.keptSide === null) {
      info.y1 = {
        active: true,
        keptSide: direction < 0 ? "left" : "right",
        boundary: direction < 0 ? start : end,
      };
      this.cursor = direction < 0 ? start : end;
      this.selectionAnchor = null;
      return true;
    }

    const boundary = clamp(
      info.y1.boundary ?? (direction < 0 ? start : end),
      start,
      end,
    );

    if (direction < 0) {
      if (boundary <= start) {
        return this.exitWindowByY1(start);
      }
      const next = clamp(this.stepLeft(boundary), start, end);
      if (next === boundary) {
        return false;
      }
      info.y1.boundary = next;
      this.cursor = next;
      return true;
    }

    if (boundary >= end) {
      // Right-edge navigation must be able to rest at the window's rightmost
      // position without ending the window. Explicit exit uses Space or Enter.
      return false;
    }
    const next = clamp(this.stepRight(boundary), start, end);
    if (next === boundary) {
      return false;
    }
    info.y1.boundary = next;
    this.cursor = next;
    return true;
  }

  private exitWindowByY1(boundary: number): boolean {
    this.finalizeWindowText();
    this.cursor = clamp(boundary, 0, this.text.length);
    this.selectionAnchor = null;
    return true;
  }

  private startWindowOverwrite(): boolean {
    if (
      !this.fence ||
      this.fence.state !== "window" ||
      !this.windowInfo ||
      this.windowInfo.overwriteStarted
    ) {
      return false;
    }

    const start = clamp(this.fence.start, 0, this.text.length);
    const end = this.text.length;
    let redoStart = start;
    let redoEnd = end;
    let cursor = start;

    if (this.windowInfo.y1.active && this.windowInfo.y1.keptSide !== null) {
      const boundary = clamp(
        this.windowInfo.y1.boundary ??
          (this.windowInfo.y1.keptSide === "left" ? start : end),
        start,
        end,
      );
      if (this.windowInfo.y1.keptSide === "left") {
        // Keep the left side, redo the right side.
        redoStart = boundary;
        redoEnd = end;
        cursor = boundary;
      } else {
        // Keep the right side, redo the left side from the window start.
        redoStart = start;
        redoEnd = boundary;
        cursor = start;
      }
    }

    const ranges = normalizeRanges(
      [{ start: redoStart, end: redoEnd }],
      end,
    );
    if (ranges.length === 0) {
      return false;
    }

    // Marking the draft is an undoable state operation even though it does not
    // change the frame text yet.
    this.pushUndo();
    this.windowInfo = {
      overwriteStarted: true,
      oldDraftRanges: ranges,
      y1: emptyY1Info(),
    };
    this.cursor = cursor;
    this.selectionAnchor = null;
    return true;
  }

  /** How many UTF-16 characters at `position` should be consumed by `input`. */
  private oldDraftConsumeEnd(position: number, input: string): number {
    if (!this.windowInfo?.overwriteStarted) {
      return position;
    }
    const range = this.windowInfo.oldDraftRanges.find(
      (candidate) => position >= candidate.start && position < candidate.end,
    );
    if (!range) {
      return position;
    }
    const count = Array.from(input).length;
    return advanceCodePoints(this.text, position, count, range.end);
  }

  /**
   * Finalize the active processing window. Pending old draft is removed as a
   * single undoable text change; typed new text remains. The window/fence
   * state is cleared and the cleaned frame is rescanned.
   */
  private finalizeWindowText(): boolean {
    const info = this.windowInfo;
    if (!info || this.fence?.state !== "window") {
      if (this.fence?.state === "window") {
        this.fence = null;
        this.windowInfo = null;
      }
      return false;
    }

    const ranges = normalizeRanges(info.oldDraftRanges, this.text.length);
    let changed = false;
    if (ranges.length > 0) {
      this.pushUndo();
      const mappedCursor = mapPositionAfterRangesRemoved(this.cursor, ranges);
      const mappedAnchor =
        this.selectionAnchor === null
          ? null
          : mapPositionAfterRangesRemoved(this.selectionAnchor, ranges);

      this.text = removeRangesFromText(this.text, ranges);
      this.cursor = clamp(mappedCursor, 0, this.text.length);
      this.selectionAnchor =
        mappedAnchor === null ? null : clamp(mappedAnchor, 0, this.text.length);
      if (this.selectionAnchor === this.cursor) {
        this.selectionAnchor = null;
      }
      this.cachedStreamText = null;
      changed = true;
    }

    this.fence = null;
    this.windowInfo = null;
    if (changed) {
      this.scanNow();
    }
    return changed;
  }

  private applyTextChange(
    start: number,
    end: number,
    replacement: string,
    newCursor: number,
    newAnchor: number | null,
    options: {
      createFenceAt?: number;
      scan: boolean;
      history: boolean;
      preserveAnchors?: boolean;
    },
  ): void {
    if (start === end && replacement.length === 0) {
      return;
    }

    this.resetY1State();
    const oldFence = this.fence ? { ...this.fence } : null;
    const oldTextLength = this.text.length;

    if (options.history) {
      this.pushUndo();
    }

    this.text = this.text.slice(0, start) + replacement + this.text.slice(end);

    if (this.windowInfo) {
      this.windowInfo.oldDraftRanges = transformRangesForEdit(
        this.windowInfo.oldDraftRanges,
        start,
        end,
        replacement.length,
        this.text.length,
      );
    }

    if (oldFence) {
      this.fence = adjustFence(oldFence, start, end, replacement.length, this.text.length);
    }

    if (options.createFenceAt !== undefined) {
      this.fence = {
        start: clamp(options.createFenceAt, 0, this.text.length),
        state: "open",
      };
    }

    const cursor = clamp(newCursor, 0, this.text.length);
    const anchor =
      newAnchor === null ? null : clamp(newAnchor, 0, this.text.length);

    if (options.preserveAnchors && anchor !== null) {
      this.cursor = cursor;
      this.selectionAnchor = anchor === cursor ? null : anchor;
    } else {
      this.cursor = cursor;
      this.selectionAnchor = anchor === cursor ? null : anchor;
    }

    if (oldTextLength === this.text.length) {
      // Text may have changed without changing length; cache comparison still
      // protects us, but explicitly dropping the cache avoids stale streams.
      this.cachedStreamText = null;
    }

    if (options.scan) {
      this.scanNow();
    }
  }

  private scanNow(): void {
    const stream = this.getStream();
    this.matches = scanPinyin(this.text, stream, this.index);
    this.focusMatchId = this.matches.at(-1)?.id ?? null;
    this.candidateTargetIndex = null;
  }

  private getStream(): PinyinChar[] {
    if (this.cachedStreamText !== this.text) {
      this.cachedStream = buildPinyinStream(this.text);
      this.cachedStreamText = this.text;
    }
    return this.cachedStream;
  }

  private getSelectionRange(): [number, number] {
    if (this.selectionAnchor === null) {
      return [this.cursor, this.cursor];
    }
    return this.selectionAnchor < this.cursor
      ? [this.selectionAnchor, this.cursor]
      : [this.cursor, this.selectionAnchor];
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

    const target = this.aliasDefault ?? match.text;
    const index = match.item.targets.indexOf(target);
    return { target, index };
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

  private pushUndo(): void {
    this.undoStack.push(this.captureSnapshot());
    if (this.undoStack.length > HISTORY_LIMIT) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  private clearHistory(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  private captureSnapshot(): Snapshot {
    return {
      text: this.text,
      cursor: this.cursor,
      selectionAnchor: this.selectionAnchor,
      fence: this.fence ? { ...this.fence } : null,
      windowInfo: cloneWindowInfo(this.windowInfo),
      matches: this.matches.map((match) => ({ ...match })),
      focusMatchId: this.focusMatchId,
      candidateTargetIndex: this.candidateTargetIndex,
    };
  }

  private restoreSnapshot(snapshot: Snapshot): void {
    this.text = snapshot.text;
    this.cursor = clamp(snapshot.cursor, 0, this.text.length);
    this.selectionAnchor =
      snapshot.selectionAnchor === null
        ? null
        : clamp(snapshot.selectionAnchor, 0, this.text.length);
    this.fence = snapshot.fence ? { ...snapshot.fence } : null;
    this.windowInfo = cloneWindowInfo(snapshot.windowInfo);
    this.matches = snapshot.matches.map((match) => ({ ...match }));
    this.focusMatchId = snapshot.focusMatchId;
    this.candidateTargetIndex = snapshot.candidateTargetIndex;
    this.cachedStreamText = null;
  }
}
