# D4 扁平容器模型 — 数据结构、公理与业务场景（工作稿）

> 状态：D4 已被接受为工作模型；未实现，代码冻结。ElementFocus 已被接受；E 以焦点元素为退出单位；window 的 exit_T 保留 window，允许 window 在 T 中继续存在；元素沿用原 token/gap 单元；不显式存储 owner，由 ElementFocus/调用上下文携带归属；采用方案 R（Frame 拥有字符串、Element 持有 Range）；D2 暂不推进（没有未来复用场景）；fall_E 默认策略已确认，T 组内导航仍待完善。
> 关系：容器总体模型见 [STATE_MACHINE.md](STATE_MACHINE.md)；高谬行为见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)；核心/非核心边界见 [CORE_SCOPE.md](CORE_SCOPE.md)。

## 1. 目标与已知业务需求

目前确认的业务需求：

- token 粒度约为两个中文字符或一个英文单词，用户需要按 token 单位导航；
- 一个包含多个 token 的 window 组在 T 的 4/1 计数中，组内 token 要逐个计数（例如 `甲、乙、丙` = 3 个 token）；
- 用户要能在组内停在子 token 之间，并编辑指定的 token；
- 一个 window/围栏可以有多个元素，保留组身份；
- 哨兵位于尾部、排除在 `cap` 之外；使用哨兵后产生新哨兵；
- E 的进入目标、pre-E hook、显式收尾、撤销快照等已有约定。

已确认：

- ElementFocus 可接受：E 的活动容器是多元素容器，编辑目标是其中的元素。
- 元素就是之前的 token/gap 单元；逻辑上归属一个容器，但不显式存储 owner。
- 元素持有 Range，Frame 拥有字符串（方案 R）；元素不直接持有字符串。
- `fall_E` 是容器 ops 挂载的 pre-E hook：以容器内任意元素进入 E 时，先执行该容器的 `fall_E`；`container_ops` 决定对容器内所有元素的操作行为；是否替换由容器 ops/配置决定，不是元素级 fops。
- `fall_E` 默认策略已确认（3.3.2）：全局开关默认开启；默认只有 T 文本输入在 token 首且焦点为 token 元素时替换；关闭开关后编辑现有 token 首部；鼠标/内部输入/选区/gap/哨兵不替换。
- window 的 E 与普通组 E 共用“以焦点元素为退出单位”的规则；window 的 `exit_T` 保留 window 生命周期/旧稿，不自动结算；window 可在 T 中继续存在。
- 没有已想到的 D2 复用场景；D2 复杂度不看好，暂不推进。

仍待确认：

- T 在组内停靠时的方向/选择/Enter 处理，组边界/focus 维护；
- window 在 T 中继续存在时的重新进入 E 与焦点恢复细节；window 优先级已确认为高谬分发器优先，但具体事件表待补。

## 2. 公理式基线（Hilbert-like working axioms）

这里的“公理”指不可再向下解释的工作前提；若代码需要新增行为，应先确认它是由哪条公理或业务需求推出，否则不作为核心实现。

- **A0 单一真源**：帧文本、容器、元素、T/E、哨兵、选区、撤销状态由内核控制流拥有；UI/运行时/包只提供输入或投影。
- **A1 顶层序列**：Frame 顶层是有序容器序列，外加一个未使用的尾部哨兵；哨兵不计入 `cap`。
- **A2 元素是叶子**：在 D4 中，`Element` 只有 `TOKEN`/`GAP` 两种叶子内容，不是容器；容器直接持有元素。
- **A3 所有权**：容器拥有自己的元素；哨兵拥有帧尾插入位置；T 的 token 单位是 token 元素（gap 元素不计数）。
- **A4 运行态**：只有 T / 容器激活（RUN_CONTAINER）两种运行态；容器激活的具体行为由 `ContainerOps` 决定。
- **A5 E 目标**：E 的目标是容器；在 D4 中，多元素容器还需要一个当前编辑元素焦点（`ElementFocus`），否则无法区分组内的 `甲/乙/丙`。
- **A6 哨兵链**：高谬模式始终有且只有一个未使用尾部哨兵；使用后转为非哨兵容器并创建新哨兵；`cap` 不计哨兵。
- **A7 Enter**：高谬模式有哨兵时，只有哨兵收到 Enter 才提交/出栈；普通模式不启用哨兵，由 T default handler 在帧尾提交；其他容器显式收尾后定位到帧末。
- **A8 事务**：E 会话和选区事务都有状态快照；只有明确 discard/settle 函数才能丢弃内容。
- **A9 扩展边界**：通用编码/IME/渲染/平台能力不进入核心；需要新核心能力时先评估是否引入新的公理或容器类别。

