# 正式前端实现方案与函数清单

> 用途：上下文压缩后继续开发时的前端实施基线。  
> 行为以 `CONTRACT.md` 为准；已定 UI 以 `ROUND30_HANDOFF.md`、`design/ui-overall-mockup-v2.png`、`design/high-miss-mockup-v3.png` 及其 HTML 为准。  
> 本文补足实现架构、数据缺口、函数清单和开发顺序；不改变已定 UI，不重写内核业务规则。若本文与既有 UI 数字冲突，以 `ROUND30_HANDOFF.md` 和样张为准。
> 已落地的实现状态、当前限制和 V1.1 显示扩展见 [README.md](README.md) 与 [V1_1_UI_NOTES.md](V1_1_UI_NOTES.md)。
> 本文保留为正式前端的初始实现方案；高谬处理窗口的 V1.1 行为增补见 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)，未定义边界的裁决见 [DESIGN_PRINCIPLES.md](DESIGN_PRINCIPLES.md)。
> 后续实现增补（晚于本方案）：目标提交改为两阶段事务，写入成功后才清空帧并在临界期拒绝重复提交；宽度低于 760px 时整窗等比缩放；高谬窗口新增 Backspace 套件、左右不对称退出与 Space 退出。当前状态以 [PROJECT_STATUS.md](PROJECT_STATUS.md) 和 [README.md](README.md) 为准。

## 1. 目标与约束

- 交付正式 UI，替换当前 [src/ui/main.ts](src/ui/main.ts) 的简易测试 UI；保留现有测试 UI 和根目录 [index.html](index.html) 作为内核回归入口，不删除。
- 内核 `src/kernel/` 继续是唯一业务状态源；UI 不重新实现 tokenize、pinyin 扫描、候选循环、别名 D、围栏/窗口判定或隐藏字符处理。
- 正式 UI 采用样张中的深色视觉；固定使用样张颜色/尺寸；后面的主题适配若要换皮，只替换 token，不改布局和业务。
- UI 文案使用「高谬模式」；代码标识符暂时保留 `high`、`fence` 等名称。
- 视觉分词是冻结后新增的 V1.1 UI 扩展，不在实现中改写 `CONTRACT.md` 的历史原文；后续补记 V1.1。
- 高谬模式的「窗口冻结范围、删除线、覆写」行为细节在交接中仍属待冻结项；基础 UI 和显示模型可以先准备，但不得自行发明最终业务规则。

## 2. 总体架构

### 2.1 推荐宿主结构

```text
VS Code extension host
  ├─ InputStackSession（唯一业务状态源）
  ├─ ReplacementConfigLoader
  ├─ TargetEditorTracker
  └─ FormalWebviewViewProvider
          │ postMessage / onDidReceiveMessage
          ▼
Webview（正式 UI，仅状态投影与输入表面）
  ├─ FormalApp
  ├─ EditorSurface
  ├─ CandidateQueueView / ControlsView
  ├─ LayoutController / SplitterController
  └─ KernelClient
```

- 推荐把 `InputStackSession` 放在扩展宿主，而不是 webview：
  - 别名 D、模式、帧内容和撤销历史在 webview 被隐藏/重建时仍保留；
  - 提交时可直接操作最后活跃的 VS Code 编辑器；
  - UI 只接收 `FormalView` 快照，保证单一状态源。
- 建议正式面板用 `WebviewView` 放在 VS Code 底部面板的自定义 view container 中；具体 view 注册形式若 VS Code API 限制不支持，则退化为 `WebviewPanel`，业务/UI 不依赖宿主形式。
- 浏览器开发入口保留同一套 UI，用 `LocalKernelClient` 把 `InputStackSession` 直接包成同一接口；这样无需启动 VS Code 即可开发 UI，也方便 Playwright。
- 当前测试 UI 的内核直接调用方式继续保留；正式 UI 使用下面的异步桥接接口。

### 2.2 内核客户端接口

