# 项目状态与下一阶段交接

> 给下一条上下文的入口。先读本文，再读 [CONTRACT.md](CONTRACT.md)、[ROUND30_HANDOFF.md](ROUND30_HANDOFF.md)、[V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)、[DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md) 和 [FRONTEND_IMPLEMENTATION_PLAN.md](FRONTEND_IMPLEMENTATION_PLAN.md)。
>
> 行为依据仍是冻结的 `CONTRACT.md` v1.0，并由 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md) 记录 V1.1 高谬处理窗口增补；未定义边界的裁决见 [DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md)。视觉分词、高谬底纹、红光标和旧稿覆盖层见 [V1_1_UI_NOTES.md](V1_1_UI_NOTES.md)。
>
> 本文不包含具体日期/时间，只描述当前实现状态、本轮改动、验证结论和下一步。

## 0. 当前一句话

内核 V1、正式浏览器 UI、VS Code 扩展宿主和底部面板视图已经落地并可在真实 VS Code 中完成“输入 → 候选队列 → 提交到目标编辑器 → 保存”的链路。当前高谬处理窗口已实现窗口活跃态、Backspace 套件（默认 Token 边界 / 字符 / 范围覆写）、整窗或按侧 Backspace 覆写、Y1 方向键边界状态卡、左方向键可退出窗口而右方向键不退出、窗口内 Space/Enter 退出、新字超过旧稿不结束窗口、窗口外输入结算、结束丢弃旧稿、撤销恢复窗口状态与旧稿完整视觉。窄宽度已改为 760px 逻辑基准整窗等比缩放；提交已改为两阶段事务：目标写入成功后才清空帧，失败保留帧与历史，临界期重复提交被拒绝。当前 5 个测试文件、87 项测试通过，`pnpm check` 与两个浏览器冒烟通过；仍缺真实微软拼音与真实 VS Code 宿主复测。

## 1. 项目是什么

VS Code 扩展「文本创作输入栈」：

- 一帧文本输入，基于 token/gap 的编辑单位与保护窗口；
- 拼音扫描、候选循环、全局别名默认 D、右键默认替换；
- 高谬模式的围栏/处理窗口生命周期；
- 正式 UI 的视觉分词、命中/围栏底纹、红光标、候选队列、控制组、布局与缩放；
- 提交到 VS Code 中最后活跃的文本编辑器。

正式 UI 的设计样张：

- [ui-overall-mockup-v2.png](design/ui-overall-mockup-v2.png)
- [high-miss-mockup-v3.png](design/high-miss-mockup-v3.png)
- 其 HTML 与 [ROUND30_HANDOFF.md](ROUND30_HANDOFF.md) 的数字优先于旧稿。

## 2. 本轮完成了什么

### 2.1 内核

- 新增显示接口：
  - `InputStackSession.getCandidateQueue(limit?)`
  - `InputStackSession.getFenceDisplayRange`
  - `InputStackSession.getCursorInFence`
- 新增类型 `TextRange`、`CandidateQueueRow`。
- 候选队列 A/B/C 使用 `matches.slice(-limit).reverse`；候选按配置 `targets` 顺序；当前 A 行带 `selectedTargetIndex`。
- 围栏显示范围当前仍按“围栏起点 → 帧末”；红光标由 `cursorInFence` 决定。
- 修正：在空围栏内重新输入时，围栏起点不应被错误右移；纯插入发生在围栏起点时保持在围栏内。
- 后续增补：
  - Backspace 套件（默认 Token 边界 / 字符 / 范围覆写）及高谬菜单命令；
  - 高谬处理窗口旧稿/覆写/Y1、左方向键可退出而右方向键不退出、窗口内 Space 退出；
  - 提交事务接口：`beginCommit` / `finishCommit` / `cancelCommit`，期间 `state.commitPending` 为真并拒绝重复开始或重复 Enter；`commitFrame` 与本地测试路径保留同步行为。
- `tests/kernel.test.ts` 现为 66 项。

### 2.2 纯投影与正式 UI

- `src/projection/`：
  - `FormalView` / `createFormalView`
  - `EditorModel` / `buildEditorModel`
  - `packCandidateSlots` 候选槽位打包
