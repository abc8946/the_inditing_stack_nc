# 键盘优先级测试协议（Alt 抓取 vs Ctrl+Shift+Arrow）

状态：待物理测试  
相关：[KEY_AVAILABILITY.md](KEY_AVAILABILITY.md)、[KEYBINDING_IMPLEMENTATION_PLAN.md](KEYBINDING_IMPLEMENTATION_PLAN.md)

> **最终方案已定稿**：不再等待 Alt 结果决定主方案——**占用 Ctrl+Shift+←/→ 作为 Token 抓取**（并用 `preventDefault` 排除原生按词选择干扰）；**Alt+A/D 不占用，留作未来方向性操作，当前用不上**；Token 模式翻转 Ctrl 逻辑（Ctrl+←/→ = 字符移动）。本页保留作为物理 IME 复验工具：实现后重点复验 Ctrl+Shift+←/→ 在微软拼音下不叠加原生选择/不切 IME，以及 Alt+A/D 确实保持无动作。下方“判定规则”中关于 Alt 首选的表述已被最终方案取代。

## 1. 已知结论（无需重复测）

### VS Code 宿主层（隔离 VS Code 1.151.1，`pnpm keys:probe`）

| 手势 | Webview 收到 | 宿主副作用 | 结论 |
|---|---|---|---|
| **Ctrl+←/→、Ctrl+Shift+←/→** | 是（ctrl=true；Shift+为 ctrl+shift=true） | 无 | 宿主空闲，可被应用接管；当前 `Ctrl+Shift+←/→` 的 Shift 选择效果是 `app.ts` 未处理时原生回退，**不是宿主占用** |
| **Alt+A / Alt+D** | 是（AltLeft + KeyA/KeyD，alt=true） | 无菜单/命令/文本 | **宿主空闲** |
| Alt+W | 是 | 无 | 空闲 |
| **Alt+S** | 是 | **打开 VS Code 菜单** | **被占用，不能作热键**（因此 Alt+WASD 全组不可用） |
| Alt+←/→ | 是（合成输入） | 默认隔离 profile 中未切标签 | 真实键盘/用户 profile 可能归宿主；只作可选焦点作用域方案，不作默认 |
| F2/F3/F4/Shift+F4/F7/F8 | 是 | 无 | 可选加速键；非共识主入口 |
| F1 / F6 / F5/F9–F12 | 是 | 命令面板 / 焦点移动 / 高风险宿主键 | 不采用 |
| Shift+W/A/S/D | 是（输入大写字母） | — | IME 优先；不采用 |
| RightShift+W/A | 是（ShiftRight/location=2） | 无 | 仍输入大写；是否切 IME 待物理验证 |
| RightAlt+W / RightAlt+Arrow | 是（AltRight/location=2） | 无 | 真实 AltGr/菜单/IME 待物理验证 |

### Windows/IME 层（配置 + 你的物理观察）

- 本机已安装微软拼音；`HKCU\Software\Microsoft\InputMethod\Settings\CHS` 的 `English Switch Key = 4`（Shift 中英文切换）。
- 你的物理实测：Shift+WASD 激活了微软拼音；因此 **Shift+WASD 不采用**。
- 右 Shift 是否同样切换 IME、Alt+A/D/右 Alt 是否被 IME/系统菜单拦截、Ctrl+Shift+←/→ 在真实输入法下是否有额外切换，需要在物理键盘上补测。

## 2. 测试页面

新增物理测试页：[ime-priority-probe.html](ime-priority-probe.html)

运行方式（任选其一）：

### A. 浏览器（测 IME / DOM 层）
```powershell
pnpm dev
```
在 Edge/Chrome 打开 `http://127.0.0.1:5173/ime-priority-probe.html`，点输入框，用物理键盘按测试序列；点「显示日志 JSON」手动复制，或「复制日志 JSON」。  
注意：Edge/Chrome 本身会占用 Alt+D（聚焦地址栏）等；浏览器里 Alt+D 的结果不能代表 VS Code Webview。Alt+A/D 请优先用方式 B。

### B. VS Code Simple Browser（测 IME + VS Code 宿主 + Webview 全链路，推荐用于 Alt）
1. `pnpm dev`；
2. VS Code 命令面板 → `Simple Browser: Show`（简单浏览器：显示）→ 输入 `http://127.0.0.1:5173/ime-priority-probe.html`；
3. 点输入框，物理键盘按测试序列；用「显示日志 JSON」全选复制（VS Code Webview 里 `navigator.clipboard` 可能不可用，所以页面提供了手动复制框）。