```ts
type KernelCommand =
  | { type: "adopt-text"; text: string; start: number; end: number }
  | { type: "set-selection"; start: number; end: number; focusAtStart?: boolean }
  | { type: "move"; direction: -1 | 1; extend: boolean }
  | { type: "insert-text"; text: string }
  | { type: "delete-backward" }
  | { type: "delete-forward" }
  | { type: "select-next-candidate" }
  | { type: "confirm-replacement" }
  | { type: "right-click-match"; matchId: string }
  | { type: "persist-alias-default" }
  | { type: "press-enter" }
  | { type: "press-space" }
  | { type: "leave-fence" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "clear-frame" }
  | { type: "set-error-mode"; mode: ErrorMode }
  | { type: "set-edit-mode"; mode: EditMode }
  | { type: "set-append-trailing-newline"; enabled: boolean }
  | { type: "set-config"; config: string | unknown };

interface KernelClient {
  getInitialView: Promise<FormalView>;
  subscribe(listener: (view: FormalView) => void):  => void;
  send(command: KernelCommand): void;
  dispose: void;
}

interface FormalView {
  revision: number;
  state: SessionState;
  tokens: Token[];
  gaps: Gap[];
  markers: MarkerInfo[];
  /** 正式 UI 的 A/B/C 行，最多三行；A=当前焦点，B/C=更早的命中。 */
  queue: CandidateQueueRow[];
  /** 当前光标是否位于围栏/窗口范围内（决定红光标）。 */
  cursorInFence: boolean;
  /** 用于底纹范围；高谬窗口冻结模型未定前暂时按内核允许的显示范围返回。 */
  fenceRange: TextRange | null;
}
```

- `press-enter` 由宿主执行：调用内核的 `pressEnter`；若返回 `commit`，宿主提交到目标编辑器，然后广播新状态。
- 所有命令的输入输出可序列化；接口不暴露内核私有字段。
- 消息协议加 `revision` 单调递增，webview 忽略旧快照；保留错误消息类型用于配置/提交失败提示。
- UI 本地只保留：组合态标记、焦点、菜单开合、宿主高度/拖动位置、光标 DOM 坐标等瞬态显示状态。业务状态全部来自 `FormalView`。

### 2.3 提交目标与配置（宿主职责）

- 最后活跃编辑器跟踪：
  - `TargetEditorTracker.remember(editor, selection)`，由 `onDidChangeActiveTextEditor`、`onDidChangeTextEditorSelection` 驱动；
  - webview 获得焦点后仍需保留最后编辑器/选区；
  - 提交时优先用最后有效编辑器，编辑器已关闭则回退到当前可见编辑器或报错；
  - 提交用 `TextEditorEdit`；默认替换选区；无选区时在光标处插入；写入 `CommitResult.insertedText`（含尾随换行）；随后把目标光标移动到插入文本后。
- 替换配置来源尚未在 UI 交接中确定。建议实现为可配置的工作区文件（例如 `.vscode/text-input-stack.json`）并在保存时重载；也允许 `setConfig` 命令覆盖。配置读取失败要保留旧配置并在 webview 显示非阻塞错误。
- 全局设置：编辑单位、尾随换行、配置路径/重载、清空帧等入口需要落在「更多」或 VS Code settings；具体菜单内容见待确认项。
- 扩展侧文件建议：
  - `src/extension/extension.ts`
  - `src/extension/formalWebviewProvider.ts`
  - `src/extension/targetEditorTracker.ts`
  - `src/extension/replacementConfigLoader.ts`
  - `src/extension/formalSessionHost.ts`
  - `src/extension/messages.ts`

## 3. 内核/纯投影层需要的函数

### 3.1 `src/kernel` 新增或公开

现有 `getState`、`getTokens`、`getFocusCandidateInfo`、`getMarkers`、`getPinyinStream` 保留。需要补：

