# 正式 UI 与新状态机兼容审计

> 状态：审计结论，。目标：**UI 视觉/布局设计保持不变**；只在新内核确实无法提供某项功能时，才向用户提出 UI 调整。
> 关系：[FRONTEND_IMPLEMENTATION_PLAN.md](FRONTEND_IMPLEMENTATION_PLAN.md)、[STATEMACHINE_IMPLEMENTATION_PLAN.md](STATEMACHINE_IMPLEMENTATION_PLAN.md)、[PROJECT_STATUS.md](PROJECT_STATUS.md)。

## 1. 结论

1. **视觉设计不需要改**：现有正式 UI 的布局、编辑器外观、候选队列、控制组、菜单、分隔条可以保留；本轮切换未改动任何视觉/布局文件。
2. **已完成第一阶段默认切换**：浏览器开发页与 VS Code 扩展的默认内核已切为 `next`（`StateRuntime` + `StateKernelClient`/`StateSessionHost`）；`legacy` 通过 `formal.html?kernel=legacy` 或设置 `textCreationInputStack.kernel = "legacy"` 保留回退。切换口径已经用户确认：保护容器/选区代理容器/T 组内焦点按当前实现作为第一阶段口径；物理微软拼音后续人工补验。
3. **UI 连接层、投影层、宿主与提交事务已补齐**：`StateKernelClient`、`StateSessionHost`、`stateKernelCommands`、`createStateFormalView`、`StateRuntime` 均已接入；浏览器与真实 VS Code Webview 均能驱动同一正式 UI 并将提交写入真实目标编辑器。
4. **原生输入 adopt-text 已实现兼容入口**：支持普通 T/E、T 选区替换/删除、字符模式、高谬旧稿/Y1、窗口候选替换、窗口 T 尾部输入等；剩余选区代理/跨容器拖选等见下文。
5. **旧内核保留为回退而非默认**：在最终 tokenizer/保护容器、选区代理容器、T 组内焦点、物理 IME 人工验收完成前，不删除 `legacy`；发现回归可随时切回。

## 2. 现有 UI 契约

正式 UI 目前不是直接调用 `InputStackSession`，而是通过：

- `KernelClient`（`src/ui/formal/bridge/kernelClient.ts`）
  - `getInitialView`
  - `subscribe(listener)`
  - `send(command: KernelCommand)`
- `KernelCommand`：`adopt-text`、`set-selection`、`move`、`insert-text`、`delete-backward`、`delete-forward`、`select-next-candidate`、`confirm-replacement`、`right-click-match`、`persist-alias-default`、`press-enter`、`press-space`、`leave-fence`、`undo`、`redo`、`clear-frame`、`set-error-mode`、`set-edit-mode`、`set-backspace-suite`、`set-append-trailing-newline`、`set-config`。
- `FormalView`（`src/projection/formalView.ts`）：`state`、`tokens`、`gaps`、`markers`、`queue`、`fenceRange`、`oldDraftRanges`、`cursorInFence`。
- 编辑器是受控 `contenteditable`：原生输入/粘贴后读取文本与选区，发送 `adopt-text`；组合态期间不写内核、不重绘。
- 宿主提交：`FormalSessionHost` 使用 `beginCommit`/`finishCommit`/`cancelCommit`、目标编辑器写入、`commitPending` 重复提交保护、`appendTrailingNewline`、`insertedText`。

只要新内核补齐这些语义并提供一个适配层，现有 UI 组件和视觉设计可以保持不动。

## 3. 功能兼容矩阵

