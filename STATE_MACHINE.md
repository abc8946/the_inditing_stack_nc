# 文本创作输入栈 — C 风格状态机与容器模型（草案）

> 状态：设计文档 + 已落地的 StateRuntime 实现。自  第一阶段切换起，浏览器开发页与 VS Code 扩展默认使用 `StateRuntime` 路径，已接入 tokenize/扫描、候选/别名、撤销、字符模式、高谬旧稿/Y1、鼠标选区、剪贴板、adopt-text 与真实 UI/宿主冒烟；旧 `InputStackSession` 保留回退。保护容器、选区代理容器、T 组内焦点等目标模型细节仍按第一阶段口径以当前实现为准，未完全按本文最终结构重构。
> 关系：细化 [MEETING_NOTES_V2.md](MEETING_NOTES_V2.md) 第 2 节，正式引入容器/容器 fops 模型。核心/非核心边界见 [CORE_SCOPE.md](CORE_SCOPE.md)；为什么由通用事件分发器而不是哨兵/内核硬编码承担全局事件路由，见 [EVENT_DISPATCHER.md](EVENT_DISPATCHER.md)。
> 阅读约定：使用 C 风格伪代码和状态卡片；标为「假设」或「待确认」的条目尚未定案，不能据此直接实现。第 9 节是补全工作假设。
> 当前状态：正常 token 路径、implicit-E、gap 进入 E、选区代理容器已有较完整模型；选区副本的提交/取消、状态卡历史、保护容器、多元素容器的 T 计数重构仍待补齐。高谬模式行为单独见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)。
> 最新修订（D4）：采用扁平容器工作模型，元素沿用原 token/gap，逻辑上归属容器但不显式存储 owner；采用方案 R（Frame 字符串、Element Range）；`fall_E` 是容器 ops 挂载的 pre-E hook，从容器内任意元素进入 E 都先执行，替换行为由容器 ops/配置决定。下文仍保留旧的“token 首必删”详细伪代码，尚未逐段改写；冲突处以本条和 [D4_FLAT_MODEL.md](D4_FLAT_MODEL.md) 为准。
> 最新修订（鼠标/exit_T）：鼠标指针点击/按下当前 E 焦点目标之外时，可作为从 E 到 T 的事件；所有 E→T 离开前都调用活动容器的 `exit_T`（容器自带的数据安全/收尾操作），再切到 T 并由 T 处理同一事件。`exit_T` 不得隐式丢弃内容；window 的 settle/discard 仍是独立的显式收尾。鼠标移动/悬停本身不触发 E→T。
> 最新修订（E 的退出单位）：多元素组/窗口的 E 以**当前 ElementFocus 元素**为退出单位，而不是以整个容器为退出单位；光标离开焦点元素/点击焦点元素之外即先 `exit_T` 回到 T，再由 T 重新定位或进入。window 的 `exit_T` 保留 window 生命周期/旧稿，显式结算仍由独立 finalize 完成；因此 window 可以在 T 状态继续存在，由高谬分发器继续处理。
> 最新修订（通用事件分发）：采用 [EVENT_DISPATCHER.md](EVENT_DISPATCHER.md) 的模型 C。优先级为 tail sentinel (T 帧尾) → window/fence control → active container → T default；T 帧尾事件先由哨兵接收，可由哨兵 handoff 给 window/fence；非帧尾 window 控制事件由 window/fence handler 优先。高谬哨兵存在时，只有没有活跃 window/open fence 的哨兵才能执行 Enter 提交；普通模式不启用哨兵，由 T default handler 在帧尾提交。

## 0. 目标

- 用 C 风格伪代码把 T / E 状态机显式化，避免规则散落在对话和多个文档中。
- 引入容器（container）作为控制流和后续扩展的基本单元。
- 每个原先概念中的 token 变成一个**只含一个元素、不允许追加元素**的容器。
- 容器拥有类似 Linux `file_operations` 的函数表：可以选择默认函数表，也可以指向自定义函数表。
- 围栏是一个**允许拥有多个元素**的容器，维护自己的生命周期标志。
- 为后续 token 合并、Alt+←/→ 移动选中元素预留函数表接口，但本轮不实现。

## 1. 术语与当前假设

### 1.1 容器与元素

- `Container`：顶层控制流单元，也是后续扩展功能的一层抽象。
- `Element`：容器内部的叶子内容单元；元素种类就是当前概念中的 `TOKEN` 和 `GAP`：
  - `ELEMENT_TOKEN`：旧 token 的叶子内容单元；
  - `ELEMENT_GAP`：旧 gap（标点、空白等）的叶子内容单元。
- 元素不是字符，也不是递归子容器；字符属于元素内部的文本内容。
- D4 工作模型下，每个元素逻辑上归属一个容器；容器直接持有元素，不引入嵌套子容器。不显式存 owner，由 ElementFocus/调用上下文携带归属；采用方案 R（Frame 字符串、Element Range）。
- 普通 token 容器包装一个 token 元素（`count == 1`）。
- gap 也包装一层容器：`CONTAINER_GAP` 包装一个 gap 元素（`count == 1`，不追加）。
- 顶层 Frame 只由容器组成：内核第一眼看到的只有容器序列，不再存在未包装的顶层 gap。
- 普通 token 容器：
  - `kind = CONTAINER_TOKEN`；
  - `count == 1`、`capacity == 1`；
  - 不允许追加元素（`CONTAINER_FLAG_NO_APPEND`）；
  - 进入后默认行为即 E：普通字符级编辑。
- 围栏容器：
  - `kind = CONTAINER_FENCE`；
  - 允许拥有多个元素；
  - 使用自定义函数表 `fence_ops`；
  - 用 `lifecycle` 字段维护生命周期。
- 选区代理容器：`CONTAINER_SELECTION`，不进入顶层容器序列；唯一元素是 `ELEMENT_SELECTION_MAP`（三级映射表）。
- 保护容器、合并容器为后续类型，暂作为 `CONTAINER_PROTECTED` / `CONTAINER_MERGED` 预留。

### 1.2 gap 容器与 gap_ops

- 旧的 token/gap 模型中，标点、空白属于 gap；现在 gap 也包一层容器（`CONTAINER_GAP`）。
- 顶层 Frame 是纯容器序列：`Container[]`；T 模式只在容器之间导航。
- 普通 token 容器进入后是 E；gap 容器可进入 E，但使用自己的 `gap_ops`（见 9.1）。
- 所有 gap 容器默认通过一个全局指针 `gap_ops` 取得 gap 函数表；该指针全局可调整，默认指向 `default_gap_ops`。
  - 普通 gap 的 `ops = gap_ops`；特殊符号（尤其是一组颜文字）可在创建/识别时覆盖为专门的 ops。
  - 全局指针改变后，已有 gap 容器是否自动跟随（创建时绑定还是操作时查询）待定；设置了特殊 ops 的容器是否视为固定覆盖，也要明确。
- 围栏的子项直接放 token/gap 元素，不嵌套子容器；元素本身就是字符串内容。

### 1.2.1 gap 的边界语义（G0 已确认）

- **G0（已确认）**：gap 不拥有任何边界；gap 只是内容单元/间隔，边界只由 token 容器拥有或属于 token 容器序列。
- **G1（未采用）**：gap 本身就是边界；当前不采用，也不引入零宽 gap 容器。

已确认：

- 省略空 gap：两个容器直接相邻时，不创建零宽 gap 容器；共享边界由容器所有权规则处理。
- 保留非空 gap：仍创建 `CONTAINER_GAP`，用于显示、扫描、删除和特殊 gap ops。
- 两个容器的相邻共享边界继续按 token 容器所有权规则判断。

仍需细化：

- 在 `甲，乙` 中，`甲` 与 gap、gap 与 `乙` 两侧边界的精确归属；
- T 的方向键、输入、Backspace、鼠标在 gap 两端的表现；
- gap 编辑是否进入 E（见 9.1，正在重新考虑）。

### 1.3 状态名称

- **T**：顶层控制态。没有容器处于激活状态；T 在容器序列之间移动、处理 token 级操作；gap 也是容器之一。
- **容器激活态**：某个容器被进入后的状态。具体行为由 `active->ops` 决定。
  - 普通 token 容器激活时就是 **E（token 内编辑态）**。
  - 围栏容器激活时是其自己的生命周期状态。
  - 保护/合并容器将来各自有自定义函数表。

### 1.4 已确认的 T/E 行为（摘要）