```ts
export interface TextRange {
  start: number;
  end: number;
}

export interface CandidateQueueRow {
  slot: "A" | "B" | "C";
  match: ReplacementMatch;
  /** 按配置 targets 顺序，不是 ↑ 循环顺序 */
  candidates: readonly string[];
  /** 当前默认目标及其在 targets 中的下标；负下标表示默认不在 targets 中 */
  defaultTarget: string;
  defaultTargetIndex: number;
  /** 仅当前 A 行有 ↑ 选中项；B/C 为 null */
  selectedTargetIndex: number | null;
}

InputStackSession.getCandidateQueue(limit?: number): CandidateQueueRow[];
InputStackSession.getFenceDisplayRange: TextRange | null;
InputStackSession.getCursorInFence: boolean;
```

- `getCandidateQueue` 推荐取 `matches.slice(-limit).reverse`：A 为当前焦点（最后一个命中），B/C 为更早命中；默认 `limit = 3`。当前 A 行的 `selectedTargetIndex` 来自 `state.candidateTargetIndex`；B/C 为 `null`。
- 候选以 `item.targets` 配置顺序展示；不要直接使用 `getFocusCandidateInfo.cycleOrder` 作为队列顺序。
- 默认目标/别名 D 的下标计算复用现有私有逻辑，整理成内核内部共享函数后对队列投影开放。
- `getFenceDisplayRange` 先按现有语义返回：`fence` 为 `open`/`window` 时从 `fence.start` 到帧文本末；为后续窗口冻结范围预留修改点。
- `getCursorInFence`：无围栏为 false；有围栏时按当前显示范围判断，空围栏光标在起点也为 true。它决定红光标。
- 高谬窗口/范围/覆写最终冻结后，还需要在内核补足：
  - 窗口范围终点；
  - 待覆写旧稿范围；
  - 已覆写/新字范围；
  - 光标是否位于窗口范围内；
  - 对应的显示字段或专用 `getEditorView`。
  
  在这些细节冻结前，不把这些字段塞进 UI 临时状态，也不在 UI 里推断删除线/覆写语义。

### 3.2 纯投影函数

建议新增 `src/projection/`（纯 TypeScript，可在宿主与浏览器 dev 复用）：

```ts
createFormalView(session: InputStackSession): FormalView
buildEditorModel(view: FormalView): EditorModel
buildCandidateRowModels(view: FormalView): CandidateRowModel[]
```

- `createFormalView` 只调用内核公开方法，不计算新业务状态。
- `buildEditorModel` 只做视觉分段：
  - 用 `getTokens` 的 `forcedByProtection` 标记低误模式保护字符（不画下划线）；
  - 用 `state.matches`、`focusMatchId` 给命中段/焦点标记；
  - 用 `fenceRange`、`cursorInFence` 给围栏底纹与光标颜色标记；
  - 按 token 顺序分配交替色 `tone-a`/`tone-b`；保护 token 不画下划线，默认不消耗可见下划线的交替序号；
  - 把可能需要拆开的区间统一成边界，生成 UI 可渲染的 segment 或 range 描述；
  - 不重新运行分词、拼音、扫描、候选、别名或围栏规则。
- 高谬新增显示字段冻结后，把 `struck`、`fresh` 等加入 `EditorModel`；不要在 UI 层临时推导。
- 纯投影应覆盖测试，不依赖 DOM（候选溢出布局测量除外）。

## 4. 编辑器实现选型

### 4.1 主方案：受控 contenteditable + 单 DOM 分段

推荐先用「受控 contenteditable」做技术验证，再铺完整视觉：

- 编辑器是可编辑内容层，原生支持微软拼音组合态、输入法候选窗口、选区与鼠标/键盘选择。
- 由投影结果生成带样式 spans；文本、token、命中、围栏、旧稿/新字可以存在于同一 DOM，因此 IME 组合时的文本插入会随同一布局重排，不需要维护一个可能与原生输入错位的镜像层。
- 输入处理：
  - 普通已提交输入/粘贴后，读取 DOM 文本与选区，发送 `adopt-text` 给内核，拿回状态后重建编辑器 DOM 并恢复选区；
  - `compositionstart` 开始进入组合态，不发送内核、不重算、不重绘；原生组合界面负责显示；组合期间隐藏自定义 token 下划线，避免出现额外组合区下划线；
  - `compositionend` 后读取组合结果，发送内核，重绘；
  - Ctrl+Z/Y 拦截并走内核撤销/重做；关闭浏览器原生拼写/自动纠正；
  - 粘贴统一转纯文本；或使用 `beforeinput` 拦截并交给内核；
  - 处理 Enter/Backspace/Delete/方向键/Shift+方向键/Space/↑/↓ 的 `keydown`，与测试 UI 的命令语义一致。
