import { defaultConfigText, InputStackSession } from "../kernel";
import type { SessionState } from "../kernel";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element as T;
}

const target = byId<HTMLTextAreaElement>("target");
const frame = byId<HTMLTextAreaElement>("frame");
const preview = byId<HTMLDivElement>("preview");
const focusInfo = byId<HTMLDivElement>("focus-info");
const config = byId<HTMLTextAreaElement>("config");
const configStatus = byId<HTMLSpanElement>("config-status");
const debug = byId<HTMLPreElement>("debug");
const message = byId<HTMLDivElement>("message");
const toggleError = byId<HTMLButtonElement>("toggle-error");
const toggleEdit = byId<HTMLButtonElement>("toggle-edit");
const commitButton = byId<HTMLButtonElement>("commit");
const clearFrameButton = byId<HTMLButtonElement>("clear-frame");
const leaveFenceButton = byId<HTMLButtonElement>("leave-fence");
const trailingNewline = byId<HTMLInputElement>("trailing-newline");
const selectCandidateButton = byId<HTMLButtonElement>("select-candidate");
const confirmReplacementButton = byId<HTMLButtonElement>("confirm-replacement");
const persistAliasButton = byId<HTMLButtonElement>("persist-alias");
const applyConfigButton = byId<HTMLButtonElement>("apply-config");
const clearTargetButton = byId<HTMLButtonElement>("clear-target");

const session = new InputStackSession({
  config: defaultConfigText(),
  errorMode: "normal",
  editMode: "token",
  appendTrailingNewline: true,
});

config.value = defaultConfigText();
let rendering = false;
let composing = false;