## 3. D4 核心数据结构（C 风格伪代码）

```c
typedef struct Container Container;
typedef struct Runtime Runtime;
struct ContainerOps;          /* 定义见下方；Container 只保存函数表指针 */

typedef struct {
    uint32_t start;
    uint32_t end;
} Range;

/* A2：元素始终是叶子；D4 不允许元素本身是容器。 */
typedef enum {
    ELEMENT_TOKEN = 0,
    ELEMENT_GAP
} ElementKind;

typedef struct Element {
    ElementKind kind;
    Range range;              /* 相对 Frame 文本的范围 */
    uint32_t flags;
    /* 不存显式 owner；归属由 ElementFocus/runtime 上下文携带。 */
} Element;

typedef enum {
    CONTAINER_TOKEN = 0,      /* 单 token 元素，cap=1 */
    CONTAINER_GAP,            /* 单 gap 元素，cap=1 */
    CONTAINER_FENCE,          /* 高谬围栏/窗口；可多元素，带 lifecycle/ops */
    CONTAINER_WINDOW_GROUP,   /* window 结束后的普通多元素组（候选） */
    CONTAINER_SENTINEL,       /* 尾部哨兵；不计 cap */
    CONTAINER_SELECTION,      /* 选区代理；不在顶层队列 */
    CONTAINER_PROTECTED       /* 未来 */
} ContainerKind;

typedef struct {
    const struct ContainerOps *ops;
    ContainerKind kind;
    uint32_t flags;

    /* D4：所有子项都是叶子 Element，没有 Element*->Container* 递归。 */
    Element *elements;        /* 有序；TOKEN/GAP 元素 */
    uint32_t elementCount;
    uint32_t elementCapacity; /* 单元素容器为 1；fence/group 可扩展 */

    Range range;              /* 容器覆盖的文本范围 */
    /* 高谬 fence/window：lifecycle、旧稿/Y1 等专用状态由 fence_ops 管理 */
} Container;

/* D4 为满足“在组内编辑指定 token”引入的最小额外状态。 */
typedef struct {
    Container *container;     /* 拥有该元素的顶层容器 */
    uint32_t elementIndex;    /* 当前编辑/定位的 token 或 gap 元素 */
} ElementFocus;

typedef struct {
    Frame *frame;

    RunMode mode;             /* RUN_T / RUN_CONTAINER */
    Container *active;        /* RUN_CONTAINER 时的活动容器 */
    ElementFocus focus;       /* 组内聚焦元素；单元素容器为索引 0 */

    uint32_t cursor;          /* 当前帧文本偏移（全局口径） */
    uint32_t anchor;          /* 选区锚点 */
    UndoSession undo;
    int tokenize_frozen;
} Runtime;

typedef enum {
    ENTRY_MOUSE = 0,
    ENTRY_TEXT_INPUT,
    ENTRY_OTHER
} EntryCause;

typedef enum {
    FALL_E_NOOP = 0,
    FALL_E_REPLACE_FOCUSED_ELEMENT
} FallEAction;

/* ContainerOps 中用于 E 进入/退出的钩子（伪签名） */
typedef struct ContainerOps {
    FallEAction (*fall_E)(Container *self, Runtime *rt,
                          ElementFocus focus, EntryCause cause);
    /* 所有 E→T 离开前调用；容器自带数据安全/收尾；不得隐式丢弃内容。 */
    int (*exit_T)(Container *self, Runtime *rt, LeaveCause cause);
    /* input/delete/move 等元素操作函数统一属于该 ContainerOps */
    /* ... */
} ContainerOps;
```

### 3.1 关键字段说明