> 说明：Simple Browser 是 Webview 面板，和输入栈的 Webview 同属宿主层，能验证 VS Code 是否抢键/菜单，但不能代替输入栈视图自己的焦点 context；正式实现后还要在输入栈里再测一次。

## 3. 物理测试序列（微软拼音：中文模式、英文模式各测一遍）

1. `Shift+W`、`Shift+A`、`Shift+S`、`Shift+D`
2. `RightShift+W`、`RightShift+A`
3. `Alt+A`、`Alt+D`、`Alt+W`、`Alt+S`
4. `RightAlt+W`、`RightAlt+A`
5. `Ctrl+←`、`Ctrl+→`、`Ctrl+Shift+←`、`Ctrl+Shift+→`
6. `Alt+←`、`Alt+→`

记录/观察：

- 页面日志里是否收到 `keydown`；`key/code/location/ctrl/shift/alt` 是否正确；
- 是否出现 `compositionstart/update/end`；字母是否被拼成中文候选（说明 IME 抢先）；
- 是否切换了中英文输入法、是否出现候选窗/系统菜单/VS Code 菜单；
- 是否出现原生选区/移动（如 Ctrl+Shift+←/→ 当前会选一段，但在我们接管后应消失）；
- 备注里写下“微软拼音中文/英文”和任何菜单/IME 浮窗现象。

## 4. 判定规则

| 测试结果 | 决策 |
|---|---|
| **Ctrl+Shift+←/→** 到达页面且无 composition/IME 切换、VS Code 无宿主菜单/命令 | **最稳妥的抓取/选区手势**：作为 Token 抓取/选区的默认基线；实现时在 `handleKeyDown` 的 ctrl 分支前 `preventDefault`，屏蔽原生 Shift 回退 |
| **Alt+A / Alt+D** 在 Simple Browser/VS Code 中：到达页面、无 IME 切换/候选、无菜单、无文本输入 | Alt 可用 → **可保留 Alt 抓取为首选/可选**（按你的偏好：Alt 可用还是 Alt 抓取）；同时 Ctrl+Shift+←/→ 作为最稳妥 fallback 仍实现 |
| Alt+A/D 出现 IME 切换/候选/宿主菜单/文本输入 | Alt 不可靠 → 默认只用 **Ctrl+Shift+←/→** 抓取；Alt 仅留作实验键位或放弃 |
| **Alt+←/→** 在真实 VS Code 中切标签/导航（或与宿主冲突） | 不作为默认；若保留则必须焦点作用域 host keybinding（自定义 focus context），不要求全局重绑 |
| RightShift 触发微软拼音切换/组合 | 与 Shift+WASD 一样不采用；不假设右 Shift 可绕过 |
| RightAlt 无 IME/AltGr 副作用且页面收到 AltRight | 可作默认关闭的实验键位（RightAlt+W/A/S/D 或 RightAlt+A/D）；不默认 |

## 5. 当前推荐（待物理结果确认）

- **最稳妥的抓取/选区：`Ctrl+Shift+←/→` + `Ctrl+←/→` 移动**；
- **如果 Alt 物理可用：Alt+A/D 优先作为“Alt 抓取”可选键位**（不是 Alt+←/→，因为后者宿主语义/重绑复杂；Alt+S 被菜单占用，不能 Alt+WASD 全组）；
- 若 Alt 不可用：只用 Ctrl+Shift+←/→ / Ctrl+←/→；F 键仍只是可选加速；
- 不采用 Shift+WASD；右 Shift 不假设可用；右 Alt 等物理测试后再议；
- 实现顺序：先落 **Ctrl+←/→、Ctrl+Shift+←/→ + preventDefault** 的安全基线，再按物理测试结果决定是否加 Alt 抓取。

---

## 6. V12 正式版实机验收清单（最新 VSIX）

前置：重新加载 VS Code 窗口（已安装最新 VSIX）；打开一个文本目标编辑器；工作区默认（无 `.vscode/text-creation-input-stack.json` 时）应为：字符模式、普通模式、Backspace：字符、他字按钮初始「他」。可在工作区创建配置测试：

```json
{
  "profile": "novice",
  "editMode": "character",
  "errorMode": "normal",
  "backspaceSuite": "character",
  "backspaceInverted": false,
  "entryReplaceEnabled": false,
  "y1Enabled": true
}
```

### 6.1 普通创作与候选

1. 在输入栈输入 `张三他`（配置有 `zhang,san` 与 `ta` 时）：
   - 候选区/功能面板出现；点击底部「他」→「她」→「它」→「他」；
   - B 行「默认」标签跟随；
   - 点击候选「张叁」→ 文本变 `张叁他`；Ctrl+Z 恢复 `张三他`；Ctrl+Y 重做。
