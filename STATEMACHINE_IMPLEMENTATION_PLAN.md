# 目标状态机实现与迁移计划

> 状态：实现阶段计划， 起。代码冻结已在状态机实现范围内解除； 起第一阶段默认切换完成：浏览器开发页与 VS Code 扩展默认使用新状态机，旧 `InputStackSession` 保留为回退路径。
> 目标：按 [EVENT_DISPATCHER.md](EVENT_DISPATCHER.md)、[STATE_MACHINE.md](STATE_MACHINE.md)、[D4_FLAT_MODEL.md](D4_FLAT_MODEL.md) 分阶段建立新内核，不一次性破坏现有 V1/V1.1 行为。

## 1. 当前基线

- 旧内核：`src/kernel/session.ts`，现有 V1/V1.1 行为；旧测试 87 个。
- 新已实现：`src/kernel/eventDispatcher.ts`，`tests/event-dispatcher.test.ts`（13 个测试）。
- 新已实现：`src/kernel/stateRuntime.ts`、`src/kernel/stateHandlers.ts`，`tests/state-runtime.test.ts`（156 个测试）。
- 兼容投影 v0：`src/projection/stateView.ts`、`src/projection/stateCard.ts`，`tests/state-view.test.ts`（8 个测试）。
- 兼容命令/客户端 v0：`src/bridge/stateKernelCommands.ts`、`src/ui/formal/bridge/stateKernelClient.ts`，`tests/state-kernel-client.test.ts`（9 个测试）。
- 并行宿主 v0：`src/extension/stateSessionHost.ts`，`tests/state-session-host.test.ts`（6 个测试，含空帧换行与宿主剪贴板复制）。
- Headless UI 冒烟：`tests/state-ui-smoke.test.ts`（2 个测试：普通编辑/候选/撤销/提交链路；高谬围栏/窗口/finalize/哨兵提交链路）。
- 真实浏览器并行 UI 冒烟：`scripts/state-formal-smoke.mjs`（`pnpm smoke:state-formal`；Edge headless + `formal.html?kernel=next`；覆盖真实 contenteditable 输入、候选 DOM、E Enter 退出、提交、高谬 fence/window/finalize/sentinel、窗口内候选替换、CDP IME 组合、range-overwrite 旧稿消耗/结算、Y1 边界退出、字符模式窗口旧稿、字符模式高谬自动围栏、窗口 T 尾部输入、鼠标拖选/选区替换/Ctrl+C/Ctrl+V、E 内实时下划线、末尾标点删除、高谬多元素结算）。
- 兼容分词桥：`StateRuntime.retokenize` 复用现有 tokenizer；`createStateFormalView` 投影 markers/保护标记。
- 兼容扫描桥：`StateRuntime` 的 matches/候选队列/别名默认/候选选择/候选替换/右键替换；`tests/state-scanning.test.ts`（8 个测试）；投影 hits/queue 使用真实扫描数据。
- VS Code 扩展宿主/真实目标编辑器冒烟：`scripts/vscode-host-smoke.mjs`（分别以 `next` 与 `legacy` 内核激活真实 VS Code；`next` 走 StateRuntime+StateSessionHost 提交到真实文本编辑器，`legacy` 回归旧路径；内核通过 `textCreationInputStack.kernel` 选择，默认 legacy）。
- VS Code 内嵌 Webview 端到端冒烟：`scripts/vscode-webview-smoke.mjs`（远程调试 + Playwright 驱动真实 VS Code；命令面板打开输入栈 → 定位 `vscode-webview://` iframe → 键入 `你好` → clean-tail 一次 Enter → 自动保存的真实 `target.txt` 收到 `你好` + 换行 → Webview 清帧）。`pnpm smoke:vscode` 会构建后依次运行 host 与 webview 两项；`pnpm smoke:vscode-webview` 可单独运行 Webview 项。
- 业务场景 E2E：`scripts/scenario-e2e.mjs`（`pnpm scenario:e2e`）：高谬 token-boundary 删除、Y1 字符移动、普通→高谬切换即时退出 E/重建容器、键盘/鼠标视觉 token E→T（含冻结 E 内点击 gap/另一 token）、尾部固定保护与四字保护块逐字回跳（18 汉字逐个 ArrowLeft 的 S10，光标 18→17→16→15→14→6→0）、T 右移跳过单/多符号 gap 落到 next token 首（S11 报告中的 25 字逗号文本、S12 `你好，，你好`）、clean-tail/空帧 Enter、状态卡片复制（VS Code 宿主剪贴板）；输出状态卡片 JSONL 到 `artifacts/`。
- 调试状态卡片：`src/projection/stateCard.ts`；浏览器 `window.__stateFormalDev.getStateCard`；VS Code 扩展 `textCreationInputStack.stateCardPath`（默认 `.vscode/text-input-stack-state.jsonl`）逐命令追加；VS Code Webview 冒烟验证状态卡片内容。
- 红队审计：`scripts/adversarial-e2e.mjs`（`pnpm adversarial:e2e`）：15 个恶意场景族 + 160 步 fuzz；无 TRAP，1 条 NOTE；评估见 [ADVERSARIAL_REVIEW.md](ADVERSARIAL_REVIEW.md)。
- 全量验证：`pnpm check`（typecheck + 289 个测试 + build）通过；`pnpm scenario:e2e`、`pnpm adversarial:e2e`、`pnpm smoke:state-formal`、`pnpm smoke:vscode` 通过。
- 当前 `StateRuntime` 已接入文本编辑、扫描、撤销、模式/字符模式、高谬窗口旧稿/Y1、E 退出自动重分词与真实浏览器并行 UI；仍未达到完整等价：最终 tokenizer/保护容器、选区代理/跨容器拖选、T 组内焦点维护等仍待补。
- 第一阶段默认切换已完成：浏览器开发页与 VS Code 扩展默认使用新状态机；`legacy` 回退保留（`formal.html?kernel=legacy`、设置 `textCreationInputStack.kernel="legacy"`）。剩余增强/人工验收见 P4。