| UI 功能 | 现有依赖 | 新内核当前状态 | UI 设计需要改吗？ |
|---|---|---|---|
| token / gap 视觉分词、下划线、保护字符 | `getTokens`、`Token.forcedByProtection` | **部分**：已加兼容 `StateRuntime.retokenize`（复用现有 tokenizer；普通/高谬无 fence 时）；可重建 token/gap 容器并映射 `forcedByProtection`；投影 `FormalView` 已输出 token/gap/markers；但尚未自动重分词、未替换为最终保护容器模型、高谬 active fence 时拒绝 | 不需要；需接自动重分词与最终 tokenizer |
| 命中底纹、候选队列 A/B/C、↑ 选候选、↓ 替换、右键菜单 | 扫描、候选队列、`selectNextCandidate`、`confirmReplacement`、`rightClickMatch` | **部分**：兼容扫描、候选队列、`selectNextCandidate`、`setConfig`、`confirmReplacement`、`rightClickMatch` 已实现；替换后按旧规则移除当前命中、平移其余匹配、尽量恢复 E 焦点，并做一次兼容重分词；高谬 active fence/window 下拒绝候选替换；未接选区代理/高谬窗口替换 | 不需要；需补高谬窗口替换与冒烟 |
| 别名 D 默认值 / `persist-alias-default` | 别名配置与状态 | **部分**：候选循环、`aliasDefault`、`persist-alias-default`、右键别名替换已实现；高谬窗口路径未覆盖 | 不需要 |
| markers / bookmarks 显示 | `getMarkers`、`FormalView.markers` | **部分**：`createStateFormalView` 用现有 `findMarkers` 从文本投影 markers；新内核尚未把 markers 纳入编辑/容器模型 | 不需要；需补内核 markers |
| 高谬 window/fence 底纹、旧稿删除线、`cursorInFence` | `fenceRange`、`oldDraftRanges`、Y1/window 状态 | **部分**：有 fence/window 生命周期骨架；无旧稿/Y1、无 UI 投影 | 不需要；需补高谬和投影 |
| 原生输入法组合态、普通输入、粘贴 | `adopt-text`、`set-selection`、DOM 选区同步 | **部分**：已有 `adoptTextFromUI`；支持同文本选区、普通模式 T 光标处纯插入（经 T default/fall_E）、普通模式 T 选区替换/删除（先删选区，再按 T 输入；一个 undo 步）、E 焦点内单次编辑/选区替换、高谬 E 内编辑、高谬窗口旧稿消耗（range-overwrite）、高谬 T 帧尾首字符开围栏、高谬窗口 T 尾部输入（隐式进入窗口内 E，不新建窗口外容器）；高谬 T 选区替换、高谬窗口跨元素选区、非纯插入的 T 编辑、跨焦点编辑仍明确拒绝 | 不需要视觉改动；需继续补齐跨容器与重分词路径 |
| 鼠标点击定位、鼠标选区、Shift+方向键选区、复制粘贴 | `set-selection`、`move`、`adopt-text`、选区状态 | **部分**：已有 `cursor` + `selectionAnchor`/`setSelection`/`getSelectionRange`；已实现 T Shift 每次 1 token 扩展、E 内按字符 Shift 扩展（越出焦点先 exit_T 再由 T 接管）、T/E 选区 Backspace/Delete 先删选区、T 选区替换/删除；真实浏览器已验证鼠标拖选相邻 token 同步内核选区、T 选区替换不再触发第二次 fall_E、Ctrl+C/Ctrl+V 原生剪贴板经 adopt 路径；仍无选区代理容器、跨容器/Shift 鼠标拖选、缺口选区 | 不需要视觉改动；需补 selection 代理与跨容器选区 |
| T 模式方向键 token 导航、T Backspace/Delete、跨 token 移动 | `move`、`delete-backward`、`delete-forward` | **部分**：T 光标已可按 token 单位移动（左 4；右 1 的落点为下一个 token 的**起点**，跳过任意长度非空 gap（单符号/多符号）；从 gap 内或 gap 前 token 起点按 → 都落到 gap 后 token 首，不再落前一个 token 尾部；最后一个 token 到其尾部；组子 token 逐个计）；T Backspace/Delete 已实现 gap 单字符删除与 token 单位删除；E 边缘方向键/Backspace/Delete 会先 exit_T 再按 T 规则处理；T Shift 选区与 T 选区删除/替换（不再二次 fall_E）已实现；T Enter 非提交位置会定位帧末（含组内/高谬非尾）且不提交；T 组内焦点维护尚未单独建模 | 不需要；需补 T 组内焦点与选区代理 |
| E 内字符编辑、token 首替换、E→T 鼠标退出 | 现有前两项与 T/E 鼠标规则 | **已按视觉 token 边界修复**：普通 token E 即使运行时仍是一个覆盖整段文本的冻结元素，也以当前 tokenizer 的视觉 token 作为编辑/退出单位（`editTokenRange`）：方向键在 token 内按字符移动、到边界先 `exit_T` 进入 T 再按 T 规则移动；Backspace/Delete 在视觉 token 边界先进入 T 再走 T 删除；鼠标 `mouse-press` + `setSelectionFromUI` 在点击 gap/另一视觉 token 时离开 E，T 点击 token 进入 E；拖选保持 T。`S5`/`S6`/`S9`/`S10` 覆盖。普通模式保护改为**帧尾固定**：最后最多四个可保护字符固定为单字符 token，只有这四个字不显示下划线；并且这四个受保护字符组成一个**字符级 E 编辑块**（`editTokenRange` 扩展到整个保护块；**不要求四个字相邻，中间夹 gap 时内部 gap 也整体逐字穿过**），四个字全部可逐字 ←/→ 回跳，直到到达保护块边界才离开 E 进入 T；移动光标不再动态改写下划线。高谬 fence/window E 仍保持冻结容器规则 | 不需要 |
| 撤销/重做与 `canUndo`/`canRedo` | 旧内核撤销栈 | **部分**：StateRuntime 已有快照式 undo/redo（文本、容器/元素、模式、active/focus、选区、matches/focus/候选、高谬窗口旧稿/Y1）；文本变化事件与 adopt 记录为一个 undo 步，纯选区/导航不记录，finishCommit 清历史；旧稿标记（文本未变但状态变）强制记录，窗口 finalize 删除旧稿恢复窗口/旧稿状态；模式切换（setErrorMode）清历史；投影与适配 undo/redo 已接通；仍未覆盖 window finalize 等无文本状态变化的独立事务、选区代理 | 不需要；需补剩余状态事务 |
| 低误/高谬模式切换、按 Token/按字符编辑、Backspace 套件、追加换行、清空帧 | `set-error-mode`、`set-edit-mode`、`set-backspace-suite`、`set-append-trailing-newline`、`clear-frame` | **部分**：`set-error-mode`（高→低会 finalize 活动 window 并移除哨兵；低→高补哨兵；清历史；任一方向切换都先立即退出 E，再按新模式 tokenizer 重建整个帧，普通模式保护 token 不再泄漏到高谬）、`set-append-trailing-newline`、`clear-frame`（pending commit 时拒绝）、`set-backspace-suite` 已实现并修正为套件独立于 editMode：token-boundary 在高谬窗口/E 内用 tokenizer token 单元删除（不再等同删字符），character 按字符，range-overwrite 窗口内标记旧稿、其他上下文回退当前编辑模式普通删除；`set-edit-mode`（character 独立字符模式、自动高谬围栏、旧稿/Y1 等）已实现 | 不需要；显式 UI 模式指示器待设计；最终 tokenizer 待补 |
| 提交前状态、重复提交保护、目标编辑器失败保帧、`insertedText`、尾随换行 | `beginCommit`/`beginEnterCommit`/`finishCommit`/`cancelCommit`、`commitPending`、`insertedText` | **已接入默认路径**：StateRuntime 提供 `beginCommit`（非空普通提交）与 `beginEnterCommit`（clean-tail 一次 Enter；空帧强制 `"\n"`，忽略尾随换行开关）；`canCommitOnEnter` 要求选区折叠、光标在帧尾、无活动 fence/window、非 pending；E 内 clean-tail 提交先走 `exitToT("explicit")`；`StateSessionHost.willCommit` 与 `beginEnterCommit` 对齐（空帧也经宿主事务写入目标）；`StateKernelClient` 暴露 commit 控制；repeat-commit 仍由 pending 锁拒绝 | 不需要；显式 UI 模式指示器待设计 |
| 普通帧尾提交、高谬 sentinel-only 提交、window finalize 不提交 | `press-enter` | **内核骨架已实现**，但未暴露给 UI/宿主 | 不需要；需适配 |
| 配置加载、markers/bookmarks、高谬窗口完整 T 行为、leave-fence | `set-config`、`getMarkers`、`leaveFence` 等 | **部分**：`set-config` 已接兼容扫描；markers 由投影用现有 `findMarkers` 从文本计算；`leaveFence` 只取消 open fence；高谬窗口已实现 Space/Enter 结算、左端退出、旧稿/Y1、窗口内候选替换、字符模式旧稿/Y1、窗口 T 尾部原生输入（窗口内隐式进入 E，保留围栏容器）；窗口/开放围栏结算后转为真正的多元素 `window-group`（内部按 token/gap 元素拆分，T 按 token 子元素逐个计数，不再是一整条下划线）；`retokenize` 保留 group/window-group 身份并在组内重新分词；T Backspace 在末尾先删尾随 gap 标点，再删前一个 token；高谬 token-boundary 在窗口 E 内也按 tokenizer token 删除；Y1 首次方向键跳端点，后续方向键按字符移动；T Enter 非提交位置定位帧末已实现 | 不需要；需补最终 tokenizer、T 组内焦点与 Y1 重复触发新功能 |

