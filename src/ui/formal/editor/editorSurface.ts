import type { EditorModel, EditorSegment } from "../../../projection/editorModel";
import {
  domSelectionToOffsets,
  offsetsToDomRange,
  readPlainText,
  setDomSelection,
  textOffsetFromDomPoint,
  type TextSelection,
} from "./selection";

function classNames(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(" ");
}

interface LineRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const OLD_DRAFT_HIGHLIGHT = "text-input-stack-old-draft";

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

interface HighlightCapableWindow {
  Highlight?: new (...ranges: Range[]) => unknown;
  CSS?: {
    highlights?: HighlightRegistryLike;
  };
}

/**
 * Range.getClientRects returns one rect per text node and may include
 * near-zero boundary artifacts. Merge rects that sit on the same line so a
 * hit or fence spanning token/gap boundaries is painted as one band per line.
 */
function mergeLineRects(rects: readonly LineRect[]): LineRect[] {
  const merged: LineRect[] = [];
  for (const rect of rects) {
    const previous = merged.at(-1);
    if (
      previous &&
      Math.abs(previous.top - rect.top) <= 1 &&
      Math.abs(previous.height - rect.height) <= 1 &&
      rect.left <= previous.left + previous.width + 1.5
    ) {
      const right = Math.max(previous.left + previous.width, rect.left + rect.width);
      previous.width = right - previous.left;
      continue;
    }
    merged.push({ ...rect });
  }
  return merged;
}

/**
 * Controlled contenteditable editor surface. It owns only transient DOM and
 * selection details; all text, token, hit and fence facts arrive from the
 * kernel projection.
 */
export class EditorSurface {
  readonly viewport: HTMLElement;
  readonly stage: HTMLElement;
  readonly underlay: HTMLElement;
  readonly content: HTMLElement;

  private model: EditorModel | null = null;
  private currentSelection: TextSelection | null = null;
  private composing = false;

  constructor(private readonly root: HTMLElement) {
    const document = root.ownerDocument;
    this.viewport = document.createElement("div");
    this.viewport.className = "editor-viewport";

    this.stage = document.createElement("div");
    this.stage.className = "editor-stage";

    this.underlay = document.createElement("div");
    this.underlay.className = "editor-underlay";
    this.underlay.setAttribute("aria-hidden", "true");

    this.content = document.createElement("div");
    this.content.className = "editor-content";
    this.content.setAttribute("contenteditable", "true");
    this.content.setAttribute("role", "textbox");
    this.content.setAttribute("aria-multiline", "true");
    this.content.setAttribute("aria-label", "输入帧");
    this.content.setAttribute("spellcheck", "false");
    this.content.setAttribute("autocapitalize", "off");
    this.content.setAttribute("autocorrect", "off");
    this.content.setAttribute("translate", "no");

    this.stage.append(this.underlay, this.content);
    this.viewport.append(this.stage);
    this.root.append(this.viewport);
  }

  get composingActive(): boolean {
    return this.composing;
  }

  get element(): HTMLElement {
    return this.content;
  }

  get isFocused(): boolean {
    return this.root.ownerDocument.activeElement === this.content;
  }

  render(model: EditorModel, selection: TextSelection | null): void {
    if (this.composing) {
      return;
    }

    this.model = model;
    this.currentSelection = selection;

    const document = this.root.ownerDocument;
    const fragment = document.createDocumentFragment();
    for (const segment of model.segments) {
      fragment.append(this.createSegment(segment));
    }
    this.content.replaceChildren(fragment);
    this.content.classList.toggle("caret-red", model.cursorInFence);
    this.updateOldDraftHighlight(model);
    this.refreshUnderlay();

    if (selection && this.isFocused) {
      setDomSelection(
        this.content,
        selection.start,
        selection.end,
        selection.focusAtStart,
      );
      this.ensureCaretVisible();
    }
  }

