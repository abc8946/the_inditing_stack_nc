# 目标模型行为清单 — 已定义、未定义与用户场景

> 状态：目标设计清单，不是实现清单。代码已开始分阶段实现：通用 EventDispatcher 第一版已存在；`src/` 的主体仍是旧 V1/V1.1 实现，尚未具备下面的容器/D4 模型。
> 关系：[STATE_MACHINE.md](STATE_MACHINE.md) 的通用 T/E；[D4_FLAT_MODEL.md](D4_FLAT_MODEL.md) 的 D4 数据结构；[HIGH_MISS_MODE.md](HIGH_MISS_MODE.md) 的高谬哨兵/围栏；[CORE_SCOPE.md](CORE_SCOPE.md) 的核心边界。

## 0. 当前已定的基础

- 采用 D4 扁平容器工作模型；不引入嵌套子容器；D2 暂不推进。
- 元素就是原来的 token/gap 内容单元；容器直接持有元素。
- 不显式存储 owner；归属由 ElementFocus/调用上下文携带。
- 采用方案 R：Frame 拥有字符串，Element 持有 Range；元素不直接持有字符串。
- ElementFocus 用于多元素容器中指定当前编辑元素。
- 高谬模式有尾部哨兵链；`cap` 不计哨兵；帧尾用模型 A：单一活跃围栏 + 哨兵分发。
- Enter：高谬模式有哨兵时，只有哨兵收到 Enter 才提交/出栈；其他容器执行自己的显式收尾并定位到帧末。普通模式不启用哨兵，由 T default handler 在帧尾提交。
- open fence/window 的 Enter 走显式收尾；window 结算后转为多元素容器；旧稿丢弃必须经明确 settle/discard 函数。
- window 组的 T token 计数按组内 token 元素逐个计数；`cap` 仍只数顶层普通容器。
- `fall_E` 是容器 ops 的 pre-E hook，从容器内任意元素进入 E 都执行；`container_ops` 决定容器内所有元素的行为。
- 有一个全局用户开关控制是否进行入口替换，不做逐容器用户配置；已确认默认开启，只有 T 文本输入在 token 首且焦点为 token 元素时替换；关闭后编辑现有 token 首部；鼠标/内部输入/选区/gap/哨兵不替换。IME 在组合结束时执行 `fall_E`。
- 选区使用代理容器 + 三级映射（容器 -> 元素 -> 字符）；gap 采用 G0 方向；E 会话和选区事务有快照。

## 1. 已定义的行为（目标模型）

### 1.1 结构与计数

- Frame 顶层是普通容器序列 + 一个未使用的尾部哨兵（高谬模式）；哨兵不计入 `cap`。
- 容器直接持有一个或多个叶子元素；普通 token/gap 容器持有一个元素；window 组/围栏可持多个。
- 不使用子容器，不存在 `Element.children` 或 `Element.owner`。
- T 的 token 计数按 token 元素计算：多元素组中的子 token 逐个计数（`甲、乙、丙` = 3）；gap 元素不计；哨兵不计。
- window 结束转 `CONTAINER_WINDOW_GROUP`；其元素直接迁移，不需包装成子容器。
- 文本唯一权威是 Frame 字符串；元素 Range 是派生视图。

### 1.2 高谬与哨兵

- 哨兵永久存在；未使用哨兵在需要创建高谬容器时被使用：转为 open 围栏、创建新哨兵、`cap++`、进入 E。
- 高谬模式至多一个活跃围栏；存在活跃围栏时，帧末事件由哨兵分发给围栏，不创建第二个围栏。
- Space 将 open 围栏转为 window；window 通常位于 E，但鼠标点击焦点外触发 `exit_T` 后可处于 T 而 window 生命周期仍保留。通用事件分发优先级为 tail sentinel（T 帧尾）→ window/fence control → active container → T default；T 帧尾事件先由哨兵接收并 handoff 给 window/fence；非帧尾 window 控制事件由 window handler 优先；只有没有活跃 window/open fence 时，高谬哨兵才执行 Enter 提交；显式结算仍由 finalize 完成。
- window 的显式结算会将旧稿结算并转为普通多元素组；新哨兵保留在尾部。
- 高谬哨兵存在时只有哨兵收到 Enter 才出栈；普通模式无哨兵，T default handler 在帧尾提交；其他容器的 Enter 先显式收尾，再定位到帧末。
- 当前高谬 V1/V1.1 实现已经存在，但它是旧架构；目标模型的容器化行为尚未实现。

### 1.3 T/E/输入