- 正式 UI：`formal.html` + `src/ui/formal/`
  - 受控 `contenteditable` 编辑器；
  - 原生输入法组合态、组合期间不写入内核、不扫描、不重建业务 DOM；
  - DOM ↔ 文本偏移映射、选区恢复、Shift 选择、Ctrl+A；
  - token/gap 渲染与低误保护字符；
  - token 下划线、命中/焦点底纹、围栏底纹、红光标；
  - A/B/C 候选队列、D 徽标、选中态、溢出打包、空槽保留；
  - 高谬分体按钮及其 Backspace 套件菜单、更多菜单、右键命中替换；
  - 270/200/180/153/152 布局测试、2:1 分隔条拖动、整体缩放；
  - 宽度低于 760px 时整窗等比缩放；分隔条拖动按整体缩放换算指针位移；
  - 编辑器内部滚动与光标跟随；
  - 窄面板时控制组换行，并通过 container query 回收控制区左右内边距；
  - 旧稿低对比（CSS Custom Highlight API，带回退）与旧稿 token 下划线减弱；
  - 浏览器本地开发桥接 `LocalKernelClient`。
- 根目录测试 UI `index.html` + `src/ui/` 保留，作为内核回归入口。

### 2.3 VS Code 扩展宿主

- 扩展入口：`src/extension/extension.ts`。
- 底部面板 WebviewView：
  - 视图 ID：`textCreationInputStack.formalView`
  - 容器：面板中的「文本创作输入栈」
  - 命令：`textCreationInputStack.open` →「文本创作输入栈: 打开输入栈」
- 宿主持有唯一 `InputStackSession`；Webview 只接收 `FormalView` 并发送 `KernelCommand`。
- `FormalSessionHost`：
  - 处理 `ready` 握手和命令；
  - 命令进入 Promise 队列，保证异步提交期间的顺序；
  - 两阶段提交：进入临界期先 `beginCommit` 保留输入帧；目标写入成功后才 `finishCommit` 清空；失败则 `cancelCommit` 保留帧与历史；
  - 提交锁：临界期及队列中待提交期间拒绝重复 `press-enter`，不产生第二次目标写入；
  - 无目标编辑器时在提交前拦截，保留输入帧并释放锁；
  - 配置热重载后广播新快照。
- `TargetEditorTracker`：
  - 跟踪最后活跃文本编辑器与选区；
  - 扩展启动时捕获当前 active editor；
  - 提交后移动光标并保存新的目标选区；
  - 编辑器关闭/不可见时回退到 active/可见编辑器。
- `ReplacementConfigLoader`：
  - 默认读取 `.vscode/text-input-stack.json`；
  - 设置项 `textCreationInputStack.configPath` 可改相对/绝对路径；
  - 保存、创建、删除后自动重载；
  - 解析失败保留旧配置并显示错误。
- `VscodeBridge`：
  - 浏览器 `LocalKernelClient` 与 VS Code Webview 共用 `KernelClient` 接口；
  - Webview 通过 `ready` / `view` / `command` 消息与宿主通信；
  - 浏览器入口与 VS Code 入口共用 `formal.html` 和正式 UI 代码。
- `FormalWebviewViewProvider`：
  - 读取构建后的 `dist/formal.html`；
  - 重写资产路径；
  - 注入 CSP，启用脚本，限制本地资源到 `dist`。
- 构建：
  - `pnpm build` 现在先构建 Webview，再用 esbuild 构建 `dist/extension.cjs`；
  - 新增 `@types/vscode`、`esbuild` 开发依赖；
  - 新增 `pnpm-workspace.yaml`，用 `allowBuilds` 允许 esbuild 构建脚本。

### 2.4 文档与验证

- [README.md](README.md) 更新为正式 UI + 扩展 + 配置 + 验证说明。
- [V1_1_UI_NOTES.md](V1_1_UI_NOTES.md) 记录视觉分词、底纹、红光标等 V1.1 显示扩展和当前未实现项。
- [ROUND30_HANDOFF.md](ROUND30_HANDOFF.md) 增加实现进展。
- [FRONTEND_IMPLEMENTATION_PLAN.md](FRONTEND_IMPLEMENTATION_PLAN.md) 顶部增加当前实现状态入口。
- 新增正式 UI 冒烟脚本 `scripts/formal-ui-smoke.mjs`。
- 新增构建脚本 `scripts/build-extension.mjs`。
- 新增宿主提交流程测试 `tests/session-host.test.ts`。
- 实际 VS Code 截图保留在 [artifacts/vscode-webview-candidate.png](artifacts/vscode-webview-candidate.png)。

## 3. 验证结论

已执行并通过：

```powershell
pnpm check                 # typecheck + 87 tests + webview/extension build
node scripts/formal-ui-smoke.mjs
node scripts/ui-smoke.mjs
```

说明：