- **没有 `Element *children`，也没有 `Container **children`**：D4 中多元素容器的成员直接是叶子元素；不允许元素是容器，也不允许容器嵌套容器。
- `ElementFocus` 是 D4 为满足“T 停在甲/乙/丙之间并编辑指定 token”增加的**最小状态**。如果去掉它，E 只能看到整个多元素容器，无法指定要编辑哪个 token。
- `ContainerOps` 的输入/删除/移动函数需要接收 `Runtime`（内含 `focus`），或由 `Runtime` 在调用前把当前 focus 设好。也就是说，**D4 的复杂度从“递归容器”转移到了“元素焦点”**。
- T 的 4/1 token 计数：遍历顶层容器；对每个容器内的 `ELEMENT_TOKEN` 元素逐个计数；`ELEMENT_GAP` 跳过；哨兵不计数。`cap` 只数顶层普通容器。
- 对 `甲、乙、丙` 这样的 window 组：`cap` 计 1 个组容器；T token 计数按其 3 个 `ELEMENT_TOKEN` 算 3。
- 进入 E：活动容器是组容器（例如 `CONTAINER_WINDOW_GROUP`），`focus.elementIndex` 指定被编辑的 token 元素；`group_ops` 负责在该焦点元素上做字符/删除/移动操作。
- 窗口结束：`CONTAINER_FENCE` 可以原位转为 `CONTAINER_WINDOW_GROUP`，成员元素无需包装为子容器；生命周期的清理由 fence_ops 的显式收尾函数完成。

### 3.2 引用元素与本体的区别

上述 D4 采用**容器拥有元素本体**：`Container.elements` 中的元素归该容器所有，子元素不是容器，也不与别的容器共享。

用户最初也提到“元素可以是引用”。如果采用引用语义，需要额外回答：

- 引用指向什么（元素、字符范围，还是容器）？
- 被引用对象归谁所有，是否可以共享；
- T 的 token 计数是否会重复计算；
- 快照/撤销恢复时如何处理引用与本体。

在当前业务场景里，没有需要多个容器共享同一 token 元素的用例；采用引用会重新引入所有权/重复计数问题，建议先不引入。若以后有“同一段文本被多个组复用”的需求，再把它当作独立的引用模型讨论，而不是让 D4 默认自动支持。

### 3.3 `fall_E` 的容器级语义

用户已经消歧：

- 进入 E 时，不论触发元素是容器中的哪一个，先执行**该容器 ops 的 `fall_E`**；
- 不存在“每个元素自己的 fall_E / ops”；元素只是内容单元；
- `container_ops` 决定对容器内所有元素的操作行为；
- 是否需要替换由容器 ops 或用户配置决定。

因此建议的 E 进入顺序固定为：

```c
static int enter_e(Container *c, Runtime *rt, ElementFocus focus, EntryCause cause)
{
    FallEAction a = c->ops->fall_E(c, rt, focus, cause);
    /* 根据容器策略，fall_E 可以 no-op，也可以删除/替换焦点元素；
       具体元素操作仍由 c->ops 提供，不调用元素自己的 ops。 */
    rt->active = c;
    rt->focus = focus;
    rt->mode = RUN_CONTAINER;
    return a;
}
```

- 若 `fall_E` 返回替换动作，`c->ops` 执行删除/替换；不是 T 硬编码“token 首必删”。
- 典型的默认行为需要待定：我建议保留当前用户可见的 token 首替换作为默认容器配置，鼠标点击或 token 内进入 E 默认不替换；用户配置可以关闭/开启替换。需要你确认这个默认和触发条件。
- window 的 E 和普通组的 E 可以共用这一框架；具体焦点/退出边界见第 4 节第 2 项。

#### 3.3.1 `fall_E` 替换配置（部分确认）

已确认：

- `fall_E` 每次进入 E 都执行，不论触发元素是哪一个；
- 是否替换必须由容器策略显式决定，不能由 T 暗藏规则；
- **用户配置是一个全局开关**，不是对每个容器分别配置；理由是帧是快进快出的；
- 关闭 token 首替换后的回退行为、鼠标点击/token 内输入是否替换，都**由容器 ops 决定**，需要结合业务场景继续论证；
- IME 的 `fall_E` 应在**组合结束时**执行。

关键约束：

- 替换是破坏性动作，默认只应在原有习惯的触发条件下发生；
- 容器 ops 决定容器内所有元素的行为，不把配置/策略挂到元素上。

建议引入最小上下文：

```c
typedef enum {
    ENTRY_T_TEXT_INPUT = 0,     /* T 中打字进入 E */
    ENTRY_MOUSE,                /* 鼠标/点击进入 E */
    ENTRY_SELECTION_REPLACE,    /* 选区删除后的替换 */
    ENTRY_PROGRAM               /* API/内部程序进入 */
} EntryCause;

/* 这些是容器 ops 的内部策略，不是用户逐容器配置；用户只有全局开关。 */
typedef struct {
    bool replace_on_token_start_input;
    bool replace_on_mouse;
    bool replace_on_inside_input;
} FallEPolicy;
```