  private createSegment(segment: EditorSegment): HTMLElement {
    const document = this.root.ownerDocument;
    const span = document.createElement("span");
    span.dataset.start = String(segment.start);
    span.dataset.end = String(segment.end);
    span.textContent = segment.text;

    if (segment.kind === "token") {
      const oldDraft = this.overlapsOldDraft(segment.start, segment.end);
      span.className = classNames(
        "tok",
        segment.tone ? `tone-${segment.tone}` : null,
        segment.protected ? "protected" : null,
        oldDraft ? "old-token" : null,
      );
    } else {
      span.className = "gap";
    }
    return span;
  }

  private overlapsOldDraft(start: number, end: number): boolean {
    return (
      this.model?.oldDraftRanges.some(
        (range) => range.start < end && range.end > start,
      ) ?? false
    );
  }

  /**
   * Dim old-draft text without splitting the editable DOM or its token spans.
   * The red strike line itself is still drawn by the underlay boxes, so a
   * browser without the CSS Custom Highlight API keeps the complete fallback.
   */
  private updateOldDraftHighlight(model: EditorModel): void {
    const view = this.root.ownerDocument
      .defaultView as unknown as HighlightCapableWindow | null;
    const registry = view?.CSS?.highlights;
    if (!registry) {
      return;
    }
    registry.delete(OLD_DRAFT_HIGHLIGHT);
    if (!view?.Highlight || model.oldDraftRanges.length === 0) {
      return;
    }

    const ranges: Range[] = [];
    for (const oldDraft of model.oldDraftRanges) {
      const range = offsetsToDomRange(
        this.content,
        oldDraft.start,
        oldDraft.end,
      );
      if (range) {
        ranges.push(range);
      }
    }
    if (ranges.length === 0) {
      return;
    }
    registry.set(OLD_DRAFT_HIGHLIGHT, new view.Highlight(...ranges));
  }

  private clearOldDraftHighlight(): void {
    const view = this.root.ownerDocument
      .defaultView as unknown as HighlightCapableWindow | null;
    view?.CSS?.highlights?.delete(OLD_DRAFT_HIGHLIGHT);
  }

  setComposing(composing: boolean): void {
    if (this.composing === composing) {
      return;
    }
    this.composing = composing;
    this.root.classList.toggle("is-composing", composing);
  }

  /**
   * Apply the DOM selection without changing kernel state. Used when the
   * editor regains focus after a control or menu interaction.
   */
  setSelection(start: number, end: number, focusAtStart = false): void {
    this.currentSelection = { start, end, focusAtStart };
    setDomSelection(this.content, start, end, focusAtStart);
  }

  selectCurrentState(): void {
    const selection = this.currentSelection;
    if (selection) {
      setDomSelection(
        this.content,
        selection.start,
        selection.end,
        selection.focusAtStart,
      );
      this.ensureCaretVisible();
    }
  }

  readSelection(): TextSelection | null {
    return domSelectionToOffsets(this.content);
  }

  readTextAndSelection(): { text: string; selection: TextSelection | null } {
    return {
      text: readPlainText(this.content),
      selection: domSelectionToOffsets(this.content),
    };
  }

  /** Resolve a viewport point to a plain-text offset for mouse press events. */
  offsetAtPoint(clientX: number, clientY: number): number | null {
    const document = this.content.ownerDocument;
    const range = document.caretRangeFromPoint?.(clientX, clientY);
    const node = range?.startContainer ?? null;
    if (!node || (node !== this.content && !this.content.contains(node))) {
      return null;
    }
    return textOffsetFromDomPoint(this.content, node, range?.startOffset ?? 0);
  }

  focusEditor(): void {
    if (!this.isFocused) {
      this.content.focus({ preventScroll: true });
    }
    this.selectCurrentState();
  }

  focusWithoutSelection(): void {
    if (!this.isFocused) {
      this.content.focus({ preventScroll: true });
    }
  }