- 选区与光标：
  - DOM 偏移 <-> 文本偏移的互转函数必须独立测试；
  - 每次 UI 重绘后用内核选区恢复 DOM 选区，组合期间不动选区；
  - 光标颜色用 `caret-color` 控制（范围外系统色，范围内 `#b93c37`）；样张中的 2px 光晕如需完全还原，再叠加 Selection Range 测量出的自定义 caret 覆盖层，但覆盖层不得在 IME 组合期间隐藏原生光标。
- 视觉必需的数据来自投影：token 下划线、命中底纹、围栏/窗口底纹、旧稿删除线/新字、红光标。不得用 CSS 或 DOM 临时判断扫描/围栏。
- 组合期间不写入内核、不扫描、不更新队列；组合结束后必须恢复同步。

### 4.2 备选与风险

- 不推荐「原生 textarea + 仅背景镜像层」作为唯一方案：原生 textarea 无法给旧稿/新字施加不同的文字颜色和删除线，也无法逐段控制文字样式。
- 如果 contenteditable 的 IME/选区/原生撤销同步无法满足：备选是「透明原生输入层 + 完全自绘文本层 + 组合态覆盖显示」。该方案需要自绘组合文本和精确 caret/下拉锚点，成本更高，仅作为验证失败后的退路。
- 先做小范围技术验证，至少覆盖：
  - 微软拼音组合开始/更新/取消/提交；
  - 候选窗位置、光标颜色、选区、Shift 选择；
  - 粘贴、Ctrl+Z/Ctrl+Y、整段替换、跨行；
  - 组合期间不触发内核扫描，组合后正确落入围栏；
  - DOM 重绘后 caret 不跳、不丢。
- 如果验证不通过，先解决输入/选区/撤销，再继续视觉样式。

## 5. 编辑器视觉规则

使用样张精确数值，颜色变量集中在正式 UI 的 token CSS：

- 编辑器：`font-size: 24px`，`line-height: 44px`；`font-family: "Microsoft YaHei", "Segoe UI", sans-serif`；正文色 `#d8d8d8`。
- token：每个 token 独立下划线，端点留断口（样张：`right: 3px`、`height: 2px`、`bottom: -7px`）；两种低饱和冷色交替 `--teal:#63aeb3` / `--indigo:#9690d6`。
- gap 不画下划线、不画框；保护四字符（`forcedByProtection`，仅低误模式）不画下划线；命中背景仍按命中范围显示。
- 命中底纹：普通 `rgba(255,255,255,.055)`，焦点 `rgba(255,255,255,.105)` 加左右 `2px / .34` 细边；命中可跨 token/gap。
- 围栏：不画边界签、括号、标签。
  - 未闭合：平涂红 `rgba(223,102,97,.12)`。
  - 处理窗口：底色 `rgba(223,102,97,.08)` + 135° 剖面线，线 `rgba(223,102,97,.22)`，线宽 9px，周期 12px（间隙 3px）。
- 删除线/旧稿：旧字降低对比 `#a2a5ac`，1.5px 低饱和红删除线（`rgba(223,102,97,.9)`）；旧稿 token 下划线保留但降低存在感；新字正常颜色；被覆写旧字从文本中消失。
- 光标：高谬红 `#b93c37` 仅在光标位于围栏/窗口范围内；无围栏或范围外恢复系统色；空围栏只有红光标。
- 图层顺序固定：围栏底纹 → 命中底纹 → token 下划线 → 正文/删除线 → 红光标。
- 不做：导航反馈、常驻当前 token 高亮、input 组合区自定义下划线、内容判断拼音/英文。已提交英文不再反判为拼音。
- 高谬模式不关闭替换扫描和候选队列。