**结论：视觉设计不需要改，但当前新内核没有达到 UI 功能兼容；直接切换会让大量功能不可用。**

## 4. 关键缺口：原生输入 adopt-text

现有 UI 的输入不是纯键盘事件模型：

- `contenteditable` 中浏览器先完成输入/IME 组合/粘贴；
- 之后 UI 读取完整文本和选区，发送 `adopt-text`；
- 内核需要把外部文本变化接纳为权威状态，并返回新的扫描/容器/选区结果。

新内核目前只接受：

- `text-input`：在焦点元素内插入文本；
- `mouse-press`、`key-press` 等内部事件；
- 没有 `adopt-text`，没有“外部文本 + 选区 → 容器/元素/焦点/选区”的一致化入口。

在 UI 设计保持不变的前提下，可选路径：

1. **给新内核补兼容入口（推荐）**：实现 `adoptTextFromUI(text, start, end)` 等价语义，把外部文本差异映射回容器、元素、焦点、选区和高谬状态，再继续扫描/重分词。这样 UI 的 contenteditable 输入路径可以不改。
2. **改 UI 输入绑定**：把 contenteditable 的原生输入结果改成事件驱动，或让 UI 直接发送 key/text 事件。视觉可以不变，但输入行为、选中、IME、撤销同步需要重新验证，改动面较大。
3. **保留旧输入路径**：只在新内核下绕过 adopt-text，会造成新旧两套文本真源，不建议。

## 5. 建议迁移顺序

在不动视觉设计的前提下：

