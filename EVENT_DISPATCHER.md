# 通用事件分发器（Event Dispatcher）设计

> 状态：架构设计已确认；**第一版 EventDispatcher 已实现**（`src/kernel/eventDispatcher.ts`），尚未接入 `InputStackSession`/UI。用户确认采用 **模型 C**：通用事件分发层 + 窗口/哨兵/容器作为 handler；**普通模式不启用哨兵**。
> 目的：把“尾部事件归哨兵、窗口需要全局优先”等需求交给通用分发层；哨兵只保留“尾部位置所有者/尾部 handler”的身份，不把整个内核变成哨兵专属分发器。
> 关系：运行态与容器见 [STATE_MACHINE.md](STATE_MACHINE.md)；高谬窗口/哨兵见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)；核心边界见 [CORE_SCOPE.md](CORE_SCOPE.md)。

## 1. 目标与质量要求

用户澄清的“高可用”不是集群/故障转移，而是：

- 以后复用时**看得懂**：接口小、职责单一、优先级和生命周期写清楚；
- 复用时**不需要大改**：新增一个 handler 主要写 handler 本身，不改分发器核心；
- 行为确定：同一状态 + 同一事件 + 同一 handler 集合，结果稳定；
- 不漏事件、不重复处理、不死循环、不调用已经失效的 handler。

非目标：

- 不是通用插件总线；第一版不开放任意外部 handler 动态抢事件；
- 不把高谬窗口业务逻辑塞进分发器；
- 不让分发器拥有状态机事务/撤销语义；它只负责把事件交给当前合适的 handler。

## 2. 结构

```text
Runtime
  └─ EventDispatcher
       ├─ Priority 0: tail sentinel handler  (RUN_T + 事件目标在帧尾)
       ├─ Priority 1: window/fence control handler
       ├─ Priority 2: active container handler (E)
       └─ Priority 3: T default handler
```

- `EventDispatcher` 不知道 `fence`、`window`、`high-miss` 等业务名词；
- window/fence、E 容器、尾部哨兵、T 默认都通过通用 handler 接口参与；
- 具体容器 ops/E/T 的状态变更仍由 handler 自己调用现有状态机；
- 哨兵仍然是尾部插入位置的所有者，只是不再兼任全局分发器。

## 3. 最小接口

```c
typedef enum {
    DISPATCH_UNHANDLED = 0,   /* 没有消费，继续交给下一个 handler */
    DISPATCH_HANDLED,         /* 已消费，本轮分发结束 */
    DISPATCH_HANDOFF          /* 显式移交给指定 handler */
} DispatchOutcome;

typedef struct {
    DispatchOutcome outcome;
    HandlerId handoff_to;     /* 仅 DISPATCH_HANDOFF 有效 */
} DispatchResult;

typedef struct EventHandler {
    HandlerId id;
    const char *name;         /* 仅调试/可读性，不参与业务判断 */
    uint32_t priority;        /* 固定带：0 tail, 1 window/fence, 2 active container, 3 T default */
    DispatchResult (*handle)(EventHandler *self, Runtime *rt, const Event *ev);
} EventHandler;
```

- `handle` 只能返回三种结果；
- handler 不得直接调用 dispatcher 递归分发；如需产生后续事件，返回/加入 runtime 事件队列；
- `HANDOFF` 是窄口：目标必须是当前已注册的 handler，且分发器会记录本轮已访问的 handler，防止循环。

## 4. 当前优先级（已确认）

| 优先级带 | Handler | 何时接管 | 负责的事件 | 责任 |
|---|---|---|---|---|
| 0 | tail sentinel handler | `RUN_T` 且事件目标在帧尾 | 帧尾事件/尾部输入 | 拥有尾部插入位置；可 handoff 给 window/fence handler |
| 1 | window/fence control handler | window/open fence 生命周期存在时 | 高谬控制事件（Space/Enter/window 退出等，handler 自己按原因筛选） | 高谬窗口优先；窗口/围栏状态变更、重新进入 E 的路由 |
| 2 | active container handler | `RUN_CONTAINER` | 字符/焦点容器编辑、容器内导航等 | 调用活动容器 ops；不处理高谬窗口控制事件 |
| 3 | T default handler | 始终 | 普通 T 事件 | 顶层移动、普通输入、T 默认行为 |

