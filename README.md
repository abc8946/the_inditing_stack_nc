# 文本创作输入栈

> **当前状态**：V12 正式 UI 已是 VS Code 扩展默认；内核已加入 CONTRACT_V2 的 grapheme、symbol token、move-unit、grab-move、window range overwrite、undo settings 与 V12 候选/默认他命令。物理键盘/微软拼音的最终复验仍待用户完成，剩余细节见 [CONTRACT_V2.md](CONTRACT_V2.md) §15 与 [MEETING_NOTES_EDITOR_V2.md](MEETING_NOTES_EDITOR_V2.md) §22。以下旧文档保留为历史基础。

按 [CONTRACT.md](CONTRACT.md) 冻结的 V1 契约实现的内核、正式界面和 VS Code 扩展。

GitHub 仓库：<https://github.com/abc8946/my_inditing_stack>

- **内核**：`src/kernel/`，纯 TypeScript，不依赖 DOM 或 VS Code API。
- **正式界面**：`formal.html` + `src/ui/formal/`，受控 `contenteditable` 编辑器、候选队列、控制组、菜单、分隔条与高度缩放。
- **简易测试 UI**：`src/ui/` + 根目录 `index.html`，保留为内核回归入口。
- **VS Code 扩展**：`src/extension/`，底部面板 WebviewView，宿主持有唯一 `InputStackSession`，提交到目标文本编辑器。
- **新阶段模型与纪要（ 起）**：[MEETING_NOTES_V2.md](MEETING_NOTES_V2.md)
- **C 风格状态机与容器模型（草案）**：[STATE_MACHINE.md](STATE_MACHINE.md)
- **高谬模式行为与围栏容器**：[HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)
- **核心控制流边界与非核心实现清单**：[CORE_SCOPE.md](CORE_SCOPE.md)
- **D4 扁平容器模型：数据结构与公理讨论稿**：[D4_FLAT_MODEL.md](D4_FLAT_MODEL.md)
- **目标模型行为清单：已定义、未定义与用户场景**：[MODEL_STATUS.md](MODEL_STATUS.md)
- **业务场景与原始理由（历史提取）**：[BUSINESS_SCENARIOS.md](BUSINESS_SCENARIOS.md)
- **弃用与冲突台账（历史提取）**：[DEPRECATED_LEDGER.md](DEPRECATED_LEDGER.md)
- **依赖与包选型计划**：[PACKAGE_PLAN.md](PACKAGE_PLAN.md)
- **通用事件分发器设计**：[EVENT_DISPATCHER.md](EVENT_DISPATCHER.md)
- **目标状态机实现与迁移计划**：[STATEMACHINE_IMPLEMENTATION_PLAN.md](STATEMACHINE_IMPLEMENTATION_PLAN.md)
- **正式 UI 与新状态机兼容审计**：[UI_COMPATIBILITY.md](UI_COMPATIBILITY.md)
- **当前状态与下一阶段交接**：[PROJECT_STATUS.md](PROJECT_STATUS.md)
- **实现方案**：[FRONTEND_IMPLEMENTATION_PLAN.md](FRONTEND_IMPLEMENTATION_PLAN.md)
- **接续说明**：[ROUND30_HANDOFF.md](ROUND30_HANDOFF.md)
- **设计原则与元语义**：[DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md)
- **编辑器与按键契约 V2（当前最终规范）**：[CONTRACT_V2.md](CONTRACT_V2.md)（ 讨论定稿，待实现）
- **编辑器/按键讨论纪要（V2）**：[MEETING_NOTES_EDITOR_V2.md](MEETING_NOTES_EDITOR_V2.md)
- **当前 UI 完整描述（V12）**：[UI_V12_SPEC.md](UI_V12_SPEC.md)（设计定稿；[FRONTEND_HANDOFF.md](FRONTEND_HANDOFF.md) 交接说明；[可交互原型](design/editor-prototype-v12.html)；[初始截图](design/editor-prototype-v12.png)；[设计 token](design/ui-v12-tokens.json)）
- **编辑器共识公理（早期原则/历史推理）**：[EDITOR_AXIOMS.md](EDITOR_AXIOMS.md)（键位以 CONTRACT_V2 为准）
- **按键可用性实测（VS Code 1.151.1，F1–F12 / Shift+F4 / Alt / Ctrl+方向 / 右 Shift/右 Alt）**：[KEY_AVAILABILITY.md](KEY_AVAILABILITY.md)（`pnpm keys:probe`）
- **键位与输入法实现方案（早期草案，已被 CONTRACT_V2 取代）**：[KEYBINDING_IMPLEMENTATION_PLAN.md](KEYBINDING_IMPLEMENTATION_PLAN.md)
- **键盘优先级物理测试协议**：[IME_PRIORITY_TEST.md](IME_PRIORITY_TEST.md)（测试页：[ime-priority-probe.html](ime-priority-probe.html)）
- **V1.1 高谬窗口行为**：[V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)
- **V1.1 显示扩展**：[V1_1_UI_NOTES.md](V1_1_UI_NOTES.md)

