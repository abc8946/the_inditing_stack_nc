import { buildEditorModel } from "../../projection/editorModel";
import type { FormalView } from "../../projection/formalView";
import type { KernelClient, KernelCommand } from "./bridge/kernelClient";
import { copyTextToClipboard } from "./bridge/clipboard";
import { CandidateQueueView } from "./components/candidateQueue";
import { ControlsView } from "./components/controls";
import { MenuController } from "./components/menus";
import { EditorSurface } from "./editor/editorSurface";
import type { TextSelection } from "./editor/selection";
import {
  applyLayout,
  bindLayoutResize,
  clampSplitterExtra,
  computeLayoutMetrics,
  type DisposableLike,
  type LayoutMetrics,
} from "./layout/layoutController";
import { SplitterController } from "./layout/splitter";

function selectionFromState(view: FormalView): TextSelection {
  const { cursor, selectionAnchor } = view.state;
  if (selectionAnchor === null || selectionAnchor === cursor) {
    return { start: cursor, end: cursor, focusAtStart: false };
  }
  if (selectionAnchor < cursor) {
    return { start: selectionAnchor, end: cursor, focusAtStart: false };
  }
  return { start: cursor, end: selectionAnchor, focusAtStart: true };
}

function sameSelection(left: TextSelection, right: TextSelection): boolean {
  if (left.start !== right.start || left.end !== right.end) {
    return false;
  }
  if (left.start === left.end) {
    return true;
  }
  return left.focusAtStart === right.focusAtStart;
}

/**
 * Formal UI controller. Business state only comes from the kernel snapshot;
 * local state is limited to composition, DOM focus, menu and splitter state.
 */
export class FormalUi {
  private readonly menu: MenuController;
  private readonly editor: EditorSurface;
  private readonly queue: CandidateQueueView;
  private readonly controls: ControlsView;
  private readonly splitter: SplitterController;
  private readonly resizeHandle: DisposableLike;
  private readonly unsubscribe: () => void;

  /** Resolves after the first kernel snapshot has been applied. */
  readonly ready: Promise<void>;