1. **原计划先保留旧内核为默认，再建立兼容层**；兼容层、投影与默认切换现已完成（见第 8 节），`legacy` 保留为回退；
2. **P3 功能补齐**：tokenizer/扫描/候选、保护、别名、选区、撤销、模式/配置；
3. **adopt-text 设计**：选定兼容入口或输入绑定方案，并验证 IME/粘贴/选区/重绘；
4. **高谬完整补齐**：旧稿/Y1、window T 行为、旧稿显示；`leave-fence` 仅取消 open fence，已实现；
5. **提交事务适配**：`beginCommit`/`finishCommit`/`cancelCommit`、宿主目标编辑器、重复提交保护、尾随换行；
6. **UI 切换**：先本地开发适配器和正式 UI 冒烟，再切 VS Code 宿主；旧内核保留到 parity 测试全部通过；
7. 只有确实无法映射的功能，才列出“不可用/需调整”的清单并请求用户确认，不静默隐藏。

## 6. 已确认的决策

- **UI 不改的范围**：视觉/布局设计不改；`bridge`、投影、宿主适配和必要的输入绑定代码可以改。
- **原生输入 adopt-text**：采用给新内核补 `adopt-text` 兼容入口的方案，保留现有受控 `contenteditable`/IME 输入路径，不改成纯键盘事件输入。
- **adopt-text 语义**：按目标状态机语义解释（不是纯事实同步）；T 模式的原生输入也走 T/E 文本输入规则（包括 fall_E 替换）；内核结果文本可能与浏览器当时 DOM 文本不同，UI 必须按内核结果重绘。高谬窗口路径同样需要按目标语义接入。
- **功能原则**：不静默隐藏现有 UI 功能；先补兼容层和缺口，再切换默认路径。
- 原切换顺序建议 parity-first； 经用户确认按第一阶段口径切换默认：保护容器/选区代理/T 组内焦点按当前实现，物理 IME 后续人工补验；`legacy` 保留回退。

## 7. 下一步实现入口

1. 新内核增加 Selection 状态（`cursor` + `selectionAnchor`）与 `setSelection` 语义（基础已实现，含选区规范化、边界裁剪、内部编辑清除）；
2. 设计并实现 `adoptTextFromUI(newText, start, end)` 兼容入口：外部文本与选区 → 容器/元素 Range/焦点/选区的一致化，再触发重分词与扫描；
   - 当前 v0.3 已实现：同文本选区同步；普通模式 T 光标处纯插入（复用 T default handler，token 首会触发 fall_E 替换，内核结果可与 DOM 新文本不同）；普通模式 T 选区替换/删除（先删选区；替换文本再按 T 输入处理；adopt 整体一个 undo 步，修复了内部 dispatch 重复记历史）；E 焦点内单次插入/删除/替换和焦点内选区替换；高谬 E 内编辑；高谬 T 帧尾首字符原生输入会使用哨兵开 open fence、在 fence 内建立 token 并进入 E；已知光标/选区优先于纯文本 diff；拒绝高谬 T 选区/活跃窗口输入、非纯插入的 T 编辑、焦点外编辑；拒绝时不改状态；
   - 尚未实现：高谬 window 旧稿消耗/Y1、高谬 open fence/window 后续原生输入完整路径、高谬 T 选区替换、跨容器/跨元素编辑、自动重分词；
3. 增加新内核到 `FormalView` 的投影与 `KernelCommand` 适配层；
   - `FormalView` 投影：`src/projection/stateView.ts` 的 `createStateFormalView`，从 StateRuntime 容器/元素/高谬 fence 投影出 state、tokens、gaps、fenceRange、fence/window 旧稿与 Y1、cursorInFence；markers 用现有 `findMarkers` 从文本投影；matches/queue/oldDraftRanges 使用真实 runtime 数据；
   - 兼容分词桥：`StateRuntime.retokenize` 复用现有 `tokenizeText` 重建 token/gap 容器并映射保护标记，高谬保留哨兵、active fence 时拒绝；普通 E 退出默认自动重分词（`retokenizeOnExit`），字符模式立即重分词；
   - 兼容扫描桥：复用现有 pinyin scanner；`StateRuntime` 持有 `matches`、`focusMatchId`、`candidateTargetIndex`、`aliasDefault`，提供 `rescan`、`getCandidateQueue`、`getFocusCandidateInfo`、`selectNextCandidate`、`persistAliasDefault`、`setConfig`、`confirmReplacement`、`rightClickMatch`；文本变化后自动 rescan；投影 hits/queue 已使用真实数据；候选替换在普通与高谬 window 内均可用（window 内不重分词、原地调整元素/旧稿范围）；
   - 模式/帧控制：`setErrorMode`（低/高切换、哨兵维护、高→低 finalize window、清历史）、`setAppendTrailingNewline`、`clearFrame`（pending commit 时拒绝）、`setBackspaceSuite`、`setEditMode`（character 独立字符模式）；投影 `errorMode`/`editMode`/`backspaceSuite`/`appendTrailingNewline`/`commitPending` 使用真实 runtime 设置；
   - `KernelCommand` 适配层：`src/bridge/stateKernelCommands.ts`；现有 `KernelCommand` 全部有 case（adopt-text、set-selection、move、insert-text、delete-backward/forward、候选/别名/替换、press-enter/space、leave-fence、undo/redo、clear-frame、set-error-mode/edit-mode/backspace-suite/append-trailing-newline、set-config）；高谬旧稿/Y1/窗口候选替换/T 尾部输入等语义已实现；
   - `StateKernelClient`：`src/ui/formal/bridge/stateKernelClient.ts`，可生成 FormalView、发送命令、订阅更新、onCommit/onError；已接入浏览器开发页默认路径；
   - 提交事务内核已完成：`beginCommit`/`finishCommit`/`cancelCommit`、pending 锁、`insertedText`、`withNewline`、`appendTrailingNewline`（默认 true）；`StateKernelClient` 暴露 `commitPending`/`finishCommit`/`cancelCommit`；`press-enter` 返回完整 `CommitResult`，frame 由 `finishCommit` 清理；
   - `StateSessionHost` 已完成：目标编辑器 resolve/写入、重复提交保护、写入失败 `cancelCommit` 保帧、成功 `finishCommit` 清帧、无目标编辑器保帧；接口与 `FormalSessionHost` 对齐，已作为扩展默认路径；
   - 已完成：VS Code 扩展宿主 opt-in/默认切换、真实目标编辑器与内嵌 Webview 冒烟、浏览器默认路径切换；