- 容器 `fall_E` 读取 `EntryCause`、焦点元素和容器内部策略，返回是否替换；
- 全局用户开关与容器内部策略的关系仍待定义：开关关闭时是否禁止所有替换、开关打开时容器 ops 是否仍可按原因选择不替换；
- 关闭 token 首替换后的回退（编辑现有 token 首部还是新建 token）由容器 ops 决定，具体策略待结合业务场景论证；
- 鼠标点击、token 内输入是否替换由容器 ops 决定，具体策略待结合业务场景论证；
- window/group 容器由 group_ops 决定；具体 group 策略待论证；
- IME 组合结束时才执行 `fall_E`，未提交的组合不进入内核。

#### 3.3.2 默认容器策略（已确认）

用户确认按本节提案执行。把“全局开关”定义为唯一的用户级开关：

```c
bool entry_replace_enabled;   /* 已确认默认 true，保留旧用户可见行为 */
```

它只放行/禁止**破坏性替换**；不阻止 `fall_E` 执行其他数据安全/哨兵转换操作。

默认容器 ops 的策略如下：

| 容器/触发 | 全局开关 ON | 全局开关 OFF | 业务理由 |
|---|---|---|---|
| token 容器，T 文本输入在 token 左边界 | 替换焦点 token 元素 | 进入现有 token 的 E，光标在 token 首，按字符插入；不新建 token | 开关 ON 保留键盘重填 token 的习惯；OFF 仍能安全编辑 |
| token 容器，鼠标点击/内部输入 | 不替换 | 不替换 | 点击 token 内改错字不应清空 token |
| group/window，T 文本输入在焦点 token 左边界 | 替换焦点 token 元素 | 编辑现有焦点 token | 组内 token 是独立业务单位；不因组而改变 token 语义 |
| group/window，鼠标点击/内部输入 | 不替换 | 不替换 | 鼠标/内部精确定位优先 |
| gap 容器 | 不替换 | 不替换 | gap 无 token 单位，不能整段删除 |
| 选区代理/选区替换 | 不替换 | 不替换 | 选区已经先删除，再次替换会重复破坏 |
| 哨兵 | 不替换 | 不替换 | 哨兵不是 token；其使用/转换由自身 fall_E 处理 |
| window 旧稿/显式结算 | 不走 fall_E 替换 | 不走 fall_E 替换 | 旧稿结算由独立显式 finalize/discard 负责 |

统一判定规则：

- 只有 `cause == ENTRY_T_TEXT_INPUT`、focus 是 token 元素、光标在该 token 左边界、且 `entry_replace_enabled == true` 时，默认 ops 才返回替换；
- 鼠标、token 内输入、选区替换、IME 内部组合都不触发替换；IME 只在组合结束时按真实文本输入进入上述判定；
- 关闭开关的回退由默认 ops 明确实现为“编辑现有 focus 元素首部”，而不是新建 token；
- 自定义容器 ops 可以用自己的策略覆盖，但必须明确声明；用户不逐容器配置；“容器 ops 决定”指扩展/开发者定义容器行为，而不是给终端用户每容器表单。

代码结构上可以表示为：

```c
static FallEAction default_fall_E(
    Container *self, Runtime *rt, ElementFocus focus, EntryCause cause)
{
    if (!rt->settings.entry_replace_enabled) return FALL_E_NOOP;
    if (cause != ENTRY_T_TEXT_INPUT) return FALL_E_NOOP;
    if (!focus_is_token_element(self, focus)) return FALL_E_NOOP;
    if (!cursor_at_element_left_boundary(rt, focus)) return FALL_E_NOOP;
    return FALL_E_REPLACE_FOCUSED_ELEMENT;
}
```

已确认：

1. 全局开关默认取 `true`（保留旧行为）。
2. 默认策略接受“关闭后编辑现有 token，不新建 token”。
3. group/window 的默认 `fall_E` 沿用上述 token 首替换规则；window 的旧稿结算仍由显式 finalize/discard 处理。
4. 第一版终端用户只有全局开关；容器内部策略可以由扩展作者通过自定义容器 ops 覆盖，但需明确声明。

### 3.4 元素是否显式拥有所有者