### 4.1 事件矩阵（已确认）

| 运行状态/目标 | 事件类型 | 先交给 | 说明 |
|---|---|---|---|
| `RUN_T` + 帧尾 + window/fence 活跃 | 尾事件（含 Space/Enter 等） | tail sentinel | 哨兵先收；需要窗口控制时 handoff 给 window/fence handler |
| `RUN_T` + 非帧尾 + window 活跃 | window 控制事件 | window/fence control | 窗口控制事件优先级高于普通 T/sentinel |
| `RUN_T` + 非帧尾 + window 活跃 | 其他事件 | T default | 窗口控制不吞掉普通事件 |
| `RUN_CONTAINER` + window 活跃 | window 控制事件 | window/fence control | 高谬窗口优先 |
| `RUN_CONTAINER` | 字符输入/焦点/容器内导航/鼠标 | active container | 容器 ops 处理；鼠标点击焦点外先 exit_T |
| `RUN_T` + 帧尾 + 高谬哨兵存在、无 window/open fence | 尾事件 | tail sentinel | 高谬哨兵负责；只有哨兵收到 Enter 才提交 |
| 普通模式 + 帧尾（无哨兵） | Enter/尾事件 | T default | 普通模式由 T default handler 在帧尾提交 |
| 其他 T | 普通事件 | T default | 顶层移动/默认输入 |

- **高谬帧尾时哨兵先收**，再由哨兵根据活跃 window/fence 决定 handoff；普通模式没有哨兵，帧尾提交由 T default handler 负责。
- **非帧尾窗口控制事件**仍由 window/fence handler 优先，符合用户确认的高谬窗口优先级。
- **高谬哨兵存在时，只有哨兵收到 Enter 才提交**；window/fence 活跃时由高谬优先级拦截，哨兵不直接提交。普通模式的提交归 T default handler。
- window 重新进入 E 仍复用通用 E 入口，不新增专用 re-entry API。

## 5. 哨兵作为 handler

- 哨兵触发：帧尾事件由 tail sentinel handler 接收；
- 哨兵仍拥有尾部插入位置，能决定是否使用自己、是否 handoff 给 window/fence；
- `handoff` 只转移**本次事件处理**，不转移尾部所有权；
- 窗口结束时，window control handler 在生命周期转变的同一事务中失活，哨兵恢复普通分发；
- 哨兵不得自行实现第二套分发器；它只返回 `HANDLED` 或 `HANDOFF`。

## 6. 生命周期与解析（已确认）

1. handler 的激活/失活由内核状态机事务触发：
   - window/fence 创建/结算时注册/注销 window handler；
   - E 进入/exit_T 时激活/失活 active container handler；
   - 哨兵创建/替换时更新 tail handler；
   - T default 始终有效。
2. dispatcher 持有 handler 的注册表；每个注册项有稳定 HandlerId、固定优先级带、active 状态；注册/注销只由核心状态机进行，第一版不开放任意外部插件注册；
3. 每次分发开始时取当前注册表和 active 状态的快照；handler 在一次分发中改变注册表时，本轮不以新注册表重新排序；
4. 同一优先级带内不允许两个会重叠处理的 handler；如必须并存，用稳定 HandlerId 做 tie-break，不依赖注册顺序；
5. handoff 目标必须是当前已注册且 active 的 handler；目标不存在/已失活/本轮已访问时采用 fail-soft，继续交给请求者之后的下一个 handler，并记录原因，不能静默丢失；
6. 第一版不引入 generation 机制；同步事件、核心生命周期清理和 HandlerId+active 检查已足以避免 stale handler。未来若引入异步事件队列、延迟回调或跨生命周期保存引用，再增加 generation/epoch，并在分发前校验。

## 7. 重入、循环与事件队列（已确认）