- 鼠标必须严格点击普通 token 容器内部才进入 E；鼠标点击 gap 容器、边界、帧尾不进入 E，仍属于 T；这些位置的文本输入按第 9.2 节隐式进入 E。
- 普通 token 容器的左边界由该 token 拥有，右边界属于后方容器。
- 键盘在 T 的 token 左边界开始输入时，进入 E 前执行容器 ops 的 `fall_E`；是否删除/替换旧 token 由容器 ops/用户配置决定，不再固定为“立即删除”。
- T 的所有文本输入都**隐式进入 E**；入口前都执行容器 ops 的 `fall_E`（容器级、任意元素入口均执行）；`container_ops` 决定容器内所有元素的操作行为。
- T 中若重分词使光标落入 token 内部，只进入 E，不吸附到 token 边界。
- 字符模式是独立模式，不使用 T/E 的 token 内编辑规则。
- E 内只有普通字符编辑：插入、删除、字符移动、选区、IME 等；不再有覆写、自动删旧字或“超出后追加”的专门规则。
- E 内 tokenize 冻结；拼音扫描继续。
- E 以“光标离开当前焦点目标”为退出条件：单元素容器以该元素为目标；多元素组/窗口以当前 `ElementFocus` 元素为目标。所有 E→T 都调用活动容器的 `exit_T`。
- window 的 `exit_T` 保留 window 生命周期/旧稿；window 可以继续存在于 T，由高谬全局分发处理，显式 settle/finalize 仍是独立动作。window 活跃时 Space/Enter/窗口事件优先级高于哨兵普通分发；只有没有 window/open fence 时才由哨兵 Enter 提交。
- E 边缘方向键：先隐式退出到 T，再按 T 的规则移动；位移计算发生在退出后，因此左移是 4 token，右移是 1 token（保护等 T 特例照常生效）。
- E 边缘 Backspace/Delete：先隐式退出到 T，再执行 T 的相邻删除规则。
- 退出后当前实现会重新分词；是否改成“退出不重新分词”后续讨论，目前不改变。
- “隐式退出”不是单独状态，而是事件交给处理函数前执行的离开动作（预处理）；本文件不设 `IMPLICIT_EXIT` 状态。
- 撤销以一次 E 会话（含进入行为、会话内编辑、非显式退出及其触发的边界操作）为一个事务；鼠标进入且无文本修改的会话不产生撤销步骤。

## 2. 核心数据结构（C 风格伪代码）

```c
/* ---------- 基础类型 ---------- */

typedef struct Container Container;
typedef struct Runtime Runtime;
typedef struct Event Event;

typedef struct {
    uint32_t start;
    uint32_t end;
} Range;

typedef enum {
    ELEMENT_TOKEN = 0,  /* 旧 token */
    ELEMENT_GAP,        /* 旧 gap：标点、空白等 */
    ELEMENT_SELECTION_MAP /* 选区代理容器的唯一元素：三级映射表 */
} ElementKind;

typedef struct Element {
    ElementKind kind;
    Range range;        /* 当前内容范围；具体文本/偏移由 Frame 持有 */
    uint32_t flags;
    void *payload;      /* ELEMENT_SELECTION_MAP 指向 SelectionMap */
} Element;

/* 选区三级映射：容器 -> 元素 -> 元素内字符范围。
 * 选区代理容器不拥有正文；它只引用这些位置。 */
typedef struct {
    uint32_t start;
    uint32_t end;
} SelectionCharRange;

typedef struct {
    uint32_t element_index;
    SelectionCharRange *ranges;
    uint32_t range_count;
} SelectionElementSpan;

typedef struct {
    uint32_t container_index;
    SelectionElementSpan *elements;
    uint32_t element_count;
} SelectionContainerSpan;

typedef struct {
    SelectionContainerSpan *containers;
    uint32_t container_count;
} SelectionMap;

typedef enum {
    CONTAINER_TOKEN = 0,
    CONTAINER_GAP,          /* 包装一个 gap 元素；默认通过全局 gap_ops */
    CONTAINER_FENCE,
    CONTAINER_SELECTION,    /* 选区代理容器；不进入顶层容器序列 */
    CONTAINER_PROTECTED,    /* 未来 */
    CONTAINER_MERGED        /* 未来：token 合并 */
} ContainerKind;

/* 围栏生命周期。当前 V1.1 实现已有 open / window；closed 为候选扩展点。 */
typedef enum {
    FENCE_OPEN = 0,
    FENCE_WINDOW,
    FENCE_CLOSED            /* 保留；结算后语义待确认 */
} FenceLifecycle;

#define CONTAINER_FLAG_NO_APPEND (1u << 0)
#define CONTAINER_FLAG_MODIFIABLE (1u << 1)

/* ---------- fops ---------- */

typedef enum {
    ENTER_MOUSE_STRICT_INSIDE = 0,
    ENTER_TOKEN_START_INPUT,
    ENTER_IMPLICIT_TEXT_INPUT     /* 隐式进入 E；进入前执行容器 ops 的 fall_E */
} EntryCause;

typedef enum {
    LEAVE_ARROW_LEFT = 0,
    LEAVE_ARROW_RIGHT,
    LEAVE_BACKSPACE_EDGE,
    LEAVE_DELETE_EDGE,
    LEAVE_MOUSE_OUTSIDE,
    LEAVE_CLICK_OTHER_CONTAINER,
    LEAVE_CLICK_OTHER_FOCUS,
    LEAVE_EXPLICIT,
    LEAVE_COMMIT,
    LEAVE_MODE_CHANGE
} LeaveCause;

typedef struct {
    EntryCause cause;
    uint32_t at;
} EntryEvent;

typedef struct {
    LeaveCause cause;
    uint32_t at;
} LeaveEvent;

typedef struct ContainerOps {
    const char *name;

    int  (*enter)(Container *self, Runtime *rt, EntryEvent ev);
    /* E→T 前的容器自带收尾/数据安全操作；所有离开路径都必须调用。 */
    int  (*exit_T)(Container *self, Runtime *rt, LeaveEvent ev);
    /* 事件前查询：该事件是否会让当前容器退出；不改变状态。 */
    int  (*would_leave)(Container *self, Runtime *rt, const Event *ev, LeaveCause *cause);

    int  (*move)(Container *self, Runtime *rt, int direction, int extend);
    int  (*input)(Container *self, Runtime *rt, const char *text, uint32_t len);
    int  (*backspace)(Container *self, Runtime *rt);
    int  (*delete_forward)(Container *self, Runtime *rt);

    /* 未来扩展，本轮不提供实现 */
    int  (*merge)(Container *self, Container *other, Runtime *rt);
    int  (*move_elements)(Container *self, Runtime *rt, int direction);
} ContainerOps;

struct Container {
    const ContainerOps *ops;    /* 默认函数表或自定义函数表，由创建代码决定 */
    ContainerKind kind;

    uint32_t flags;
    FenceLifecycle lifecycle;   /* 仅围栏等有生命周期的容器使用 */

    Element *elements;
    uint32_t count;
    uint32_t capacity;          /* TOKEN: capacity == 1 */

    Range range;
};

/* ---------- 顶层 Frame ---------- */

typedef struct {
    const char *text;           /* 偏移口径沿用当前实现的 UTF-16 */
    uint32_t length;
    Container **containers;     /* 纯容器序列；gap 也已被包装为容器 */
    uint32_t container_count;
} Frame;

/* ---------- 运行态与撤销 ---------- */

typedef enum {
    RUN_T = 0,
    RUN_CONTAINER
} RunMode;

typedef struct {
    /* 快照至少包括：文本、容器/元素结构、光标、选区、保护相关状态等。 */
    void *data;
    uint32_t size;
} Snapshot;

typedef struct {
    int active;
    int has_text_change;
    Snapshot before_entry;
} UndoSession;

typedef struct Runtime {
    Frame *frame;

    RunMode mode;
    Container *active;          /* RUN_CONTAINER 时非空 */

    uint32_t cursor;
    uint32_t anchor;

    UndoSession undo;

    int tokenize_frozen;        /* E 激活期间为 1 */
    /* 其他全局状态：editMode、backspaceSuite、errorMode、保护队列、候选等 */
} Runtime;
```

### 2.1 默认函数表与自定义函数表