逻辑上已确定：**Container 拥有自己的 Element**。已决定：**不显式存储 owner**；归属由 ElementFocus/调用上下文携带。

#### 选项 A：隐式所有权，上下文携带 owner（已采用）

- `Element` 不存 `owner` 字段；
- 所有元素操作都必须以 `ElementFocus`/`ElementRef` 形式传入：
  ```c
  typedef struct {
      Container *container;   /* owner */
      uint32_t elementIndex;
  } ElementRef;
  ```
- `Element` 不是独立可编辑对象；API 不暴露裸 `Element *` 的写操作；
- 容器拥有元素数组，元素只是内容；
- 窗口转组、组移动时，元素不需要更新 owner 字段。

**优点：**

- 只有一个结构真源：Container → Element；
- 不会产生过期 owner、搬迁更新、GC/生命周期环；
- 快照、移动、窗口转换、删除更简单；
- “代码必须记住 owner”这一问题由类型系统解决：任何元素引用都自带 owner；
- D4 已有 `ElementFocus`/`ElementRef`，不需要新增内存字段。

**代价：**

- 不能从一个裸 `Element*` 直接问“你的容器是谁”；
- 所有 API、扫描器、选区映射必须接受/传递 ElementRef；
- 如果有跨容器引用（未来），需要额外稳定 ID。

#### 选项 B：显式父指针 / 双向关系

- `Element.owner` 指向拥有它的 Container（非拥有型反指针）；
- Container 持有 elements，Element 反指 owner；
- 若再加 `prev/next`，才是“双向链表”形态。

**优点：**

- 可以从元素直接找到容器；
- 某些局部操作可以少传 owner。

**代价：**

- owner 是派生数据，必须在 fence→window group 转换、插入/删除、重排、快照恢复时同步更新；
- 容器/元素移动或指针数组重分配时容易悬空；
- 在 C/C++ 中形成双向链接，生命周期和调试更复杂；
- 若使用 C++/WASM，指针地址变化、序列化、快照会带来额外约束；
- 若只是“父指针”而不是 prev/next，它并不是双向链表；若再加 prev/next，就会为了很有限的导航收益增加更多链接。

**已采用：** 不显式存 owner，也不用双向链表。若未来确实需要直接反向查找，优先用**稳定的 owner ID**（例如容器 ID）或调试用父指针，并明确其非拥有、不可跨快照长期持有。

#### 为什么不需要 prev/next 数组

- D4 的 T 计数、E focus、选区映射、撤销快照都更依赖有序数组/索引；
- 帧和组都很小，数组遍历、插入、删除成本足够低；
- 链表会丢失随机访问，增加快照和调试复杂度；
- 元素 owner 关系是“Container 拥有 Element”，不是“每个元素必须形成链表”。

#### 业务场景印证

- **window 结束转组**：数组移动/替换 ops 即可；隐式 owner 不需要逐个改元素 owner。
- **组内选中一个 token 进入 E**：`ElementFocus` 已有 container+index，不需要 Element.owner。
- **选区代理映射**：选区映射保存 container+element，不需要元素反查 owner。
- **扫描/候选替换**：扫描器本来就在遍历容器/元素，有 owner 上下文。
- **撤销快照**：不需要维护 owner 反向指针，快照更容易一致。

### 3.5 元素持有字符串还是 Range

**A10 文本权威公理**：同一时刻只能有一个文本权威。不能同时让 Frame 拥有完整字符串、又让 Element 拥有独立字符串并各自被修改。  
两种合法方案：

#### 方案 R：Frame 拥有字符串，Element 持有 Range（已采用）

- Frame 是唯一文本权威；
- Element.range 指向 Frame 文本；
- 一次修改后，可能需更新被影响元素的 range；
- 全局 cursor、选区、扫描、IME/UI、目标提交都围绕 Frame 字符串/偏移工作。

**优点：**

- 全局文本操作（pinyin 扫描、选区映射、IME/UI 偏移、target commit）自然；
- 当前高谬的旧稿/Y1/window 范围规则本来就基于文本范围；
- 一个字符串真源，快照简单；
- 更容易与现有实现和 Node/浏览器字符串能力衔接。

**代价：**

- 元素本身不能脱离 Frame 读文本；
- 需要元素操作携带 Frame/Container 上下文；
- 编辑插入/删除后需要维护后续元素 range；
- 高谬结算、删除旧稿、窗口转换时需同时修正范围。