## 6. 候选队列、控件与交互

### 6.1 候选队列

- 行：A（当前焦点，黄底标签）、B（下一个/更早命中，橙描边）、C（第三个，红描边）；最多三行。当前实现按有命中的行展示，不补空行；四候选槽每行始终存在，缺候选显示「空」。
- 每行：标签列 24px，4 个候选槽，每槽 10ch，列间 2ch（样张列宽 12ch）；候选数字按配置顺序 1..N；优先显示配置 targets 顺序。
- 别名 D：A 行中若候选等于全局别名默认 D，显示黄色 `D` 徽标；样张中 C 行不显示 D，按样张实现，逐行显示规则仍需确认。
- `D = 她` 状态在右侧显示；无 D 时建议显示 `D = 未设置`，设为默认按钮在无别名焦点/无候选时禁用。
- ↑选中候选：A 行需有选中态（样张未给出）；默认提案是选中候选细白描边/浅色底，同时保留 D 徽标和 A 行标签语义，最终视觉待确认。
- 候选溢出：过长候选吸收右侧空槽，放不下的隐藏；不做候选区滚动/截断；当前队列（A）被替换后原位补入后续命中，不留历史。实现需要独立纯布局函数测量字宽并打包槽位。
- B/C 行不响应 ↑/↓；所有候选形态只读自内核/投影。

### 6.2 控件布局

- 最右上：高谬模式分体按钮（主按钮 + 下拉箭头）；未激活红描边、激活红填充；它只表示模式，不表示处理窗口。
- 第一行控制：左 `↑选候选`、`↓替换`；右 `设为全局别名默认`、`D = 她`。
- 第二行控制：左 `Enter 提交`；右 `更多 ▾`。
- 键盘焦点应尽量保留在编辑器：控件用 `mousedown` preventDefault 或操作后回焦编辑器，避免点一次按钮后 ↑/↓/Enter 失效。
- Enter 按钮按内核 `pressEnter` 语义执行，不绕过围栏/窗口的 Enter 规则。
- 右键命中段：用 `data-match-id` / 祖先查找发 `right-click-match`，使用默认目标替换；非命中区允许正常文本菜单。
- 高谬退出：Enter/鼠标离开等触发 `leaveFence` 的 UI 时机仍按待冻结规则接入。

## 7. 布局与响应式

实际产品 UI 是样张中的 `.app-frame`（编辑器 + 分隔条 + 功能面板）；样张的标题、说明卡、历史状态图都不进入正式 UI。

### 7.1 高度基线

| 场景 | 编辑器 | 分隔条 | 功能面板 | 总高 |
|---|---:|---:|---:|---:|
| 标准默认 | 105px | 8px | 157px | 270px |
| 270px 内 2:1 拖到最大 | 175px | 8px | 87px | 270px |
| 紧凑态 | 105px | 8px | 87px | 200px |
| 最小完整布局 | 96px | 8px | 76px | 180px |

- 编辑器始终至少 2 行；24px 字号、44px 行高。
- 面板密度标准/紧凑：候选行高 32→22，普通按钮 27→22，高谬按钮 30→24；字号不变。
- 功能面板完整可显示最小 76px；低于 76px 才纵向滚动（旧的「87px 后滚动」作废）。
- 总高 200→180：只释放内边距/组间距（编辑器上下 padding 收到 4px、面板 padding 收到 2px、控制纵向间距收到 2px），不改字号/行高/候选行高/按钮高度。
- 总高 <180：冻结 180px 布局整体缩放 `s = H / 180`，最低 0.85（绝对下限 153px）；低于 153px 不支持；不得按 DPR 再乘一次；缩放不触发业务状态。
- H≥200 时编辑器默认 105px；H≤180 时默认 96px；180→200 按样张规则释放 padding 做过渡（实现集中在布局模块，其他模块只读 metrics）。
- 分隔条支持向下拖动增大编辑器，最大编辑器:面板约 2:1，同时面板不得小于 76px；最小值是默认 2 行编辑器。拖动位置只影响布局，不是业务状态；重新计算高度时按可容纳范围重新 clamp。
- 高度 >270 的未规定场景：建议编辑器保持 105px，功能面板随高度增长；不做整体放大。
- 正式 UI 应充满宿主高度/宽度；样张的圆角、边线、暗色背景按样张保留。