  /** Recompute background rectangles after a resize or a scale change. */
  refreshUnderlay(): void {
    this.underlay.replaceChildren();
    const model = this.model;
    if (!model || this.composing) {
      return;
    }

    const document = this.root.ownerDocument;
    const stageRect = this.stage.getBoundingClientRect();
    const computed = document.defaultView?.getComputedStyle(this.content);
    const lineHeight = computed
      ? Number.parseFloat(computed.lineHeight) || 44
      : 44;
    const scale =
      this.stage.offsetWidth > 0 && stageRect.width > 0
        ? stageRect.width / this.stage.offsetWidth
        : 1;
    const baseTop = stageRect.top;
    const baseLeft = stageRect.left;

    const addRange = (
      start: number,
      end: number,
      className: string,
      edgePrefix?: string,
    ): void => {
      if (end <= start) {
        return;
      }
      const range = offsetsToDomRange(this.content, start, end);
      if (!range) {
        return;
      }
      const sourceRects = Array.from(range.getClientRects())
        .filter((rect) => rect.width > 0.5 && rect.height > 0.5)
        .map((rect) => ({
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        }))
        .sort((left, right) => left.top - right.top || left.left - right.left);
      const rects = mergeLineRects(sourceRects);
      rects.forEach((rect, index) => {
        const box = document.createElement("div");
        const rectHeight = rect.height / scale;
        const height = Math.max(rectHeight, lineHeight);
        const top =
          (rect.top - baseTop) / scale - (height - rectHeight) / 2;
        box.className = classNames(
          "underlay-box",
          className,
          index === 0 ? edgePrefix && `${edgePrefix}-start` : null,
          index === rects.length - 1 ? edgePrefix && `${edgePrefix}-end` : null,
        );
        box.style.left = `${(rect.left - baseLeft) / scale}px`;
        box.style.top = `${top}px`;
        box.style.width = `${rect.width / scale}px`;
        box.style.height = `${height}px`;
        this.underlay.append(box);
      });
    };

    if (model.fence) {
      addRange(
        model.fence.start,
        model.fence.end,
        `fence ${model.fence.state}`,
      );
    }

    for (const hit of model.hits) {
      addRange(
        hit.start,
        hit.end,
        classNames("hit", hit.focus ? "focus" : null, hit.kind === "normal" ? "anchor" : null),
        "hit",
      );
    }

    for (const range of model.oldDraftRanges) {
      addRange(range.start, range.end, "old-draft");
    }
  }

  private ensureCaretVisible(): void {
    if (!this.isFocused) {
      return;
    }
    const selection = this.root.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return;
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      return;
    }
    const computed = this.root.ownerDocument.defaultView?.getComputedStyle(this.content);
    const lineHeight = computed
      ? Number.parseFloat(computed.lineHeight) || 44
      : 44;
    // Background overlays cover the full line box. Scroll the line box into
    // view, not only the smaller font-height caret rectangle.
    const extra = Math.max(0, (lineHeight - rect.height) / 2);
    const top = rect.top - extra;
    const bottom = rect.bottom + extra;
    const viewportRect = this.viewport.getBoundingClientRect();
    if (bottom > viewportRect.bottom) {
      this.viewport.scrollTop += bottom - viewportRect.bottom;
    } else if (top < viewportRect.top) {
      this.viewport.scrollTop -= viewportRect.top - top;
    }
  }

  /**
   * Resolve a pointer position to the hit under it. Underlay boxes are
   * pointer-transparent, so matching is done through the native caret range.
   */
  hitTestMatchAtPoint(clientX: number, clientY: number): string | null {
    const model = this.model;
    if (!model || model.hits.length === 0) {
      return null;
    }
    const document = this.root.ownerDocument;
    const caret = document.caretRangeFromPoint?.(clientX, clientY);
    let offset: number | null = null;
    if (caret) {
      offset = textOffsetFromDomPoint(
        this.content,
        caret.startContainer,
        caret.startOffset,
      );
    }
    if (offset === null) {
      return null;
    }

    const direct = model.hits.find(
      (hit) => offset !== null && offset >= hit.start && offset < hit.end,
    );
    if (direct) {
      return direct.id;
    }
    if (offset > 0) {
      const previous = model.hits.find(
        (hit) => offset !== null && offset === hit.end && offset - 1 >= hit.start,
      );
      return previous?.id ?? null;
    }
    return null;
  }

  dispose(): void {
    this.clearOldDraftHighlight();
    this.content.remove();
    this.viewport.remove();
  }
}