## 快速开始

```powershell
pnpm install
pnpm dev
```

- 正式界面：`http://127.0.0.1:5173/formal.html`
- 内核测试 UI：`http://127.0.0.1:5173/`

正式界面使用键盘操作；按键语义与内核测试 UI 一致。

## VS Code 扩展

要求 VS Code `^1.150.0`（当前宿主为 1.151.1）。

开发运行：

```powershell
pnpm build
# 在 VS Code 中打开本目录后按 F5，或使用：
code --extensionDevelopmentPath="D:\新建文件夹 (5)"
```

打包并安装到本机 VS Code：

```powershell
pnpm package:vsix
code --install-extension artifacts\text-creation-input-stack.vsix --force
```

`package:vsix` 会先构建 Webview 与扩展宿主，再生成 VSIX；`artifacts/*.vsix` 不进入 Git。

扩展提供：

- 视图：底部面板「文本创作输入栈」→「输入栈」
- 命令（中文）：「文本创作输入栈: 打开输入栈」
  - Command ID：`textCreationInputStack.open`
  - 命令面板搜索：`文本创作输入栈` / `打开输入栈`
- 命令（英文）：「Text Creation Input Stack: Open Input Stack」
  - Command ID：`textCreationInputStack.openEnglish`
  - 命令面板搜索：`Text Creation Input Stack` / `Open Input Stack`
- View ID：`textCreationInputStack.formalView`

当前没有为打开命令绑定默认快捷键。可用两种方式打开：

1. 先在目标文本编辑器中放好光标或选区，按 `Ctrl+Shift+P` 打开命令面板，搜索 `文本创作输入栈`、`打开输入栈`、`Text Creation Input Stack` 或 `Open Input Stack`，执行任一打开命令。
2. 在底部面板的视图列表中选择「文本创作输入栈」下的「输入栈」。

关闭命令面板后焦点会进入 Webview；输入框中的选择或光标就是提交位置。提交后目标光标移动到插入文本末尾。扩展会记住最后活跃的文本编辑器，因此打开 Webview 不会丢失目标编辑器选区。

若希望用快捷键打开，可在「键盘快捷方式」（`Ctrl+K` `Ctrl+S`）中搜索 `textCreationInputStack.open` 或 `textCreationInputStack.openEnglish` 并自行绑定；也可以将该命令加入 `keybindings.json`。Webview 内部按键不走 VS Code keybinding 系统，见下方「按键」。

实际 VS Code 底部面板渲染（1920×1080 显示器，Webview 面板宽 1266px，输入「她」后的候选队列）：

![正式界面在 VS Code 中的实际渲染](artifacts/vscode-webview-candidate.png)

`pnpm build` 同时生成：

- 正式 Webview 资源：`dist/formal.html`、`dist/assets/*`
- 扩展宿主：`dist/extension.cjs`

## 替换配置

左侧栏「替换配置」视图可用表单编辑替换项（直接输入原始中文匹配项名，拼音由系统自动推导）；也可以直接编辑工作区 JSON 文件。默认路径为 `.vscode/text-input-stack.json`，可在设置中修改：