```c
extern const ContainerOps default_token_ops;  /* 普通 token 容器：E 行为 */
extern const ContainerOps default_gap_ops;    /* gap 容器的内置默认函数表 */
extern const ContainerOps *gap_ops;           /* 全局可调整指针，默认指向 default_gap_ops */
extern const ContainerOps fence_ops;          /* 围栏容器：自定义生命周期和高谬函数 */
extern const ContainerOps selection_ops;      /* 选区代理容器：接管 UI 选择与字符级操作 */

static void container_init(Container *c, ContainerKind kind)
{
    c->kind = kind;
    switch (kind) {
    case CONTAINER_TOKEN:
        c->ops = &default_token_ops;
        c->count = 1;
        c->capacity = 1;
        c->flags = CONTAINER_FLAG_NO_APPEND;
        /* 唯一元素是 ELEMENT_TOKEN（项目初始化时设置）。 */
        break;
    case CONTAINER_GAP:
        c->ops = gap_ops;         /* 全局指针可从 default_gap_ops 调整到特殊 ops */
        c->count = 1;
        c->capacity = 1;
        c->flags = CONTAINER_FLAG_NO_APPEND;
        /* 唯一元素是 ELEMENT_GAP。 */
        break;
    case CONTAINER_FENCE:
        c->ops = &fence_ops;
        c->capacity = 0;          /* 多元素，容量由围栏管理函数决定 */
        c->flags = CONTAINER_FLAG_MODIFIABLE;
        /* 子项直接是 ELEMENT_TOKEN / ELEMENT_GAP 元素，不嵌套容器。 */
        break;
    case CONTAINER_SELECTION:
        c->ops = &selection_ops;
        c->count = 1;
        c->capacity = 1;
        c->flags = 0;             /* 代理容器；不进入顶层 Frame 序列 */
        /* 唯一元素类型为 ELEMENT_SELECTION_MAP。 */
        break;
    /* PROTECTED / MERGED 以后各自指向自己的 ops。 */
    }
}
```

要点：

- 普通 token 容器有且只有一个元素；元素**内容**可以随字符编辑增减，但元素数量不可追加。
- gap 容器同样只含一个 gap 元素且不追加；可进入 E，使用 gap_ops。
- 围栏容器可以拥有多个元素，并可指向自己的管理函数表。
- `ops` 由代码选择默认表或自定义表；T 不直接实现特殊容器内部规则。
- 顶层 Frame 只有容器序列；T 不需要区分“容器”和“裸 gap 元素”。

## 3. 状态机骨架

> 运行态仍然只有两种：`RUN_T` 和 `RUN_CONTAINER`。所谓“隐式退出”不是第三种状态；它在事件交给处理函数之前，通过容器的 `would_leave` 查询决定是否先执行离开，然后把同一事件交给 T 处理。

### 3.1 外层分发

```c
static void runtime_dispatch(Runtime *rt, Event ev)
{
    LeaveCause cause;
    int left = 0;
    int mouse_exit = 0;

    /*
     * 鼠标事件：点击/按下当前 E 焦点目标之外，是明确的 E→T 事件。
     * 仅 EV_MOUSE_CLICK（指针按下/点击）触发；鼠标移动/悬停不触发。
     * 多元素组/窗口中，焦点目标是对应 ElementFocus 元素；点击同一容器内的
     * 另一个元素也视为离开焦点，先 exit_T 到 T，再由 T 重新定位/进入。
     */
    if (rt->mode == RUN_CONTAINER &&
        ev.kind == EV_MOUSE_CLICK &&
        !pointer_is_in_active_focus(rt, &ev)) {
        cause = !pointer_is_in_frame(&ev)
            ? LEAVE_MOUSE_OUTSIDE
            : (pointer_is_in_active_container(rt, &ev)
                ? LEAVE_CLICK_OTHER_FOCUS
                : LEAVE_CLICK_OTHER_CONTAINER);
        mouse_exit = 1;
    }

    /*
     * 事件前预处理：先询问当前容器“这个事件是否会使你退出”，
     * 若是，先执行离开动作，再把同一事件交给 T。这里不引入额外状态。
     * 鼠标外部点击已由上面的规则保证退出，不依赖容器忘记查询。
     */
    if (rt->mode == RUN_CONTAINER &&
        (mouse_exit ||
         rt->active->ops->would_leave(rt->active, rt, &ev, &cause))) {
        leave_container(rt->active, rt, cause);
        left = 1;

        /* 点击另一个容器等会立即开始新会话的事件：先提交旧会话。 */
        if (event_starts_new_session(&ev)) {
            undo_session_commit(rt);
            left = 0;
        }
    }

    if (rt->mode == RUN_T) {
        t_dispatch(rt, ev);
    } else {
        container_dispatch(rt, ev);  /* 调用 active->ops */
    }

    if (left) {
        /*
         * 边缘箭头/Backspace/Delete 的 T 边界操作仍属于旧 E 会话，
         * 因此等 T 处理器执行完再提交撤销。
         */
        undo_session_commit(rt);
    }
}

static void container_dispatch(Runtime *rt, Event ev)
{
    Container *c = rt->active;

    switch (ev.kind) {
    case EV_TEXT_INPUT:
        c->ops->input(c, rt, ev.text, ev.len);
        break;
    case EV_MOVE_LEFT:
    case EV_MOVE_RIGHT:
        c->ops->move(c, rt, ev.direction, ev.extend);
        break;
    case EV_BACKSPACE:
        c->ops->backspace(c, rt);
        break;
    case EV_DELETE_FORWARD:
        c->ops->delete_forward(c, rt);
        break;
    default:
        /* 选区、IME、鼠标、撤销、模式切换等，按对应规则分发 */
        break;
    }
}
```

> 边界情况已经由 `would_leave` 在事件前处理，所以 `container_dispatch` 不需要再判断
> “未消费就退出”。具体实现也可以让 `would_leave` 返回枚举；这里用伪代码名称示意。

### 3.2 T 状态 → 容器激活

```c
static void t_dispatch(Runtime *rt, Event ev)
{
    switch (ev.kind) {
    case EV_MOUSE_CLICK:
        if (mouse_is_strict_inside_normal_container(rt, ev.position)) {
            Container *c = container_at(rt, ev.position);
            undo_session_begin(rt);
            c->ops->enter(c, rt, (EntryEvent){
                .cause = ENTER_MOUSE_STRICT_INSIDE,
                .at = rt->cursor,
            });
            rt->mode = RUN_CONTAINER;
            rt->active = c;
            rt->tokenize_frozen = 1;
        }
        break;

    case EV_TEXT_INPUT:
        if (cursor_is_at_normal_token_left_boundary(rt)) {
            Container *c = container_at_left_boundary(rt);
            /*
             * 键盘 token 首输入：
             * 1) 默认函数表立即删除旧 token 的元素内容；
             * 2) 插入首段输入；
             * 3) 进入 E。
             * 特殊容器（围栏/保护）不得走这个默认删除路径，交给其 ops。
             */
            undo_session_begin(rt);
            c->ops->enter(c, rt, (EntryEvent){
                .cause = ENTER_TOKEN_START_INPUT,
                .at = rt->cursor,
            });
            c->ops->input(c, rt, ev.text, ev.len);
            rt->mode = RUN_CONTAINER;
            rt->active = c;
            rt->tokenize_frozen = 1;
        } else {
            /*
             * 非 token 首输入：仍隐式进入 E，但入口钩子默认为 no-op；
             * 目标容器在光标处新建（gap 内则拆分 gap）。详见 9.2。
             */
            t_text_input_implicit_e(rt, ev);
        }
        break;

    default:
        t_default_dispatch(rt, ev); /* 方向键、Backspace、Delete、鼠标等 */
        break;
    }
}
```

### 3.3 离开预处理（不是状态）

```c
static void leave_container(Container *c, Runtime *rt, LeaveCause cause)
{
    /*
     * 所有 E→T 路径统一先执行容器自带的 exit_T：
     * 容器在这里维护自身数据安全（提交本次 E 会话的内部状态、
     * 保留/提交选区与焦点、保护 window/旧稿等）；不得隐式丢弃内容。
     */
    c->ops->exit_T(c, rt, (LeaveEvent){ .cause = cause, .at = rt->cursor });

    rt->mode = RUN_T;
    rt->active = NULL;
    rt->tokenize_frozen = 0;

    /* 已确认当前保持“退出后重分词”；是否更改留待后续讨论。 */
    retokenize_after_leave(rt);

    /* 此处不提交 undo；同一事件的 T 边界操作完成后由 runtime_dispatch 提交。 */
}
```