- T 的所有文本输入隐式进入 E；进入 E 前执行容器 ops 的 `fall_E`。
- `fall_E` 是容器级、不是元素级；容器内任意元素进入 E 都调用该容器的 `fall_E`；容器 ops 决定容器内所有元素操作。
- 全局用户开关控制是否进行入口替换；具体回退、鼠标点击和 token 内输入行为由容器 ops 根据业务场景决定。
- IME 组合未提交时不进入内核、不重分词/扫描；空组合提交是 no-op；组合结束时才执行 `fall_E`。
- E 的活动容器可以带 ElementFocus；普通 token 容器是单元素焦点，多元素组/窗口组使用元素焦点。E 的退出单位是当前焦点元素（多元素组/窗口）或单元素容器的元素；离开焦点时先 `exit_T` 回 T。
- window 的 `exit_T` 保留 window 生命周期/旧稿；window 可在 T 中继续存在，高谬分发器优先处理 Space/Enter/窗口事件；显式 finalize 仍是独立动作。
- window 重新进入 E 不新增内核状态/专用 API：复用通用 `fall_E`/E 入口；window 保存 ElementFocus，鼠标点击优先使用点击目标，文本输入恢复上次焦点，无有效焦点回退到最后一个 token/帧尾。
- **鼠标点击/按下当前活动容器之外**是 E→T 事件；所有 E→T 都先调用活动容器的 `exit_T` 做数据安全/收尾，再让 T 处理同一鼠标事件。鼠标移动/悬停不触发 E→T。`exit_T` 不得隐式丢弃内容；window 的 settle/discard 仍是独立显式收尾。
- 选区先删除再插入时，不再次触发 token 首替换；是否替换由容器 ops 决定。
- gap 采用 G0；T token 首边界 Backspace 删除 gap 作为快捷操作，但必须调用 gap 容器的删除指令；gap 编辑进入 E。
- 选区代理在副本上编辑，离开时提交/取消的细节仍待补；选区映射为三级。

### 1.4 收尾与提交

- 非哨兵容器的 Enter 走显式收尾；普通 token 容器结束 E/默认安全；open fence 转普通多元素容器；window 显式结算旧稿并转组。
- 只有随后哨兵收到 Enter 才提交目标编辑器；高谬 window/open fence 由显式收尾处理。
- 提交/账本/撤销在 E 会话上的原子性、重复 Enter 防护属于核心语义；目标写入本身是 VS Code 集成。

## 2. 尚未定义或待论证

按优先级列出：

1. **fall_E 细节**
   - 默认策略已确认（[D4_FLAT_MODEL.md](D4_FLAT_MODEL.md) 3.3.2）：全局开关默认开启，仅 T 文本输入在 token 首且焦点为 token 时替换；关闭后编辑现有 token 首部，不新建；
   - 鼠标点击/内部输入/选区替换/gap/哨兵默认不替换；
   - 扩展作者自定义容器 ops 的内部策略配置来源/界面仍待实现层决定。
2. **T 组内导航**
   - T 在 window 组内停在 `甲/乙/丙` 之间时，方向键、Shift 选择、Enter、Backspace 的目标；
   - T 光标进入/离开 group 的路径；
   - T 是否在组内创建新容器，还是只在现有元素边界移动。
3. **E 的焦点与退出 / exit_T**
   - 进入组内某个 token 的 E 后，何时离开焦点元素、何时离开组；
   - window 与普通组都按焦点元素退出；window 的 exit_T 保留 window；重新进入 E 复用现有 E 入口，window 只保存/恢复焦点（已确认，见 STATE_MACHINE 11.1）；
   - group E 中方向键是字符级还是 token 级（焦点退出已确认，退出后的 T 组内移动仍待细化）；
   - 鼠标 click 的内核事件口径（pointer down 还是 click）、拖选跨容器；
   - IME 组合期间点击、selection 代理容器的 exit_T 提交/取消语义。
4. **高谬与事件分发**
   - T 中存在 open fence 但光标不在 E 时，Enter 是否触发 open fence 的显式收尾；
   - 通用事件分发优先级为 tail sentinel（T 帧尾）→ window/fence control → active container → T default；T 帧尾事件先由哨兵接收；非帧尾 window 控制事件由 window handler 优先；只有没有活跃 window/open fence 时高谬哨兵才提交；
   - ordinary mode 不启用哨兵，T default handler 在帧尾提交；高谬 T Enter 在组内/组边界定位到帧末、不提交；未来可把提交代码移出内核交给哨兵，但须保持等价；
   - window 重新进入 E 的低入侵方案见 STATE_MACHINE 11.1（已确认）；完整事件顺序仍待补齐；
   - 高谬配置矩阵、旧稿/Y1 在容器模型中的表示。
5. **选区代理**
   - 代理是否额外持有暂存缓冲区元素；初始内容；提交/取消触发；副本范围；字符偏移口径；映射失效；与 IME/undo 的关系。
6. **撤销与状态卡**
   - 状态卡字段、光标恢复、纯导航是否入栈、副本与历史快照共享方式。
7. **保护容器与 tokenizer**
   - 保护容器的子结构、第五输入淘汰、删除不补位、T 计数、配置接口；
   - tokenizer 的最终规则以及高谬/标点/临时归属 P3.4。
8. **D4 的结构化未定项**
   - `fall_E` 中全局开关与容器内部策略的合成语义；
   - window/组转换时旧稿/显式 discard、焦点恢复；
   - 多元素组的 T 组内元素计数/焦点操作的具体状态迁移。
9. **明确推迟/暂时不做**
   - 元素显式 owner/双向链表、元素自有字符串、D2 嵌套子容器、共享元素引用；
   - token 合并、Alt 移动选中元素、候选溢出边界、“更多”菜单。