```json
"textCreationInputStack.configPath": ".vscode/text-input-stack.json"
```

- 路径可以是相对工作区文件夹的路径，也可以是绝对路径；留空表示空配置。
- 文件保存、创建或删除后自动重新加载；加载失败时保留旧配置并显示错误。
- 工作区没有配置文件时使用空配置。本仓库的 `.vscode/text-input-stack.json` 是开发和演示样例。
- 浏览器正式界面与测试 UI 使用内置演示配置，不读取工作区文件。

**推荐的新格式（原始中文为权威文本，不再手写拼音）：**

```json
{
  "replacements": [
    "张三", "张叁", "張三", "李四",
    "李肆", "王五"
  ],
  "aliases": {
    "他": ["他", "她", "它"],
    "某": ["甲", "乙", "丙"]
  }
}
```

- `replacements` 是扁平的原始中文字符串数组；系统为每个词推导拼音。普通项是**锚点**：任何拼音为 `zhang,san` 的汉字组（如“张叁”）都会在编辑器中高亮，**右键**高亮组可替换为锚定词“张三”；普通锚点不显示候选列表、不显示替换 hint。多个原始词推导出相同拼音时，它们都是同一拼音组的锚点，右键菜单会列出可替换的锚点（首次出现顺序）。
- `aliases` 的键是原始中文别名，值为完整候选/循环顺序；系统同样自动推导拼音。**只有别名**进入候选面板、气泡循环与 Popup 默认选择。每个别名在自动写入时独占一行。
- 自动写入（GUI 保存）时，`replacements` 每行四个词；用户手动编辑不受格式限制，只要 JSON 可读即可。
- 兼容读取旧的拼音键格式（`"zhang,san": { "targets": [...] }`）以及原始的 `"张三": [...]` 对象形式；下一次 GUI 保存会写成新的 `replacements` / `aliases` 格式。
- 同一拼音的锚点顺序按首次出现的顺序；别名默认词与气泡放置在 `.vscode/text-creation-input-stack.json` 的 `aliasDefaults` / `pinnedAliases` 中保存。

## 内核路径

自  第一阶段切换起，浏览器开发页与 VS Code 扩展默认使用新状态机（`StateRuntime` + `StateKernelClient`/`StateSessionHost`）。

如需回退旧内核：

```json
"textCreationInputStack.kernel": "legacy"
```

- 修改后需重新加载 VS Code 窗口；
- 浏览器开发页可用 `formal.html?kernel=legacy` 直接回退；
- `legacy` 会保留到后续 tokenizer/保护容器、选区代理、T 组内焦点与物理输入法人工验收完成后再评估移除。

## 正式界面

### 编辑器

- 单帧输入；原生输入法组合态由浏览器原生界面负责。
- 组合期间不向内核发送文本、不扫描、不重建业务 DOM；组合提交后再同步。
- Ctrl+Z / Ctrl+Y 走内核撤销/重做，不走浏览器原生撤销。
- 粘贴转为纯文本；Enter 不插入换行，而执行提交/围栏规则。
- 编辑器内容超过可用行数时内部纵向滚动并跟随光标。

### 按键

以下英文键名对应 Webview 内实际处理的 `KeyboardEvent.key`；这些按键在 Webview 内部处理，**不是 VS Code keybinding**，因此不能在 VS Code 键盘快捷方式里单独重绑。