> 说明：
>
> - `would_leave` 是事件前查询，不是状态；箭头、Backspace、Delete 到达当前焦点目标边缘时，先离开当前焦点目标，再让同一事件进入 T 处理器。
> - 因为方向移动发生在退出之后，左移按 T 的 4 token、右移按 T 的 1 token；保护等 T 特例照常生效。Backspace/Delete 同样在退出后按 T 的相邻删除规则执行。
> - 点击另一个容器等会立即开始新会话的事件，先提交旧会话再开始新会话（`event_starts_new_session`），避免把两次 E 会话合并。
> - **exit_T 是容器自带的 E→T 收尾/数据安全操作**；所有离开路径（箭头越界、Backspace/Delete、鼠标点击外部、显式退出、提交导致退出、模式切换）统一调用。它负责容器自身的数据安全，例如提交 E 会话内部状态、保留/提交选区、保护 window/旧稿；它不得隐式丢弃用户内容。
> - **window 的 settle/discard 不因 exit_T 自动发生**：window 的 exit_T 只能做数据安全/状态保留；结算并丢弃旧稿仍是显式收尾/最终化函数，二者不可混淆。
> - **鼠标**：点击/按下当前 E 焦点目标之外是 E→T 事件，调用 exit_T 后再把同一鼠标事件交给 T；点击仍在当前焦点目标内部时保持 E，由容器 ops 处理焦点/选区。多元素容器中点击另一个元素属于离开焦点（`LEAVE_CLICK_OTHER_FOCUS`），不是离开整个容器；点击其他容器为 `LEAVE_CLICK_OTHER_CONTAINER`；点击输入框外为 `LEAVE_MOUSE_OUTSIDE`。鼠标移动、悬停、经过不触发 E→T。
> - **鼠标 + 新容器**：点击另一个容器时，旧 E 会话先 exit_T，再按新会话规则提交旧撤销；T 处理点击并可能通过 fall_E/enter 进入新的 E。不能把两个 E 会话误合成一个撤销事务。
> - **IME 组合期间**：组合未提交时仍不进入内核；鼠标点击的组合处理（提交/取消组合的 UI 行为）需要真实宿主验证，内核只处理组合结束后的状态。
> - **selection 代理容器**：仍是容器，鼠标外部点击也按容器 exit_T 规则；选区提交/取消属于 selection_ops 的数据安全语义，不能由全局 leave 硬编码。
> - **window 在 T 中存在**：用户已确认 window 的 exit_T 只保留 window 状态/旧稿，不自动结算；window 可以在运行态为 T 时继续存在。用户确认 window 活跃时高谬分发器优先处理 Space/Enter/窗口事件；只有 window 显式 finalize 且不存在活跃 window/open fence 后，哨兵 Enter 才提交。完整事件优先级表仍待 HIGH_MISS_MODE.md 补全。
> - 当前实现是退出后重分词；若未来要改成“退出也不重新分词”，只改 `leave_container` 的 tokenize 步骤，不改变状态数量。

## 4. 状态卡片

以下卡片是控制流的简写；C 代码负责实现，不要求状态卡片和代码逐行同构。

> 卡片中的“隐式退出”不是第三种运行态，只是同一事件在交给 T 处理前的离开预处理；方向键位移按退出后的 T 规则计算（左 4 token、右 1 token）。

### 4.1 T：顶层控制态

```text
[ T ]
  鼠标严格点击普通 token 容器内部
      --> enter(default_token_ops, ENTER_MOUSE_STRICT_INSIDE)
      --> [ E ]

  T 下光标位于普通 token 左边界，开始文本输入
      --> enter(default_token_ops, ENTER_TOKEN_START_INPUT)
      --> 删除旧 token 元素内容 + 插入输入
      --> [ E ]

  T 下其他位置的文本输入（帧尾、gap 内、token 末端后方）
      --> 隐式进入 E（ENTER_IMPLICIT_TEXT_INPUT）
      --> 入口钩子默认 no-op
      --> 帧尾/token 末端：新建 token 容器；gap 内：进入现有 gap 容器
      --> [ E ]

  鼠标点击 gap 容器 / 帧尾 / 边界
      --> 保持 [ T ]（之后的文本输入仍会隐式进入 E）

  方向键 / Backspace / Delete / 选择
      --> 按 T 规则处理，保持 [ T ]

  特殊容器（围栏、保护）
      --> 由容器 ops 处理；T 不直接执行普通 token 的首输入删除
```

### 4.2 E：普通 token 容器激活（default_token_ops）

```text
[ E = RUN_CONTAINER + default_token_ops ]

  普通字符输入
      --> 插入字符，保持 [ E ]

  Backspace / Delete（容器内部）
      --> 删除一个字符，保持 [ E ]

  方向键 / Shift+方向键（容器内部）
      --> 按字符移动/选区，保持 [ E ]

  IME 组合 / 粘贴 / 选区替换
      --> 普通字符编辑，保持 [ E ]

  方向键到达当前焦点目标边缘并继续外移
      --> 隐式退出 [ E ] -> [ T ] -> T 方向键移动（左 4 token、右 1 token，退出后计算）

  Backspace 在容器左边缘 / Delete 在容器右边缘
      --> 隐式退出 [ E ] -> [ T ] -> 执行 T 的相邻删除

  鼠标点击当前 E 焦点目标之外（EV_MOUSE_CLICK）
      --> exit_T（容器数据安全/收尾）
      --> 退出 [ E ] -> [ T ]
      --> 同一鼠标事件交给 T；可能进入另一个 E

  鼠标点击在当前活动容器内部
      --> 保持 [ E ]，由容器 ops 处理焦点/选区

  显式退出 / 提交导致退出 / 模式切换
      --> exit_T -> [ E ] -> [ T ]

  撤销
      --> 回退整个 E 会话（进入 + 会话内编辑 + 非显式退出）
```

### 4.3 撤销事务

```text
[ 进入动作 / token 首输入 ]
      --> undo_session_begin(snapshot before entry)

[ E 会话内的字符编辑、边界 T 操作等 ]
      --> 记录在同一个会话事务中

[ 显式退出 / 隐式退出 / 提交导致退出 ]
      --> undo_session_commit
      --> 若整次会话有文本修改，压入一个撤销步骤
      --> 若只有鼠标进入且没有文本修改，不压入空步骤
```

- 一次 E 会话的撤销恢复到**进入前**；进入行为、编辑、非显式退出及隐式退出执行的 T 删除都属于同一事务。
- 仍待确认：方向键跨越 token 这种没有文本变化的位置移动是否进入撤销快照；撤销后光标恢复到何处；撤销发生时如果 E 仍处于激活态，是否立即退出容器。

## 5. 高谬模式与围栏容器（独立文档）

高谬模式的当前行为、围栏/窗口生命周期、Y1、旧稿/范围覆写、Backspace 套件、退出结算，以及 `fence_ops` 容器化草案，统一移入 **[HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)**。

本文件只保留通用容器模型和跨模式边界；高谬特有问题不再在此重复。

> 通用类型中仍有 `CONTAINER_FENCE`、`fence_ops` 和 `FenceLifecycle` 的最小接口占位，具体生命周期与函数集合见独立文档。

## 6. 与 E 退出相关的待确认项

已确认：E 离开当前焦点目标时退出（多元素组/窗口以 ElementFocus 元素为单位；单元素容器以该元素为单位）；边缘方向键位移在退出后按 T 计算（左 4 token、右 1 token）；边缘 Backspace/Delete 隐式退出后执行 T 操作；非显式退出属于本次撤销事务；T 的光标若因重分词落入 token 内部，只进入 E，不吸附边界；字符模式是独立模式，不进入 E；“退出不重新分词”尚未采纳，当前仍保持退出后重分词。鼠标点击当前 E 焦点目标之外是 E→T 事件，所有 E→T 都先调用容器的 `exit_T` 做数据安全/收尾，再由 T 处理同一鼠标事件。`exit_T` 不得隐式丢弃内容；window 的显式结算/旧稿 discard 仍是独立函数。window 的 exit_T 保留 window 生命周期，window 可在 T 中继续存在。

仍待确认：

1. **gap 细节**：G0、省略空 gap、保留非空 gap、gap 编辑进入 E 已确认；仍需确认 `甲，乙` 中两侧边界归属、T 在 gap 两端的操作、全局 `gap_ops` 改变后已有 gap 容器如何跟随，以及 gap E 的鼠标/Backspace 入口细节（见 9.1）。
2. **撤销范围**：非显式退出及其触发的 T 边界操作已确认包含；还需确认没有文本变化的方向键跨 token 移动、光标恢复，以及 E 激活时按撤销的行为。
3. **特殊容器**：保护容器是否参与 T 的 token 计数；T 如何计算它们；方向键进入/离开特殊容器时归属哪个状态。
4. **未来功能**：token 合并与 Alt+←/→ 移动选中元素目前没有讨论业务场景，暂不考虑；仅在第 7 节登记。
5. **鼠标/exit_T 细节**：鼠标点击/按下与 click 的内核事件口径；点击 UI 外框还是输入面板内；窗口的 exit_T 是保留 window 状态还是调用显式结算；IME 组合期间点击；鼠标拖选跨越容器；selection 代理容器的 exit_T 提交/取消语义。