4. 按矩阵补齐 tokenizer/扫描/候选、撤销、模式配置、高谬完整行为和提交事务；
5. 先在本地开发适配器和正式 UI 冒烟中验证，再切换 VS Code 宿主默认路径。

 已完成第一阶段默认切换：浏览器开发页与 VS Code 扩展均默认使用 `next`，`legacy` 保留为回退。用户已确认切换口径：保护容器/选区代理容器/T 组内焦点按当前实现作为第一阶段口径；物理微软拼音后续人工补验。剩余增强与人工验收项见第 8 节。

## 8. 当前冒烟与切换门禁

已完成（headless）：
- `tests/state-ui-smoke.test.ts`：
  1. 普通模式：原生输入 → 候选队列 → 选候选 → 替换 → undo/redo → 退出 E → 帧尾提交 → `finishCommit` 清帧；
  2. 高谬模式：T 帧尾开围栏 → Space 开窗口 → Enter finalize → 哨兵再次 Enter 提交 → `finishCommit` 保留哨兵。
- 并行 `StateKernelClient`/`StateSessionHost` 已有独立测试；`KernelCommand` 所有现有命令都有适配路径（部分高谬/range-overwrite 语义仍待补）。

已完成（真实浏览器并行冒烟）：
- `scripts/state-formal-smoke.mjs`（`pnpm smoke:state-formal`，Edge/Chromium headless，页面 `formal.html` 默认即 `next`；`legacy` 回退用 `formal.html?kernel=legacy`）：
  1. 普通模式：真实 contenteditable 原生输入 → token 下划线/命中底纹/候选队列 DOM → ↑ 选候选 → ↓ 替换 → Space 文本输入 → 首次 Enter 退出 E 并定位帧尾 → 二次 Enter 提交 → `finishCommit` 清帧；
  2. 高谬模式：UI 切高谬 → 键入开围栏（fence 底纹）→ Space 开窗口（hatched）→ ↑/↓ 在窗口内替换候选（保持窗口/E、清命中并重绘 token）→ Enter finalize → 哨兵 Enter 提交 → `finishCommit` 清帧并保留哨兵/高谬模式；
  3. CDP IME 组合：组合期间内核文本不变、DOM 保持原生组合；`Input.insertText` 提交后进入高谬 open fence，并正确渲染 token；
  4. range-overwrite：Backspace 标记整窗旧稿（old-draft 底纹/弱化 token）→ 输入逐码点消耗旧稿（DOM 与内核一致缩短）→ 输入超过旧稿仍留在窗口 → Enter 结算删除未覆写旧稿；
  5. Y1：窗口内第一次 ← 跳到窗口起点并记录保留侧，第二次 ← 结束窗口并保持文本/光标；
  6. 字符模式窗口：切到按字符编辑后 Backspace 标记旧稿，原生输入逐码点消耗并保持 DOM 与内核一致，Enter 删除未覆写旧稿并结算；
  7. 窗口 T 尾部输入：窗口中按 → 退出 E 保持窗口，在 T 窗口尾部原生输入会进入窗口内 E、扩展 fence token、不新建窗口外容器，Enter 仍结算不提交；
  8. 鼠标选区与剪贴板：T 模式下鼠标拖选相邻 token 同步内核选区 `[1,3]`；键入替换为 `你X界`，不二次替换后续 token；Ctrl+C 复制 `X界`，移动后 Ctrl+V 通过原生 adopt 粘贴为 `你X界X界`；
  9. 字符模式高谬自动围栏：先切“按字符编辑”再键入 `abcd` 自动开 open fence（fence+哨兵，不进入 E）；Space 开窗、Backspace 标记旧稿、逐字消耗 `xbcd`→`xycd`、Enter 结算为 `xy`；
  10. 普通 E 实时下划线：键入 `张三很饿` 后不按方向键，DOM 即出现 4 个受保护单字符 token（不显示下划线；runtime 容器仍冻结）；继续输入句号/标点后按 → 退出 E，Backspace 先删末尾标点而不是前一个 token；`S10` 复现 18 个汉字 + 逐个 ArrowLeft：固定末尾 4 字不显示下划线，下划线在移动中保持不变，四个受保护字全部逐字回跳（18→17→16→15→14），离开保护块后进入 T 左移 4 token（→6→0）；
  11. 高谬结算多元素：高谬窗口输入 `甲乙，丙丁` 后 Enter 结算，容器保持 `window-group + sentinel`，内部拆成 token `甲乙`、gap `，`、token `丙丁`；DOM 多个下划线；T Backspace 先删最后一个 token（`丙丁`），再删尾随逗号，再删 `甲乙`。