- **ArrowLeft / ArrowRight**：E 内按**字符**移动；普通模式末尾四个受保护字符组成一个**字符级编辑块**（不要求四个字符相邻：中间夹一个/多个标点 gap 时也作为一个整体，内部 gap 也逐字穿过），在块内每次 ←/→ 逐字移动（四个被保护的字全部可以逐字回跳），到保护块边界或普通视觉 token 边界后才离开 E 进入 T，同一按键再由 T 处理。T 中左移 4 个 token；**右移 1 个 token 的落点是下一个 token 的起点，并跳过任意长度的非空 gap（单符号或多符号）**——从 gap 内或 gap 前的 token 起点按 → 都落到 gap 后 token 首，不再停在 gap 起点/前一个 token 尾部；最后一个 token 没有后继时到其尾部，尾部 gap/无 token 帧内按 → 按码点继续前进（不再原地不动）。Shift+→ 仍按完整 token 扩展选区。高谬窗口内 Y1 另有边界规则；向左越过窗口左边界会结束窗口，向右到达窗口最右端后不退出窗口。保护块固定在帧尾，移动光标不会改变分词或下划线。
- **Shift+ArrowLeft / Shift+ArrowRight**：按当前编辑模式精确移动 1 个单位并扩展选区；不触发窗口退出。
- **Backspace**：由 Backspace 套件决定。默认 `Token 边界`，可在高谬分体按钮箭头菜单切换为 `字符` 或 `范围覆写`。普通 token E 内，若光标位于当前视觉 token 左边界，Backspace 先离开 E 进入 T，再由 T 删除前一个 token/gap；高谬窗口内仅当套件为 `范围覆写` 时，首次折叠 Backspace 才会标记旧稿并回到窗口起点。
- **Delete**：始终按当前编辑模式删除一个单位；不属于 Backspace 套件。
- **ArrowUp**：选择当前命中段的下一个候选。
- **ArrowDown**：确认替换；未按 ArrowUp 时使用默认目标。
- **Enter**：
  - 光标折叠位于帧尾且无活动围栏/窗口（clean tail）时，**一次 Enter 直接出栈**，无论当前在 E 还是 T；低误在末尾正常输入后按一次即可提交 + 换行。
  - 空帧 Enter 向目标写入一个换行（即使关闭了“提交追加尾随换行”）。
  - 光标不在帧尾时，Enter 只是“回到末尾继续输入”，不提交；有选区时也不算 clean tail，第一次 Enter 只折叠/回到末尾。
  - 高谬存在 open fence/window 时仍必须先显式关闭/结算：第一次 Enter 关闭/结算，第二次 Enter 才提交；提交写入成功后才清空帧，失败则保留。
  - 高谬处理窗口结束时丢弃尚未覆写的旧稿并退出。
- **Space**：高谬模式下闭合围栏进入处理窗口；在活动窗口内再按 Space 会结算并退出窗口，保留当前光标位置；低误模式插入普通空格。
- **Ctrl+Z**：撤销；**Ctrl+Shift+Z** 或 **Ctrl+Y**：重做。
- **Ctrl+A**：全选；**Ctrl+V**：粘贴纯文本（复制/剪切使用浏览器原生行为）。
- **鼠标点击**：T 中点击普通 token 内部进入 E 并定位到点击处；E 中点击当前**视觉 token** 之外（gap、其他 token、帧尾）先 `exit_T` 到 T，再由同一点击决定是否进入新的 E。普通模式刚输入时运行时容器仍可能是一个覆盖整段文本的冻结元素，但 E 的编辑/退出单位按当前 tokenizer 的视觉 token 计算（`editTokenRange`），因此点击 gap/另一个词会正确离开 E 进入 T，点击另一个 token 后会进入该 token 的 E。拖选保持 T 选区，不误触发 T→E 点击。
- **右键命中段**：使用默认目标替换。
- **菜单内**：`ArrowUp` / `ArrowDown` 移动焦点，`Enter` / `Space` 执行，`Escape` / `Tab` 关闭菜单。

### 候选队列与控件

- A/B/C 标签列 24px；A 当前焦点黄底，B 橙色描边，C 红色描边。
- 每行最多四个候选槽；过长候选吸收后续槽位，放不下的隐藏，不滚动、不截断。
- D 徽标只出现在 A 行当前别名默认候选上；右侧显示 `D = 她` 或 `D = 未设置`。
- 当前实现默认菜单：
  - 「更多」：Token/字符编辑、提交追加尾随换行、复制状态卡片（调试）、清空输入帧。
  - 高谬分体按钮箭头：低误模式、高谬模式，以及 Backspace 套件（Token 边界 / 字符 / 范围覆写）。
