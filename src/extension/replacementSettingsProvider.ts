import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { ReplacementEditEntry } from "./replacementConfigEditor";

function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]!);
}

export interface ReplacementSettingsState {
  path: string | null;
  entries: ReplacementEditEntry[];
  pinnedAliases: string[];
  bubbleLayout: Record<string, { row: 0 | 1 | 2; x: number; color?: string }>;
  profile: "novice" | "advanced";
  error?: string;
}

export class ReplacementSettingsProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private view: vscode.WebviewView | null = null;

  constructor(
    private readonly getState: () => ReplacementSettingsState,
    private readonly save: (
      entries: ReplacementEditEntry[],
      pinnedAliases: string[],
      bubbleLayout: Record<string, { row: 0 | 1 | 2; x: number; color?: string }>,
    ) => { ok: boolean; error?: string },
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = null;
      }
    });
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((message: unknown) => {
      if (!message || typeof message !== "object") {
        return;
      }
      const data = message as {
        type?: unknown;
        entries?: unknown;
        pinnedAliases?: unknown;
        bubbleLayout?: unknown;
      };
      if (data.type !== "save" || !Array.isArray(data.entries)) {
        return;
      }
      const entries: ReplacementEditEntry[] = [];
      for (const raw of data.entries) {
        if (!raw || typeof raw !== "object") {
          continue;
        }
        const row = raw as {
          key?: unknown;
          kind?: unknown;
          targets?: unknown;
          enabled?: unknown;
          implicit?: unknown;
        };
        entries.push({
          key: typeof row.key === "string" ? row.key : "",
          kind: row.kind === "alias" ? "alias" : "normal",
          targets: Array.isArray(row.targets)
            ? row.targets.filter((target): target is string => typeof target === "string")
            : [],
          enabled: row.enabled !== false,
          implicit: row.implicit === true,
        });
      }
      const pinnedAliases = Array.isArray(data.pinnedAliases)
        ? data.pinnedAliases.filter(
            (key): key is string => typeof key === "string" && key.length > 0,
          )
        : [];
      const bubbleLayout: Record<string, { row: 0 | 1 | 2; x: number; color?: string }> = {};
      if (data.bubbleLayout && typeof data.bubbleLayout === "object") {
        for (const [identity, raw] of Object.entries(
          data.bubbleLayout as Record<string, unknown>,
        )) {
          if (!raw || typeof raw !== "object") continue;
          const placement = raw as { row?: unknown; x?: unknown; color?: unknown };
          if (placement.row !== 0 && placement.row !== 1 && placement.row !== 2) continue;
          if (typeof placement.x !== "number" || !Number.isFinite(placement.x)) continue;
          bubbleLayout[identity] = {
            row: placement.row,
            x: placement.x,
            ...(typeof placement.color === "string" && placement.color.length > 0
              ? { color: placement.color }
              : {}),
          };
        }
      }
      const result = this.save(entries, pinnedAliases, bubbleLayout);
      void view.webview.postMessage({
        type: "saved",
        ok: result.ok,
        message: result.ok ? "已保存替换配置与气泡放置" : (result.error ?? "保存失败"),
      });
      if (result.ok) {
        // Re-render from disk after the save so normalized entries are shown.
        view.webview.html = this.html(view.webview);
      }
    });
    view.webview.html = this.html(view.webview);
  }

  refresh(): void {
    if (this.view) {
      this.view.webview.html = this.html(this.view.webview);
    }
  }

  dispose(): void {
    this.view = null;
  }

  private html(webview: vscode.Webview): string {
    const state = this.getState();
    const nonce = randomBytes(16).toString("hex");
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    const initial = JSON.stringify({
      entries: state.entries,
      pinnedAliases: state.pinnedAliases,
      bubbleLayout: state.bubbleLayout,
      profile: state.profile,
    }).replace(
      /</g,
      "\\u003c",
    );
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root { color-scheme: dark; --bg:#1c1d21; --panel:#17181c; --line:#363840; --text:#dadce2; --muted:#9498a4; --faint:#6e737f; --amber:#e8c84b; --red:#e2706a; }
  * { box-sizing: border-box; }
  body { margin:0; padding:9px 11px 14px; background:var(--bg); color:var(--text); font:11.5px/1.4 "Microsoft YaHei","Segoe UI",sans-serif; }
  h2 { margin:0 0 3px; font-size:13px; font-weight:600; color:#f0f1f4; }
  .path { color:var(--faint); font:9px/1.35 "Cascadia Mono",Consolas,monospace; word-break:break-all; margin-bottom:6px; }
  .item { border:1px solid var(--line); border-radius:5px; padding:5px 6px; margin-bottom:4px; background:var(--panel); }
  .item-head { display:flex; align-items:center; gap:5px; margin-bottom:3px; }
  .item-head input.key { flex:1; min-width:0; }
  select, input[type="text"] { background:#121316; color:#e4e6eb; border:1px solid #3a3d45; border-radius:3px; padding:2px 4px; font:inherit; }
  .targets { width:100%; margin-top:3px; }
  .line { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin:3px 0 0; color:var(--muted); font-size:10px; }
  .line label { display:inline-flex; align-items:center; gap:2px; color:#aeb2bd; }
  input[type="checkbox"] { margin:0; width:12px; height:12px; }
  input[type="color"].bubble-color { width:16px; height:16px; padding:0; border:1px solid #3a3d45; border-radius:3px; background:transparent; cursor:pointer; }
  .danger { border-color:rgba(223,102,97,.55); color:#f0b0ab; background:rgba(223,102,97,.08); }
  button { padding:3px 6px; border:1px solid #3a3d45; border-radius:4px; background:#18191d; color:#c7cad2; font:inherit; cursor:pointer; }
  button:hover { border-color:#5a5e69; color:#eef0f4; }
  .primary { margin-top:5px; width:100%; border-color:rgba(232,200,75,.6); background:rgba(232,200,75,.1); color:#f0dd9a; }
  .secondary { margin-top:4px; width:100%; }
  #status { min-height:14px; margin-top:4px; color:#d6c68e; font-size:10px; }
  .note { margin-top:6px; padding-top:6px; border-top:1px solid var(--line); color:var(--faint); font-size:9.5px; line-height:1.45; }
  code { font-family:"Cascadia Mono",Consolas,monospace; color:#bfc3ce; }
</style>
</head>
<body>
  <h2>文本创作输入栈 · 替换配置</h2>
  <div class="path">${esc(state.path ?? "未配置/无工作区文件夹")}</div>
  ${state.error ? `<div class="path" style="color:#e2706a">${esc(state.error)}</div>` : ""}
  <div id="rows"></div>
  <button type="button" id="add" class="secondary">＋ 新增替换项</button>
  <button type="button" id="save" class="primary">保存替换配置</button>
  <div id="status" role="status"></div>
  <div class="note"><b>普通项</b>：填写要锚定的中文词（如 <code>张三</code>），任何同拼音词都会高亮，右键可替换为它。<b>别名</b>：填写候选（逗号分隔），可循环选择或自动替换。<b>气泡</b>：勾选后显示在进阶模式面板；不勾选时需勾选“隐式”才会在后台生效。右侧色块设置气泡颜色。保存后立即生效。</div>
  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const initial = ${initial};
      const rows = document.getElementById("rows");
      const status = document.getElementById("status");
      const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
      const addRow = (entry) => {
        if (entry.kind === "alias" && entry.key.trim() === "他" && initial.profile === "novice") return;
        const item = document.createElement("div");
        item.className = "item";
        const isAlias = entry.kind === "alias";
        const identity = entry.kind + ":" + entry.key.trim();
        const pinned = Boolean(initial.bubbleLayout[identity]) || initial.pinnedAliases.includes(entry.resolvedKey || entry.key) || initial.pinnedAliases.includes(entry.key);
        const enabled = entry.enabled !== false;
        const implicit = entry.implicit === undefined ? !isAlias : entry.implicit === true;
        const existingColor = initial.bubbleLayout[identity] && initial.bubbleLayout[identity].color;
        const bubbleColor = existingColor || (isAlias ? "#e8c84b" : "#9db8ff");
        item.innerHTML = '<div class="item-head">'
          + '<input type="text" class="key" placeholder="匹配项名，如 张三" value="' + escapeHtml(entry.key || "") + '" />'
          + '<select class="kind"><option value="normal"' + (!isAlias ? " selected" : "") + '>普通</option><option value="alias"' + (isAlias ? " selected" : "") + '>别名</option></select>'
          + '<button type="button" class="danger remove">删除</button></div>'
          + '<input type="text" class="targets" placeholder="别名候选循环，用逗号分隔" value="' + escapeHtml((entry.targets || []).join("，")) + '"' + (isAlias ? "" : " hidden") + ' />'
          + '<div class="line"><label><input type="checkbox" class="enabled"' + (enabled ? " checked" : "") + ' /> 启用</label><label><input type="checkbox" class="implicit"' + (implicit ? " checked" : "") + ' /> 隐式</label><label><input type="checkbox" class="pinned"' + (pinned ? " checked" : "") + ' /> 气泡</label><input type="color" class="bubble-color" title="气泡颜色" value="' + bubbleColor + '" /></div>';
        rows.appendChild(item);
        item.querySelector(".remove").addEventListener("click", () => item.remove());
        const syncPinned = () => {
          const alias = item.querySelector(".kind").value === "alias";
          item.querySelector(".targets").hidden = !alias;
          const isTaAlias = item.querySelector(".kind").value === "alias" && item.querySelector(".key").value.trim() === "他";
          item.querySelector(".pinned").disabled = isTaAlias && initial.profile === "novice";
        };
        item.querySelector(".kind").addEventListener("change", syncPinned);
        item.querySelector(".key").addEventListener("input", syncPinned);
        syncPinned();
      };
      (initial.entries || []).forEach(addRow);
      document.getElementById("add").addEventListener("click", () => addRow({ key: "", kind: "normal", targets: [] }));
      document.getElementById("save").addEventListener("click", () => {
        const items = [...rows.querySelectorAll(".item")].map((item) => ({
          key: item.querySelector(".key").value,
          kind: item.querySelector(".kind").value,
          targets: (item.querySelector(".targets").value || "").split(/[,，\\n]/).map((s) => s.trim()).filter(Boolean),
          enabled: item.querySelector(".enabled").checked,
          implicit: item.querySelector(".implicit").checked,
        }));
        const pinnedAliases = [];
        [...rows.querySelectorAll(".item")].forEach((item, index) => {
          if (item.querySelector(".pinned").checked && items[index].kind === "alias" && items[index].key.trim() !== "他") pinnedAliases.push(items[index].key.trim());
        });
        const bubbleLayout = {};
        let nextX = 8;
        [...rows.querySelectorAll(".item")].forEach((item, index) => {
          if (!item.querySelector(".pinned").checked) return;
          const entry = items[index];
          const source = entry.key.trim();
          if (!source || entry.kind === "alias" && source === "他" && initial.profile === "novice") return;
          const identity = entry.kind + ":" + source;
          const existing = initial.bubbleLayout[identity];
          const colorInput = item.querySelector(".bubble-color").value;
          bubbleLayout[identity] = existing
            ? { ...existing, color: colorInput }
            : { row: 0, x: nextX, color: colorInput };
          nextX += 64;
        });
        status.textContent = "正在保存…";
        vscode.postMessage({ type: "save", entries: items, pinnedAliases, bubbleLayout });
      });
      window.addEventListener("message", (event) => {
        const message = event.data;
        if (message && message.type === "saved") status.textContent = message.message || (message.ok ? "已保存" : "保存失败");
      });
    })();
  </script>
</body>
</html>`;
  }
}