## 2. 兼容策略

1. **并行模块**：新状态机放在 `src/kernel/state/` 或独立文件；旧 `session.ts` 不改写为半成品。
2. **适配层**：新内核稳定后，由 adapter 将旧 UI/extension 的 commands 转发到新内核；切换前保持旧实现可运行。
3. **回归门禁**：旧 `tests/kernel.test.ts`、UI/宿主测试始终通过；新内核逐步增加等价测试。
4. **差异测试**：对 tokenize、扫描、替换、撤销、高谬窗口等重叠行为做新旧结果对比；不一致时先停下确认语义。
5. **不双真源**：新内核集成后，UI/扩展不得同时持有两套业务状态；只保留一个 Session 真源。
6. **分阶段迁移**：每阶段可独立回滚；旧路径保留到对应功能完全等价。

## 3. 阶段

### P0：EventDispatcher（已完成）

- 通用 `EventDispatcher`、优先级带、HandlerId tie-break、active 快照、handoff、fail-soft、trace；
- 单元测试 13 个；
- 尚未有任何窗口/哨兵/容器 handler。

### P1：容器与 T/E 骨架（进行中）

- 已完成：`src/kernel/stateRuntime.ts`；
  - `StateElement`、`StateContainer`、`ElementFocus`、`StateRuntime`；
  - Frame 字符串 + Element Range、无显式 owner；
  - T/E 模式、active container、焦点；
  - 默认 `fall_E` 策略（全局开关、token 首判定、gap/非 token 不替换、自定义 container ops 覆盖）；
  - `exit_T` 数据安全 hook、鼠标 E→T、E 焦点退出；
  - 12 个基础单元测试 + 7 个事件分发集成测试 + 10 个 sentinel/window 测试 + 7 个文本编辑测试 + 9 个提交归属/事务测试 + 5 个 E 内编辑键测试 + 2 个 Selection 测试 + 15 个 adopt-text/语义测试 + 4 个 T 导航测试 + 6 个 T 删除测试 + 6 个选区移动/删除测试 + 4 个 undo/redo 测试 + 4 个 retokenize 测试 + 5 个模式/帧控制测试 + 3 个 backspace suite 测试 + 4 个 gap ops/leave-fence 测试 + 6 个字符模式测试 + 2 个 E Space/Enter 测试 + 5 个高谬旧稿/Y1/range-overwrite 测试 + 2 个 E 退出重分词测试 + 1 个窗口内候选替换测试 + 2 个字符模式窗口旧稿/Y1 测试 + 1 个窗口 T 尾部输入测试 + 1 个 T 组内 Enter 测试 + 1 个 T 选区替换不二次 fall_E 测试 + 3 个字符模式高谬自动围栏测试 + 1 个高谬多元素结算测试 + 1 个尾随 gap 删除测试 + 6 个高谬套件/Y1/模式切换测试 + 10 个 clean-tail/空帧/高谬围栏/鼠标 setSelectionFromUI 测试 + 6 个尾部固定保护/保护块字符级回跳/视觉 token E 边界测试 + 2 个 T 右移跳过单/多符号 gap 测试 + 3 个保护区内夹 gap 逐字/尾部与纯 gap 右移测试（共 156 个），覆盖 active container/T default、T/E 鼠标切换、哨兵链、Space handoff、Enter finalize、window 重入 E、E 文本插入、T 文本进入、token 首替换、开关关闭、帧尾新建 token、gap 插入、普通帧尾提交、高谬哨兵提交、窗口 finalize 不提交、begin/finish/cancel、pending 锁、空帧/活跃 fence 拒绝、尾随换行、finish 清帧与高谬保留哨兵、焦点内 Backspace/Delete/方向键、非 BMP 删除、选区规范化、E 焦点内 adopt、T 光标纯插入经 fall_E、T 选区替换/删除、重复字符歧义、高谬 E 编辑、高谬 T 帧尾开围栏、T 右 1/左 4 token 移动、跳过 gap、E 边缘方向键隐式退出与 handoff、T Backspace gap shortcut、T 单位删除、T Delete gap/token、E 边界删除退出、T Shift 选区、E Shift 选区、E 边界 Shift 交接、T/E 选区删除、非 Shift 折叠选区、undo/redo、新编辑清 redo、finish 清历史、retokenize/保护标记/哨兵保留/fence 拒绝、errorMode 切换、clearFrame、尾随换行切换、字符模式插入/删除/按字符选区/鼠标/直接 adopt/切模式 exit_T、normal Space 文本输入、E 内 Space、clean-tail 一次 Enter 提交（E/T 均适用）、非末尾 Enter 只定位帧尾、空帧/高谬空帧/字符空帧换行、选区非 clean tail、高谬 open fence 第一次关闭第二次提交、鼠标 setSelectionFromUI 离开/留在 E 焦点、高谬旧稿标记/消耗/结算、Space 退出映射光标、Y1 左右边界/退出/撤销恢复；
  - `StateRuntime.dispatch` 已接入 EventDispatcher；优先级 0/1/2/3 handler 的骨架均已实现；
  - 高谬骨架：使用哨兵生成 open fence + 新哨兵；T 帧尾 Space 经哨兵 handoff 给 window/fence handler；Space 将 open fence 转为 window；Enter 显式 finalize 为 window-group；窗口内 token 可经通用 T default/E 路径重新进入 E。