- 菜单具体内容中，更多菜单的其他后续项仍可能调整；Backspace 套件入口已按契约落地。

### 高谬模式显示

- 未闭合围栏：平涂红底；处理窗口：红色剖面线底纹；不画边界签。
- 红光标只在围栏/窗口范围内；空围栏仍保留红光标。
- 当 Backspace 套件为“范围覆写”时，处理窗口内第一次折叠 Backspace：当前窗口全部文字（或按 Y1 选择的另一侧）标记为待覆写旧稿，光标回到覆写起点；旧稿显示低饱和红横线并降低文字对比度，覆盖到旧稿的 token 下划线减弱，被覆写字符从正文消失。
- 新字超过旧稿长度仍留在窗口内，不会因旧稿耗尽而结束窗口；窗口结束时删除尚未覆写的旧稿并保留新字。详见 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)。
- 当 Backspace 套件为“范围覆写”时，高谬窗口内 ←/→ 首次跳到窗口左/右端并记住保留侧，后续按**字符**移动边界；向左越过左端退出窗口，向右到达右端后不再退出；Backspace 按保留侧把另一侧标为旧稿（无 Y1 选择时标记整窗）。

### 布局

- 270px：编辑器 105 / 分隔条 8 / 功能面板 157。
- 200px：编辑器 105 / 面板 87，紧凑行高。
- 180px：编辑器 96 / 面板 76，释放内边距与组间距。
- 小于 180px：冻结 180px 布局整体缩放；最低 0.85，绝对下限 153px。
- 分隔条向下拖动增大编辑器；编辑器最小 96px，面板不小于 76px，最大约 2:1。
- 候选区固定 520px；窄面板时右侧控制组换行，并回收左右内边距。
- 宽度低于 760px 时整窗等比缩小，逻辑宽度保持 760px 并填满视口；触发宽度缩放时逻辑高度按比例放大以填满视口（与高度缩放时逻辑宽度放大对称），编辑器、面板等实际像素高度按同一比例缩放。高度缩放的 0.85 下限与 153px 支持下限保持不变。不做横向滚动，也不引入更小逻辑宽度布局。
- 分隔条拖动按当前整体缩放换算指针位移；键盘调整仍使用逻辑像素。

## 内核测试 UI

根目录 `index.html` 保留原有测试能力：目标文本框、输入帧、候选、JSON 配置编辑、调试 JSON、围栏标记按钮。

- 测试 UI 的围栏用 `▍` / `▣` 标记，不显示正式界面的底纹、视觉分词和红色光标。
- 测试 UI 仍是快速验证内核行为的入口。

## 架构

```text
src/kernel/                 唯一业务状态源
src/projection/             FormalView / EditorModel / 候选槽位纯投影
src/bridge/kernelCommands.ts UI 命令 → 内核方法的共享映射
src/ui/formal/              正式 UI（编辑器、候选、控件、布局、本地客户端）
src/ui/                     简易测试 UI
src/extension/              VS Code 宿主
  formalSessionHost.ts      Webview 命令、唯一会话、提交目标协调
  targetEditorTracker.ts    最后活跃编辑器与选区
  replacementConfigLoader.ts 工作区配置读取、监看和重载
  formalWebviewProvider.ts  WebviewView HTML、CSP、资源路径
  extension.ts              激活、视图/命令注册
```

使用方式：

1. 扩展宿主创建单个 `InputStackSession`。
2. Webview 只接收 `FormalView` 快照并发送 `KernelCommand`。
3. 宿主应用命令；需要提交目标编辑器时使用两阶段提交：先锁定提交并保留输入帧，写入成功后清空帧，失败时保留帧与历史；临界期内的重复 Enter 会被拒绝。完成后广播新快照。
4. 浏览器正式界面通过 `LocalKernelClient` 使用同一套命令映射。

详细函数与原始设计方案见 [FRONTEND_IMPLEMENTATION_PLAN.md](FRONTEND_IMPLEMENTATION_PLAN.md)。