## 3. 用户实际输入场景

以下场景把已定义行为和仍未知行为放进具体操作。

### 场景 A：在末尾用中文 IME 输入并进入高谬窗口

1. 用户在栈尾打开输入法，输入拼音并选择“你好”。
2. 组合未提交：不进入内核、不重分词/扫描、不执行 `fall_E`。
3. 候选提交：组合结束，执行 `fall_E`；高谬 T 尾输入按哨兵链创建 open 围栏，进入 E，并生成新哨兵。
4. 用户按 Space：open → window；window 处于 E。
5. 用户按 Enter：window 走显式收尾（结算旧稿、转多元素组）并定位到帧末。
6. 用户再按 Enter：只有此时哨兵收到 Enter，才提交/出栈。

已定义：IME 提交时机、哨兵链、window 转组、显式收尾、高谬哨兵提交。  
未定义：`fall_E` 在哨兵/围栏上的精确执行顺序、组内 T/E 焦点精确规则、旧稿/Y1 在新容器模型中的细节。

### 场景 B：在 T 中移动后按 Enter

1. 用户在高谬 T 中按左方向移动 token，光标停在非哨兵容器。
2. 按 Enter：由该容器接收，执行显式收尾/默认安全并定位到帧末；不提交。
3. 光标到帧末后再次按 Enter：哨兵收到 Enter，提交/出栈。

已定义：Enter 归属、显式收尾、高谬只有哨兵提交；普通模式无哨兵，T default handler 在帧尾提交。  
未定义：光标位于 open fence 但不在 E 时的 Enter 处理；window 期间的完整全局事件分发矩阵。

### 场景 C：window 结束后编辑组里的某个 token

1. window 结束转多元素组，组内有 `甲、乙、丙` 三个 token。
2. T 在组内停在 token 之间（需要 T 组内导航，尚未定义）。
3. 鼠标点击某个 token：`ENTRY_MOUSE`；执行 group 的 `fall_E`；是否替换由 group_ops/全局开关决定。
4. 用户输入文本：进入 group E，`ElementFocus` 指向该 token；由 group_ops 操作该元素。
5. 用户退出 E：焦点/组的退出边界尚未定义。

已定义：组元素直接持有、T token 计数 3、fall_E 容器级、IME 在组合结束时。  
未定义：T 如何在组内停靠/移动、鼠标入口容器策略、E 的焦点退出、group E 与 window E 的共享规则。

### 场景 D：token 首重新输入以及开关

1. 用户把 T 光标放到 token 左边界，开始输入。
2. 若全局开关允许、容器 ops 策略决定替换，则执行 token 首替换；否则进入回退行为。
3. 关闭开关时，T 在 token 首输入的回退行为（编辑现有 token 或新建 token）尚未定义，由容器 ops 结合业务场景论证。

已定义：全局开关、容器级 fall_E、容器 ops 决定策略、IME 组合结束时执行。  
未定义：开关默认、容器策略具体规则、鼠标/token 内输入是否替换、关闭后的回退行为。

### 场景 E：跨 token 选择并替换

1. 用户在组内/跨组选择一段文本；选区代理容器和三级映射接受选择。
2. 输入替换文本：选区先删除，再输入；是否再次替换由容器 ops 决定。
3. 输入法组合结束才执行 `fall_E`。

已定义：选区代理基本规则、三级映射、组合结束时执行 fall_E。  
未定义：代理缓冲区/提交取消、选区替换后的 fall_E 策略、与组 E 焦点的交互、撤销细节。

## 4. 当前实现状态

- 旧实现：V1 单帧 T/E、拼音扫描/替换/候选、高谬 V1/V1.1 的大部分行为、正式 UI、绑定和提交流程已经存在。
- 目标模型：D4 扁平容器、哨兵链、ElementFocus、容器级 fall_E、显式收尾、window 转多元素组、选区代理等仍是设计；尚未实现。
- 已开始实现：通用 `EventDispatcher` 第一版（`src/kernel/eventDispatcher.ts`，`tests/event-dispatcher.test.ts`）和容器/T-E 骨架 `StateRuntime`（`src/kernel/stateRuntime.ts`，`tests/state-runtime.test.ts`）；`StateRuntime.dispatch` 已接入 active container/T default 鼠标 handler，但尚未接入 `InputStackSession`、旧高谬实现或 UI。
- 现有 87 个旧测试覆盖旧模型；新增 13 个 dispatcher 测试、156 个 state runtime/handler 测试、8 个兼容投影测试、9 个兼容客户端测试、6 个并行宿主测试、8 个兼容扫描测试与 2 个 headless UI 冒烟测试后共 289 个测试；业务场景 E2E 另见 `scripts/scenario-e2e.mjs`，真实浏览器并行冒烟另见 `scripts/state-formal-smoke.mjs`，真实 VS Code 扩展宿主/Webview/目标编辑器冒烟另见 `scripts/vscode-host-smoke.mjs` 与 `scripts/vscode-webview-smoke.mjs`；不能据此认为目标状态机已实现。
- 目标模型仍处于设计/分阶段实现阶段；本文件不是实现完成声明。