- 尚未完成：目标 tokenizer/保护容器重构、选区代理容器、跨容器/Shift 鼠标拖选、缺口选区、撤销事务边界对齐、T 组内焦点维护、物理 IME 人工验收、legacy 回退移除评估。
- 仍需先确认：T 组边界/gap/焦点失效细节（见状态机第 11 节）。

### P2：哨兵与高谬 handler（骨架进行中）

- 已完成：tail sentinel、window/fence control、active container、T default handlers 的基础实现；
- 已完成：T 帧尾哨兵先收、哨兵 handoff 到 window/fence、open fence→window、哨兵使用生成新哨兵；
- 已完成：Enter 显式 finalize（退出 E、exit_T、转 window-group）、窗口内 token 经通用 E 入口重新进入 E；
- 已完成：普通模式 T default 帧尾提交、高谬模式 sentinel-only 提交、window 活跃时 Enter 先 finalize 不提交；提交暂存 `lastCommit`，尚未插入宿主；
- 已完成：window 旧稿/Y1、range-overwrite 标记/消耗/结算、Space/Enter 结算、非 Y1 左端退出、窗口内 E 编辑、left/right Space/Enter 门控、窗口内候选替换（不重分词、调整元素/旧稿范围并保持窗口/E）、字符模式旧稿/Y1（逐码点消耗、冻结 tokenization 下元素覆盖插入文本）、字符模式高谬自动围栏（adopt 与直接 text-input 两路，保持 T）、窗口 T 尾部输入（窗口内隐式进入 E，不新建窗口外容器；adopt 与直接 text-input 两路）；旧稿与 Y1 状态进快照/投影；
- 已完成：T Enter 在非提交位置（含组内/高谬非尾）定位帧末且不提交；
- 尚未完成：T 组内焦点维护、宿主提交接口；
- 高谬事件矩阵仍需补全后再接入完整窗口行为。

### P3：编辑能力接入（文本编辑骨架进行中）