#### 方案 S：Element 直接持有字符串，Frame 文本为派生结果

- 每个 Element 自己拥有一段字符串；
- Frame 文本 = 按顺序拼接所有元素字符串（可为缓存）；
- 没有全局 Range 作为权威；
- cursor/选区需使用 `(容器, 元素, 字符偏移)` 或从派生缓存计算全局偏移。

**优点：**

- 元素自包含，不会因全局编辑导致 range 失效；
- 组移动、window 转组、局部 token 编辑职责更局部；
- 不需要为读取文本找到 Frame；
- 若不需要 owner，元素结构和文本内容更独立。

**代价：**

- 全局扫描、选区、IME/DOM 偏移、target commit 需要从元素拼接或使用派生缓存；
- 现有高谬旧稿/Y1、范围覆写需要重新表示为“元素区间/跨元素范围”；
- tokenize 可能需要拆分/合并元素字符串；
- 元素数量多时内存分配、快照体积和缓存失效管理更复杂；
- 必须保证 Frame 缓存不是第二权威。

**已采用：** **方案 R：Frame 拥有字符串 + Element 持有 Range**。理由是高谬旧稿/Y1、拼音扫描、选区/IME、提交这些当前核心路径都按全局文本/偏移设计；切换到方案 S 会把 D4 的核心从“容器编辑”扩展成“元素字符串拼接 + 范围映射 + 旧稿范围重写”，复杂度明显增加。  
若未来确认“每个元素必须完全自包含、且高谬旧稿/Y1 可重新设计”，可以再评估 S；但切换时必须坚持 A10，不能保留双份权威文本。

**与 owner 的关系：** 无论选 R 还是 S，owner 是否显式存储是独立问题；如果选 S，元素读取文本不再依赖 owner，但在结构操作/组转换时仍需 owner 上下文，建议仍用 ElementFocus/ElementRef。

---

## 4. 需要评估的语义代价

D4 不是“零成本”的。它把复杂度放在以下位置：

1. **T 必须能在多元素容器内停靠**  
   T 的 token 单位不仅是顶层容器，还包括窗口组内的元素；T 光标可能位于组内 token 边界。需要明确：
   - 光标/焦点在组内时，T 是否处于“组内导航”；
   - 按 Enter/方向/输入时由组容器还是全局分发器处理；
   - T 的“光标不得进入 token 内部”是否仍成立（应成立，只停在元素边界）。
2. **E 需要元素聚焦**  
   E 的活动容器是组容器，但编辑范围应是焦点元素；ElementFocus 已被接受。用户已确认以**焦点元素**为退出单位：光标移到相邻 token 或焦点目标之外时，先 exit_T 回到 T，而不是在组内继续 E（window 也采用此焦点退出规则）。仍需细化 T 组内导航和 window 在 T 状态下重新进入 E 的路径。
3. **`fall_E` 不再由 T 硬编码替换**  
   进入 E 时，无论从容器内哪个元素触发，都会先执行容器 ops 的 `fall_E`；`container_ops` 决定容器内所有元素的操作行为；是否替换可配置，不再由 T 固定执行“token 首必删”。仍待确定配置作用域和默认触发条件（鼠标点击/token 内输入是否替换等，见 3.3）。
4. **窗口收尾/显式 discard 与焦点元素**  
   窗口组的收尾要处理组内所有元素；焦点只是编辑器状态，不应阻止显式结算。
5. **选区映射**  
   三级映射 `容器 -> 元素 -> 字符` 在 D4 中仍然成立，不需要多一层“子容器”；这是 D4 相对 D2 的优势。但如果组内焦点和选区同时存在，需要把焦点与选区互相更新。

## 5. 业务使用场景

以下场景用来判断复杂度是否值得，以及未来是否需要嵌套容器：

1. **高谬窗口里写了多个词，离开后再编辑其中一个词**  
   窗口结束转 `CONTAINER_WINDOW_GROUP`，组内 token 为 `甲、乙、丙`；T 可停在甲/乙之间，按 token-start 输入或进入 E 编辑乙。D4 可行，但需要 ElementFocus + T 组内导航。
2. **在窗口组内使用拼音扫描/候选替换**  
   扫描需要看到组内 token；替换应替换到对应 token 元素；E 的 focus 应指向候选所在 token。D4 可行，焦点与扫描焦点需协调。
3. **跨组/跨 token 选择一段话并替换**  
   选区代理三级映射直接以 group 为容器、token 为元素；D4 不需要增加子容器层级。D4 可行。