  private currentView: FormalView | null = null;
  private currentRevision = -1;
  private composing = false;
  private pendingNativeText: string | null = null;
  /**
   * Window overwrite input can intentionally produce a different text than
   * the browser inserted (old-draft characters are consumed), and outside
   * input may finalize a window. Accept that next snapshot even though its
   * text differs from the native DOM text we sent.
   */
  private pendingNativeAdjustment = false;
  private splitterExtra = 0;
  private layoutMetrics: LayoutMetrics | null = null;
  private disposed = false;
  /** Primary-button press position held until mouseup so native selection and drag survive. */
  private pendingMousePressPosition: number | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly client: KernelClient,
  ) {
    this.root.classList.add("formal-root");
    this.root.replaceChildren();

    const frame = document.createElement("div");
    frame.className = "app-frame";

    const editorPane = document.createElement("section");
    editorPane.className = "editor-pane";
    editorPane.setAttribute("aria-label", "输入帧");

    const splitterElement = document.createElement("div");
    splitterElement.className = "splitter";
    const grip = document.createElement("div");
    grip.className = "splitter-grip";
    splitterElement.append(grip);

    const panel = document.createElement("section");
    panel.className = "function-panel";
    panel.setAttribute("aria-label", "输入栈功能面板");

    const candidatePane = document.createElement("section");
    candidatePane.className = "candidate-pane";
    candidatePane.setAttribute("aria-label", "候选区");

    const controlPane = document.createElement("section");
    controlPane.className = "control-pane";
    controlPane.setAttribute("aria-label", "控制区");

    panel.append(candidatePane, controlPane);
    frame.append(editorPane, splitterElement, panel);
    this.root.append(frame);

    this.editor = new EditorSurface(editorPane);
    this.queue = new CandidateQueueView(candidatePane);
    this.menu = new MenuController(document);
    this.controls = new ControlsView(controlPane, {
      dispatch: (command) => this.dispatch(command),
      focusEditor: () => this.editor.focusEditor(),
      copyStateCard: () => this.copyStateCard(),
      ownerDocument: document,
      menu: this.menu,
    });

    this.splitter = new SplitterController(splitterElement, {
      getHeight: () => this.root.clientHeight,
      getWidth: () => this.root.clientWidth,
      getScale: () => this.layoutMetrics?.scale ?? 1,
      getExtra: () => this.splitterExtra,
      onChange: (extra) => {
        this.splitterExtra = extra;
        this.refreshLayout();
      },
    });

    this.resizeHandle = bindLayoutResize(
      this.root,
      (metrics) => this.applyMetrics(metrics),
      () => this.splitterExtra,
    );

    this.bindInputEvents();
    this.unsubscribe = this.client.subscribe((view) => this.handleView(view));
    this.ready = this.attach();
  }

  private async attach(): Promise<void> {
    try {
      const initial = await this.client.getInitialView();
      this.handleView(initial);
    } catch (error) {
      console.error("无法读取输入栈初始状态", error);
    }
    this.refreshLayout();
    this.editor.focusEditor();
  }

  private bindInputEvents(): void {
    const content = this.editor.content;
    content.addEventListener("compositionstart", this.handleCompositionStart);
    content.addEventListener("compositionupdate", this.handleCompositionUpdate);
    content.addEventListener("compositionend", this.handleCompositionEnd);
    content.addEventListener("input", this.handleInput);
    content.addEventListener("keydown", this.handleKeyDown);
    content.addEventListener("paste", this.handlePaste);
    content.addEventListener("beforeinput", this.handleBeforeInput);
    content.addEventListener("contextmenu", this.handleContextMenu);
    content.addEventListener("mousedown", this.handleMouseDown);
    content.addEventListener("mouseup", this.handleMouseUp);
    document.addEventListener("selectionchange", this.handleSelectionChange);
  }

  private dispatch(command: KernelCommand): void {
    if (this.disposed) {
      return;
    }
    this.client.send(command);
  }

  private handleView(view: FormalView): void {
    if (this.disposed) {
      return;
    }
    if (view.revision < this.currentRevision) {
      return;
    }
    if (
      this.pendingNativeText !== null &&
      view.state.text !== this.pendingNativeText &&
      !this.pendingNativeAdjustment
    ) {
      // This snapshot predates the just-observed native edit. Applying it
      // would erase text the user has already typed.
      return;
    }

    this.pendingNativeText = null;
    this.pendingNativeAdjustment = false;
    this.currentRevision = view.revision;
    this.currentView = view;
    this.render(view);
  }

  private render(view: FormalView): void {
    const model = buildEditorModel(view);
    this.editor.render(model, selectionFromState(view));
    this.queue.render(view);
    this.controls.render(view);
  }

  private refreshLayout(): void {
    const height = this.root.clientHeight;
    const width = this.root.clientWidth;
    this.splitterExtra = clampSplitterExtra(height, this.splitterExtra, width);
    const metrics = computeLayoutMetrics({
      height,
      width,
      splitterExtra: this.splitterExtra,
    });
    this.applyMetrics(metrics);
    this.editor.refreshUnderlay();
  }

  private applyMetrics(metrics: LayoutMetrics): void {
    this.layoutMetrics = metrics;
    applyLayout(this.root, metrics);
    this.editor.refreshUnderlay();
  }

  private async copyStateCard(): Promise<boolean> {
    // VS Code Webviews cannot reliably write the system clipboard from the
    // iframe; VscodeBridge delegates to vscode.env.clipboard in the host.
    if (this.client.copyStateCard) {
      try {
        if (await this.client.copyStateCard()) {
          return true;
        }
      } catch {
        // Fall back to the local browser clipboard below.
      }
    }
    const card = this.client.getDebugStateCard?.();
    if (card === undefined) {
      return false;
    }
    return copyTextToClipboard(
      JSON.stringify(
        {
          at: new Date().toISOString(),
          ...(typeof card === "object" && card !== null ? card : { card }),
        },
        null,
        2,
      ),
    );
  }

  private sendNativeAdopt(text: string, selection: TextSelection): void {
    this.pendingNativeText = text;
    this.pendingNativeAdjustment = this.currentView?.state.window !== null;
    this.dispatch({
      type: "adopt-text",
      text,
      start: selection.start,
      end: selection.end,
    });
  }

  private syncNativeInput(): void {
    if (this.composing) {
      return;
    }
    const { text, selection } = this.editor.readTextAndSelection();
    if (!selection) {
      return;
    }
    this.sendNativeAdopt(text, selection);
  }

  private readonly handleCompositionStart = (): void => {
    this.composing = true;
    this.editor.setComposing(true);
  };

  private readonly handleCompositionUpdate = (): void => {
    // The native composition UI owns this range. No kernel scan or DOM
    // rebuild happens until the composition is committed.
  };

  private readonly handleCompositionEnd = (): void => {
    queueMicrotask(() => {
      if (this.disposed) {
        return;
      }
      this.composing = false;
      this.editor.setComposing(false);
      this.syncNativeInput();
    });
  };

  private readonly handleInput = (): void => {
    if (this.composing) {
      return;
    }
    this.syncNativeInput();
  };

  private readonly handleBeforeInput = (event: InputEvent): void => {
    if (this.composing || event.isComposing) {
      return;
    }
    if (event.inputType === "historyUndo") {
      event.preventDefault();
      this.dispatch({ type: "undo" });
      return;
    }
    if (event.inputType === "historyRedo") {
      event.preventDefault();
      this.dispatch({ type: "redo" });
      return;
    }
    if (event.inputType.startsWith("format")) {
      event.preventDefault();
    }
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || this.composing || event.keyCode === 229) {
      return;
    }

    const ctrl = event.ctrlKey || event.metaKey;
    const alt = event.altKey;

    if (ctrl) {
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        this.dispatch({ type: event.shiftKey ? "redo" : "undo" });
        return;
      }
      if (key === "y") {
        event.preventDefault();
        this.dispatch({ type: "redo" });
        return;
      }
      if (key === "b" || key === "i" || key === "u") {
        event.preventDefault();
        return;
      }
      return;
    }

    if (alt) {
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === "ArrowUp" || event.key === "ArrowDown")
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.client.moveActiveLine?.(event.key === "ArrowUp" ? -1 : 1);
      }
      return;
    }

    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        this.dispatch({ type: "move", direction: -1, extend: event.shiftKey });
        return;
      case "ArrowRight":
        event.preventDefault();
        this.dispatch({ type: "move", direction: 1, extend: event.shiftKey });
        return;
      case "ArrowUp":
        event.preventDefault();
        this.dispatch({ type: "select-next-candidate" });
        return;
      case "ArrowDown":
        event.preventDefault();
        this.dispatch({ type: "confirm-replacement" });
        return;
      case "Backspace":
        event.preventDefault();
        this.dispatch({ type: "delete-backward" });
        return;
      case "Delete":
        event.preventDefault();
        this.dispatch({ type: "delete-forward" });
        return;
      case "Enter":
        event.preventDefault();
        this.dispatch({ type: "press-enter" });
        return;
      case " ":
        if (event.code === "Space" || event.key === " ") {
          event.preventDefault();
          this.dispatch({ type: "press-space" });
        }
        return;
      default:
        return;
    }
  };

  private readonly handlePaste = (event: ClipboardEvent): void => {
    event.preventDefault();
    if (this.composing) {
      return;
    }
    const rawPlain = event.clipboardData?.getData("text/plain") ?? "";
    const plain = rawPlain.replace(/\r\n?/g, "\n");
    const { text, selection } = this.editor.readTextAndSelection();
    const current = selection ?? (this.currentView ? selectionFromState(this.currentView) : null);
    if (!current) {
      return;
    }
    if (plain.length === 0) {
      return;
    }
    const nextText = text.slice(0, current.start) + plain + text.slice(current.end);
    const cursor = current.start + plain.length;
    this.sendNativeAdopt(nextText, {
      start: cursor,
      end: cursor,
      focusAtStart: false,
    });
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    if (this.composing) {
      return;
    }
    const matchId = this.editor.hitTestMatchAtPoint(event.clientX, event.clientY);
    if (!matchId) {
      return;
    }
    event.preventDefault();
    this.dispatch({ type: "right-click-match", matchId });
    this.editor.focusEditor();
  };

  private readonly handleMouseDown = (event: MouseEvent): void => {
    // Record the click position but do not dispatch yet: dispatching rebuilds
    // the editor DOM and would destroy the native caret/drag selection. The
    // following selectionchange handles caret updates and E→T exits; mouseup
    // sends the click event for T→E only when no drag selection was formed.
    this.pendingMousePressPosition =
      event.button === 0 && !this.composing
        ? this.editor.offsetAtPoint(event.clientX, event.clientY)
        : null;
  };

  private readonly handleMouseUp = (event: MouseEvent): void => {
    const position = this.pendingMousePressPosition;
    this.pendingMousePressPosition = null;
    if (position === null || event.button !== 0) {
      return;
    }
    const selection = this.editor.readSelection();
    if (selection && selection.start !== selection.end) {
      // Mouse drag selection: selectionchange has already delivered the range;
      // it must not be converted into a T→E click on the starting token.
      return;
    }
    this.dispatch({ type: "mouse-press", position });
    // The click's selectionchange can arrive after mouseup. Deliver the caret
    // position explicitly so the mouse-press render cannot overwrite it with
    // the old kernel cursor.
    this.dispatch({ type: "set-selection", start: position, end: position });
  };

  private readonly handleSelectionChange = (): void => {
    if (this.disposed || this.composing || this.pendingNativeText !== null) {
      return;
    }
    const view = this.currentView;
    if (!view || !this.editor.isFocused) {
      return;
    }
    const { text, selection } = this.editor.readTextAndSelection();
    if (!selection) {
      return;
    }
    // Do not feed a selection that belongs to a native DOM edit into the
    // kernel before the matching adopt-text snapshot has been rendered.
    if (text !== view.state.text) {
      return;
    }
    const current = selectionFromState(view);
    if (sameSelection(selection, current)) {
      return;
    }
    this.dispatch({
      type: "set-selection",
      start: selection.start,
      end: selection.end,
      focusAtStart: selection.focusAtStart,
    });
  };

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const content = this.editor.content;
    content.removeEventListener("compositionstart", this.handleCompositionStart);
    content.removeEventListener("compositionupdate", this.handleCompositionUpdate);
    content.removeEventListener("compositionend", this.handleCompositionEnd);
    content.removeEventListener("input", this.handleInput);
    content.removeEventListener("keydown", this.handleKeyDown);
    content.removeEventListener("paste", this.handlePaste);
    content.removeEventListener("beforeinput", this.handleBeforeInput);
    content.removeEventListener("contextmenu", this.handleContextMenu);
    content.removeEventListener("mousedown", this.handleMouseDown);
    content.removeEventListener("mouseup", this.handleMouseUp);
    document.removeEventListener("selectionchange", this.handleSelectionChange);
    this.unsubscribe();
    this.resizeHandle.dispose();
    this.splitter.dispose();
    this.controls.dispose();
    this.menu.dispose();
    this.editor.dispose();
  }
}

export async function mountFormalUi(
  root: HTMLElement,
  client: KernelClient,
): Promise<FormalUi> {
  const ui = new FormalUi(root, client);
  await ui.ready;
  return ui;
}