- 已完成骨架：文本插入、token 首 fall_E 替换、帧尾新建 token 容器、gap 插入、Range 同步、E 内 Backspace/Delete/方向键（焦点内单码点；边界会 exit_T 后按 T 规则处理）、T 右 1/左 4 token 导航（跳过 gap）、T Backspace/Delete（gap shortcut 走 gap.ops.delete_unit（可覆盖），token 单位删除）、T Shift 1-token 选区、E 字符 Shift 选区、T/E 选区删除、T 选区 adopt 替换/删除（一个 undo 步）、leaveFence（仅取消 open fence）；
- 已完成：文本快照式 undo/redo（文本、容器/元素、模式、active/focus、选区；文本编辑与 adopt 记录，finish 清历史）；投影 canUndo/canRedo 与适配 undo/redo；`setErrorMode`（低/高、哨兵维护、高→低 finalize window）、`setAppendTrailingNewline`、`clearFrame`、`setBackspaceSuite`（character 按字符；token-boundary 走 gap/token；range-overwrite 窗口旧稿/Y1/结算）；`setEditMode`（character 独立字符模式：直接字符编辑、立即重分词/扫描、不进入 E）；普通 E 退出默认自动重分词（`retokenizeOnExit`，可关闭；fence/window 内保持冻结）；
- 已完成兼容分词桥：`StateRuntime.retokenize` 复用现有 tokenizer；投影 markers 与保护标记；
- 已完成兼容扫描桥：matches/候选队列/别名默认/候选选择/`setConfig`/候选替换/右键替换（普通/无 fence；active fence 拒绝）；
- 已完成：T 选区替换不再二次 fall_E；真实浏览器鼠标拖选相邻 token、Ctrl+C/Ctrl+V 原生剪贴板经 adopt 路径验证；
- 尚未完成：最终 tokenizer/保护容器重构（E 退出已复用现有 tokenizer 自动重分词；fence/window 内冻结）、window finalize 等无文本状态变化的撤销事务、选区代理容器、跨容器/Shift 鼠标拖选、缺口选区、高谬窗口状态卡；
- 旧行为回归与差异测试；
- 需要时再安装 `jieba-wasm`（先验证）。

### P4：UI/宿主迁移

- 已完成：`FormalView` 兼容投影 v0（`src/projection/stateView.ts`）；`KernelCommand` 适配层 v0（`src/bridge/stateKernelCommands.ts`）；并行 `StateKernelClient`（`src/ui/formal/bridge/stateKernelClient.ts`）；提交事务与并行宿主 `StateSessionHost`；
- 已完成：headless UI 冒烟；真实浏览器（Edge headless）并行 UI 冒烟（默认 `next`，普通编辑/候选/提交 + 高谬 fence/window/finalize/sentinel + CDP IME 组合 + range-overwrite 旧稿 + Y1）；`KernelCommand` 全部命令均有适配 case；
- 已完成：真实 VS Code 扩展宿主激活 + 真实目标编辑器提交冒烟（`next` 与 `legacy`）；真实 VS Code 内嵌 Webview DOM → clean-tail 一次 Enter → 真实目标编辑器文件的端到端冒烟；`next` 连续两次出栈、空帧换行与 CRLF 光标跟随断言；`textCreationInputStack.kernel` 默认 `next`，`legacy` 保留回退；
- 已完成：第一阶段默认路径切换（浏览器开发页 + VS Code 扩展）；`legacy` 保留回退；
- 用户确认的第一阶段切换口径：保护容器/选区代理/T 组内焦点按当前实现；物理微软拼音后续人工补验；默认切 `next`，`legacy` 保留回退；
- 尚未开始：物理微软拼音/长 IME 人工验收、最终 tokenizer/保护容器与选区代理/T 组内焦点增强、`legacy` 回退移除评估；
- 旧 V1/V1.1 实现保留为回退，直到第二阶段增强与人工验收完成；
- 已验证：`pnpm check`、`pnpm smoke:state-formal`（默认 next）、`pnpm smoke:formal`（`?kernel=legacy`）、`pnpm smoke:vscode`（host next/legacy + Webview 默认 next）。

### P5：清理

- 旧路径通过 feature flag/默认切换完成迁移后删除；
- 更新所有历史文档状态；
- 目标模型测试成为主回归。

## 4. 当前风险

- 目标模型仍有未定分支（T 组内 gapped focus、window 事件完整矩阵、保护/选区细节）；
- 旧高谬实现依赖字符串/范围，迁移成本高；
- 新 dispatcher 目前只是基础层，不能证明新状态机已正确；
- 真实 IME/VS Code 宿主验证尚未做；
- 任何阶段出现业务语义冲突，先停下确认，不要用新代码悄悄改变旧行为。

## 5. 当前验证

最近一次：`pnpm check` 全通过；测试 6 文件 / 100 个。