- 第一版 `dispatch` 对同一个事件同步处理；不引入通用 runtime 事件队列；
- handler 不递归调用 dispatcher；需要从当前层转到另一层时用 `HANDOFF` 处理同一事件；
- 现有“E 边界退出/鼠标 E→T 后把同一事件交给 T”通过显式 handoff 或 runtime 的受控重分发实现，不能偷偷在 handler 里直接调用另一个 handler；
- `HANDOFF` 链有最大跳数（第一版建议 8），并记录已访问 HandlerId；重复目标/超过跳数视为 fail-soft 并记录原因；
- 事件处理中若状态机改变导致 handler 失活，代码不得继续调用该 handler；
- 如果未来确实需要 handler 产生“新事件”，再引入 runtime 级 FIFO；当前不为假想异步提前增加队列。

## 8. 复用方式

新增 handler 的步骤：

1. 定义它能处理的事件集合和 `active` 条件；
2. 定义唯一 id、名称、优先级；
3. 实现 `handle`（返回 UNHANDLED/HANDLED/HANDOFF）；
4. 在状态机进入/退出时注册/注销；
5. 增加优先级、handoff、生命周期测试；
6. 尽量不修改 dispatcher 核心。

适合复用的当前/未来对象：

- 高谬 window/fence control；
- 尾部哨兵；
- 高谬窗口重新进入 E 的路由；
- 选区代理的全局鼠标/提交事件（若未来确有全局捕获需求）；
- 保护容器的策略事件（若未来确有全局捕获需求）。

用户已确认：**普通模式不启用哨兵**。分发器是通用层，普通模式走 T default handler 并可在帧尾提交；当前不引入普通哨兵，若未来出现新的普通模式需求再单独评估。

## 9. 与现有模型的关系

- 当前 `STATE_MACHINE.md` 的 `runtime_dispatch` 是控制流骨架；引入 dispatcher 后，它是 root 分发入口的通用实现；
- `exit_T`/`fall_E`/窗口显式结算等仍由容器 ops / fence_ops 负责；dispatcher 只调用 handler；
- T/E 不增加“高谬特殊状态”；高谬窗口通过 handler 过滤事件；
- 哨兵不再是高谬总控制器的唯一候选；通用 dispatcher + window handler + sentinel handler 是当前方向。

## 10. 已确认与实现时仍需细化

已确认：

1. 事件矩阵采用 4.1：T+帧尾时 tail sentinel 先收并 handoff；非帧尾 window 控制事件由 window/fence handler 优先；E 内由 active container 处理其余事件。
2. 优先级采用固定命名优先级带（0 tail sentinel、1 window/fence control、2 active container、3 T default）；第一版不做任意数值 priority。
3. handler 注册表由核心状态机控制；同一带内不重叠，必要时用 HandlerId tie-break；不用注册顺序决定语义。
4. handoff 目标失效时 fail-soft，继续下一个 handler，并记录原因。
5. 第一版不做 generation；同步生命周期清理 + HandlerId/active 检查足够。未来异步/延迟回调再引入。
6. 第一版不做通用事件队列；同一事件用 HANDOFF，handler 不递归分发。
7. 选区/保护先复用 active container handler；只有确需全局捕获时才新增独立 handler。
8. 普通模式不启用哨兵。

实现时仍需细化：

- 具体的 `EventKind` 分类及 window/fence handler 的事件过滤条件；
- 优先级带的数值命名、事件消费返回与 handoff 的错误码；
- window/fence handler 在 E 内处理 Space/Enter 与 active container 的精确边界；
- 未来新增全局捕获 handler 的优先级插入规则。

## 11. 结论

采用 **模型 C**：

- **通用 Event Dispatcher** 负责优先级、生命周期、handoff、重入保护；
- **哨兵**是处理尾部事件和尾部插入位置的 handler 之一，不再承担全局分发器职责；
- **window/fence**是拥有高优先级控制事件处理器的对象，其内部状态和 ops 自理；
- 新增/复用功能主要写 handler，并在状态机生命周期中注册/注销，不改分发器核心。

“高可用”在本设计中的含义是：**可读、可复用、事件不丢、不重复、不死循环、失效 handler 不会被调用**。

普通模式不启用哨兵；高谬哨兵仅在高谬模式存在，并作为 tail sentinel handler 参与分发。普通模式的帧尾提交由 T default handler 负责。