高谬围栏的生命周期、配置和实现细节见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)。

## 7. 未来功能登记（不设计，不纳入本轮）

> 业务场景尚未讨论，因此本轮不考虑以下功能，只在函数表中保留扩展位。具体模型等业务场景明确后再定。

- **token 合并**：保留 `ContainerOps.merge` 扩展点；本轮不设计合并后的容器形态、跨 gap/围栏规则或撤销语义。
- **Alt+←/→ 移动选中元素**：保留 `ContainerOps.move_elements` 扩展点；本轮不设计选区范围、跨容器移动、与围栏/保护规则的关系。

## 8. 尚未确认的模型问题

- 普通 token 容器与 token 元素的包装关系；`gap_ops` 指针变化后已有 gap 容器如何跟随。
- 保护容器：单个容器还是多个特殊容器，T 如何计数和进入。
- gap 的边界语义（G0、省略空 gap、保留非空 gap 已确认）；全局 `gap_ops` 变化对已有 gap 容器的影响。
- 容器边界的所有权是否完全沿用 token 的“左边界归自己、右边界归后者”。
- T 与特殊容器在方向键、Backspace/Delete、输入上的委托返回值约定。
- 是否、何时把“退出后重分词”改为其他策略；当前保持重分词。
- 保护策略、扫描、匹配和视觉分词在容器模型下的接口。
- 未来 token 合并、Alt 移动选中元素仅登记，暂不考虑。

高谬围栏的生命周期、配置和相关未决问题见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)。

## 9. 补全方案（工作假设，待确认）

> 本节把第 6/8 节中未定的日常路径补成可继续评审的工作假设。标记「【假设】」的内容尚未正式确认；若与前面已确认规则冲突，以前面为准。目标是先得到一个闭合的正常路径模型，而不是把它当作实现依据。

### 9.1 gap：G0（已确认）；gap 编辑进入 E（已确认）

【已确认】采用 G0：

- gap 容器不拥有 token 边界；token 的左右边界只在 token 容器之间成立。
- 空 gap 不创建容器；非空 gap 仍创建 `CONTAINER_GAP`。
- T 的 token 级方向移动只以 token 容器为落点，跳过 gap 容器；gap 容器仍是顶层容器，光标可通过鼠标落在 gap 内。

【已确认】gap 编辑进入 E：

- gap 容器本身可以成为活动容器，并指向 `gap_ops`；不再为 gap 维护单独的 T 编辑路径。
- T 文本输入在 gap 内时，直接进入该 gap 容器的 E；不再新建 token 容器或拆分 gap。
- gap 编辑期间的插入、删除、移动、选区由 gap 容器自己的 ops 处理；tokenize 冻结，退出后重分词。
- 原“T 文本输入在 gap 内新建 token 容器并拆分 gap”以及“gap 非文本局部操作走独立 gap_ops 路径”的规则被替代。

仍需确认入口细节：

- 鼠标点击 gap 内部是否与普通 token 一样直接进入 gap E；
- gap 内的 Backspace/Delete/选区是否也全部进入 gap E。

【已确认】token 首边界的 Backspace 删除 gap 是 T 的快捷操作，但**不得在全局删除处理里硬编码 gap 分支**：

- 应调用 gap 容器挂载的删除指令函数；gap 不丢弃整个元素，而是删除一个字符。
- 普通 token 容器在被单位删除时直接丢弃自身元素。
- 备选/等价方向：让 gap 以单字符为元素，则“丢弃元素”与“删除一个字符”统一；采用前需评估 gap 元素模型变化。
- 因此 T 的单位删除需要能调用容器的删除函数（例如 `delete_unit`/容器 ops），E 内的字符删除仍走字符级 ops。

### 9.2 T 的普通输入与提交

【已确认】T 的所有文本输入都**隐式进入 E**。进入 E 前一律先执行目标容器 ops 的 `fall_E`（容器级、任意元素入口均执行）；`container_ops` 决定容器内所有元素的操作行为；是否替换焦点元素由容器 ops/用户配置决定。旧规则“仅 token 首入口删除整个旧 token”不再作为硬编码规则；以下伪代码中的该行为是旧默认，待按 D4 重写。

【已确认】入口目标容器如下（帧尾/token 末端新建 token；gap 内进入现有 gap 容器）：

```c
static void t_text_input(Runtime *rt, Event ev, Selection sel)
{
    if (sel.nonempty) {
        /* 选区优先；见 9.3。 */
        handle_selection_input(rt, ev, sel);
        return;
    }

    if (cursor_is_at_normal_token_left_boundary(rt)) {
        /* 已确认：入口钩子删除整个旧 token；输入后进入 E。 */
        enter_normal_token_by_text(rt, ev);
        return;
    }

    /* gap 编辑进入 E：目标就是现有 gap 容器，不再拆分。 */
    if (cursor_in_gap_container(rt)) {
        Container *gap = gap_container_at(rt);
        undo_session_begin(rt);
        gap->ops->enter(gap, rt, (EntryEvent){
            .cause = ENTER_IMPLICIT_TEXT_INPUT,
            .at = rt->cursor,
        });                                                    /* 默认 no-op */
        gap->ops->input(gap, rt, ev.text, ev.len);
        rt->mode = RUN_CONTAINER;
        rt->active = gap;
        rt->tokenize_frozen = 1;
        return;
    }

    /*
     * 帧尾或 token 末端后方：入口钩子默认 no-op，在光标处新建 token 容器后进入 E。
     */
    undo_session_begin(rt);
    Container *target = create_token_container_at_cursor(rt);
    target->ops->enter(target, rt, (EntryEvent){
        .cause = ENTER_IMPLICIT_TEXT_INPUT,
        .at = rt->cursor,
    });                                                        /* 默认 no-op */
    target->ops->input(target, rt, ev.text, ev.len);

    rt->mode = RUN_CONTAINER;
    rt->active = target;
    rt->tokenize_frozen = 1;
}
```