### 7.2 宽度与溢出

- 样张功能面板左候选区固定 520px、右侧控制区伸展；正式 UI 先按此宽度布局。
- 未规定最小宽度；实现上候选区保持 520px，右侧按钮组允许换行；低于可行宽度时要保证不遮挡候选/按钮，具体最小宽度/横向滚动策略待确认。
- 编辑器内容超过当前 2/3 行容量时，建议内部纵向滚动并自动跟随光标；滚动条按宿主深色主题弱化。样张只画 2 行，未明确溢出规则。

### 7.3 需要实现的布局函数

```ts
interface LayoutMetrics {
  viewportHeight: number;
  baseHeight: number;
  scale: number;
  editorHeight: number;
  splitterHeight: 8;
  panelHeight: number;
  density: "normal" | "compact";
  tight: boolean;
  supported: boolean;
}

computeLayoutMetrics(input: {
  height: number;
  width: number;
  splitterExtra?: number;
}): LayoutMetrics

applyLayout(root: HTMLElement, metrics: LayoutMetrics): void
bindLayoutResize(root: HTMLElement, onChange: (m: LayoutMetrics) => void): Disposable
SplitterController.measure/startDrag/update/endDrag/clamp
```

- 密度切换阈值在交接中只给了标准/紧凑两档和 76px 最小值，没有给精确切换点；推荐在布局模块中实现并集中待确认：面板 ≥157px 用标准档，<157px 用紧凑档，H<200 进入 tight 内边距；若设计需要连续压缩，把它限制在布局模块内调整。
- H<180 缩放时用固定 180px 基准布局，宽度补偿为视口宽/缩放比，整体 transform；输入层事件坐标仍由浏览器映射到 DOM。
- 面板高度小于 76px 时滚动容器只作用于功能面板；<153px 为不支持区，只按 0.85 下限显示，不触发业务。

## 8. 正式 UI 文件与函数清单

### 8.1 文件建议

```text
formal.html                        浏览器开发/回归入口
src/ui/formal/
  main.ts                          mountFormalUi
  app.ts                           FormalApp
  bridge/
    kernelClient.ts                KernelClient 接口
    localKernelClient.ts           浏览器本地内核适配
    vscodeBridge.ts                webview ↔ host 的消息适配
  editor/
    editorSurface.ts               contenteditable 输入/选区/组合态
    editorDom.ts                   DOM 分段渲染、偏移映射
    selection.ts                   DOM ↔ 文本选区
  projection/
    editorModel.ts                 EditorModel/分段
    candidateRows.ts               行投影
  components/
    candidateQueue.ts
    controls.ts
    menus.ts
  layout/
    layoutController.ts
    splitter.ts
  styles/
    tokens.css                     颜色、字号、行高
    shell.css
    editor.css
    queue.css
    controls.css
src/projection/
  formalView.ts                    createFormalView（纯）
  editorModel.ts                   buildEditorModel（纯）
src/extension/
  extension.ts
  formalWebviewProvider.ts
  formalSessionHost.ts
  targetEditorTracker.ts
  replacementConfigLoader.ts
  messages.ts
```

### 8.2 关键函数职责

**UI 启动与控制器**