## 验证

```powershell
pnpm typecheck
pnpm test
pnpm build
```

UI / 场景验证（先确保 `pnpm dev` 正在运行）：

```powershell
pnpm scenario:e2e      # 业务场景 E2E + 状态卡片轨迹
pnpm smoke:state-formal
pnpm smoke:formal      # 旧内核回退
```

`pnpm test` 当前包含 12 个测试文件、289 项测试，覆盖内核、Backspace 套件、高谬窗口旧稿/覆写/结算/撤销、Y1、Enter clean-tail/空帧换行、尾部固定保护、受保护四字字符级编辑块（含保护区内 gap）、视觉 token E 边界、T 右移跳过非空/多符号 gap 落点与尾部 gap 右移、提交事务、候选队列、投影、客户端与宿主。

红队式边界审计：

```powershell
pnpm adversarial:e2e   # 15 个恶意场景族 + 160 步混合 fuzz；输出轨迹与 findings
```

审计结论、键盘脱离路线与风险评级见 [ADVERSARIAL_REVIEW.md](ADVERSARIAL_REVIEW.md)。

### 业务场景 E2E 与状态卡片

`pnpm scenario:e2e` 不是功能存在性 smoke，而是按业务场景驱动真实正式 UI，并把每一步完整状态卡片写入 `artifacts/scenario-e2e-*.jsonl`：

- `S1-high-miss-token-boundary`：英文 `hello,world`（高谬 Space 是门控，故用逗号分隔词）在窗口 E 内 token-boundary 删除 `world` → `hello,` → 删除逗号 gap → `hello` → 删除 `hello`；清空后退出 E；
- `S2-range-overwrite-y1`：英文 `hello-world`；Y1 首次方向键跳端点，后续方向键按字符移动边界（11→10→9→10）；
- `S3-mode-switch-normal-to-high`：普通 E 中输入 `hello world` 后切高谬，立即退出 E、按高谬 tokenizer 重建容器，下一次输入直接开围栏；
- `S4-normal-containers-do-not-leak-into-high`：普通 T 的 protection token 切高谬后被清除，token-boundary 按高谬 tokenizer 删除英文词 `world`；
- `S5-leave-token-keyboard-enters-T`：普通 E 在 `hello world` 末尾按 ArrowRight 离开 E 进入 T；T 中 ArrowLeft 移动 4 个受保护单字符 token（11→7）；
- `S6-mouse-token-gap-E-T`：鼠标点击 token 进入 E、点击 gap 离开 E 进入 T、再次点击 token 进入 E、ArrowLeft 离开 Token 进入 T；
- `S7-enter-clean-tail-empty-and-fence`：普通末尾一次 Enter 提交 + 换行；空帧 Enter 写换行；非末尾 Enter 仅回末尾；高谬 open fence 第一次关闭、第二次提交；
- `S8-copy-debug-state-card`：通过「更多 → 复制状态卡片（调试）」复制完整状态卡片到剪贴板；
- `S9-frozen-E-visual-token-boundary`：普通 E 的运行时元素仍是整段冻结 token 时，点击其中视觉 gap 会离开 E 进入 T（cursor=5、focus=null）；点击另一个视觉 token 会进入该 token 的 E（focus=hello、cursor=2）；
- `S10-repeated-chinese-arrows-stable-tail`：复现“连续输入 18 个汉字 + 每次只按一个 ArrowLeft”：下划线固定为前 14 字（7 个“你好” token）带下划线、末尾 4 字为受保护单字符 token 不显示下划线；四个被保护字组成字符级 E 编辑块，光标 18→17→16→15→14（逐字）→6（离开保护块进入 T，T 左移 4 token）→0，下划线在全部按键后保持不变；
- `S11-T-right-skips-comma-gap`：用户报的 25 字 `…你好，你好…`：T 中 10（逗号 gap 起点）→11（gap 后 token 首），11→13；再从 token 起点 8 按 → 同样落到 11（而不是 10/前一个 token 尾部）；下划线不变；
- `S12-T-right-skips-multi-symbol-gap`：`你好，，你好`（四个保护字之间夹两字符 gap）：E 内四个保护字及内部 gap 全部可逐字回跳；退出 E 后通过 Shift+Right + Right 用键盘落到 gap 起点 2，再按 → 跳过整个两字符 gap 落到 4（不早停在 2/前一个 token 尾）；从 gap 前 token 起点 1 按 → 也落到 4。

