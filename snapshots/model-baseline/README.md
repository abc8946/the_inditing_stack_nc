# 文本创作输入栈

> **实现说明**：本 README 描述当前代码（V1/V1.1 行为）。目标模型设计以 [MODEL_STATUS.md](MODEL_STATUS.md)、[STATE_MACHINE.md](STATE_MACHINE.md)、[D4_FLAT_MODEL.md](D4_FLAT_MODEL.md)、[HIGH_MISS_MODE.md](HIGH_MISS_MODE.md) 为准；旧讨论中的业务理由与弃用项见 [BUSINESS_SCENARIOS.md](BUSINESS_SCENARIOS.md) 与 [DEPRECATED_LEDGER.md](DEPRECATED_LEDGER.md)。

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
- **当前状态与下一阶段交接**：[PROJECT_STATUS.md](PROJECT_STATUS.md)
- **实现方案**：[FRONTEND_IMPLEMENTATION_PLAN.md](FRONTEND_IMPLEMENTATION_PLAN.md)
- **接续说明**：[ROUND30_HANDOFF.md](ROUND30_HANDOFF.md)
- **设计原则与元语义**：[DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md)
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

正式 UI 不提供配置编辑界面（符合 V1 契约）。扩展从工作区 JSON 文件读取替换项，默认路径为 `.vscode/text-input-stack.json`，可在设置中修改：

```json
"textCreationInputStack.configPath": ".vscode/text-input-stack.json"
```

- 路径可以是相对工作区文件夹的路径，也可以是绝对路径；留空表示空配置。
- 文件保存、创建或删除后自动重新加载；加载失败时保留旧配置并显示错误。
- 工作区没有配置文件时使用空配置。本仓库的 `.vscode/text-input-stack.json` 是开发和演示样例。
- 浏览器正式界面与测试 UI 使用内置演示配置，不读取工作区文件。

示例：

```json
{
  "zhang,san": { "targets": ["张三", "张叁"] },
  "ta": { "kind": "alias", "targets": ["他", "她", "它"] },
  "ta,men": { "targets": ["他们", "她们", "它们"] }
}
```

候选顺序按 `targets` 配置顺序；别名默认 D 是当前 VS Code 会话的运行时状态，由「设为全局别名默认」设置，不写入配置。

## 正式界面

### 编辑器

- 单帧输入；原生输入法组合态由浏览器原生界面负责。
- 组合期间不向内核发送文本、不扫描、不重建业务 DOM；组合提交后再同步。
- Ctrl+Z / Ctrl+Y 走内核撤销/重做，不走浏览器原生撤销。
- 粘贴转为纯文本；Enter 不插入换行，而执行提交/围栏规则。
- 编辑器内容超过可用行数时内部纵向滚动并跟随光标。

### 按键

以下英文键名对应 Webview 内实际处理的 `KeyboardEvent.key`；这些按键在 Webview 内部处理，**不是 VS Code keybinding**，因此不能在 VS Code 键盘快捷方式里单独重绑。

- **ArrowLeft / ArrowRight**：按当前编辑模式移动 4 / 1 个单位。高谬窗口内，向左越过左边界会结束窗口，向右到达窗口最右端后不退出窗口。
- **Shift+ArrowLeft / Shift+ArrowRight**：按当前编辑模式精确移动 1 个单位并扩展选区；不触发窗口退出。
- **Backspace**：由 Backspace 套件决定。默认 `Token 边界`，可在高谬分体按钮箭头菜单切换为 `字符` 或 `范围覆写`。高谬窗口内仅当套件为 `范围覆写` 时，首次折叠 Backspace 才会标记旧稿并回到窗口起点；其他情况按当前编辑单位回退。
- **Delete**：始终按当前编辑模式删除一个单位；不属于 Backspace 套件。
- **ArrowUp**：选择当前命中段的下一个候选。
- **ArrowDown**：确认替换；未按 ArrowUp 时使用默认目标。
- **Enter**：无围栏/窗口时提交；提交写入成功后才清空帧，失败则保留；高谬未闭合围栏取消；处理窗口结束时丢弃尚未覆写的旧稿并退出。
- **Space**：高谬模式下闭合围栏进入处理窗口；在活动窗口内再按 Space 会结算并退出窗口，保留当前光标位置；低误模式插入普通空格。
- **Ctrl+Z**：撤销；**Ctrl+Shift+Z** 或 **Ctrl+Y**：重做。
- **Ctrl+A**：全选；**Ctrl+V**：粘贴纯文本（复制/剪切使用浏览器原生行为）。
- **右键命中段**：使用默认目标替换。
- **菜单内**：`ArrowUp` / `ArrowDown` 移动焦点，`Enter` / `Space` 执行，`Escape` / `Tab` 关闭菜单。