function setMessage(text: string): void {
  message.textContent = text;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function selectionFromState(state: SessionState): {
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
} {
  if (state.selectionAnchor === null || state.selectionAnchor === state.cursor) {
    return { start: state.cursor, end: state.cursor, direction: "none" };
  }
  if (state.selectionAnchor > state.cursor) {
    return {
      start: state.cursor,
      end: state.selectionAnchor,
      direction: "backward",
    };
  }
  return {
    start: state.selectionAnchor,
    end: state.cursor,
    direction: "forward",
  };
}

function appendTextNode(parent: Node, value: string): void {
  if (value.length > 0) {
    parent.appendChild(document.createTextNode(value));
  }
}

function renderPreview(state: SessionState): void {
  preview.replaceChildren();

  const text = state.text;
  const fenceStart =
    state.fence === null ? null : clamp(state.fence.start, 0, text.length);
  const boundaries = new Set<number>([0, text.length]);

  for (const match of state.matches) {
    boundaries.add(clamp(match.start, 0, text.length));
    boundaries.add(clamp(match.end, 0, text.length));
  }
  if (fenceStart !== null) {
    boundaries.add(fenceStart);
  }

  const sortedBoundaries = [...boundaries].sort((a, b) => a - b);
  let markerInserted = false;

  const insertFenceMarker = (): void => {
    if (state.fence === null || markerInserted) {
      return;
    }
    const marker = document.createElement("span");
    marker.className = `fence-marker${state.fence.state === "window" ? " window" : ""}`;
    marker.textContent = state.fence.state === "window" ? "▣" : "▍";
    marker.title =
      state.fence.state === "window"
        ? "高误处理窗口（围栏已闭合，起始符是元数据）"
        : "围栏起始符（内核元数据，不是正文字符）";
    preview.appendChild(marker);
    markerInserted = true;
  };

  for (let index = 0; index < sortedBoundaries.length - 1; index += 1) {
    const start = sortedBoundaries[index] ?? 0;
    const end = sortedBoundaries[index + 1] ?? start;

    if (fenceStart !== null && !markerInserted && start === fenceStart) {
      insertFenceMarker();
    }

    if (end <= start) {
      continue;
    }

    const fragment = text.slice(start, end);
    const match = state.matches.find(
      (candidate) => candidate.start <= start && candidate.end >= end,
    );

    if (!match) {
      appendTextNode(preview, fragment);
      continue;
    }

    const span = document.createElement("span");
    span.className = "match";
    if (state.focusMatchId === match.id) {
      span.classList.add("focus-match");
    }
    span.dataset.matchId = match.id;
    span.title = `${match.item.key}（${match.item.kind}）：${match.item.targets.join(" / ")}`;
    span.textContent = fragment;
    preview.appendChild(span);
  }

  if (fenceStart !== null && !markerInserted && fenceStart === text.length) {
    insertFenceMarker();
  }

  if (text.length === 0 && fenceStart === null) {
    const empty = document.createElement("span");
    empty.className = "hint";
    empty.textContent = "（空帧）";
    preview.appendChild(empty);
  }
}

function renderFocusInfo(state: SessionState): void {
  const info = session.getFocusCandidateInfo();
  if (!info) {
    focusInfo.textContent =
      state.matches.length > 0 ? "有命中，但没有当前焦点" : "当前没有命中段";
    return;
  }

  const selected =
    info.selectedTarget === null
      ? "未按 ↑（将使用默认目标）"
      : `${info.selectedTarget}（targets 下标 ${info.selectedTargetIndex}）`;
  const aliasDefault = state.aliasDefault ?? "未设置";

  focusInfo.textContent = [
    `当前焦点：${info.match.text}`,
    `替换项：${info.match.item.key}（${info.match.item.kind}）`,
    `候选：${info.match.item.targets.join(" / ")}`,
    `默认目标：${info.defaultTarget}`,
    `↑ 已选：${selected}`,
    `↑ 循环顺序：${info.cycleOrder.join(" → ")}`,
    `全局别名默认 D：${aliasDefault}`,
    `焦点命中段范围：[${info.match.start}, ${info.match.end})`,
  ].join("\n");
}

function renderControls(state: SessionState): void {
  toggleError.textContent = `错误模式：${state.errorMode === "high" ? "高误" : "低误"}`;
  toggleError.setAttribute("aria-pressed", String(state.errorMode === "high"));

  toggleEdit.textContent = `编辑单位：${state.editMode === "token" ? "Token" : "字符"}`;
  toggleEdit.setAttribute("aria-pressed", String(state.editMode === "character"));

  trailingNewline.checked = state.appendTrailingNewline;

  const info = session.getFocusCandidateInfo();
  selectCandidateButton.disabled = info === null;
  confirmReplacementButton.disabled = info === null;
  persistAliasButton.disabled = info === null || info.match.item.kind !== "alias";
}

function renderDebug(state: SessionState): void {
  const tokenized = session.getTokens();
  const focus = session.getFocusCandidateInfo();
  const view = {
    errorMode: state.errorMode,
    editMode: state.editMode,
    backspaceSuite: state.backspaceSuite,
    cursor: state.cursor,
    selectionAnchor: state.selectionAnchor,
    fence: state.fence,
    window: state.window,
    aliasDefault: state.aliasDefault,
    focusMatchId: state.focusMatchId,
    candidateTargetIndex: state.candidateTargetIndex,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    matches: state.matches.map((match) => ({
      id: match.id,
      key: match.item.key,
      kind: match.item.kind,
      text: match.text,
      start: match.start,
      end: match.end,
    })),
    focusCandidate: focus
      ? {
          matchText: focus.match.text,
          key: focus.match.item.key,
          defaultTarget: focus.defaultTarget,
          selectedTarget: focus.selectedTarget,
          cycleOrder: focus.cycleOrder,
        }
      : null,
    tokens: tokenized.tokens,
    gaps: tokenized.gaps,
    markers: tokenized.markers,
    pinyinStream: session.getPinyinStream().map((item) => ({
      char: item.char,
      syllable: item.syllable,
      start: item.start,
      end: item.end,
    })),
  };

  debug.textContent = JSON.stringify(view, null, 2);
}

function applyStateToTextarea(state: SessionState): void {
  if (frame.value !== state.text) {
    frame.value = state.text;
  }

  const selection = selectionFromState(state);
  const previousRendering = rendering;
  rendering = true;
  try {
    frame.setSelectionRange(selection.start, selection.end, selection.direction);
  } finally {
    rendering = previousRendering;
  }
}

function render(): void {
  const state = session.getState();
  renderPreview(state);
  renderFocusInfo(state);
  renderControls(state);
  applyStateToTextarea(state);
  renderDebug(state);
}

function syncSelectionFromFrame(): void {
  if (rendering || composing) {
    return;
  }

  const state = session.getState();
  const start = frame.selectionStart;
  const end = frame.selectionEnd;
  const backward = frame.selectionDirection === "backward";
  const desiredAnchor = start === end ? null : backward ? end : start;
  const desiredCursor = start === end ? start : backward ? start : end;

  if (state.selectionAnchor === desiredAnchor && state.cursor === desiredCursor) {
    return;
  }

  session.setSelection(start, end, backward);
  render();
}

function syncNativeInput(): void {
  if (composing || rendering) {
    return;
  }

  session.adoptTextFromUI(frame.value, frame.selectionStart, frame.selectionEnd);
  render();
}

function insertCommittedText(insertedText: string): void {
  const start = target.selectionStart;
  const end = target.selectionEnd;
  target.value =
    target.value.slice(0, start) + insertedText + target.value.slice(end);
  const cursor = start + insertedText.length;
  target.selectionStart = cursor;
  target.selectionEnd = cursor;
}

function handleEnterResult(): void {
  const result = session.pressEnter();
  switch (result.kind) {
    case "commit": {
      insertCommittedText(result.commit.insertedText);
      setMessage(
        `已提交 ${result.commit.text.length} 个字符${result.commit.withNewline ? "（含尾随换行）" : ""}。`,
      );
      break;
    }
    case "fence-cancelled":
      setMessage("Enter：弹出未闭合围栏，回到帧尾；没有提交。");
      break;
    case "window-closed":
      setMessage("Enter：退出处理窗口；没有提交。");
      break;
    case "noop":
      setMessage("Enter：当前没有可提交内容。");
      break;
  }
  render();
}

frame.addEventListener("compositionstart", () => {
  composing = true;
});

frame.addEventListener("compositionend", () => {
  composing = false;
  queueMicrotask(syncNativeInput);
});

frame.addEventListener("input", () => {
  if (composing) {
    return;
  }
  syncNativeInput();
});

frame.addEventListener("select", syncSelectionFromFrame);
frame.addEventListener("keyup", syncSelectionFromFrame);
frame.addEventListener("mouseup", syncSelectionFromFrame);
frame.addEventListener("focus", syncSelectionFromFrame);

frame.addEventListener("keydown", (event) => {
  if (event.isComposing || composing) {
    return;
  }

  const key = event.key;
  const ctrl = event.ctrlKey;
  const meta = event.metaKey;
  const alt = event.altKey;

  if ((ctrl || meta) && key.toLowerCase() === "z") {
    event.preventDefault();
    const changed = event.shiftKey ? session.redo() : session.undo();
    setMessage(changed ? "已撤销/重做文本或替换。" : "没有可撤销/重做的操作。");
    render();
    return;
  }

  if ((ctrl || meta) && key.toLowerCase() === "y") {
    event.preventDefault();
    const changed = session.redo();
    setMessage(changed ? "已重做。" : "没有可重做的操作。");
    render();
    return;
  }

  if (ctrl || meta || alt) {
    return;
  }

  if (key === "ArrowLeft" || key === "ArrowRight") {
    event.preventDefault();
    session.moveCursor(key === "ArrowLeft" ? -1 : 1, event.shiftKey);
    render();
    return;
  }

  if (key === "ArrowUp") {
    event.preventDefault();
    session.selectNextCandidate();
    render();
    return;
  }

  if (key === "ArrowDown") {
    event.preventDefault();
    session.confirmReplacement();
    render();
    return;
  }

  if (key === "Backspace") {
    event.preventDefault();
    session.deleteBackward();
    render();
    return;
  }

  if (key === "Delete") {
    event.preventDefault();
    session.deleteForward();
    render();
    return;
  }

  if (key === "Enter") {
    event.preventDefault();
    handleEnterResult();
    return;
  }

  if (key === " ") {
    event.preventDefault();
    session.pressSpace();
    render();
    return;
  }
});

preview.addEventListener("contextmenu", (event) => {
  const eventTarget = event.target;
  if (!(eventTarget instanceof Element)) {
    return;
  }
  const matchElement = eventTarget.closest("[data-match-id]");
  if (!matchElement) {
    return;
  }

  const matchId = matchElement.getAttribute("data-match-id");
  if (!matchId) {
    return;
  }

  event.preventDefault();
  const replaced = session.rightClickMatch(matchId);
  setMessage(replaced ? "右键：使用默认目标替换命中段。" : "右键：该命中段已不存在。");
  render();
});

toggleError.addEventListener("click", () => {
  const state = session.getState();
  session.setErrorMode(state.errorMode === "high" ? "normal" : "high");
  setMessage(
    session.getState().errorMode === "high"
      ? "切换到高误模式。"
      : "切换到低误模式。",
  );
  render();
});

toggleEdit.addEventListener("click", () => {
  const state = session.getState();
  session.setEditMode(state.editMode === "token" ? "character" : "token");
  setMessage(
    session.getState().editMode === "token"
      ? "编辑单位切换为 Token。"
      : "编辑单位切换为字符。",
  );
  render();
});

commitButton.addEventListener("click", () => {
  handleEnterResult();
});

clearFrameButton.addEventListener("click", () => {
  session.clearFrame();
  setMessage("已清空输入帧。");
  render();
});

leaveFenceButton.addEventListener("click", () => {
  const before = session.getState().fence?.state ?? null;
  session.leaveFence();
  const after = session.getState().fence?.state ?? null;
  if (before === "window" && after === "window") {
    setMessage("模拟鼠标离开：处理窗口不会因鼠标/失焦而结束，状态保留。");
  } else {
    setMessage("模拟鼠标离开：未闭合围栏已销毁，正文保留。");
  }
  render();
});

trailingNewline.addEventListener("change", () => {
  session.setAppendTrailingNewline(trailingNewline.checked);
  render();
});

selectCandidateButton.addEventListener("click", () => {
  const changed = session.selectNextCandidate();
  setMessage(changed ? "↑：选择候选。" : "↑：当前没有命中可选。");
  render();
});

confirmReplacementButton.addEventListener("click", () => {
  const changed = session.confirmReplacement();
  setMessage(changed ? "↓：已确认替换。" : "↓：当前没有命中可替换。");
  render();
});

persistAliasButton.addEventListener("click", () => {
  const before = session.getState().aliasDefault;
  const changed = session.persistAliasDefault();
  if (changed) {
    const after = session.getState().aliasDefault;
    setMessage(`已设置全局别名默认：${before ?? "未设置"} → ${after ?? "未设置"}。`);
  } else {
    setMessage("当前焦点不是特殊别名，不能设置别名默认。");
  }
  render();
});

applyConfigButton.addEventListener("click", () => {
  try {
    session.setConfig(config.value);
    configStatus.textContent = "配置已应用。";
    setMessage("替换项配置已应用，当前帧已重新扫描。");
  } catch (error) {
    configStatus.textContent = `配置错误：${error instanceof Error ? error.message : String(error)}`;
  }
  render();
});

clearTargetButton.addEventListener("click", () => {
  target.value = "";
  target.selectionStart = 0;
  target.selectionEnd = 0;
  setMessage("已清空目标文本。");
});

render();
frame.focus();