- 浏览器开发页默认使用 `next`；`?kernel=legacy` 保留旧内核回退（旧 `formal-ui-smoke.mjs` 已改为默认使用该回退地址）。
- 回退验证：`pnpm smoke:formal` 通过 `?kernel=legacy` 运行旧浏览器冒烟并全部通过；`pnpm smoke:state-formal` 在默认地址（`next`）通过。
- 用户确认：① 物理微软拼音先按 CDP 模拟通过，后续人工补验；② 保护容器/选区代理/T 组内焦点按当前实现作为第一阶段口径；③ 同意分阶段切换默认路径，`legacy` 保留回退。

已完成（VS Code 扩展宿主 + Webview DOM + 真实目标编辑器冒烟）：
- `scripts/vscode-host-smoke.mjs`（`pnpm smoke:vscode` 会先构建后依次运行 host 与 webview 两项）：
  1. 以扩展开发宿主启动真实 VS Code，临时用户数据目录写入 `textCreationInputStack.kernel`；
  2. `next`：扩展以 `StateRuntime + StateSessionHost` 激活；打开真实文本编辑器作为目标；经 host 公共入口走 adopt → 首次 Enter 退出 E → 第二次 Enter 提交；断言真实文档收到 `你好` + 换行、帧清空、无 pending；随后再做第二次出栈，断言目标光标跟随 CRLF 换行到下一行，文档变成 `你好\n世界\n`（不会在同一行累积空行）；
  3. `legacy`：回退旧路径同样能激活、解析真实目标编辑器，并经 `FormalSessionHost` 帧尾 Enter 直接提交成功。
- `scripts/vscode-webview-smoke.mjs`（`pnpm smoke:vscode-webview`）：
  1. 启动带远程调试端口的真实 VS Code，不显式写 kernel（验证默认即 `next`），打开 `target.txt`；
  2. 用真实命令面板执行“文本创作输入栈: 打开输入栈”，定位内嵌 `vscode-webview://` 扩展视图 iframe；
  3. 在 Webview 的 `.editor-content` 中原生键入 `你好`，等待新内核 token 重绘；
  4. clean-tail 一次 Enter 经 host 提交事务写入真实目标编辑器（自动保存到 `target.txt`）；另有连续出栈与空帧换行的真实 host 断言；
  5. 断言 `target.txt` 内容为 `你好` + 换行（EOL 归一化）、Webview 清帧。
- 默认内核：VS Code 设置 `textCreationInputStack.kernel` 默认 `next`；`legacy` 作为回退，修改后需重载窗口。

切换后仍需补验/增强（不阻塞第一阶段默认切换）：
- 物理微软拼音/输入法候选窗与更长 IME 场景（已按用户确认先用 CDP 模拟通过，后续人工补验）；
- 最终 tokenizer/保护容器重构（E 退出已默认复用现有 tokenizer 自动重分词；高谬 fence/window 内保持冻结；字符模式/旧稿消耗后按路径重分词）；
- 选区代理容器、跨容器/Shift 鼠标拖选与缺口选区（基础鼠标拖选/复制粘贴已通过真实浏览器冒烟）；
- T 组内焦点维护（T Enter 定位帧末已实现）。

默认已切为 `next`；保留 `legacy` 回退路径，直到上述增强与人工验收完成后再评估移除。

## 9. 第一阶段切换记录

用户确认口径：
- 物理微软拼音先用 CDP 模拟通过，后续人工补验；
- 保护容器、选区代理容器、T 组内焦点按当前实现作为第一阶段口径；
- 同意分阶段切换默认路径，保留 `legacy` 回退。

切换范围：
- 浏览器开发页：`formal.html` 默认使用 `StateRuntime` + `StateKernelClient`；`?kernel=legacy` 回退；
- VS Code 扩展：`textCreationInputStack.kernel` 默认 `next`，使用 `StateRuntime` + `StateSessionHost`；设为 `legacy` 并重载窗口回退；
- 正式 UI 视觉/布局文件未改动。