- `pnpm check` 最终结果：5 个测试文件、87 项测试通过，Webview 与扩展宿主产物已重新构建。
- `tests/session-host.test.ts` 使用模拟 Webview/目标编辑器验证：写入成功前保留帧、临界期重复提交仅写入一次、写入失败保留帧与撤销历史、无目标时不写且释放锁。
- `formal-ui-smoke.mjs` 需要开发服务器；本轮验证结束后开发服务器已关闭。
- 正式 UI 冒烟覆盖：
  - 不同高度布局、缩放和分隔条；600px 宽度整窗缩放、控件不裁切；
  - token/保护字符、命中、围栏底纹、红光标；
  - 候选队列、D、右键、撤销/重做；
  - Shift 选择、Ctrl+A、提交；
  - 高谬未闭合/窗口/Enter、空围栏、IME 组合模拟；
  - 高谬窗口旧稿覆写、超长新字、结算丢弃、旧稿删除线、旧稿低对比 highlight、旧稿 token 下划线；
  - 高谬窗口退出：Y1 左边界退出、右方向键不退出、普通左方向键退出、Space 退出；
  - Backspace 套件菜单切换；
  - 编辑器滚动与覆盖层；
  - 窄面板控制组溢出。
- 真实 VS Code 窗口此前已验证（1920×1080、DPR 1、面板约 1266×258）：候选、Enter 提交、保存、配置热重载。该轮早于两阶段提交、宽度缩放、Space/方向键退出等最新改动，因此真实宿主复测仍待执行。
- 主显示器是高 DPI 高缩放设备；窄宽度缩放已实现，但尚未在该显示器上重新截图验证。

## 4. 运行方式

浏览器：

```powershell
pnpm dev
# 正式界面：http://127.0.0.1:5173/formal.html
# 测试 UI：http://127.0.0.1:5173/
```

VS Code（要求 `^1.150.0`，当前宿主 1.151.1）：

```powershell
pnpm build
# 开发运行：在 VS Code 中打开本目录后按 F5

# 打包并安装到本机 VS Code
pnpm package:vsix
code --install-extension artifacts\text-creation-input-stack.vsix --force
```

配置：

```json
"textCreationInputStack.configPath": ".vscode/text-input-stack.json"
```

没有工作区配置文件时使用空配置。本仓库的 `.vscode/text-input-stack.json` 是演示样例。配置文件可在保存后自动重载。

## 5. 关键架构与文件

```text
src/kernel/                    唯一业务状态源
src/projection/formalView.ts   FormalView 快照
src/projection/editorModel.ts  token/gap、命中、围栏、光标显示模型
src/projection/candidatePack.ts 候选槽位打包
src/bridge/kernelCommands.ts   UI 命令 → 内核方法
src/ui/formal/                 正式 UI
src/ui/formal/app.ts           FormalUi / mountFormalUi
src/ui/formal/editor/          EditorSurface、DOM/选区映射
src/ui/formal/components/      候选、控件、菜单
src/ui/formal/layout/          布局指标、缩放、分隔条
src/ui/formal/bridge/          KernelClient、本地客户端、VS Code 桥
src/extension/                 VS Code 宿主
src/extension/formalSessionHost.ts 会话、命令队列、目标提交
src/extension/targetEditorTracker.ts 最后活跃编辑器/选区
src/extension/replacementConfigLoader.ts 配置读取与热重载
src/extension/formalWebviewProvider.ts Webview HTML/CSP/资产
src/extension/extension.ts     激活与注册
formal.html                    正式浏览器入口
index.html                     原测试 UI 入口
```

数据流：

```text
DOM/输入事件 → KernelClient.send(command)
  → LocalKernelClient 或 VS Code 宿主 applyKernelCommand
  → InputStackSession 唯一状态
  → createFormalView
  → Webview render(FormalView)
  → EditorModel、候选队列、控制组件
```

## 6. 设计未完全指定、当前已采用的默认实现

这些不是冻结契约，下一阶段可确认后调整；不要误以为它们已被用户最终敲定：

1. **正式编辑器**：受控 `contenteditable`，组合态使用原生输入法。
2. **配置来源**：工作区 `.vscode/text-input-stack.json`，设置项可改路径；缺失时为空配置。
3. **更多菜单**：Token/字符编辑、提交追加尾随换行、清空输入帧；用户已决定后续入口下一把再考虑，本轮不继续投入。
4. **高谬箭头菜单**：低误模式、高谬模式，以及 Backspace 套件（Token 边界 / 字符 / 范围覆写）。
5. **候选选中态**：细白描边/浅色底；D 徽标目前只出现在 A 行。
6. **D 状态**：`D = 未设置` 或 `D = 某字`。
7. **窄面板**：控制组换行，`function-panel` 宽度低于 960px 时回收控制区左右内边距；宽度低于 760px 时整窗等比缩小，逻辑宽度保持 760px，逻辑高度按比例扩展以填满视口。用户已明确不采用横向滚动/更小逻辑宽度路线。
8. **主题**：固定样张深色，不跟随 VS Code 主题。
9. **光标**：原生光标 + `caret-color`，没有自绘光晕。
10. **编辑器溢出**：内部滚动并跟随完整行框。