## 12. 第一版实现状态

已实现：

- 文件：`src/kernel/eventDispatcher.ts`
- 类型/函数：`EventDispatcher`、`EventHandler`、`DispatchResult`、`handled`、`unhandled`、`handoff`、`DispatchReport`、trace 记录、`EventDispatcherOptions.maxHandoffHops`；
- 行为：优先级排序、HandlerId tie-break、active 快照/失活跳过、handoff、handoff 循环/失效/上限 fail-soft、注册/注销/查询/setActive；
- 测试：`tests/event-dispatcher.test.ts`（13 个测试，覆盖优先级、tie-break、inactive/动态激活、handoff、失效目标、循环、跳数上限、注册约束）；
- 已从 `src/kernel/index.ts` 导出。
- 已接入 `StateRuntime` 的鼠标事件：active container handler（优先级 2）与 T default handler（优先级 3）已实现；T 中点击 token 进入 E，E 中焦点外点击先 exit_T 再由 T default 处理同一鼠标事件；测试见 `tests/state-runtime.test.ts`。
- 高谬骨架已实现：tail sentinel handler（优先级 0）和 window/fence control handler（优先级 1）；T 帧尾 text-input 会使用哨兵生成 open fence + 新哨兵，T 帧尾 Space 经哨兵 handoff 给 window/fence handler，open fence 可转为 window；普通模式没有哨兵时不会注册/激活 tail handler。
- window/fence control 已实现 Space（open→window）与 Enter（显式 finalize：退出 E、调用 exit_T、转为 window-group、光标到帧尾）；T 中点击窗口内 token 通过通用 T default/E 入口重新进入 E，不新增专用 re-entry API。
- 文本编辑骨架已接入：E 中 text-input 在焦点元素内插入并调整后续 Range；T 中 text-input 按光标定位 token/gap 后进入 E；token 左边界且 `fall_E` 返回 replace 时先删除旧 token 文本再插入；帧尾普通模式可创建新 token 容器；全局开关关闭时编辑现有 token 起点。
- E 内基础编辑键已接入：Backspace/Delete 在焦点元素内按码点删除一个字符；非 BMP 字符按一个码点处理。
- T token 导航已接入：T default handler 处理 ArrowLeft/ArrowRight（右 1 token、左 4 token，跳过 gap，组子 token 逐个计）；E 内方向键到焦点边界会先 `exit_T("arrow")`，同一事件 handoff 给 T default 按 T 规则移动；E 内非边界方向键仍只移动焦点内光标。
- T Backspace/Delete 已接入：token 左边界 Backspace 删除紧邻 gap 的一个字符（gap shortcut）；否则删除前一个 token 单位；Delete 在 gap 内删除一个字符，否则删除后一个 token 单位；删除后清理空元素/空普通容器；E 边界 Backspace/Delete 会先 `exit_T("backspace"|"delete")` 再 handoff 给 T default。
- 选区基础移动/删除已接入：`key-press` 支持 `extend`；T Shift+方向键每次扩展 1 token；E 内 Shift 按字符扩展，越出焦点先 `exit_T("arrow")` 再由 T 接管并继续扩展；T 非 Shift 方向键先折叠选区；T/E 非空选区上的 Backspace/Delete 先删除选区；T 选区删除后清理空元素/空普通容器；T 选区 adopt 替换/删除已支持。选区代理容器、鼠标拖选/跨容器选区、Shift 鼠标、复制粘贴、高谬 window 选区仍未实现；gap shortcut 已迁移到 gap container 的 `ops.delete_unit`（默认回退运行期实现）。
- Selection 基础状态已接入：`cursor` + `selectionAnchor`、`setSelection`/`getSelectionRange`、边界裁剪与内部编辑清除；尚未接入 UI 选区渲染和鼠标/Shift 选区。
- `adoptTextFromUI` 兼容入口 v0.3 已接入：同文本选区同步；普通模式 T 光标处纯插入复用 T default handler（包括 token 首 fall_E 替换，内核文本可变短于 DOM 文本）；普通模式 T 选区替换/删除；E 焦点内单次插入/删除/替换与焦点内选区替换（高谬窗口旧稿按码点消耗）；字符模式直接编辑；已知光标/选区优先于纯文本 diff；高谬 E 内编辑可用；高谬 T 帧尾原生输入会使用哨兵开 open fence、建档 token 并进入 E；高谬 T 选区、高谬窗口 T 输入、焦点外编辑明确拒绝且不改状态；跨容器/自动重分词 adopt 仍待实现。
- 提交归属与事务已接入：clean-tail Enter（选区折叠、光标在帧尾、无活动 fence/window）由 active container（E）/T default/tail sentinel/character mode 调用 `beginEnterCommit`；E 提交先 `exitToT("explicit")`；空帧强制提交 `"\n"`；高谬 open fence/window 仍先由 window/fence handler 显式 finalize，第二次 Enter 才提交；非 clean tail 的 Enter 只回帧尾/折叠选区，不提交。`beginEnterCommit` 设置 pending 锁与 `lastCommit`，`cancelCommit` 保留 frame，`finishCommit` 清空 frame（高谬保留一个哨兵）；`CommitResult` 含 `insertedText`/`withNewline`，支持 `appendTrailingNewline`；`StateSessionHost.willCommit` 与 `beginEnterCommit` 对齐（空帧也走宿主事务）。
- 正式 UI 鼠标链路：`mousedown` 记录落点但不 dispatch（避免重建 DOM 吞掉原生 caret/拖选），`mouseup` 非拖选时发送 `mouse-press` 并显式 `set-selection`；`set-selection` 经 `setSelectionFromUI` 在选区离开 E 焦点时先 `exit_T("mouse")`。T 点击 token 内部进入 E，点击 gap/边界仍为 T；拖选保持 T 选区。