- `mountFormalUi(root, client: KernelClient): FormalUi`
- `FormalUi.attach`：绑定事件、订阅快照、调用首次 `getInitialView`。
- `FormalUi.render(view: FormalView)`：调度各区域渲染；只从 view 和瞬态 UI 状态取数。
- `FormalUi.dispatch(command: KernelCommand)`：统一发命令；UI 不在本地预测业务结果。
- `FormalUi.handleCompositionStart/Update/End`：组合态生命周期。
- `FormalUi.handleKeyDown(event: KeyboardEvent)`：与现有测试 UI 一致的命令映射并阻止默认行为。
- `FormalUi.handlePointerLeave.../handleContextMenu`：离开围栏候选逻辑与右键命中。

**EditorSurface**

- `EditorSurface.constructor(root, callbacks)`
- `EditorSurface.render(model: EditorModel, composing: boolean)`：重建/更新编辑 DOM；组合期间不重建业务 DOM。
- `EditorSurface.readTextAndSelection: { text: string; start: number; end: number }`
- `EditorSurface.setSelection(start, end, focusAtStart?)`
- `EditorSurface.setComposing(composing: boolean)`
- `EditorSurface.focusEditor`
- `EditorSurface.getCaretRect: DOMRect | null`
- `EditorSurface.hitTestMatch(target: EventTarget): string | null`
- `EditorSurface.dispose`
- 底层：
  - `renderEditorSegments(segments, caret, struck/fresh/fence/hit flags)`
  - `domSelectionToOffsets(root)`
  - `offsetsToDomSelection(root, start, end)`
  - `readPlainText(root)`

**候选/控件/菜单**

- `CandidateQueueView.render(rows, aliasDefault, focusMatchId)`
- `packCandidateSlots(candidates, measureText, slots=4): PackedSlot[]`
- `ControlsView.render(view, handlers)`
- `ControlsView.setDisabled(...)`
- `MenuController.open/close/toggle`
- `showMoreMenu`, `showHighMissMenu`：菜单项集合待在下一节确认，函数接口先固定。

**布局**

- `computeLayoutMetrics`、`applyLayout`、`bindLayoutResize`
- `SplitterController`：拖动、限制、指针捕获、清理。
- 缩放不修改状态；不得在业务 handler 里乘 DPR。

**宿主与桥**

- `activate(context)`
- `registerFormalView(context)`
- `FormalWebviewViewProvider.resolveWebviewView(view, context, token)`
- `FormalSessionHost.dispatch(command)`
- `FormalSessionHost.buildView`
- `FormalSessionHost.handleCommit(commit)`
- `TargetEditorTracker.remember(editor, selection)`
- `TargetEditorTracker.commit(text)`
- `ReplacementConfigLoader.load(session)`
- `VscodeBridge.postView(view)` / `onMessage(handler)`
- 消息 schema 与 `KernelCommand`/`FormalView` 对应；所有跨边界数据可序列化。

**测试**

- `tests/formal-view.test.ts`：队列行顺序、D 徽标数据、焦点/选中索引、围栏范围/红光标条件。
- `tests/editor-model.test.ts`：分段边界、token 交替、保护字符、命中跨 gap、焦点、围栏图层。
- `tests/layout.test.ts`：270/200/180、拖动上限、76 下限、200→180 padding、<180 缩放、153 下限。
- `tests/editor-selection.test.ts`：DOM 偏移 ↔ 文本偏移、组合态不触发扫描。
- UI 冒烟脚本：正式入口、按钮、队列、右键、高谬开关、提交；保留现有 `scripts/ui-smoke.mjs`。
- 手工 IME 验证清单必须执行；IME 自动化无法完全替代微软拼音真实验证。

## 9. 实现顺序

1. **安装/工程骨架**：
   - 保留根 `index.html` 测试 UI；
   - 增加正式入口、正式 UI 目录、样式 token；
   - 建立 `FormalView`/`KernelClient` 接口和 local client，让正式 UI 可先在浏览器运行。
2. **内核显示缺口**：
   - 先实现 `getCandidateQueue`、`getFenceDisplayRange`、`getCursorInFence` 并加测试；
   - 正式 UI 的 `createFormalView` 依赖这些接口，不在 UI 里重算。
