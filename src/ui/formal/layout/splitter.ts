import { clampSplitterExtra } from "./layoutController";

export interface SplitterCallbacks {
  getHeight: () => number;
  getWidth: () => number;
  getScale: () => number;
  getExtra: () => number;
  onChange: (extra: number) => void;
}

/**
 * Horizontal drag handle between the editor and function panel. A downward
 * drag grows the editor; layout metrics clamp the result to the 2:1 ratio and
 * the 76px panel floor.
 */
export class SplitterController {
  private dragStartY = 0;
  private dragStartExtra = 0;
  private dragPointerId: number | null = null;

  constructor(
    private readonly element: HTMLElement,
    private readonly callbacks: SplitterCallbacks,
  ) {
    element.setAttribute("role", "separator");
    element.setAttribute("aria-orientation", "horizontal");
    element.setAttribute("aria-label", "调整编辑器与功能面板高度");
    element.tabIndex = 0;
    element.addEventListener("pointerdown", this.handlePointerDown);
    element.addEventListener("pointermove", this.handlePointerMove);
    element.addEventListener("pointerup", this.handlePointerEnd);
    element.addEventListener("pointercancel", this.handlePointerEnd);
    element.addEventListener("keydown", this.handleKeyDown);
  }

  dispose(): void {
    const element = this.element;
    element.removeEventListener("pointerdown", this.handlePointerDown);
    element.removeEventListener("pointermove", this.handlePointerMove);
    element.removeEventListener("pointerup", this.handlePointerEnd);
    element.removeEventListener("pointercancel", this.handlePointerEnd);
    element.removeEventListener("keydown", this.handleKeyDown);
    element.classList.remove("is-dragging");
  }

  private beginDrag(pointerId: number, clientY: number): void {
    this.dragPointerId = pointerId;
    this.dragStartY = clientY;
    this.dragStartExtra = this.callbacks.getExtra();
    this.element.classList.add("is-dragging");
    this.element.setPointerCapture(pointerId);
  }

  private applyClientY(clientY: number): void {
    const height = this.callbacks.getHeight();
    const width = this.callbacks.getWidth();
    // Pointer movement is in physical pixels; splitter offsets are in logical
    // layout pixels. Convert through the current uniform scale so the grip
    // tracks the pointer when width or height scaling is active.
    const scale = Math.max(this.callbacks.getScale(), 0.01);
    const delta = (clientY - this.dragStartY) / scale;
    const next = clampSplitterExtra(height, this.dragStartExtra + delta, width);
    this.callbacks.onChange(next);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    this.beginDrag(event.pointerId, event.clientY);
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.dragPointerId !== event.pointerId) {
      return;
    }
    event.preventDefault();
    this.applyClientY(event.clientY);
  };

  private readonly handlePointerEnd = (event: PointerEvent): void => {
    if (this.dragPointerId !== event.pointerId) {
      return;
    }
    this.dragPointerId = null;
    this.element.classList.remove("is-dragging");
    if (this.element.hasPointerCapture(event.pointerId)) {
      this.element.releasePointerCapture(event.pointerId);
    }
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
      return;
    }
    event.preventDefault();
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const step = event.shiftKey ? 16 : 4;
    const height = this.callbacks.getHeight();
    const width = this.callbacks.getWidth();
    const next = clampSplitterExtra(
      height,
      this.callbacks.getExtra() + direction * step,
      width,
    );
    this.callbacks.onChange(next);
  };
}