## 7. 仍未实现/待冻结

### 7.1 高谬处理窗口的当前状态

已实现（V1.1 增补，见 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)）：

- 活动窗口状态、窗口起点到帧尾的显示范围；
- Backspace 套件：默认 Token 边界，全局可切换字符或范围覆写；高谬箭头菜单提供三项单选；
- 范围覆写套件下，第一次折叠 Backspace 把整窗标为旧稿并回到窗口起点；
- Y1：范围覆写套件下，首次 ←/→ 跳到窗口左/右端并记住保留侧，后续移动边界；左端可退出窗口，右端不再退出；Backspace 按保留侧标记另一侧；
- 方向键退出不对称：左方向键可从窗口左侧退出，右方向键绝不退出；窗口内 Space 结算并退出（保留映射后的光标位置）；
- 新字逐字消耗旧稿，超过旧稿长度仍留在窗口；
- 在窗口起点之前产生文本输入时结算窗口并继续处理输入；
- Enter、Space、左方向键左越界、窗口外输入或切换低谬模式结束窗口，丢弃未覆写旧稿；
- 窗口结束时单步撤销恢复旧稿与窗口状态；旧稿扫描清理；
- 旧稿范围投影与低饱和红横线覆盖层。
- 旧稿正文低对比度（CSS Custom Highlight API，不支持时回退普通正文颜色）与旧稿 token 下划线减弱。

仍未实现：

- 真实微软拼音与 VS Code 宿主复测。

鼠标移动、离开与失焦不结束窗口；窗口由 Enter、窗口内 Space、左方向键越出左边界、窗口外实际文本输入、显式切换低谬模式等路径结算。右方向键到达右端后不结束窗口。

### 7.2 其他待收口项

- 真实微软拼音的手工验证；自动验证仅为 CDP 模拟组合事件。
- 真实 VS Code 宿主复测：两阶段提交成功/失败/重复提交、760px 宽度缩放、Space/方向键窗口退出。宿主提交逻辑已有模拟测试，真实 host 仍待复测。
- 菜单最终内容、D 徽标是否扩展到所有别名行、候选选中态的最终视觉。用户已决定“更多”菜单的后续入口下一把再考虑。
- 自定义光标光晕。
- 主题跟随 VS Code。
- 候选区过长候选溢出边界：用户已决定下一版修正。
- 别名默认 D 的显式清除、更早命中切换、替换后重新命中、全量扫描性能等 V1.1 体验项。
- 扩展开发宿主日志仍有一条 VS Code 的 `webview without a content security policy` 提示；实际 Webview 内容已注入 CSP meta，资源加载和交互正常，触发时序尚未定位。它只在 Extension Development Host 的开发日志中出现。

## 8. 下一阶段建议

下一阶段建议：

1. 真实微软拼音手工验证与真实 VS Code 宿主复测，重点覆盖提交失败保留帧、重复 Enter 被拒、窄宽度缩放、Space/方向键退出。
2. 用户已排期项：下一把再考虑“更多”入口；下一版修正候选区溢出边界。
3. 视需要处理 D 显式清除、更早命中切换、主题/光标光晕；随后进入 quick suggest、标记/书签等 Backlog。

当前验证状态：5 个测试文件、87 项测试、`pnpm check`、两个浏览器冒烟均通过；真实输入法与真实宿主尚未复测。

## 9. 约束提醒

- `CONTRACT.md` v1.0 是行为依据，不能为了界面方便回滚或改写业务规则。
- 已定 UI 不重开；只处理真正的结构冲突。
- 正式 UI 不得重新实现 tokenize、扫描、候选、别名、围栏判断。
- 视觉分词等 V1.1 扩展已明确记录，不要假称 V1.0 原本包含它。
- 保留根目录 `index.html` 测试 UI。
- 保留旧设计稿，不覆盖样张。
- 当前目录不是 Git 仓库；没有可利用的版本历史。

## 10. 本轮结束状态

- 最新完整检查：`pnpm check` 通过，5 个测试文件、87 项测试；Webview 与扩展宿主产物已重新构建到 `dist/`。
- `node scripts/formal-ui-smoke.mjs` 与 `node scripts/ui-smoke.mjs` 均通过。
- 旧稿视觉、方向键/Space 退出、宽度缩放、两阶段提交与对应测试均已完成；真实微软拼音与真实 VS Code 宿主复测仍待执行。
- 没有遗留后台任务；Vite 开发服务器已关闭。
- 测试用 VS Code 窗口已关闭，临时验证目录已清理。
- 测试过程中误生成的根目录临时文件已删除。