- 是否删除/替换已有 token 不再由“是否 token 首入口”硬编码；由容器的 `fall_E`/配置决定（默认值待确认）。它只负责新建或接管可编辑容器并进入 E。
- 文本插入后 tokenize 冻结，直到离开该容器；离开时重分词。帧尾普通输入也进入 E，因此在连续输入期间不会立即重分词。
- 帧尾/token 末端新建容器、gap 内进入现有 gap 容器、连续输入期间冻结 tokenize 已确认。
- 实现补充：普通 token E 中 runtime 容器/tokenize 仍冻结，但 `FormalView` 投影按当前文本实时计算 token/保护下划线，避免连续输入时下划线始终是一条；退出 E 时再对结构重分词。高谬 fence/window E 仍使用冻结容器投影。高谬 window/open fence 结算时在 `window-group` 内按当前文本重新分词为 token/gap 子元素；`retokenize` 保留 group/window-group 身份并在组内重新分词；T 末尾 Backspace 先删除尾随 gap 字符，再回退到 token 删除。
- 实现补充（ 缺陷修复）：高谬 Backspace 套件独立于 editMode：`token-boundary` 始终用当前 tokenizer 划定 token 单元并删除前一 token（即使仍在单一 fence/window 容器、或光标位于 E 内），前面是 gap 标点时先删一个 gap 字符；`character` 始终按码点；`range-overwrite` 窗口内标记旧稿、其他上下文回退当前编辑模式的普通删除。高谬 window E 中不再把 token-boundary 落到 E 的字符删除。Y1 首次方向键跳端点，后续 ←/→ 按字符移动同一边界。模式切换（`setErrorMode`）立即退出 E，并按新模式的 tokenizer 重建整个帧，普通模式保护 token 不泄漏到高谬；尚未采用“Y1 可重复触发”的新功能语义，留待后续。
- 实现补充（ T 右移 gap 修复）：T 中非 Shift 的 ArrowRight 改为“落到下一个 token 的起点，跳过任意长度非空 gap”（`stepTokenRightLanding`）：从 token 起点 8（其后为逗号 gap）或 gap 内 10 按 → 都落到 gap 后 token 首 11，而不是 8→10（前一个 token 尾部/ gap 起点）或 10→13（后一个 token 尾部）；多符号 gap（如 `，，`）整体跳过，同样落到 gap 后 token 首；前导 gap 按 → 到第一个 token 首；最后一个 token 无后继时到其尾部。Shift+ArrowRight 仍用 `stepTokenRight` 按完整 token 扩展选区（落到 token 尾），不改选区语义。场景 S11/S12 覆盖。
- 实现补充（ 下划线/移动修订，用户以 14 张截图复现）：普通模式保护改为**帧尾锚定**（`protectAnchor: "tail"`）：最后最多四个可保护字符固定为单字符 token，只有它们不显示下划线；移动光标不再改变分词/下划线（旧 `InputStackSession` 保留 cursor-left 旧锚作为 legacy）。普通 token E 即使运行时仍是一个覆盖整段文本的冻结元素，编辑/退出单位也按当前 tokenizer 的视觉 token（`editTokenRange`）计算：**末尾四个受保护字符组成一个字符级编辑块**（E 的 range 从第一个受保护字符到最后一个受保护字符；**不要求四个字相邻，中间夹的 gap 也在范围内部逐字穿过**），在保护块内每次 ←/→ 都是逐字移动，四个保护字全部可逐字回跳；到保护块边界（或普通词 token 边界）先 `exit_T` 进入 T，再由同一按键执行 T 的移动（左 4 token / 右 1 token）。T 右移 `stepTokenRightLanding` 以“下一个 token 的起点”为落点并跳过任意长度非空 gap；最后一个 token 到其尾部，尾部 gap / 无 token 帧按码点右移（`S11`/`S12`、A1/A4/A6/A14/A15 覆盖）。Backspace/Delete 在保护块内按字符删除，在边界先进入 T 再执行 T 删除；鼠标 `mousePress`/`setSelectionFromUI` 同样按视觉 token/保护块判定离开。两者配合后：18 字“你好”×9 逐个 ArrowLeft，光标 18→17→16→15→14（E 内逐字四次）→6（离开保护块进入 T，左移 4 token）→0，下划线始终为 7 个“你好”token + 末尾四个受保护单字符，不再动态滑动。用户后续反馈“只有第一次 ← 是字符级回跳”即因 E range 当时只取了最后一个受保护单字 token；现已扩为整个保护块。
- 实现补充（ 交互修订）：新增 **clean tail** 判定（选区折叠、光标在帧尾、无活动 fence/window、非 pending；不依赖 E/T）：`beginEnterCommit` 一次 Enter 提交；E 内先走 `exitToT("explicit")`；空帧强制提交 `"\n"`（不受 `appendTrailingNewline` 影响）；高谬有 fence/window 时不是 clean tail，仍先显式关闭/结算、第二次 Enter 提交；非末尾 Enter 只回帧尾，选区不算 clean tail（第一次只折叠/回尾）。UI 鼠标链路补齐：正式 UI 在 mouseup（非拖选）发送 `mouse-press`，`setSelectionFromUI` 在选区离开当前 E 焦点元素时 `exit_T("mouse")` 到 T；T 点击普通 token 内部进入 E，点击 gap/边界保持 T；拖选只更新 T 选区，不误触 T→E。所有命令仍走 UI→bridge→host 与同一状态卡片。
- **Enter 归属**：Enter 交给当前拥有插入位置或活动编辑的容器。**高谬哨兵存在时，只有哨兵收到 Enter 才提交/出栈**；普通模式不启用哨兵，由 T default handler 在帧尾提交。其他容器收到 Enter 只结束当前 E（如有）并做容器自己的默认数据安全处理，然后把光标定位到帧末；T 模式下用户可自由移动。高谬 window/open fence 的 Enter 收尾与哨兵提交关系见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md) 5.2。
- 若输入内容是标点/空白，临时 token 容器在退出后由 tokenize 重新归类为 gap；这是“所有输入都先进入 E”的直接结果，仍需确认。
- 保护策略在隐式 E 输入中的推进仍由保护容器/策略处理；保护容器尚未完成，不能据此实现。

### 9.3 选区（基本确认；代理容器已选择）

【基本确认】选区的操作规则如下；选区的表示已选择“代理容器 + 三级映射表”，见 9.3.1：

- E 内的选区按字符扩展，只能在当前焦点目标内；若扩展操作要离开焦点目标，则先离开 E，选区保留，由 T 接管。
- T 内的 Shift+方向键使用 T 的选区单位（当前实现 Shift 每次 1 个 token）；鼠标可以跨容器、跨 gap 形成选区。
- 非空选区上的文本输入、Backspace、Delete：
  1. 先删除选区；
  2. 若有文本输入：在 E 中留在 E；在 T 中隐式进入 E，是否替换已有 token 由容器 `fall_E`/配置决定，不在此处硬编码；然后插入文本；
  3. 若操作开始于 E 且选区完全在活动容器内，则保持 tokenize 冻结；否则按隐式 E 规则冻结，直到退出后重分词。
- 选区删除/替换是一个撤销步骤；若发生在 E 会话中，归入该会话。
- 选区跨越容器、以及选区与隐式退出同时发生时，`would_leave` 必须把选区状态作为输入；不能因为光标在边界就忽略选区。

#### 9.3.1 选区代理容器（已选择）

已确认选择**代理容器**（proxy container），不做结构容器：

- `CONTAINER_SELECTION` 是选区代理容器，不进入顶层 Frame 的容器序列；当前不拥有正文，只引用原 token/gap 容器。
- 当前唯一元素是 `ELEMENT_SELECTION_MAP`，内容为**三级映射表**，用于定位“容器内元素上的字符”。
- **正在考虑**：让代理容器同时持有一个暂存缓冲区元素（由 agency 处理函数操作），使代理容器同时拥有映射表和缓冲区，避免把缓冲区处理代码移植进内核。若采用，它会有“映射表 + 缓冲区”两个特殊元素，元素枚举需增加缓冲区类型，内核只通过 agency/selection_ops 访问缓冲区。此方案尚未定案。
- 用户所述三级映射，本草案按以下层级理解（如原意是别的层级顺序，请纠正）：
  1. **容器级**：选区涉及的顶层容器（有序列表，可包含部分容器）；
  2. **元素级**：每个容器内被选中的元素（有序列表）；
  3. **字符级**：每个元素内的字符范围（char start/end，可包含部分元素）。
- 映射表不直接拥有文本，只引用 `(container, element, char range)`；遍历顺序按容器、元素、字符范围排列。
- 代理容器由前端创建；内核把它视为一个 `CONTAINER_SELECTION` 容器，并按 E 的路径进入它，但调用它自己的 `selection_ops` 执行插入/编辑。
- 代理容器通过 `selection_ops` 接管 UI 选择与字符级操作；浏览器/Webview 原生选区只是该映射的输入来源和投影结果，不再作为选择状态的权威来源。
- “抢走 UI 选择到字符”表示：选区存在时，内核的代理容器拥有字符级选择语义；原生 Selection 只能把用户操作同步进映射，或由映射反向设置。
- **副本/事务模型**：所有编辑在“提交”之前，对内核而言发生在副本上；原容器/原文本不被立即修改。前端显示的是副本被改后的字符串，所以用户会看到字符串真的变化。提交时才把副本应用回真实状态，并写入撤销快照。副本可能是内核持有的 Frame 副本，也可能是代理容器持有的缓冲区；后者尚在考虑。
- **离开与销毁**：任意回到 T，或与其他容器相同的离开路径，都会触发选区容器销毁/离开；提交或取消就发生在用户离开容器时。
- **提交算法（当前方向）**：按映射表中的字符顺序处理选中字符，用副本/缓冲区字符依次替换；如果映射条目先耗尽而缓冲区还有剩余字符，则在最后一个条目所在容器插入剩余字符；之后进行 tokenize。
  - 假设缓冲区比映射条目短：删除剩余被选中的字符（此条待确认）。
  - 取消则丢弃副本/缓冲区，不改正文。

伪代码结构见第 2 节的 `SelectionMap`：`SelectionContainerSpan -> SelectionElementSpan -> SelectionCharRange`。当前元素枚举为此新增了 `ELEMENT_SELECTION_MAP`（此前元素只有 token/gap）。

仍需确定：

- 映射表的字符偏移口径（建议 Unicode 码点；当前实现使用 UTF-16）以及部分选区的边界。
- 副本是内核 Frame 副本，还是放在代理容器的缓冲区中；缓冲区元素的类型和初始内容（是选中文本，还是空缓冲）。
- 提交/取消具体由哪类离开路径触发；取消（例如 Esc）如何表示；提交后代理容器、选区、状态去向。
- 提交后若缓冲区更短，剩余选中字符如何处理；插入剩余字符的精确位置。
- 映射表如何保持稳定：底层文本变化、容器拆分/合并、撤销后映射可能失效，需要失效/重建规则。
- 选区存在时是否暂停当前 E/T；点击/拖拽/Shift+方向键如何创建和更新映射；清除选区后回到 T 还是某个 E。
- 替换选区后是否清空代理容器、删除底层文本、重新分词，以及撤销如何恢复文本、映射和原容器状态。
- 与 IME 组合、gap、代理容器跨多个容器的交互。