### 输入法与英文分词

- 真实 OS 微软拼音候选窗：无法在无头 E2E 中可靠驱动/验证，需人工验收。
- 模拟输入法：浏览器 CDP 的 `Input.imeSetComposition` / `Input.insertText` 可模拟组合态（见 `scripts/state-formal-smoke.mjs` 的 IME 段），但不等同真实候选窗按键。
- 当前 tokenizer 使用 `Intl.Segmenter("zh-Hans", { granularity: "word" })`，可以拆分英文词：`hello world` → `hello` / gap ` ` / `world`；`don't` 一个词；`well-known` → `well` / gap `-` / `known`。
- 普通模式保护以**帧尾**为锚：最后最多 4 个英文/中文字符固定切成单字符 token（不显示下划线），移动光标不会改变；高谬模式不启用保护，英文按整词 token。高谬窗口内 Space 是门控，不能直接键入空格；E2E 高谬英文场景使用逗号或连字符作为 gap。

状态卡片同时可由浏览器开发页读取：`window.__stateFormalDev.getStateCard`。

**复制状态卡片（调试）**：正式界面「更多」菜单 →「复制状态卡片（调试）」，会把当前完整状态卡片（JSON）写入剪贴板，按钮短暂显示「已复制状态 ✓」；可粘贴到对话中发给开发。VS Code 中该动作通过 Webview → 扩展宿主 `vscode.env.clipboard.writeText` 完成（不依赖 iframe 的 `navigator.clipboard` / `execCommand`，此前在 VS Code Webview 中会复制失败）；浏览器开发页仍使用本地 Clipboard API + DOM 回退。状态卡片包含 `display.tokens/gaps`，可直接看到当前下划线投影与 `forcedByProtection`。

VS Code 扩展默认在 `textCreationInputStack.stateCardPath`（默认 `.vscode/text-input-stack-state.jsonl`，相对工作区/当前文件所在目录，绝对路径可用，留空关闭）追加每次命令/输入后的完整状态卡片；字段包括 `mode`、`errorMode`、`editMode`、`backspaceSuite`、`text`、`cursor`、`selectionRange`、`canCommitOnEnter`、`activeFence`、`window`（旧稿/Y1）、`containers`（含元素文本与 `forcedByProtection`）、`active`、`focus` 等。状态卡片可直接发给开发排查，也供 E2E 获取运行状态。

`scripts/formal-ui-smoke.mjs` 使用无头 Edge 覆盖：

- 正式入口、270/200/180/160/153/152 布局与缩放；600px 窄宽度整窗缩放与控件不裁切；
- token/保护字符、命中、围栏底纹、红光标；
- 候选队列、A/B/C、D 持久化、右键替换；
- Shift 选择、Ctrl+A、撤销/重做、提交；
- 高谬未闭合/窗口/Enter 规则、空围栏、输入法组合模拟；
- 高谬窗口：在“范围覆写”套件下 Backspace 标记旧稿、逐字覆写、超长新字仍留在窗口、Enter 丢弃剩余旧稿、旧稿删除线覆盖层、旧稿低对比 highlight 与旧稿 token 下划线减弱；
- 高谬 Y1：首次方向键跳到窗口端点并记住保留侧，向左越过边界退出窗口；
- 高谬窗口退出：右方向键不退出、普通左方向键可退出、Space 退出并保留文本；
- 高谬箭头菜单的 Backspace 套件切换与菜单项；
- 编辑器内部滚动与覆盖层对齐；
- 窄面板控制组换行与溢出。

扩展宿主已在实际 VS Code 窗口中验证：