2. F4 / Shift+F4 切换当前命中候选；F7 替换为当前提示候选；F2 切换字符/Token（也可点击套件）；F3 切换普通/高谬。
3. 鼠标点编辑器中的匹配词：当前命中/hover 上方 `↗ 候选` 提示；hover 只预览，不改变聚焦和 F7 目标。
4. 有 4+ 候选的配置：候选区固定 3 列，第 4+ 在左区横向滚动查看并可点击替换。

### 6.2 新键位（普通模式）

1. 输入 `你好，，世界`，光标到末尾：
   - ←/→ 按字符族移动；Ctrl+← 跳过一个 token（应先按保护单字边界；若文本尾部四字受保护）；
   - Shift+←/→ 永远按字符选择，Token 模式也一样；
   - F2 进入 Token 模式后：←/→ 按 token，Ctrl+←/→ 按字符；
   - Ctrl+Shift+←/→：抓取并移动 Token（普通模式、无 fence/window）；有选区抓选区，无选区抓当前 token；一步=一个相邻 token；Ctrl+Z 一次撤销一步。
2. 边界按 Ctrl+Shift+←/→ 应为 no-op，不能出现原生按词选择。
3. 输入区域普通 `Alt+A` / `Alt+D` 应无动作（保留）；`Shift+WASD` 不作为本工具键位（若触发 IME 切换属预期风险）；Alt+←/→ 不作为本工具键位。

### 6.3 高谬 / window / Y1 / Ctrl+Backspace

1. F3 进高谬，输入几个字符 → 出现 open fence；Space → window。
2. window 内普通 ←/→ 走旧窗口/Y1 语义；Ctrl+Backspace/Ctrl+Delete 标记旧稿（不删除字符，光标到对应边界）；继续输入按旧稿覆写旧语义；Enter 结算。
3. 普通模式（无 window）按 Ctrl+Backspace/Ctrl+Delete：本工具不拦截，应与 VS Code/普通编辑器一致；不得产生旧稿状态。
4. open fence 下 Ctrl+Backspace：不隐式变成 window、不生成旧稿范围。
5. 若配置 `y1Enabled: true`：window 内按 ←/→ 应保留旧 Y1 边界侧语义；若发现 Ctrl+方向与 Y1 保留侧的冲突，请记录具体序列。

### 6.4 Alt 行移动

焦点在输入栈 Webview，目标编辑器当前行非空：`Alt+↑` 应把目标编辑器当前行上移一行，`Alt+↓` 下移一行；行为应像焦点在目标编辑器里按同一快捷键（目标行选区/目标 undo 原生）；输入栈文本不变；焦点仍在输入栈。空行按首版实现为 no-op，如期望不同请记录。

### 6.5 物理键盘 / 微软拼音重点

- 微软拼音中文模式输入过程中（composition 未提交）按上述组合键：应用不应抢键/改栈；应由 IME 正常处理。
- 提交中文后按 Ctrl+Shift+←/→、Ctrl+Backspace、Alt+↑/↓：记录是否被 IME/宿主菜单抢占、是否出现候选窗/中文输入意外、是否出现原生选区泄漏。
- `Shift+W/A/S/D` 已知可能切微软拼音中英，不作为本工具默认键位。
- 请记录测试时的 VS Code 版本、输入法（微软拼音）、键位序列与结果。

### 6.6 响应式

- 显示器实测：1920×1080@96DPI 与 1280×854@96DPI；目标默认 1920×1080 展开左侧文件视图（约 1572px Webview）。允许将左侧栏适度调大；支持 Webview ≥960px；极端更窄不支持。
- 若实际侧栏展开后控件被裁切/溢出，请记录侧栏宽度和 Webview 宽度截图。


---

## 7. 最新替换与焦点模型（覆盖 §6 中旧 F4/F7 条目）

- ↑/↓、Shift+↑/↓ 已透传到目标编辑器原生光标/选择；Ctrl+↑/↓ 不处理；无站内上下导航。
- 替换不再使用 F4/Shift+F4/F7（已移除）；Tab 固定顺序：编辑模式分组（一个焦点）→ 错误模式分组（一个焦点）→ 固定「替换…」入口；在入口按 Enter 进入替换面板；面板内 Tab 循环候选、Enter 替换、Backspace 移除焦点所在候选条目（不改正文/替换配置）、Esc 退出回编辑区。
- 候选队列不再显示自身；候选序号按可见候选重排。