验收证据（提交 `a6dd034` 及之前）：
- `pnpm check`：typecheck + 12 个测试文件 / 289 个测试 + Webview/extension 构建全部通过；
- `pnpm smoke:state-formal`：默认 `next` 浏览器冒烟通过（普通/高谬/窗口候选/IME/旧稿/Y1/字符模式/窗口 T/鼠标选区/剪贴板）；
- `pnpm smoke:formal`：`?kernel=legacy` 旧浏览器冒烟回归通过；
- `pnpm smoke:vscode`：真实 VS Code host `next`/`legacy` + 内嵌 Webview DOM → clean-tail 一次 Enter → 真实目标编辑器文件端到端通过；`next` 还验证连续出栈、空帧换行、CRLF 光标跟随，以及通过真实 `vscode.env.clipboard.readText` 读回 `copy-state-card` 写出的完整状态卡片（含 `display.tokens`）。
- 工作树干净，默认切换提交为 `a6dd034`。

切换后缺陷修复（用户复测反馈）：
- 目标编辑器光标不跟随插入换行：`TargetEditorTracker.commit` 原来按逻辑文本长度计算新光标，但 VS Code 在 Windows/CRLF 文档中把 `\n` 规范化为 `\r\n`，导致光标停在换行前（同一行末尾）；连续出栈会不断插入到同一行并累积空行。现按文档 EOL 规范化后计算插入长度，光标落到换行后的下一行；真实 VS Code host 冒烟已加入连续两次出栈和光标行号断言；
- 普通 E 连续输入时下划线不再永远连成一条：runtime 容器/结构继续冻结，但 FormalView 投影按当前文本实时重算 token/保护下划线；退出 E 后仍按结构重分词；
- T Backspace 在末尾先删除尾随 gap 标点（如末尾句号/逗号），再回退到前一个 token，不再直接删除前一个 token；
- 高谬 window/open fence 结算时内部重新分词为多元素 `window-group`（token/gap 子元素），T 按 token 子元素逐个计数与删除；`retokenize` 保留 group/window-group 身份，不再在 E 退出时把组拍平；
- 对应浏览器冒烟已加入：E 实时下划线、末尾标点删除、高谬多元素结算与 T token/gap 删除。

第二阶段待办（不阻塞第一阶段）：物理微软拼音人工验收；最终 tokenizer/保护容器重构；选区代理/跨容器拖选/缺口选区；T 组内焦点增强；`legacy` 回退移除评估。另：物理输入法与真实用户环境的手工验收仍建议在发布前执行一次。

## 10. 调试状态卡片与业务场景 E2E

针对“业务场景不符预期”的排查，新增两类调试设施：

- 状态卡片源：`src/projection/stateCard.ts` 的 `createStateCard(runtime)`，包含 `mode`、`errorMode`、`editMode`、`backspaceSuite`、文本/光标/选区、`canCommitOnEnter`、`activeFence`（lifecycle、fenceStart、elements）、`window`（overwriteStarted、oldDraftRanges、Y1）、`containers`（kind、元素文本、`forcedByProtection`）、`active`、`focus`、`tailSentinel`、matches 等。
- **无需文件也能提交数据**：正式 UI「更多」菜单新增「复制状态卡片（调试）」，将当前完整 JSON 卡片写入剪贴板并短暂显示「已复制状态 ✓」；适用于无法定位 `.vscode/text-input-stack-state.jsonl` 的场景。**VS Code 中通过 Webview → `copy-state-card` 宿主消息 → `vscode.env.clipboard.writeText` 完成**；此前在 VS Code Webview 中直接使用 `navigator.clipboard.writeText` / `document.execCommand("copy")` 会失败或超时后失去用户激活，所以显示“复制失败”。浏览器场景 E2E 的 `S8` 验证浏览器剪贴板；真实 VS Code 宿主冒烟验证 `vscode.env.clipboard.readText` 能读到状态卡片；宿主单测验证 `writeText` 与 `state-card-copied` 回执。状态卡片新增 `display.tokens/gaps`（当前下划线投影，含 `forcedByProtection`）与 `canCommitOnEnter`，便于直接看到 E 冻结容器与视觉 token 的差异。
- 浏览器开发页：`window.__stateFormalDev.getStateCard`。
- VS Code 扩展：`textCreationInputStack.stateCardPath`（默认 `.vscode/text-input-stack-state.jsonl`，相对工作区/当前文件所在目录，绝对路径可用，留空关闭）；每次命令/输入后追加一条 JSONL 状态卡片，可直接发给开发，也供 E2E 读取。
- 场景 E2E：`pnpm scenario:e2e`（`scripts/scenario-e2e.mjs`），运行真实正式 UI 并将每一步状态卡片写入 `artifacts/scenario-e2e-*.jsonl`。首批场景（已改用英文词验证 tokenizer 边界）：
  1. 高谬 Token 边界 Backspace：`hello,world` 在窗口 E 内按 tokenizer 整词删 `world`（高谬 Space 是门控，故用逗号分隔）、先删 gap、清空后退出 E；
  2. Y1：`hello-world` 首次方向键跳端点，后续方向键按字符移动边界；
  3. 普通 E 中切高谬：`hello world` 立即退出 E、按高谬 tokenizer 重建容器、下一次输入直接开 fence；
  4. 普通 T 保护 token 不泄漏到高谬：`hello world` 退出 E 形成 protection token 后切高谬，保护 token 被清除，token-boundary 删除英文词 `world`；
  5. 键盘离开 Token 进入 T：`hello world` 末尾 ArrowRight 离开 E→T；T 中 ArrowLeft 移动 4 个受保护单字符 token（11→7）；
  6. 鼠标 E/T：T 点击 `hello` 进入 E（focus=hello、cursor=点击位置）；点击 gap 退出 E 进入 T（cursor=5、focus=null）；点击 token 再进 E；ArrowLeft 离开单字符焦点进入 T；
  7. Enter：普通 E 末尾一次 Enter 提交 + 换行；空帧 Enter 写换行；非末尾 Enter 只回末尾；高谬 open fence 第一次关闭、第二次提交；
  8. 复制调试状态卡片：点击「更多 → 复制状态卡片（调试）」，断言剪贴板 JSON 含 mode/text/containers/focus/canCommitOnEnter；
  9. `S9-frozen-E-visual-token-boundary`：普通 E 运行时仍是冻结整段 token 时，点击视觉 gap 离开 E 进入 T（cursor=5、focus=null）；点击另一视觉 token 进入该 token 的 E（focus=hello、cursor=2）；
  10. `S10-repeated-chinese-arrows-stable-tail`：18 个汉字（`你好`×9）逐个按 ArrowLeft；只有末尾 4 字为受保护单字符 token（不显示下划线），且这四个受保护字组成连续字符级编辑块：光标 18→17→16→15→14（E 内四次逐字回跳）→6（离开保护块进入 T，T 左移 4 token）→0，DOM 下划线 token 全程不变，后续按键停在 0；
  11. `S11-T-right-skips-comma-gap`：报告中的 25 字文本 `你好×5，你好×7`（末尾四字受保护）：T 光标 10（逗号 gap 起点）→11（gap 后 token 首），11→13；从 token 起点 8 按 → 也落到 11（不是 10/前一个 token 尾部）；全程 T 且下划线不变；
  12. `S12-T-right-skips-multi-symbol-gap`：`你好，，你好`（四个保护字之间夹两字符 gap）：E 内四个保护字及内部 gap 全部可逐字回跳；退出 E 后通过 Shift+Right + Right 键盘落到 gap 起点 2，再按 → 跳过整个两字符 gap 落到 4；从 gap 前 token 起点 1 按 → 也落到 4；4→5；
  13. `A1`–`A15` 红队场景见 [ADVERSARIAL_REVIEW.md](ADVERSARIAL_REVIEW.md)。