3. **输入层技术验证**：
   - 先用小原型验证 contenteditable 的 IME、选区、撤销、粘贴、重绘恢复；
   - 验证通过后再铺视觉分段。
   - 该验证不过就切到备选输入方案，不继续在错误输入层上堆样式。
4. **编辑器渲染**：
   - token/gap、保护字符、命中/焦点、围栏/窗口底纹、红光标、旧稿/新字显示模型；
   - 先覆盖低误/高误共用图层与当前可用的围栏/窗口状态。
5. **候选队列与控件**：
   - A/B/C 行、D 徽标、选中态、溢出打包；
   - 按钮、菜单、鼠标右键、焦点管理；
   - 对齐键盘命令与现有内核测试。
6. **布局**：
   - 标准/紧凑/最小、分隔条拖动、2:1 上限、H<180 缩放；
   - 用 270/200/180/153/152 及拖动极值验收。
7. **VS Code 宿主**：
   - WebviewView、消息桥、目标编辑器跟踪与提交、配置加载；
   - 浏览器 local client 与 VS Code bridge 共用 UI。
8. **高谬范围/覆写**：
   - 等行为细节冻结后扩展内核状态模型和显示字段；
   - 不在 UI 中临时实现删除线/覆写判定。
9. **回归与收口**：
   - 现有内核测试、正式 UI 投影/布局测试、UI 冒烟、手工 IME 清单；
   - 更新 README/实现说明，记录 V1.1 视觉分词。

## 10. 明确不做

- 导航反馈、常驻当前 token 高亮、input 组合区自定义下划线、根据内容判断拼音/英文。
- 候选区滚动/截断（只做候选溢出吸收空槽与隐藏）。
- quick suggest、V2 自动识别、语音工具。
- 用 UI 重新实现 tokenize、扫描、候选循环、别名 D、围栏规则。
- 高谬范围/覆写未冻结前的自定业务规则。
- 覆盖或删除旧设计稿、`CONTRACT.md` 原文、现有测试 UI。

## 11. 待确认项

这些是当前交接文字/样张中未完全定死、会影响实现映射的点；不阻塞基础布局、输入层验证和低误主链路。建议先按本文默认实现，并在对应阶段确认：

1. **高谬窗口冻结范围与删除线/覆写语义**：交接明确说细节待冻结；状态 04/05 不能由 UI 自行推断。需要冻结内核状态模型后再实现。
2. **面板密度切换阈值**：交接只给标准/紧凑两档数值、2:1 压缩和 76px 下限，没有给行高 32→22 的精确切换点；本文默认按面板高度 157px 切换，H<200 进入 tight 内边距，连续压缩方案仅限布局模块调整。
3. **菜单内容**：`更多 ▾` 与高谬分体按钮 → 箭头各自展开什么项未在样张/handoff 中列出。建议默认把编辑单位、尾随换行、打开/重载配置、清空帧放入「更多」；高谬箭头放模式相关项。需确认。
4. **替换配置来源**：正式 UI 没有配置编辑区；建议工作区 JSON 文件 + 保存重载，需确认路径/设置键。
5. **候选选中态与 D 徽标范围**：样张只有 A 行 D 徽标，没有 ↑选中候选的视觉；本文默认仅 A 行显示 D、选中候选用单独浅色/细边标记。需确认是否所有别名行显示 D。
6. **宽度策略与编辑器溢出**：样张未给最小宽度；建议候选区 520px、按钮允许换行、编辑器内部滚动跟随光标；需确认最小宽度/是否允许横向滚动。
7. **主题**：样张为固定深色；本文默认固定样张色值。若正式 UI 要跟随 VS Code 主题，需要把全部颜色映射到 `--vscode-*` 或主题变量，属换皮，不影响结构。
8. **高谬「鼠标离开」触发**：需要明确是点击围栏/窗口范围外、离开编辑器区域还是其他时机；当前内核有 `leaveFence`，UI 触发点待与高谬细节一起冻结。