代理容器进入 E 已确认；在副本提交/取消规则和“容器销毁后应用代理”顺序确定前，9.3 的选区操作规则仍是操作基线。

### 9.4 光标归一化

【已确认】T 的不变量是：光标不得严格位于普通 token 容器内部（T 键盘只应停在边界或 gap 位置）；若重分词后光标落入普通 token 内部，只进入该 token 的 E，不吸附到边界。

- E 通过方向键/Backspace/Delete 隐式退出时，先退出并重新分词，再把同一事件交给 T；T 的移动/删除本身给出边界。
- 鼠标退出时，重新分词后的事件按 T 的点击规则处理：严格落在 token 内部就进入该 token 的 E。
- 其他退出/编辑后若重分词把光标留在普通 token 内部，则**立即进入该 token 的 E**，不保留“T 光标在 token 内部”的中间状态。

### 9.5 IME 组合输入

【已确认】组合输入是输入层（UI）状态，不是内核 T/E 状态：

- 组合期间不触发 tokenize、扫描更新或保护更新；未上屏文本不进入内核。
- token 划分与下划线保持冻结可见，不因组合而隐藏或看起来被撤销。
- 组合提交时，按普通文本输入走 T/E 路径：在 T 的 token 首触发 token 首替换并进入 E；在 E 内按字符插入。
- **空组合提交是 no-op**：用户开始组合输入后把所有 IME 字符删掉，或取消组合，最终没有提交文本时，不触发任何输入动作——不进入 E、不删除 token、不触发 tokenize/扫描/保护更新，也不产生撤销步骤。这是一个正向特性。
- 组合未结束时，离开容器/切换模式应先提交组合或延迟退出，不能丢字。
- 若以后要让未上屏拼音参与扫描，那属于独立功能，不在本模型内。

### 9.6 字符模式

【已确认】`editMode = character` 是独立模式；T/E 是 Token 模式的状态机，字符模式不进入 E：

- 方向键、Backspace、Delete、选区按字符单位；
- 文本输入即普通字符编辑，立即 tokenize/扫描；
- 不触发 token 首整 token 删除，也不冻结 tokenize；
- token 下划线和保护策略仍可显示/生效，但它们不再通过 E 的容器激活语义运行。

### 9.7 撤销与重做

【已确认】E 会话应当有一个快照。以下快照范围仍是工作细节：

- E 会话快照至少覆盖：文本、容器/元素结构、光标/选区、当前运行态、tokenize 相关状态、保护状态。
- E 会话有文本修改时产生一个撤销步骤；只进入、只移动光标、没有文本修改则不入栈。
- 非显式退出及其触发的 T 边界操作已在会话内；纯方向键跨越 token 不单独产生撤销步骤，但若会话已有文本修改，撤销仍恢复到进入前状态（包括进入前光标）。
- 在 E 仍激活时按撤销：结束 E，恢复到进入前 T 状态；不产生半截会话。
- Redo 与 Undo 对称；如果实现暂不支持恢复 E 活动态，至少要恢复文本、容器结构与光标。
- 选区删除/替换在 E 内归入会话；在 T 中作为普通文本操作的一个撤销步骤。

### 9.7.1 历史与状态卡（讨论方向）

用户提出：目前帧很小，可以直接存状态卡片来记录删除/历史，而不必设计单独的删除操作日志。按这一方向：

- 历史栈保存完整 `StateCard` 快照；每个 E 会话或选区事务在提交时产生一个快照，不单独记录删除操作。
- `StateCard` 至少覆盖文本、容器/元素结构、光标/选区、当前运行态、tokenize 相关状态、保护状态；删除通过“恢复快照”实现。
- 选区副本事务的提交/撤销也使用 StateCard：提交前是副本，提交后写入历史。
- 帧变大后再考虑从全量快照切换到持久化树/写时复制/操作日志；当前不为帧很小之外的场景提前设计。
- 仍需明确：快照深拷贝边界、撤销/重做栈结构、选区副本与历史快照的共享方式。

### 9.8 仍未补全的部分

- **保护容器**：尚不能仅凭已有结论确定子元素结构、进入/退出、第五个输入淘汰后的元素归属、保护与 E 的关系；只保留“特殊容器 + 自己的 ops + 仅普通模式、留接口”的方向。
- **特殊容器的 T 计数**：保护容器在 T 的 4/1 token 计数中算几个单位仍未定；围栏相关见独立文档。
- **P3.4**：token 内标点/临时归属未收口。
- **token 合并、Alt 移动选中元素**：没有业务场景，不考虑。

### 9.9 已确认与仍需确认

已确认：

- T 的所有文本输入隐式进入 E；进入 E 前执行容器 ops 的 `fall_E`（容器级、从任意元素进入都会执行）；是否替换焦点元素由容器 ops/配置决定；T 非 token 首输入在帧尾/token 末端新建 token 容器；帧尾连续输入期间冻结 tokenize；gap 内进入现有 gap 容器；T 光标重分词后落入 token 内部时只进入 E；字符模式为独立模式。
- gap 采用 G0；省略空 gap、保留非空 gap；gap 编辑进入 E，gap 容器可被激活并挂 `gap_ops`；token 首边界 Backspace 删除 gap 是 T 快捷操作，但不能在全局删除处理中硬编码 gap 分支，应调用 gap 的删除指令函数；普通容器单位删除丢弃自身元素，gap 删除一个字符（备选：gap 采用单字符元素）。
- 选区的基本操作规则（先删选区、随后普通插入；是否再次替换由容器 `fall_E`/配置决定，不硬编码）。
- 选区采用代理容器，唯一映射元素为三级映射表（容器 -> 元素 -> 元素内字符范围）；不做结构容器；由前端创建，内核按 E 进入并调用 `selection_ops`；正在考虑额外持有代理缓冲区元素。
- 选区编辑在提交前对内核发生在副本上，前端展示副本的修改；离开选区容器时提交或取消；提交按映射顺序替换选中字符，条目耗尽后剩余字符合入最后一个条目所在容器，之后 tokenize（缓冲区更短时删除剩余选中字符待确认）。
- IME 组合期间不进入内核、不重分词/扫描，提交后才按 T/E 输入处理；空组合提交是 no-op。
- E 会话应当有一个快照；会话撤销包含进入、文本修改、隐式退出及 T 边界操作。

仍需确认：

1. **gap E 的入口细节**：鼠标点击 gap 内部是否直接进入 gap E；gap 内 Backspace/Delete/选区是否全部进入 gap E；gap 是否改为单字符元素。
2. **选区代理容器细节**：代理是否额外持有暂存缓冲区元素（由 agency 处理函数操作）；初始缓冲区内容；副本范围（全 Frame 还是选区覆盖部分）；哪类离开触发提交/取消；映射表字符偏移口径（码点/UTF-16）；底层文本变化后映射失效/重建；清除/替换选区后的状态；与 E/T、原生 UI 选区、IME、gap、撤销快照的关系。
3. **历史与状态卡**：状态卡全量快照方向已提出；字段覆盖、光标恢复、纯方向键移动是否入栈、副本与历史快照共享方式等仍需定。
4. **保护容器、特殊容器 T 计数、P3.4** 仍未补全。

高谬模式的围栏生命周期、配置和未决问题统一见 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md)。

## 10. 多元素容器与 T 计数：模型重构

用户已确认：

- window 等围栏结束后，旧容器转为**多元素容器**；
- 多元素容器内部的 token 在 T 的 4/1 计数中**逐个计算**，例如组内 `甲、乙、丙` 算 3 个 token；
- 用户需要停在 `甲、乙、丙` 之间编辑想要的 token；实际 token 粒度约为两个中文字符或一个英文单词。

因此，现有“多元素容器直接持有 token/gap 元素，T 把它当一个顶层单位”的模型需要重构。目前建议：

- **嵌套子容器**：多元素容器内放置子 token/gap 容器；T 递归按子 token 容器计数和定位；
- 组容器保留整体身份；用户可在组内停在各子 token 边界；
- 顶层 `cap` 仍数普通容器（组算一个）；T 的 4/1 token 计数递归数子 token；
- 未使用哨兵不计入 `cap`，也不计入 T token 数；
- 进入子 token 的 E 时，目标是对应子 token 容器；
- 选区三级映射需要同步考虑子容器层级。

### 10.1 嵌套、扁平与引用：需要讨论的模型

用户最初的构想是：容器装有它包含的所有元素；元素可以是引用，也可以是本体；整体可以是扁平化的。还没有决定是否允许“元素也可以是容器”。

先把三个概念拆开：