## 11. 红队式边界审计

新增 `pnpm adversarial:e2e`（`scripts/adversarial-e2e.mjs`），覆盖 15 个恶意场景族 + 160 步混合 fuzz：内部/前导/尾随/多符号 gap、保护区夹 gap、无 token 纯标点/空格帧、高谬空围栏/范围覆写窗口、跨 gap 选区、Tab 菜单键盘可达性、原生导航键、emoji、鼠标进 gap 后键盘恢复等。

审计结果：

- **未发现硬陷阱（TRAP = 0）**；所有测试状态都能仅靠当前键盘操作域退出/恢复，无需鼠标或删除无关内容（见 [ADVERSARIAL_REVIEW.md](ADVERSARIAL_REVIEW.md) 的退出路线表）；
- **1 条 NOTE**：gap 起点按 Backspace 会删前一个 token（token-boundary 语义；Delete 删逗号；Ctrl+Z 一步恢复）；
- **主要软风险**：保护区外的内部 gap 不能仅靠方向键停留（→ 跳过 gap、← 左移 4 token），需要 Shift+Right + Right 折叠到 gap 起点、或 Tab×5 →「更多」切字符模式；日常中文长句输入后只按方向键的用户容易误以为只能用鼠标。属于“低可发现性”，不是不可脱离；
- 本轮顺带修复：保护区内夹 gap 时四个保护字全部逐字回跳；尾部 gap/纯 gap 帧 ArrowRight 不再失效；S12 更新。
- IME 与英文分词：真实 OS 微软拼音候选窗无法在无头 E2E 中可靠驱动；CDP 可模拟组合态（见 browser smoke 的 `Input.imeSetComposition`），但不等同物理候选窗。当前 tokenizer 基于 `Intl.Segmenter(zh-Hans, word)`，能拆英文词（`hello world` → `hello`/gap/`world`，`don't` 一个词，`well-known` → `well`/`-`/`known`）；普通模式保护以帧尾为锚：最后最多 4 个字母/汉字固定切成单字符 token（不显示下划线），移动光标不再改变；高谬模式无保护、英文按整词。高谬 Space 为门控，不能键入空格，英文高谬测试用逗号/连字符作 gap。
- `pnpm smoke:vscode` 的 Webview 端到端还会读取扩展写出的 JSONL，断言状态卡片包含 mode/settings/text/lastCommit 及提交后清帧。

后续若需要“显式 UI 模式指示器”，建议在现有控制组中用紧凑状态文字显示：`普通/高谬 · Token/字符 · T/E · Backspace 套件`；该视觉变更尚未实施，待确认位置与样式后再做。