- 激活、WebviewView、命令「打开输入栈」；
- 目标编辑器选区提交与保存；
- 工作区配置文件首次加载与保存后的热重载；
- 在 1920×1080 显示器上检查正式界面尺寸。

当前阶段验证结果与切换门禁见 [UI_COMPATIBILITY.md](UI_COMPATIBILITY.md)；`pnpm smoke:vscode` 会运行真实 VS Code 宿主与 Webview 端到端验证。`next` 宿主冒烟会连续出栈两次、提交空帧换行，断言目标光标跟随 CRLF 换行；还会通过真实 `vscode.env.clipboard.readText` 验证“复制状态卡片（调试）”写入的内容。真实微软拼音的手工验收仍建议执行；自动冒烟只能模拟组合事件。

## 当前未实现/待冻结

- 自定义光标光晕（当前为原生光标加 `caret-color`）。
- 主题跟随 VS Code（当前固定样张深色）。
- 更多菜单的后续入口：下一把再考虑；当前保留 Token/字符、尾随换行、复制状态卡片（调试）、清空帧。
- 候选区溢出边界：下一版修正（过长候选放不下时应收束后续显示）。
- 别名默认 D 的显式清除、更早命中切换等 V1.1 体验项。
- 标记插入命令、默认用字自动应用、占位符自动登记、V2 自动识别、语音边界、quick suggest 等 Backlog 项。

## Windows 开发环境

当前工作区依赖在 Windows 上安装。已确认：

- Node.js：`C:\Program Files\nodejs`
- pnpm：全局安装
- VS Code、Git、Edge 已安装
- WSL 中的 Node/pnpm 不能直接共用 Windows 的 `node_modules`；若在 WSL 里运行，需在 WSL 内重新执行 `pnpm install`。

## 契约约束

行为以 [CONTRACT.md](CONTRACT.md) 冻结版 v1.0 为基线；V1.1 的高谬窗口行为增补见 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)，显示扩展见 [V1_1_UI_NOTES.md](V1_1_UI_NOTES.md)，未定义边界的裁决见 [DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md)。正式界面不重新实现分词、扫描、候选、别名或围栏规则。

## 许可

本项目采用 MIT + NO CLAUDE License（MITNC-1.0），详见 [LICENSE](LICENSE)。

- **V12 正式界面预览（开发中）**：http://127.0.0.1:5173/formal.html?ui=v12（加 &layout=advanced 查看进阶模式；默认仍为旧 UI，待测试迁移后切换）。



- **V12 浏览器 smoke**：先启动 pnpm dev，再运行 pnpm smoke:v12（http://127.0.0.1:5173/formal.html?ui=v12）。


- **V12 业务场景 E2E**：先启动 pnpm dev，再运行 pnpm scenario:v12。


- **V12 红队对抗 E2E**：先启动 pnpm dev，再运行 pnpm adversarial:v12。

- **V12 真实用户工作流 E2E**：先启动 pnpm dev，再运行 pnpm usage:v12（稿子校读锚点、仅 Tab 替换、剪贴板粘贴、别名气泡、普通输入不被打扰）。

- **V12 恶意/破坏性输入 E2E**：先启动 pnpm dev，再运行 pnpm hostile:v12（XSS 载荷、坏配置原子回滚、右键无操作、最长锚点、自指别名、焦点逃逸、陈旧菜单、连点、长文章、正则元字符）；逐项评估见 [TEST_EVALUATION_V12.md](TEST_EVALUATION_V12.md)。

- **左侧栏工作区设置**：活动栏「文本创作输入栈设置」/命令面板「打开输入栈设置」；图形化编辑 `.vscode/text-creation-input-stack.json`。同侧「替换配置」视图以原始中文匹配项名/候选编辑 `.vscode/text-input-stack.json`，并可勾选别名气泡放置。

- **Bubble V2 E2E**：先启动 pnpm dev，再运行 pnpm bubble:v12（进阶三行气泡/下划线/优先级/重复报错/拖动/颜色/垃圾桶）与 pnpm auto:v12（高谬 Space 自动替换/右键撤销/开关）。