尚未实现/接入：

- 已接入默认路径：浏览器开发页与 VS Code 扩展默认使用 `StateRuntime`/`StateKernelClient`/`StateSessionHost`；`legacy` 保留回退（`?kernel=legacy` 或设置 `textCreationInputStack.kernel="legacy"`）；
- window 的旧稿/Y1、Space/Enter 结算、非 Y1 左端退出、窗口内 E 编辑、窗口内候选替换（不重分词、调整元素/旧稿范围）、字符模式旧稿/Y1（逐码点消耗、冻结 tokenization 下元素覆盖）、窗口 T 尾部输入（隐式进入窗口内 E）已实现；T 组内 Enter 导航尚未实现；
- T 删除/方向键、选区、撤销、字符模式、扫描、旧稿/Y1 已接入；普通 E 退出时默认自动重分词（`retokenizeOnExit`），高谬 fence/window 内 E 退出保持冻结；最终 tokenizer/保护容器重构尚未接入；
- 选区代理容器、鼠标拖选/跨容器选区、复制粘贴仍未实现。

当前测试基线：`pnpm typecheck` 通过，`pnpm test` 12 个测试文件/289 个测试全部通过，`pnpm build` 通过；`pnpm scenario:e2e` 业务场景 E2E（高谬 token-boundary、Y1 字符移动、模式切换即时退出 E/重建、视觉 token E→T、保护块逐字回跳、尾部固定保护下划线、T 右移跳过单/多符号 gap 落 token 首、clean-tail/空帧 Enter、宿主复制状态卡片）通过；`pnpm adversarial:e2e` 红队 15 场景族 + 160 步 fuzz 仅 1 条 NOTE、无 TRAP（见 [ADVERSARIAL_REVIEW.md](ADVERSARIAL_REVIEW.md)）；`pnpm smoke:state-formal` 真实浏览器并行 UI 冒烟通过；`pnpm smoke:vscode` 在真实 VS Code 扩展宿主中分别以 `next` 与 `legacy` 内核激活并通过真实目标编辑器提交冒烟，并额外通过内嵌 Webview DOM → clean-tail 一次 Enter → 真实目标编辑器文件/状态卡片 JSONL 的端到端冒烟；host `next` 还验证真实 `vscode.env.clipboard` 的状态卡片复制。这里的实现仍是分阶段基础设施，不意味着目标状态机已经完成。