4. **撤销一次窗口内编辑**  
   快照包含组容器、元素列表、ElementFocus、光标/选区；撤销恢复三者。D4 比递归快照简单。
5. **在窗口组内输入一个比旧 token 更短/更长的词**  
   进入 E 时先调用容器 ops 的 `fall_E`；是否删除旧 token 或只编辑字符由具体容器配置决定；若配置为替换，group_ops 删除/替换焦点元素后再插入。D4 可行。
6. **用户要求整个窗口组作为一个整体保留/移动（未来）**  
   组容器已经保留整体身份；D4 可以直接移动组，不需要子容器。D4 有优势。
7. **嵌套组/用户提供的层级化结构（未来）**  
   如果将来需要“组里有子组/可复用复合结构”，D4 无法表达，必须引入嵌套；目前没有明确业务场景。
8. **Alt 移动元素/合并 token（未来）**  
   在组内移动元素、合并元素可以由 group_ops 操作 elements 数组；D4 可能足够，除非需要把子组作为单位。

## 6. 与 D2 的代价对比

| 维度 | D2：嵌套子容器 | D4：直接元素 + ElementFocus |
|---|---|---|
| 数据结构 | 容器持有子容器，再持有元素 | 容器直接持有元素 |
| E 目标 | 总能是容器（子 token 容器） | 组容器 + 元素 focus，需要扩展 E 焦点 |
| T token 计数 | 递归遍历子 token 容器 | 遍历组内 token 元素 |
| 选区映射 | 容器 -> 子容器 -> 元素 -> 字符（可能四层） | 容器 -> 元素 -> 字符（保持三层） |
| 快照/所有权 | 递归子容器 | 元素数组，较扁平 |
| 窗口转换 | 需要建立或保留子容器 | 原 fence 元素直接转组元素，较自然 |
| 未来嵌套需求 | 直接支持 | 需要重构 |
| 主要新增复杂度 | 递归容器、嵌套所有权、快照递归 | ElementFocus、T 组内导航、E 焦点语义 |

目前没有已确认的场景需要嵌套子容器；D2 的主要理由是结构统一和未来复用，但会引入递归容器和（可能）四层选区映射。D4 牺牲了 E 的纯容器目标，换取更扁平的结构，并需要定义元素焦点。

## 7. 已确认与仍待讨论

已确认：

1. **D4 的 ElementFocus** 被接受：E 的活动容器仍是组容器，但编辑目标是组内元素；这是额外状态，不是嵌套容器。
2. **元素归属**：元素沿用原 token/gap 单元；不显式存储 owner，由 ElementFocus/调用上下文携带归属；采用方案 R（Frame 字符串/Range）。
3. **`fall_E`**：容器 ops 挂载的 pre-E hook；从容器内任意元素进入 E 都先执行；不是元素级 fops；`container_ops` 决定所有元素的操作行为；替换可配置。默认策略已确认（3.3.2）：全局开关默认开启；仅 T 文本输入在 token 首且焦点为 token 时替换；关闭后编辑现有 token 首部；鼠标/内部输入/选区/gap/哨兵不替换。
4. **window E 与普通组 E** 共用 ElementFocus 退出规则：E 以焦点元素为退出单位；window 的 `exit_T` 保留 window 生命周期/旧稿，不自动结算；window 可以在 T 中继续存在。window 活跃期间高谬分发器优先处理 Space/Enter/窗口事件，哨兵只在没有活跃 window/open fence 时正常分发/提交。重新进入 E 复用现有 E 入口，不新增内核状态/专用 API；window 保存焦点，鼠标点击使用点击目标，文本输入恢复上次焦点，无有效焦点回退到最后一个 token/帧尾。
5. **D2**：目前没有想到未来复用场景，暂不推进；D4 作为工作模型。

仍待细化的：

1. T 在组内停靠时，方向键/组边界/gap 的精确规则；T Enter 已确认定位到帧末、不提交。
2. window 在 T 中继续存在时，高谬分发器与窗口内部事件的完整矩阵；高谬分发器优先已确认。
3. `CONTAINER_FENCE` 直接转 `CONTAINER_WINDOW_GROUP` 时，旧稿/显式 discard、焦点恢复的关系。

本文件是工作模型；如后续出现嵌套组、子组复用、共享元素引用等业务场景，再重新评估 D2/引用模型。