### 候选队列与控件

- A/B/C 标签列 24px；A 当前焦点黄底，B 橙色描边，C 红色描边。
- 每行最多四个候选槽；过长候选吸收后续槽位，放不下的隐藏，不滚动、不截断。
- D 徽标只出现在 A 行当前别名默认候选上；右侧显示 `D = 她` 或 `D = 未设置`。
- 当前实现默认菜单：
  - 「更多」：Token/字符编辑、提交追加尾随换行、清空输入帧。
  - 高谬分体按钮箭头：低误模式、高谬模式，以及 Backspace 套件（Token 边界 / 字符 / 范围覆写）。
- 菜单具体内容中，更多菜单的其他后续项仍可能调整；Backspace 套件入口已按契约落地。

### 高谬模式显示

- 未闭合围栏：平涂红底；处理窗口：红色剖面线底纹；不画边界签。
- 红光标只在围栏/窗口范围内；空围栏仍保留红光标。
- 当 Backspace 套件为“范围覆写”时，处理窗口内第一次折叠 Backspace：当前窗口全部文字（或按 Y1 选择的另一侧）标记为待覆写旧稿，光标回到覆写起点；旧稿显示低饱和红横线并降低文字对比度，覆盖到旧稿的 token 下划线减弱，被覆写字符从正文消失。
- 新字超过旧稿长度仍留在窗口内，不会因旧稿耗尽而结束窗口；窗口结束时删除尚未覆写的旧稿并保留新字。详见 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)。
- 当 Backspace 套件为“范围覆写”时，高谬窗口内 ←/→ 首次跳到窗口左/右端并记住保留侧，后续按当前编辑单位移动边界；向左越过左端退出窗口，向右到达右端后不再退出；Backspace 按保留侧把另一侧标为旧稿（无 Y1 选择时标记整窗）。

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

UI 冒烟（先确保 `pnpm dev` 正在运行）：

```powershell
pnpm smoke:ui
pnpm smoke:formal
```

`pnpm test` 当前包含 5 个测试文件、87 项测试，覆盖内核、Backspace 套件、处理窗口旧稿/覆写/结算/撤销、Y1 边界状态卡、方向键左右不对称退出、Space 退出窗口、提交事务与宿主临界期锁、候选队列与围栏显示接口、FormalView/EditorModel、候选槽位打包、宽度缩放和布局高度。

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

该轮宿主验证早于两阶段提交、宽度缩放、Space/方向键退出等最新改动；这些改动已由内核测试、模拟宿主测试与浏览器冒烟覆盖，真实 VS Code 宿主复测仍待执行。真实微软拼音的手工验证也仍建议执行；自动冒烟只能模拟组合事件。

## 当前未实现/待冻结

- 自定义光标光晕（当前为原生光标加 `caret-color`）。
- 主题跟随 VS Code（当前固定样张深色）。
- 更多菜单的后续入口：下一把再考虑；当前只保留 Token/字符、尾随换行、清空帧。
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

本项目采用 GNU General Public License v3.0，详见 [LICENSE](LICENSE)。
