import { buildEditorModel } from "../../projection/editorModel";
import type { FormalView } from "../../projection/formalView";
import type { CandidateQueueRow, ReplacementMatch } from "../../kernel";
import Sortable from "sortablejs";
import type { KernelClient, KernelCommand } from "./bridge/kernelClient";
import { EditorSurface } from "./editor/editorSurface";
import type { TextSelection } from "./editor/selection";
import "./styles/v12.css";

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
  return left.start === left.end || left.focusAtStart === right.focusAtStart;
}

function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]!);
}

function hasVsCodeApi(): boolean {
  const api = (window as Window & { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
  return typeof api === "function";
}

type LayoutMode = "novice" | "advanced";
type ModalKind = "help" | "more" | null;

export interface V12MountOptions {
  layout?: LayoutMode;
  showDevBar?: boolean;
}

/**
 * V12 formal UI (CONTRACT_V2 §9.9 + UI_V12_SPEC).
 *
 * This is the production-shell port of the reviewed interactive prototype,
 * backed by KernelClient commands and FormalView projections. It is mounted
 * explicitly while the legacy FormalUi remains available for comparison and
 * test migration: `?ui=v12` or mountV12Ui().
 */
export class V12FormalUi {
  readonly ready: Promise<void>;
  private readonly appEl: HTMLElement;
  private readonly topEl: HTMLElement;
  private readonly editorHost: HTMLElement;
  private readonly bottomEl: HTMLElement;
  private readonly candidatePane: HTMLElement;
  private readonly functionPane: HTMLElement;
  private readonly modalRoot: HTMLElement;
  private readonly devBar: HTMLElement | null;
  private readonly toastEl: HTMLElement | null;
  private readonly editor: EditorSurface;
  private readonly hintEl: HTMLElement;
  private readonly unsubscribe: () => void;
  private readonly document: Document;

  private currentView: FormalView | null = null;
  private currentRevision = -1;
  private composing = false;
  private pendingNativeText: string | null = null;
  private pendingNativeAdjustment = false;
  private pendingMousePressPosition: number | null = null;
  private disposed = false;
  private layout: LayoutMode;
  private modal: ModalKind = null;
  private hoveredMatchId: string | null = null;
  private replacePanelOpen = false;
  private pendingReplaceFocusIndex: number | null = null;
  private pendingSegFocus: "edit" | "error" | null = null;
  private pendingAliasFocusKey: string | null = null;
  private aliasSortable: Sortable | null = null;
  private aliasJustDragged = false;
  private contextMenuEl: HTMLElement | null = null;
  private contextMenuSignature: string | null = null;
  private bubbleDrag: {
    pointerId: number;
    identity: string;
    startX: number;
    startY: number;
    originX: number;
    originRow: number;
    node: HTMLElement;
    moved: boolean;
  } | null = null;
  private suppressBubbleClick = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly client: KernelClient,
    options: V12MountOptions = {},
  ) {
    this.document = root.ownerDocument;
    this.layout = options.layout ?? "novice";
    this.root.classList.add("formal-root", "v12-root");
    if (hasVsCodeApi()) {
      this.root.classList.add("v12-embedded");
    }
    this.root.replaceChildren();

    this.devBar = options.showDevBar
      ? this.document.createElement("div")
      : null;
    if (this.devBar) {
      this.devBar.className = "v12-devbar";
      this.root.append(this.devBar);
    }
    this.toastEl = null;

    this.appEl = this.document.createElement("div");
    this.appEl.className = "app novice";
    this.appEl.setAttribute("aria-label", "文本创作输入栈");
    this.root.append(this.appEl);

    this.topEl = this.document.createElement("div");
    this.topEl.className = "app-top hint-bar";
    this.topEl.innerHTML =
      '<span class="hint-prefix">提示</span><span class="top-note"><b>Ctrl</b> 翻转单位 · <b>Shift</b> 永远选字符 · <b>Ctrl+Shift</b> 抓取 Token · <b>Enter</b> 出栈 · <b>Alt+A/D</b> 保留 · <b>F4 / Shift+F4 / F7</b> 替换（可选）</span>';
    this.appEl.append(this.topEl);

    this.editorHost = this.document.createElement("div");
    this.editorHost.className = "app-editor v12-editor-host";
    this.appEl.append(this.editorHost);
    this.editor = new EditorSurface(this.editorHost);
    this.hintEl = this.document.createElement("div");
    this.hintEl.className = "v12-inline-hint-float";
    this.hintEl.hidden = true;
    this.editorHost.append(this.hintEl);

    this.bottomEl = this.document.createElement("div");
    this.bottomEl.className = "bottom-row";
    this.candidatePane = this.document.createElement("div");
    this.candidatePane.className = "cand-pane";
    this.candidatePane.setAttribute("aria-label", "候选区");
    this.candidatePane.tabIndex = -1;
    this.functionPane = this.document.createElement("div");
    this.functionPane.className = "fn-pane";
    this.functionPane.setAttribute("aria-label", "功能面板");
    this.bottomEl.append(this.candidatePane, this.functionPane);
    this.appEl.append(this.bottomEl);

    this.modalRoot = this.document.createElement("div");
    this.root.append(this.modalRoot);
    this.contextMenuEl = this.document.createElement("div");
    this.contextMenuEl.className = "v12-context-menu";
    this.contextMenuEl.hidden = true;
    this.contextMenuEl.setAttribute("role", "menu");
    this.appEl.append(this.contextMenuEl);

    this.bindInputEvents();
    this.root.addEventListener("click", this.handleRootClick);
    this.root.addEventListener("keydown", this.handleRootKeyDown);
    this.root.addEventListener("contextmenu", this.handleContextMenu);
    this.root.addEventListener("pointerdown", this.handleRootPointerDown);
    this.root.addEventListener("pointermove", this.handleRootPointerMove);
    this.root.addEventListener("pointerup", this.handleRootPointerUp);
    this.root.addEventListener("pointercancel", this.handleRootPointerUp);
    this.document.addEventListener("mousedown", this.handleDocumentMouseDown, true);
    this.document.addEventListener("keydown", this.handleGlobalKeyDown, true);
    window.addEventListener("resize", this.handleResize);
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
    this.editor.focusEditor();
    this.refreshHint();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribe();
    this.root.removeEventListener("click", this.handleRootClick);
    this.root.removeEventListener("keydown", this.handleRootKeyDown);
    this.root.removeEventListener("contextmenu", this.handleContextMenu);
    this.root.removeEventListener("pointerdown", this.handleRootPointerDown);
    this.root.removeEventListener("pointermove", this.handleRootPointerMove);
    this.root.removeEventListener("pointerup", this.handleRootPointerUp);
    this.root.removeEventListener("pointercancel", this.handleRootPointerUp);
    this.document.removeEventListener("mousedown", this.handleDocumentMouseDown, true);
    this.document.removeEventListener("keydown", this.handleGlobalKeyDown, true);
    window.removeEventListener("resize", this.handleResize);
    this.document.removeEventListener("selectionchange", this.handleSelectionChange);
    this.aliasSortable?.destroy();
    this.aliasSortable = null;
    this.editor.dispose();
    this.root.replaceChildren();
  }

  setLayout(layout: LayoutMode): void {
    if (this.layout === layout) {
      return;
    }
    this.layout = layout;
    if (this.currentView) {
      this.renderChrome(this.currentView);
    }
    this.editor.focusEditor();
  }

  private dispatch(command: KernelCommand): void {
    if (!this.disposed) {
      this.client.send(command);
    }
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
    content.addEventListener("mousedown", this.handleMouseDown);
    content.addEventListener("mouseup", this.handleMouseUp);
    content.addEventListener("mousemove", this.handleMouseMove);
    content.addEventListener("mouseleave", this.handleMouseLeave);
    this.document.addEventListener("selectionchange", this.handleSelectionChange);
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
      return;
    }
    this.pendingNativeText = null;
    this.pendingNativeAdjustment = false;
    this.currentRevision = view.revision;
    this.currentView = view;
    // Disappearance or mutation of the target invalidates an open menu.
    // A right-click's own selection sync is harmless and must not dismiss it.
    if (this.contextMenuEl && !this.contextMenuEl.hidden && this.contextMenuSignature !== null) {
      const menuMatchId = this.contextMenuEl.dataset.matchId ?? "";
      const current = view.state.matches.find((match) => match.id === menuMatchId);
      if (!current || this.contextMenuSignatureFor(current) !== this.contextMenuSignature) {
        this.closeContextMenu();
      }
    }
    const model = buildEditorModel(view);
    this.editor.render(model, selectionFromState(view));
    this.renderChrome(view);
    this.refreshHint();
    this.restoreReplacePanelFocus();
    this.restorePendingSegFocus();
    this.restorePendingAliasFocus();
  }

  private focusRow(view: FormalView): CandidateQueueRow | null {
    return (
      (view.aliasQueue ?? []).find(
        (row) => row.match.id === view.state.focusMatchId,
      ) ?? null
    );
  }

  /** Candidate queue never shows a target identical to the current match text. */
  private visibleCandidates(
    row: CandidateQueueRow,
  ): Array<{ text: string; index: number }> {
    return row.candidates
      .map((text, index) => ({ text, index }))
      .filter((candidate) => candidate.text !== row.match.text);
  }

  private hintInfoForRow(
    view: FormalView,
    row: CandidateQueueRow,
  ): { row: CandidateQueueRow; index: number; target: string } | null {
    const first = this.visibleCandidates(row)[0];
    if (!first) {
      return null;
    }
    return { row, index: first.index, target: first.text };
  }

  /** Current-hit summary always belongs to the focused match, not hover. */
  private focusedHintInfo(
    view: FormalView,
  ): { row: CandidateQueueRow; index: number; target: string } | null {
    const row = this.focusRow(view);
    return row ? this.hintInfoForRow(view, row) : null;
  }

  /**
   * Display hint: hover previews a match when the pointer is over one,
   * otherwise it shows the focused match. Hover never changes focus.
   */
  private hintInfo(
    view: FormalView,
  ): { row: CandidateQueueRow; index: number; target: string } | null {
    if (this.hoveredMatchId) {
      let hoveredRow =
        (view.aliasQueue ?? []).find(
          (row) => row.match.id === this.hoveredMatchId,
        ) ?? null;
      if (hoveredRow) {
        const hoveredHint = this.hintInfoForRow(view, hoveredRow);
        if (hoveredHint) {
          return hoveredHint;
        }
      }
    }
    return this.focusedHintInfo(view);
  }

  private renderChrome(view: FormalView): void {
    this.appEl.className = `app ${this.layout === "novice" ? "novice" : "adv"}`;
    this.renderTopBar(view);
    if (this.devBar) {
      this.devBar.innerHTML = `<span class="proto-title">V12 · 正式内核接入</span><button class="proto-btn ${this.layout === "novice" ? "active" : ""}" type="button" data-action="set-layout" data-value="novice">新手完整模式</button><button class="proto-btn ${this.layout === "advanced" ? "active" : ""}" type="button" data-action="set-layout" data-value="advanced">进阶模式</button><span class="proto-toast">${esc(this.modal ? "弹层已打开" : "原型布局 · 数据来自真实内核")}</span>`;
    }
    this.renderCandidatePane(view);
    this.renderFunctionPane(view);
    this.renderModal();
  }

  private renderTopBar(view: FormalView): void {
    const fenceState = view.state.fence?.state ?? null;
    const badge =
      fenceState === "open"
        ? '<span class="v12-state-badge open">高谬 · 开放期</span>'
        : fenceState === "window"
          ? '<span class="v12-state-badge window">高谬 · 窗口期</span>'
          : view.state.errorMode === "high"
            ? '<span class="v12-state-badge high">高谬 · 未开围栏</span>'
            : "";
    this.topEl.innerHTML = `<span class="hint-prefix">提示</span>${badge}<span class="top-note"><b>Ctrl</b> 切换移动单位 · <b>Shift</b> 字符选择 · <b>Tab</b> 替换 · <b>↑/↓</b> 移动目标编辑器 · <b>Enter</b> 出栈 · 更多见「帮助 ?」</span><button class="v12-layout-btn" type="button" data-action="set-layout" data-value="advanced" title="切换到进阶模式">进阶模式</button>`;
  }

  private renderCandidatePane(view: FormalView): void {
    const rows = (view.aliasQueue ?? [])
      .map((row) => ({ row, visible: this.visibleCandidates(row) }))
      .filter((entry) => entry.visible.length > 0);
    const tableRows = rows
      .map(({ row, visible }) => {
        const candidates = visible.map((candidate, displayIndex) => {
          const defaulted = candidate.index === row.defaultTargetIndex;
          return `<button class="cand${defaulted ? " is-default" : ""}" type="button" tabindex="-1" data-action="choose-candidate" data-match="${esc(row.match.id)}" data-index="${candidate.index}" title="用「${esc(candidate.text)}」替换"><span class="idx">${displayIndex + 1}</span><span class="word">${esc(candidate.text)}</span>${defaulted ? '<span class="tag-default">默认</span>' : ""}</button>`;
        }).join("");
        const overflow = visible.length > 3;
        return `<tr><td class="slot-cell"><span class="slot ${row.slot.toLowerCase()}">${esc(row.slot)}</span></td><td class="cand-strip-cell"><div class="cand-strip"${overflow ? ' title="左右滚动查看其余候选"' : ""}>${candidates}</div></td></tr>`;
      })
      .join("");
    const table = `<div class="cand-table-wrap"><table class="cand-table" aria-label="替换候选表"><tbody>${tableRows}</tbody></table></div>`;
    if (this.layout === "novice") {
      this.candidatePane.innerHTML = `<div class="pane-head"><span class="pane-title">别名替换</span><span class="repl-count">${rows.length} 组</span><span class="push muted">${rows.length > 0 ? "Tab 选择 · Enter 替换 · Esc 返回" : "右键高亮词可直接替换"}</span></div>${rows.length > 0 ? table : '<div class="cand-empty">暂无别名候选</div>'}`;
    } else {
      this.candidatePane.innerHTML = rows.length > 0 ? table : '<div class="cand-empty">暂无别名候选</div>';
    }
  }

  private suiteButtons(view: FormalView): string {
    const characterActive = view.state.editMode === "character";
    return `<button class="seg-item ${characterActive ? "active" : ""}" type="button" role="radio" aria-checked="${characterActive}" tabindex="${characterActive ? 0 : -1}" data-action="set-edit-mode" data-value="character" title="字符：逐字移动（F2 切换）">字符</button><button class="seg-item ${!characterActive ? "active" : ""}" type="button" role="radio" aria-checked="${!characterActive}" tabindex="${!characterActive ? 0 : -1}" data-action="set-edit-mode" data-value="token" title="Token：按词移动（F2 切换）">Token</button>`;
  }

  private errorButtons(view: FormalView): string {
    const normalActive = view.state.errorMode === "normal";
    return `<button class="seg-item ${normalActive ? "active lav" : ""}" type="button" role="radio" aria-checked="${normalActive}" tabindex="${normalActive ? 0 : -1}" data-action="set-error-mode" data-value="normal" title="普通模式：不做高谬检查（F3 切换）">普通</button><button class="seg-item high-red ${!normalActive ? "active high-red" : ""}" type="button" role="radio" aria-checked="${!normalActive}" tabindex="${!normalActive ? 0 : -1}" data-action="set-error-mode" data-value="high" title="高谬模式：红色标出待检查的文字（F3 切换）">高谬</button>`;
  }

  private backspaceLabel(view: FormalView): string {
    if (view.state.backspaceSuite === "character") {
      return "字符";
    }
    if (view.state.backspaceSuite === "token-boundary") {
      return "Token 边界";
    }
    return "范围覆写(旧)";
  }

  private pronounButton(view: FormalView): string {
    const glyph = view.state.aliasDefault ?? "他";
    return `<button class="default-pronoun-btn" type="button" data-action="cycle-pronoun" title="切换默认人称：他 / 她 / 它">${esc(glyph)}</button>`;
  }

  private hitSummary(view: FormalView): string {
    const row = this.focusRow(view);
    if (!row) {
      const anchorCount = view.state.matches.filter(
        (match) => match.item.kind === "normal",
      ).length;
      return anchorCount > 0
        ? `<span class="v12-anchor-summary">已高亮 ${anchorCount} 处 · 右键替换</span>`
        : '<span class="v12-muted">没有匹配项</span>';
    }
    const hint = this.focusedHintInfo(view);
    const key = (row.match.item as { key?: string } | undefined)?.key;
    return `<span class="hit-badge">${esc(row.slot)}</span><span class="hit-word">${esc(row.match.text)}</span>${key ? `<span class="hit-key">${esc(key)}</span>` : ""}<span class="hit-arrow">→</span><span class="hit-target">${esc(hint?.target ?? "—")}</span>`;
  }

  private renderFunctionPane(view: FormalView): void {
    const managed = view.state.managedActivation === true;
    const suites = `<span class="seg" role="radiogroup" data-seg="edit" aria-label="移动方式">${this.suiteButtons(view)}</span><span class="seg" role="radiogroup" data-seg="error" aria-label="错误模式">${this.errorButtons(view)}</span><button class="top-chip v12-replace-entry" type="button" data-action="open-replace-panel" title="打开替换面板（Tab 到这里后按 Enter）">替换…</button><button class="top-chip" type="button" data-action="cycle-backspace" title="切换 Backspace 的删除单位">Backspace：${esc(this.backspaceLabel(view))}</button>`;
    const fenceState = view.state.fence?.state ?? null;
    const fenceBadge =
      fenceState === "open"
        ? '<span class="v12-fence-badge open">高谬 · 开放期</span>'
        : fenceState === "window"
          ? '<span class="v12-fence-badge window">高谬 · 窗口期</span>'
          : "";
    const row = this.focusRow(view);
    const hint = this.focusedHintInfo(view);
    const visibleCount = row ? this.visibleCandidates(row).length : 0;
    const undoDisabled = view.state.canUndo ? "" : " disabled";
    const enter = `<button class="fn-btn primary" type="button" data-action="enter" title="Enter 出栈"><span class="kbd">Enter</span> 出栈</button>`;
    const pronoun = this.pronounButton(view);
    const statusDefault = view.state.aliasDefault ?? "他";
    const undoButton = `<button class="fn-btn" type="button" data-action="undo" title="撤销上一步（Ctrl+Z）"${undoDisabled}><span class="kbd">Ctrl+Z</span> 撤销</button>`;
    const inverted = view.state.backspaceInverted === true;
    const invertToggle = inverted ? "开" : "关";
    const invertButton = `<button class="fn-btn v12-invert-btn${inverted ? " active" : ""}" type="button" data-action="toggle-backspace-inverted" title="反转高谬窗口的 Backspace 与 Ctrl+Backspace；普通模式不受影响">反转 Bksp：${invertToggle}</button>`;
    const invertTopButton = `<button class="top-chip v12-invert-btn${inverted ? " active" : ""}" type="button" data-action="toggle-backspace-inverted" title="反转高谬窗口的 Backspace 与 Ctrl+Backspace；普通模式不受影响">反转 Bksp：${invertToggle}</button>`;

    if (this.layout === "novice") {
      this.functionPane.innerHTML = `
        <div class="pane-head suite-head">${suites}${fenceBadge}${this.hitSummary(view)}</div>
        <div class="fn-rows">
          <div class="fn-row"><span class="fn-label">替换</span><span class="fn-status">按 Tab 走到「替换…」再按 Enter 打开面板；面板内 Tab 选候选，Enter 替换，Esc 返回</span><span class="fn-spacer"></span><span class="fn-note">${visibleCount} 个候选 · <b>也可直接点击候选</b></span></div>
          <div class="fn-row"><span class="fn-label">默认</span><span class="fn-status">当前默认人称：<b>${esc(statusDefault)}</b>（点击右下角单字按钮循环）</span>${undoButton}<span class="fn-spacer"></span><span class="fn-note">默认标签跟随右下角「他」按钮</span></div>
          <div class="fn-row"><span class="fn-label">操作</span><button class="fn-btn" type="button" data-action="more">更多 ▾</button><button class="fn-btn" type="button" data-action="help">帮助 ?</button>${invertButton}<span class="fn-spacer"></span><span class="fn-note"><b>Enter</b> 出栈；再按 Tab 离开本工具</span>${pronoun}${enter}</div>
        </div>`;
    } else {
      this.functionPane.innerHTML = `
        <div class="fn-reverse-l">
          <div class="rl-top">${suites}${fenceBadge}${invertTopButton}<span class="top-push"></span><button class="top-chip v12-layout-btn" type="button" data-action="set-layout" data-value="novice" title="切换到新手模式">新手模式</button><button class="top-help" type="button" data-action="help" title="帮助与操作表">?</button></div>
          <div class="rl-column">
            <div class="rl-row v12-rl-hint">替换：Tab 到「替换…」再按 Enter</div>
            <div class="rl-enter-row">${managed ? "" : pronoun}<button class="rl-row enter" type="button" data-action="enter" title="Enter 出栈"><span class="kbd">Enter</span><span>出栈</span></button></div>
          </div>
        </div>`;
    }
    this.aliasSortable?.destroy();
    this.aliasSortable = null;
    if (managed) {
      // Generic bubbles exist only in advanced mode. Novice mode keeps only
      // the existing fixed third-person pronoun learning button.
      if (this.layout === "advanced") {
        const panel = this.document.createElement("div");
        panel.className = "v12-bubble-panel";
        panel.dataset.bubblePanel = "";
        panel.innerHTML = this.renderBubblePanel(view);
        this.functionPane.append(panel);
      }
    } else {
      const aliasHtml = this.renderAliasTray(view);
      if (aliasHtml.length > 0) {
        const tray = this.document.createElement("div");
        tray.className = "v12-alias-tray";
        tray.dataset.aliasTray = "";
        tray.setAttribute("aria-label", "别名默认用词气泡");
        tray.innerHTML = aliasHtml;
        if (this.layout === "novice") {
          const rows = this.functionPane.querySelector(".fn-rows");
          rows?.parentNode?.insertBefore(tray, rows);
        } else {
          const rl = this.functionPane.querySelector(".fn-reverse-l");
          const column = rl?.querySelector(".rl-column");
          rl?.insertBefore(tray, column ?? null);
        }
        this.mountAliasSortable(tray);
      }
    }
  }

  private renderBubblePanel(view: FormalView): string {
    const layout = view.state.bubbleLayout ?? {};
    const entries = new Map(
      (view.state.bubbleEntries ?? []).map((entry) => [entry.identity, entry]),
    );
    const placed = Object.entries(layout)
      .map(([identity, placement]) => ({ identity, placement, entry: entries.get(identity) }))
      .filter(
        (item): item is typeof item & { entry: NonNullable<typeof item.entry> } =>
          Boolean(item.entry && item.entry.enabled),
      );
    const byPinyin = new Map<string, string[]>();
    for (const item of placed) {
      const key = item.entry.itemKey;
      byPinyin.set(key, [...(byPinyin.get(key) ?? []), item.entry.text]);
    }
    const conflicts = [...byPinyin.entries()].filter(([, names]) => names.length > 1);
    const duplicatedKeys = new Set(conflicts.map(([key]) => key));
    const bubbles = placed
      .filter((item) => !duplicatedKeys.has(item.entry.itemKey))
      .map(({ identity, placement, entry }) => {
        const row = Math.max(0, Math.min(2, placement.row));
        const left = Math.max(0, Math.round(placement.x));
        const color =
          placement.color && /^#[0-9a-fA-F]{3,8}$/.test(placement.color)
            ? placement.color
            : entry.kind === "alias"
              ? "#e8c84b"
              : "#9db8ff";
        const title =
          entry.kind === "alias"
            ? `${entry.text}（别名）：左键切换默认用词；右键撤销上一次自动替换；拖动摆放，拖到垃圾桶停用`
            : `${entry.text}（锚点）：右键撤销上一次自动替换；拖动摆放，拖到垃圾桶停用`;
        return `<button class="v12-bubble${entry.kind === "normal" ? " is-anchor" : " is-alias"}" type="button" data-bubble="${esc(identity)}" data-alias="${entry.kind === "alias" ? esc(entry.itemKey) : ""}" data-action="${entry.kind === "alias" ? "cycle-alias-default" : "noop-bubble"}" title="${esc(title)}" style="left:${left}px;top:${row * 22}px;--bubble-color:${color};"><span class="v12-bubble-label">${esc(entry.target || "—")}</span></button>`;
      })
      .join("");
    const error =
      conflicts.length > 0
        ? `<div class="v12-bubble-error" role="alert">同一拼音只能放置一个气泡：${conflicts
            .map(([key, names]) => `${esc(key)}（${names.map(esc).join(" / ")}）`)
            .join("；")}</div>`
        : "";
    return `${error}<div class="v12-bubble-divider" aria-hidden="true"></div>${bubbles}<div class="v12-bubble-trash" data-bubble-trash>🗑 停用</div>`;
  }

  private renderAliasTray(view: FormalView): string {
    const items = view.state.aliasItems ?? [];
    const byKey = new Map(items.map((item) => [item.key, item]));
    const pinned = view.state.pinnedAliases ?? [];
    return pinned
      .filter((key) => key !== "ta" && byKey.has(key))
      .map((key) => {
        const item = byKey.get(key)!;
        const title = `${key}：点击循环默认用词（${item.targets.join(" → ")}）；拖动可排序`;
        return `<button class="v12-alias-bubble" type="button" data-action="cycle-alias-default" data-alias="${esc(key)}" title="${esc(title)}">${esc(item.defaultTarget || "—")}</button>`;
      })
      .join("");
  }

  private mountAliasSortable(tray: HTMLElement): void {
    if (tray.children.length < 2) {
      return;
    }
    this.aliasSortable = Sortable.create(tray, {
      animation: 140,
      draggable: ".v12-alias-bubble",
      ghostClass: "v12-alias-ghost",
      chosenClass: "v12-alias-chosen",
      onStart: () => {
        this.aliasJustDragged = true;
      },
      onEnd: (event) => {
        const target = event.to;
        const keys = Array.from(
          target.querySelectorAll<HTMLElement>(".v12-alias-bubble"),
        )
          .map((element) => element.dataset.alias ?? "")
          .filter(Boolean);
        window.setTimeout(() => {
          this.aliasJustDragged = false;
        }, 140);
        if (keys.length > 0) {
          this.dispatch({ type: "set-pinned-aliases", aliases: keys });
        }
      },
    });
  }

  private restorePendingAliasFocus(): void {
    const key = this.pendingAliasFocusKey;
    if (key === null) {
      return;
    }
    this.pendingAliasFocusKey = null;
    const bubbles = Array.from(
      this.functionPane.querySelectorAll<HTMLButtonElement>(
        ".v12-alias-bubble, .v12-bubble.is-alias",
      ),
    );
    const target = bubbles.find((bubble) => bubble.dataset.alias === key);
    if (target) {
      target.focus();
    } else {
      this.editor.focusEditor();
    }
  }

  private renderModal(): void {
    if (this.modal === null) {
      this.modalRoot.innerHTML = "";
      return;
    }
    if (this.modal === "help") {
      this.modalRoot.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal modal-help" role="dialog" aria-modal="true" aria-label="帮助与操作表"><h3>操作指南</h3><p>在输入框里直接输入文字；用下面的方式移动、替换或出栈。按 <kbd>Esc</kbd> 可关闭本帮助。</p><table class="v12-help-table"><thead><tr><th>想做什么</th><th>怎么操作</th><th>说明</th></tr></thead><tbody><tr><td>移动光标</td><td><kbd>←</kbd> / <kbd>→</kbd></td><td>「字符」模式按单字移动，「Token」模式按词移动。</td></tr><tr><td>切换移动单位</td><td><kbd>Ctrl</kbd>+<kbd>←/→</kbd> 或 <kbd>F2</kbd></td><td>也可点顶部的「字符 / Token」。<kbd>Shift</kbd>+<kbd>←/→</kbd> 始终按字符选择。</td></tr><tr><td>抓取移动</td><td><kbd>Ctrl+Shift</kbd>+<kbd>←/→</kbd></td><td>抓取当前 Token 或选区并移动；一次 <kbd>Ctrl+Z</kbd> 可撤销。</td></tr><tr><td>撤销 / 重做</td><td><kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd> 或 <kbd>Ctrl+Shift+Z</kbd></td><td>输入、替换、默认人称切换等按步骤撤销。</td></tr><tr><td>在目标编辑器移动</td><td><kbd>↑/↓</kbd>、<kbd>Shift+↑/↓</kbd></td><td>移动或选择 VS Code 目标编辑器；<kbd>Alt+↑/↓</kbd> 移动当前行。</td></tr><tr><td>删除当前字符左侧的字</td><td><kbd>Alt+Backspace</kbd></td><td>例：<code>魍魉|</code> → <code>魉|</code>，保留紧邻光标的字；仅普通模式折叠光标有效。</td></tr><tr><td>删除左侧 / 右侧单位</td><td><kbd>Backspace</kbd> / <kbd>Delete</kbd></td><td>「Backspace」按钮可切换删除单位；「反转 Bksp」只改变高谬窗口内的行为。</td></tr><tr><td>切换错误模式</td><td><kbd>F3</kbd> 或「普通 / 高谬」</td><td>高谬模式用红色标出待检查的文字。</td></tr><tr><td>替换普通锚点</td><td>右键高亮词，选择目标词</td><td>任何同拼音词都会高亮；普通锚点也可放到气泡。同拼音气泡会把该词置顶。</td></tr><tr><td>使用别名</td><td>点击候选，或左键点击别名气泡</td><td>别名气泡左键循环默认用词；候选与当前词相同的会自动隐藏。</td></tr><tr><td>键盘打开替换</td><td>按 <kbd>Tab</kbd> 三次到「替换…」→ <kbd>Enter</kbd></td><td>前三站依次是：移动方式、错误模式、替换…。</td></tr><tr><td>在替换面板内</td><td><kbd>Tab</kbd> / <kbd>Shift+Tab</kbd>，<kbd>Enter</kbd>，<kbd>Backspace</kbd>，<kbd>Esc</kbd></td><td>Tab 选候选；Enter 替换；Backspace 移除当前候选条目（不改正文）；Esc 返回输入框。</td></tr><tr><td>高谬窗口自动替换</td><td>窗口内按 <kbd>Space</kbd> 正常结束</td><td>进阶模式第三行的气泡会替换窗口内命中的文字；<kbd>Enter</kbd> 只结束窗口，不自动替换。</td></tr><tr><td>撤销自动替换</td><td>右键任意气泡</td><td>只有自动替换仍是最近一步时才撤销，并恢复替换前的文字。</td></tr><tr><td>摆放 / 停用气泡</td><td>在进阶模式拖动气泡</td><td>横向自由摆放，纵向吸附三行；拖到垃圾桶即停用。左侧栏可设置颜色、启用和隐式。</td></tr><tr><td>停用与隐式</td><td>左侧「替换配置」或配置前缀</td><td><code>#</code> 停用；<code>_</code> 允许后台隐式生效；<code>#_</code> 停用且保留隐式声明；无前缀为显式。</td></tr><tr><td>出栈 / 换行</td><td><kbd>Enter</kbd></td><td>非空帧写出到目标编辑器并清空；空帧写入换行。再按 Tab 会离开本工具。</td></tr><tr><td>更多说明</td><td><kbd>Esc</kbd> 或「关闭」</td><td>关闭本帮助并回到输入框。左侧「工作区设置」可管理隐式匹配与高谬自动替换总开关。</td></tr></tbody></table><p class="v12-help-note">新手模式不显示可摆放的气泡面板，底部固定的「他」按钮仍可使用；进阶模式才显示三行气泡与自动替换区。气泡颜色、启用与隐式在左侧「替换配置」设置。</p><div class="modal-actions"><button class="proto-btn" type="button" data-action="close-modal">关闭</button></div></div></div>`;
      return;
    }
    this.modalRoot.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal" role="dialog" aria-modal="true" aria-label="更多"><h3>更多</h3><p>切换界面布局，或打开操作指南。</p><div class="modal-actions"><button class="proto-btn" type="button" data-action="set-layout" data-value="novice">新手模式</button><button class="proto-btn" type="button" data-action="set-layout" data-value="advanced">进阶模式</button><button class="proto-btn" type="button" data-action="help">操作指南</button><button class="proto-btn" type="button" data-action="close-modal">关闭</button></div></div></div>`;
  }

  private refreshHint(): void {
    const view = this.currentView;
    if (!view) {
      this.hintEl.hidden = true;
      return;
    }
    const info = this.hintInfo(view);
    if (!info) {
      this.hintEl.hidden = true;
      return;
    }
    const stageRect = this.editor.stage.getBoundingClientRect();
    const range = this.document.createRange();
    // Locate the focused match's DOM text through the same offset utilities
    // used by EditorSurface's underlay.
    const walker = this.document.createTreeWalker(this.editor.content, NodeFilter.SHOW_TEXT);
    let offset = 0;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const length = node.data.length;
      if (!startNode && offset + length >= info.row.match.start) {
        startNode = node;
        startOffset = Math.max(0, info.row.match.start - offset);
      }
      if (!endNode && offset + length >= info.row.match.end) {
        endNode = node;
        endOffset = Math.max(0, info.row.match.end - offset);
        break;
      }
      offset += length;
    }
    if (!startNode || !endNode) {
      this.hintEl.hidden = true;
      return;
    }
    try {
      range.setStart(startNode, Math.min(startOffset, startNode.data.length));
      range.setEnd(endNode, Math.min(endOffset, endNode.data.length));
    } catch {
      this.hintEl.hidden = true;
      return;
    }
    const rects = Array.from(range.getClientRects()).filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    const rect = rects[0] ?? range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      this.hintEl.hidden = true;
      return;
    }
    this.hintEl.hidden = false;
    this.hintEl.innerHTML = `<span class="arrow">↗</span>${esc(info.target)}`;
    const desiredLeft = rect.left + rect.width / 2 - stageRect.left;
    const halfHint = (this.hintEl.offsetWidth || 0) / 2;
    const minLeft = halfHint + 2;
    const maxLeft = Math.max(minLeft, stageRect.width - halfHint - 2);
    this.hintEl.style.left = `${Math.min(Math.max(desiredLeft, minLeft), maxLeft)}px`;
    this.hintEl.style.top = `${Math.max(0, rect.top - stageRect.top - 23)}px`;
  }

  private handleResize = (): void => {
    this.editor.refreshUnderlay();
    this.refreshHint();
  };

  private candidateButtons(): HTMLButtonElement[] {
    return Array.from(
      this.candidatePane.querySelectorAll<HTMLButtonElement>(".cand"),
    );
  }

  private openReplacePanel(): void {
    this.replacePanelOpen = true;
    this.pendingReplaceFocusIndex = null;
    this.candidatePane.classList.add("replace-panel-active");
    const buttons = this.candidateButtons();
    if (buttons.length > 0) {
      buttons[0]?.focus();
    } else {
      this.candidatePane.focus();
    }
  }

  private closeReplacePanel(refocusEditor = true): void {
    if (!this.replacePanelOpen) {
      return;
    }
    this.replacePanelOpen = false;
    this.pendingReplaceFocusIndex = null;
    this.candidatePane.classList.remove("replace-panel-active");
    if (refocusEditor) {
      this.editor.focusEditor();
    }
  }

  private restoreReplacePanelFocus(): void {
    this.candidatePane.classList.toggle("replace-panel-active", this.replacePanelOpen);
    if (!this.replacePanelOpen || this.pendingReplaceFocusIndex === null) {
      return;
    }
    const index = this.pendingReplaceFocusIndex;
    this.pendingReplaceFocusIndex = null;
    const buttons = this.candidateButtons();
    if (buttons.length === 0) {
      this.candidatePane.focus();
      return;
    }
    buttons[Math.min(index, buttons.length - 1)]?.focus();
  }

  private restorePendingSegFocus(): void {
    const kind = this.pendingSegFocus;
    if (kind === null) {
      return;
    }
    this.pendingSegFocus = null;
    const active = this.functionPane.querySelector<HTMLButtonElement>(
      `.seg[data-seg="${kind}"] .seg-item.active`,
    );
    active?.focus();
  }

  /** Arrow keys move inside a segmented radiogroup; the group is one Tab stop. */
  private readonly handleRootKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    const segButton = target?.closest?.(".seg-item") as HTMLButtonElement | null;
    const group = segButton?.closest?.(".seg") as HTMLElement | null;
    const kind = group?.dataset.seg;
    if (!segButton || !group || (kind !== "edit" && kind !== "error")) {
      return;
    }
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(event.key)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>(".seg-item"));
    const currentIndex = buttons.indexOf(segButton);
    let nextIndex = currentIndex < 0 ? 0 : currentIndex;
    if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = buttons.length - 1;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (nextIndex - 1 + buttons.length) % buttons.length;
    } else {
      nextIndex = (nextIndex + 1) % buttons.length;
    }
    const next = buttons[nextIndex];
    if (!next) {
      return;
    }
    this.pendingSegFocus = kind;
    const value = next.dataset.value;
    if (kind === "edit" && (value === "character" || value === "token")) {
      this.dispatch({ type: "set-edit-mode", mode: value });
    } else if (kind === "error" && (value === "normal" || value === "high")) {
      this.dispatch({ type: "set-error-mode", mode: value });
    }
  };

  /**
   * Global capture keys:
   * - modal Escape (even after focus moved to a panel button);
   * - replacement-panel focus trap (Tab), Backspace dismiss, Escape exit.
   */
  private readonly handleGlobalKeyDown = (event: KeyboardEvent): void => {
    if (
      event.key === "Escape" &&
      this.contextMenuEl &&
      !this.contextMenuEl.hidden
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.closeContextMenu();
      this.editor.focusEditor();
      return;
    }
    if (this.modal !== null) {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.modal = null;
      this.renderModal();
      this.editor.focusEditor();
      return;
    }
    if (!this.replacePanelOpen) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeReplacePanel(true);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      const buttons = this.candidateButtons();
      if (buttons.length === 0) {
        this.candidatePane.focus();
        return;
      }
      let index = buttons.indexOf(this.document.activeElement as HTMLButtonElement);
      if (index < 0) {
        index = event.shiftKey ? 0 : -1;
      }
      index = (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[index]?.focus();
      return;
    }
    if (event.key === "Backspace") {
      const active = this.document.activeElement as HTMLElement | null;
      const button = active?.closest?.(".cand") as HTMLElement | null;
      if (!button || !this.candidatePane.contains(button)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const buttons = this.candidateButtons();
      const index = Math.max(0, buttons.indexOf(button as HTMLButtonElement));
      const matchId = button.dataset.match ?? "";
      if (!matchId) {
        return;
      }
      this.pendingReplaceFocusIndex = index;
      this.dispatch({ type: "dismiss-match", matchId });
    }
  };

  private closeContextMenu(): void {
    if (!this.contextMenuEl) {
      return;
    }
    this.contextMenuEl.hidden = true;
    this.contextMenuEl.innerHTML = "";
    delete this.contextMenuEl.dataset.matchId;
    this.contextMenuSignature = null;
  }

  private contextMenuSignatureFor(match: ReplacementMatch): string {
    return [match.id, match.text, match.item.kind, ...match.item.targets].join(
      "\u0001",
    );
  }

  private openContextMenu(match: ReplacementMatch, x: number, y: number): void {
    if (!this.contextMenuEl) {
      return;
    }
    const options = match.item.targets
      .map((text, index) => ({ text, index }))
      .filter((option) => option.text !== match.text);
    if (options.length === 0) {
      this.closeContextMenu();
      return;
    }
    const label = match.item.kind === "normal" ? "锚点替换" : "别名替换";
    this.contextMenuEl.innerHTML = `<div class="v12-context-title">${label} · ${esc(match.text)}</div>${options
      .map(
        (option) =>
          `<button type="button" role="menuitem" class="v12-context-item" data-action="context-replace" data-match="${esc(match.id)}" data-index="${option.index}">替换为「${esc(option.text)}」</button>`,
      )
      .join("")}`;
    this.contextMenuEl.hidden = false;
    this.contextMenuEl.dataset.matchId = match.id;
    this.contextMenuSignature = this.contextMenuSignatureFor(match);
    const rect = this.contextMenuEl.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4));
    const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
    this.contextMenuEl.style.left = `${left}px`;
    this.contextMenuEl.style.top = `${top}px`;
  }

  private readonly handleContextMenu = (event: MouseEvent): void => {
    const bubble = (event.target as Element | null)?.closest?.(".v12-bubble") as HTMLElement | null;
    if (bubble && this.functionPane.contains(bubble)) {
      event.preventDefault();
      event.stopPropagation();
      this.undoLastAutoReplacement();
      return;
    }
    if (this.contextMenuEl?.contains(event.target as Node)) {
      event.preventDefault();
      return;
    }
    const view = this.currentView;
    if (!view) {
      return;
    }
    const matchId = this.editor.hitTestMatchAtPoint(event.clientX, event.clientY);
    if (!matchId) {
      this.closeContextMenu();
      return;
    }
    const match = view.state.matches.find((candidate) => candidate.id === matchId);
    if (!match) {
      this.closeContextMenu();
      return;
    }
    const hasOption = match.item.targets.some((target) => target !== match.text);
    if (!hasOption) {
      this.closeContextMenu();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.openContextMenu(match, event.clientX, event.clientY);
  };

  private readonly handleDocumentMouseDown = (event: MouseEvent): void => {
    if (
      this.contextMenuEl &&
      !this.contextMenuEl.hidden &&
      !this.contextMenuEl.contains(event.target as Node)
    ) {
      this.closeContextMenu();
    }
  };

  private bubbleDragAllowed(event: PointerEvent): HTMLElement | null {
    if (event.button !== 0) return null;
    const target = event.target as HTMLElement | null;
    const bubble = target?.closest?.(".v12-bubble") as HTMLElement | null;
    return bubble && this.functionPane.contains(bubble) ? bubble : null;
  }

  private trashContainsPoint(clientX: number, clientY: number): boolean {
    const trash = this.functionPane.querySelector<HTMLElement>("[data-bubble-trash]");
    if (!trash) return false;
    const rect = trash.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }

  private readonly handleRootPointerDown = (event: PointerEvent): void => {
    const bubble = this.bubbleDragAllowed(event);
    if (!bubble) return;
    const view = this.currentView;
    if (!view) return;
    const identity = bubble.dataset.bubble ?? "";
    const placement = (view.state.bubbleLayout ?? {})[identity];
    if (!identity || !placement) return;
    this.bubbleDrag = {
      pointerId: event.pointerId,
      identity,
      startX: event.clientX,
      startY: event.clientY,
      originX: placement.x,
      originRow: placement.row,
      node: bubble,
      moved: false,
    };
    try {
      bubble.setPointerCapture(event.pointerId);
    } catch {
      // ignore browsers without pointer capture for this element
    }
    event.preventDefault();
  };

  private readonly handleRootPointerMove = (event: PointerEvent): void => {
    const drag = this.bubbleDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) {
      return;
    }
    drag.moved = true;
    const panel = this.functionPane.querySelector<HTMLElement>(".v12-bubble-panel");
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const maxX = Math.max(0, panel.clientWidth - drag.node.offsetWidth - 2);
    const x = Math.max(0, Math.min(maxX, Math.round(drag.originX + event.clientX - drag.startX)));
    const row = Math.max(
      0,
      Math.min(2, Math.round((event.clientY - rect.top - drag.node.offsetHeight / 2) / 22)),
    );
    drag.node.style.left = `${x}px`;
    drag.node.style.top = `${row * 22}px`;
    drag.node.dataset.dragX = String(x);
    drag.node.dataset.dragRow = String(row);
    const overTrash = this.trashContainsPoint(event.clientX, event.clientY);
    drag.node.classList.toggle("is-trashing", overTrash);
    panel.querySelector("[data-bubble-trash]")?.classList.toggle("is-drop-target", overTrash);
  };

  private readonly handleRootPointerUp = (event: PointerEvent): void => {
    const drag = this.bubbleDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.bubbleDrag = null;
    const panel = this.functionPane.querySelector<HTMLElement>(".v12-bubble-panel");
    panel?.querySelector("[data-bubble-trash]")?.classList.remove("is-drop-target");
    drag.node.classList.remove("is-trashing");
    try {
      drag.node.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (!drag.moved) return;
    this.suppressBubbleClick = true;
    window.setTimeout(() => {
      this.suppressBubbleClick = false;
    }, 220);
    const view = this.currentView;
    if (!view) return;
    if (this.trashContainsPoint(event.clientX, event.clientY)) {
      this.dispatch({
        type: "set-bubble-entry-enabled",
        identity: drag.identity,
        enabled: false,
      });
      return;
    }
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const maxX = Math.max(0, panel.clientWidth - drag.node.offsetWidth - 2);
    const x = Math.max(
      0,
      Math.min(maxX, Math.round(drag.originX + event.clientX - drag.startX)),
    );
    const row = Math.max(
      0,
      Math.min(2, Math.round((event.clientY - rect.top - drag.node.offsetHeight / 2) / 22)),
    );
    const layout = { ...(view.state.bubbleLayout ?? {}) };
    const placement = layout[drag.identity];
    if (!placement) return;
    layout[drag.identity] = { ...placement, row: row as 0 | 1 | 2, x };
    this.dispatch({ type: "set-bubble-layout", layout });
  };

  private undoLastAutoReplacement(): void {
    this.dispatch({ type: "undo-last-auto-replacement" });
  }

  private handleRootClick = (event: Event): void => {
    const target = event.target as Element | null;
    const button = target?.closest?.("[data-action]") as HTMLElement | null;
    if (!button) {
      return;
    }
    const action = button.dataset.action;
    if (!action) {
      return;
    }
    if (this.suppressBubbleClick) {
      return;
    }
    if (action === "noop-bubble") {
      return;
    }
    if (action === "context-replace") {
      const matchId = button.dataset.match ?? "";
      const index = Number(button.dataset.index);
      this.closeContextMenu();
      if (matchId && Number.isInteger(index)) {
        this.closeReplacePanel(false);
        this.dispatch({ type: "choose-candidate", matchId, targetIndex: index });
      }
      this.editor.focusEditor();
      return;
    }
    this.closeContextMenu();
    if (action === "cycle-alias-default") {
      if (this.aliasJustDragged) {
        return;
      }
      const aliasKey = button.dataset.alias ?? "";
      if (aliasKey) {
        this.pendingAliasFocusKey = aliasKey;
        this.dispatch({ type: "cycle-alias-default", aliasKey });
      }
      return;
    }
    if (action === "open-replace-panel") {
      this.openReplacePanel();
      return;
    }
    if (this.replacePanelOpen && action !== "choose-candidate") {
      this.closeReplacePanel(false);
    }
    if (action === "choose-candidate") {
      const matchId = button.dataset.match ?? "";
      const index = Number(button.dataset.index);
      if (matchId && Number.isInteger(index)) {
        this.closeReplacePanel(false);
        this.dispatch({ type: "choose-candidate", matchId, targetIndex: index });
      }
      this.editor.focusEditor();
      return;
    }
    if (action === "set-edit-mode") {
      const value = button.dataset.value;
      if (value === "character" || value === "token") {
        this.dispatch({ type: "set-edit-mode", mode: value });
      }
      this.editor.focusEditor();
      return;
    }
    if (action === "set-error-mode") {
      const value = button.dataset.value;
      if (value === "normal" || value === "high") {
        this.dispatch({ type: "set-error-mode", mode: value });
      }
      this.editor.focusEditor();
      return;
    }
    if (action === "cycle-backspace") {
      const current = this.currentView?.state.backspaceSuite;
      this.dispatch({
        type: "set-backspace-suite",
        suite: current === "character" ? "token-boundary" : "character",
      });
      this.editor.focusEditor();
      return;
    }
    if (action === "toggle-backspace-inverted") {
      this.dispatch({
        type: "set-backspace-inverted",
        enabled: this.currentView?.state.backspaceInverted !== true,
      });
      this.editor.focusEditor();
      return;
    }
    if (action === "cycle-pronoun") {
      this.dispatch({ type: "cycle-default-pronoun" });
      this.editor.focusEditor();
      return;
    }
    if (action === "undo") {
      this.dispatch({ type: "undo" });
      this.editor.focusEditor();
      return;
    }
    if (action === "enter") {
      this.dispatch({ type: "press-enter" });
      this.editor.focusEditor();
      return;
    }
    if (action === "help" || action === "more") {
      this.modal = action;
      this.renderModal();
      return;
    }
    if (action === "close-modal") {
      if (target === button || action === "close-modal") {
        this.modal = null;
        this.renderModal();
        this.editor.focusEditor();
      }
      return;
    }
    if (action === "set-layout") {
      const value = button.dataset.value;
      if (value === "novice" || value === "advanced") {
        this.modal = null;
        this.setLayout(value);
        if (this.currentView) {
          this.renderChrome(this.currentView);
        }
        this.refreshHint();
        this.client.setUiProfile?.(value);
        this.editor.focusEditor();
      }
      return;
    }
  };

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
    // Native composition owns the range; do not rebuild until commit.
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
    const view = this.currentView;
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
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        if (event.shiftKey) {
          // Grab-move is intentionally not available in a frozen high-miss
          // fence/window in the first V2 version; do not fall back to native
          // word selection there.
          if (view?.state.fence) {
            return;
          }
          this.dispatch({ type: "grab-move", direction });
        } else {
          if (view?.state.fence) {
            // High-miss fence/window keeps its legacy arrow/Y1 semantics.
            this.dispatch({ type: "move", direction, extend: false });
            return;
          }
          const unit =
            view?.state.editMode === "character" ? "token" : "char";
          this.dispatch({ type: "move-unit", unit, direction, extend: false });
        }
        return;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        event.stopPropagation();
        if (view?.state.backspaceInverted === true) {
          // Inverted: Ctrl+Backspace acts as ordinary Backspace, even in a
          // high-miss window.
          this.dispatch({ type: "delete-backward" });
          return;
        }
        if (view?.state.window) {
          this.dispatch({ type: "window-range-overwrite", direction: -1 });
        }
        return;
      }
      if (event.key === "Delete" && view?.state.window) {
        event.preventDefault();
        event.stopPropagation();
        this.dispatch({
          type: "window-range-overwrite",
          direction: 1,
        });
        return;
      }
      return;
    }

    if (alt) {
      if (event.key === "Backspace" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        this.dispatch({ type: "delete-left-neighbor" });
        return;
      }
      if (
        !event.shiftKey &&
        (event.key === "ArrowUp" || event.key === "ArrowDown")
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.client.moveActiveLine?.(event.key === "ArrowUp" ? -1 : 1);
      }
      return;
    }

    const key = event.key;
    if (key === "F2") {
      event.preventDefault();
      event.stopPropagation();
      this.dispatch({
        type: "set-edit-mode",
        mode: view?.state.editMode === "character" ? "token" : "character",
      });
      return;
    }
    if (key === "F3") {
      event.preventDefault();
      event.stopPropagation();
      this.dispatch({
        type: "set-error-mode",
        mode: view?.state.errorMode === "normal" ? "high" : "normal",
      });
      return;
    }
    if (key === "Escape") {
      if (this.modal) {
        event.preventDefault();
        this.modal = null;
        this.renderModal();
        this.editor.focusEditor();
      }
      return;
    }

    switch (key) {
      case "ArrowLeft":
      case "ArrowRight": {
        event.preventDefault();
        event.stopPropagation();
        const direction = key === "ArrowLeft" ? -1 : 1;
        if (view?.state.fence) {
          // Preserve high-miss Y1/window-boundary/fence-exit arrows.
          this.dispatch({ type: "move", direction, extend: event.shiftKey });
          return;
        }
        if (event.shiftKey) {
          // Shift is always character selection, in both modes.
          this.dispatch({ type: "move-unit", unit: "char", direction, extend: true });
        } else {
          const unit =
            view?.state.editMode === "character" ? "char" : "token";
          this.dispatch({ type: "move-unit", unit, direction, extend: false });
        }
        return;
      }
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        this.client.moveTargetCursor?.(
          key === "ArrowUp" ? -1 : 1,
          event.shiftKey,
        );
        return;
      case "Backspace":
        event.preventDefault();
        if (view?.state.backspaceInverted === true && view.state.window) {
          // Inverted: plain Backspace takes over the window old-draft range
          // trigger; outside a window it remains ordinary Backspace.
          this.dispatch({ type: "window-range-overwrite", direction: -1 });
        } else {
          this.dispatch({ type: "delete-backward" });
        }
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
        if (event.code === "Space" || key === " ") {
          event.preventDefault();
          this.dispatch({ type: "press-space" });
        }
        return;
      default:
        // Printable keys are routed through the kernel instead of letting
        // contenteditable mutate the segmented DOM. Native insertion after a
        // kernel-rendered gap (for example a trailing space) can move the
        // word before the space, producing "Helloworld " instead of
        // "Hello world". IME composition/keyCode 229 returned early above.
        if (!ctrl && !alt && !event.metaKey && key.length === 1) {
          event.preventDefault();
          this.dispatch({ type: "insert-text", text: key });
        }
        return;
    }
  };

  private readonly handlePaste = (event: ClipboardEvent): void => {
    event.preventDefault();
    if (this.composing) {
      return;
    }
    const rawPlain = event.clipboardData?.getData("text/plain") ?? "";
    // The frame is single-line by contract. A multiline clipboard paste is
    // flattened to spaces instead of silently creating unrenderable in-frame
    // newlines (which also desynced contenteditable's innerText from kernel).
    const plain = rawPlain.replace(/\r\n?/g, "\n").replace(/\n+/g, " ");
    const { text, selection } = this.editor.readTextAndSelection();
    const current =
      selection ??
      (this.currentView ? selectionFromState(this.currentView) : null);
    if (!current || plain.length === 0) {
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

  private readonly handleMouseDown = (event: MouseEvent): void => {
    if (this.replacePanelOpen) {
      this.closeReplacePanel(false);
    }
    this.pendingMousePressPosition =
      event.button === 0 && !this.composing
        ? this.editor.offsetAtPoint(event.clientX, event.clientY)
        : null;
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (this.composing) {
      return;
    }
    const matchId = this.editor.hitTestMatchAtPoint(event.clientX, event.clientY);
    if (matchId === this.hoveredMatchId) {
      return;
    }
    this.hoveredMatchId = matchId;
    this.refreshHint();
  };

  private readonly handleMouseLeave = (): void => {
    if (this.hoveredMatchId === null) {
      return;
    }
    this.hoveredMatchId = null;
    this.refreshHint();
  };

  private readonly handleMouseUp = (event: MouseEvent): void => {
    const position = this.pendingMousePressPosition;
    this.pendingMousePressPosition = null;
    if (position === null || event.button !== 0) {
      return;
    }
    const selection = this.editor.readSelection();
    if (selection && selection.start !== selection.end) {
      return;
    }
    const matchId = this.editor.hitTestMatchAtPoint(event.clientX, event.clientY);
    this.dispatch({ type: "mouse-press", position });
    this.dispatch({ type: "set-selection", start: position, end: position });
    if (matchId) {
      this.dispatch({ type: "focus-match", matchId });
    }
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
}

export async function mountV12Ui(
  root: HTMLElement,
  client: KernelClient,
  options: V12MountOptions = {},
): Promise<V12FormalUi> {
  const ui = new V12FormalUi(root, client, {
    layout:
      options.layout ??
      (root.dataset.v12Layout === "advanced" ||
      new URLSearchParams(window.location.search).get("layout") === "advanced"
        ? "advanced"
        : "novice"),
    showDevBar: options.showDevBar ?? !hasVsCodeApi(),
  });
  await ui.ready;
  return ui;
}