1. **存储布局**：对象是递归嵌套分配，还是全部放在扁平 pool/arena 中、用稳定 ID/索引引用。
2. **包含结构**：一个容器是否真的含有子容器；还是只有顶层叶容器、组只是引用/元数据。
3. **所有权**：容器拥有元素本体，还是只引用别处拥有的元素/容器。

不能把“存储扁平”与“导航扁平”混为一谈。T 要停在 `甲、乙、丙` 之间并进入某个 token 的 E，就必须存在可定位、可进入的子 token 对象；若子对象是裸元素，它没有容器 fops，E 就没有合法目标。

可选模型：

- **D1：递归拥有子容器（嵌套树）**
  - 组容器拥有子 token/gap 容器；T 递归计数并进入子 token 的 E；
  - 优点：结构直接、E 目标明确、组完整性好；
  - 缺点：所有权/快照/选区映射需要递归处理；与“所有元素只能是 token/gap”的旧定义冲突，需要引入容器嵌套。
- **D2：扁平 pool + 子容器引用（建议优先讨论）**
  - 所有容器/元素放在扁平 pool 中，按稳定 ID/索引保存；
  - 组容器持有对子 token/gap 容器的引用，子容器不属于顶层队列；
  - 语义上仍是包含/遍历层级，但存储和复制可以扁平化；
  - T 递归按子 token 容器计数；进入子 token 时，E 目标是该子容器；
  - 组保留整体身份，`cap` 仍只数顶层容器；哨兵不计数；
  - 子容器拥有一个父组引用/单一 owner，避免同一子容器被多个组重复计数。
- **D3：顶层叶容器 + 覆盖/引用组**
  - 所有 token/gap 容器保持顶层；组只是覆盖在它们上的引用容器/管理器；
  - T 自然数 3 个子 token，组身份作为 overlay；
  - 但组不再是顶层结构中的真正父容器；若组也不计入 `cap`，window 转换后的“多元素容器”会与普通顶层容器语义不同；窗口/sentinel 的操作需要重新定义。
- **D4：组直接持有裸 token/gap 元素，T 透明**
  - 最接近“扁平元素”的旧构想；T 可以停在元素之间，但 E 的目标不是容器；
  - 需要额外引入“元素级编辑目标”或把裸元素升级为可编辑对象，否则 E 语义不再统一；不推荐在未扩展现有模型的情况下采用。

**暂时建议（待讨论）**：

- 如果保留“E 进入的是容器”这一核心语义，优先考虑 **D2**：语义上允许子容器，存储上尽量扁平、用引用；不要直接把任意裸 `Element` 变成容器节点，优先引入“容器可引用子容器”的表达。
- 如果坚持“所有元素都只能是 token/gap，不能是容器”，则必须同时增加元素级编辑目标，或接受组只是 overlay；这会改变当前 E 的模型。
- 需要进一步决定：
  1. 允许容器引用的是“子容器”，还是把 `Element` 本身也改造成可以包含子节点；
  2. 子容器是单一父组拥有，还是允许共享引用；
  3. 是否所有多元素容器（fence、window、未来组）都采用同一子容器结构，还是仅 window 结算后的组采用；
  4. T 的光标/选择规则如何进入组内子容器边界；
  5. 选区三级映射在子容器存在时是否把子容器作为新的容器层级。

用户已接受 D4 作为工作模型：采用扁平容器 + ElementFocus；元素沿用原 token/gap，不显式存 owner，采用方案 R（Frame 字符串、Element Range）；D2 暂时不推进。当前未定的是 D4 的 T 组内导航、fall_E 的替换配置作用域/默认值，以及 window E/组 E 的焦点退出细节。D4 的完整数据结构、公理和业务场景评估见 [D4_FLAT_MODEL.md](D4_FLAT_MODEL.md)。

## 11. T 组内导航与 E 焦点（D4 当前方向）

用户已明确：

- 多元素组/window 的 E 以**当前 ElementFocus 元素**为退出单位。
- window 的 `exit_T` 保留 window 生命周期/旧稿；window 可以在 T 中存在，高谬全局分发继续处理；显式 finalize 仍是独立动作。
- T 必须能在组内停在子 token 之间，并编辑指定的 token。

据此的工作假设（待验证）：

1. **T 的 token 单位**：组内的 token 元素逐个计数；组容器本身不算 token 单位。T 的 4/1 token 移动、Shift 精确 token 移动、T 的 token 级操作都按 token 元素计数；sentinel 不计数。
2. **T 光标**：T 可以在组内 token 边界上停靠；停在组内时，Runtime 的 focus 指向该组中的 token 元素（分组+元素索引）。离开组后 focus 回到顶层容器/sentinel 的位置。
3. **T 进入 E**：在组内 token 边界发生文本输入时，目标容器是组容器，focus 是该 token 元素；执行组 ops 的 `fall_E`，进入 E。不会为了编辑单个元素创建新的嵌套容器。
4. **E 退出**：方向键/Backspace/Delete 到达焦点元素边缘、鼠标点击焦点目标之外，或显式退出时，先调用组容器的 `exit_T`，再回到 T。焦点元素之外的同一容器元素也属于退出焦点，而不是留在 E 内；T 处理同一事件时可重新定位/进入新的 E。
5. **window 的 T 状态**：window 的 exit_T 不结算；window 继续存在时，高谬分发器优先接管 Space/Enter/窗口相关事件，哨兵仅在无活跃 window/open fence 时正常分发/提交。后续进入 E 采用 11.1 的 W1 低入侵提案：复用 E 入口，恢复保存/点击焦点。
6. **E 的撤销**：E 会话以焦点元素为单位，会话结束于 `exit_T`；进入行为、编辑、非显式退出和同一事件触发的 T 操作仍属于同一会话（沿用既有规则）。
7. **选区**：选区映射仍为 `容器 -> 元素 -> 字符`；组内选区可引用组容器的元素，不引入子容器层级。

仍待确认：

- T 在组边界、gap、组内 token 之间的光标落点与 ElementFocus 维护；
- E 焦点元素被删除、替换或 tokenize 改变后的 focus 失效/修正；
- window 在 T 中继续存在时，高谬分发器优先级的完整事件表；
- 组内选中 token 与 shift 选择、T 删除单位、保护/高谬规则交互。

已确认：T 在组内/组边界按 Enter = 定位到帧末、不提交；高谬哨兵存在时只有哨兵 Enter 提交；普通模式不启用哨兵，由 T default handler 在帧尾提交。未来可能把提交代码从内核移除、全权交给哨兵，但仍须与“定位到帧末”等价，除非后续新功能另行定义。window 重新进入 E 采用 11.1 的低入侵规则。

T 在组内 token 首的 `fall_E` 替换策略已由 3.3.2 的默认策略覆盖：沿用 token 首替换、全局开关、关闭后编辑现有 token 的规则，不再单列为未定项。

### 11.1 window 重新进入 E：低入侵方案（已确认）

用户确认采用低入侵方案：

- **不增加新的 Runtime 模式/状态**；window 仍然只是带生命周期的容器。
- **E 入口复用通用路径**：window 不设专门的 re-entry API；window 容器通过 `fall_E` → 通用 E 进入。
- **高谬分发器只决定 window 控制事件的优先级**（Space/Enter/窗口相关事件）；它不拥有一套独立的 E 进入机制。需要编辑 window 时，交给 window 容器后仍走通用 E 入口。
- **哨兵**只负责没有活跃 window/open fence 时的正常分发/提交；window 控制事件优先由高谬分发器处理。
- window 的 `exit_T` 保存当前 `ElementFocus`，但只恢复焦点，不恢复整个 E 会话。
- 焦点恢复规则：
  1. 鼠标点击 window 内 token：使用点击目标元素作为焦点；
  2. 文本输入/帧末输入命中 window：使用上次保存的焦点；
  3. 无有效焦点：使用 window 的最后一个 token/帧尾；
  4. 恢复后沿用 window 的 `fall_E`、全局替换开关与 `exit_T`。
- 不采用新增 `WINDOW_IN_T` 子状态或让 T 直接调用 window ops 绕过 E 的方案（会扩大内核或重复 T/E 逻辑）。
- 高谬分发器优先级的完整事件表仍需在 [HIGH_MISS_MODE.md](HIGH_MISS_MODE.md) 中列清。

---

### 备注

本文件只定义控制流与容器接口草案。当前 `src/` 仍是旧实现：没有容器结构、没有默认/自定义 fops 分发，也没有把围栏、保护和高谬窗口统一为容器。后续需要先把这些条目确认成正式规格，再决定实现语言（TypeScript 或 C++/WASM 内核）；在此之前不改变代码。
