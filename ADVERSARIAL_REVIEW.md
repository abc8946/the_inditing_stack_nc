# 红队式业务场景审计（Adversarial Review）
脚本：`scripts/adversarial-e2e.mjs`（`pnpm adversarial:e2e`，需先启动 `pnpm dev`）
报告：`artifacts/adversarial-report-<timestamp>.json`

## 1. 目的与原旨判定标准

不是验证“功能存在”，而是以尽可能恶意的键盘/鼠标操作试探边界，重点判断：

1. **原旨符合性**：键盘优先、单位明确、显式操作、不依赖鼠标、局部可逆、高谬显式门控、尾部保护稳定。
2. **是否可能陷入无法脱离的状态**：用户通过日常输入（尤其是中文标点、多符号 gap、尾部保护、连续移动）无意进入后，是否仍可用**当前键盘操作域**退出或修复，而不必删除无关内容、不必使用鼠标、不必重开窗口。

本轮将以下情况视为硬陷阱（TRAP）：

- 普通键盘输入后可进入、但键盘操作完全无法到达必要位置（例如无法删除自己刚输入的标点、无法退出围栏/窗口、无法折叠坏选区）；
- 只能通过删除无关内容、重开帧或鼠标才能继续；
- 键位使状态进入非法/卡死状态（cursor 越界、E 无 focus、T 有 focus、选区不一致、撤销后坏状态）。

“可脱离但路径反直觉、未文档化”记为 NOTE/WARN，不等同硬陷阱。

## 2. 覆盖场景

脚本驱动真实正式 UI（Edge headless），每一步读取完整状态卡片（mode、cursor、containers、display 投影、selection、activeFence、window 等）。共 15 个场景族 + 160 步混合随机操作 fuzz：

| 场景 | 恶意点 |
|---|---|
| A1 internal comma in protected region | 四个受保护字之间夹逗号；要求四个字全部字符级回跳，且能在逗号前插入并保留逗号；从逗号后 token 首 Backspace 只删逗号 |
| A2 reported comma text keyboard escapes | 25 字 `你好×5，你好×7`；验证 8→11、10→11，并试探纯键盘能否到 gap 前插入 |
| A3 delete comma and undo | Backspace 从右侧删逗号、Ctrl+Z 恢复后光标/箭头是否仍可用 |
| A4 trailing punctuation | `你好，`：E 内 ← 后跳转、T 右移到末尾前、Shift 选区与折叠、尾标点删除与撤销 |
| A5 leading punctuation | `，你好`：键盘到前导 gap、Delete、E 中在逗号后插入 |
| A6 gap-only frame | 纯 `，，。！？` / 纯空格：无 token 容器时 ArrowRight 是否失效；Delete 清空与多次 Ctrl+Z |
| A7 high-miss empty fence | 高谬输入后 Backspace 删空、空围栏、Enter 关闭、Enter 空帧换行；高谬纯标点删除并提交 |
| A8 high-miss overwrite window | range-overwrite + Y1：标记旧稿、部分覆写、Enter 结算、再提交；无卡死窗口 |
| A9 selection / select-all | 跨 gap Shift 选区、方向键折叠、Ctrl+A + Backspace、Ctrl+Z 恢复 |
| A10 Tab/menu keyboard accessibility | 纯键盘 Tab 能否到「更多」、打开菜单、切「按字符编辑」；字符模式 ← 到逗号前 |
| A11 native navigation keys | Home / End / Ctrl+ArrowLeft/Right / Shift+Home 走原生 selectionchange 的效果与状态合法性 |
| A12 Unicode edge | `你😀好`：ArrowLeft 按码点、Backspace 不拆代理对、撤销恢复 |
| A13 red-team fuzz | 160 步混合：文本（中文/英文/全角标点/空格）、←/→、Shift+←/→、Backspace、Delete、Space、Enter、Ctrl+Z/Y、Home/End、Ctrl+←/→、Shift+Home；每步不变量检查；结束后纯键盘 Ctrl+A+Backspace 清理 |
| A14 mouse in gap then keyboard | 鼠标把光标放进 gap 后，只用键盘：Backspace 语义、Delete、Ctrl+Z、跳 gap、多符号 gap |
| A15 high-miss punctuation gaps | 高谬 `你好，，你好`：关闭围栏、T 跳过两字符 gap、连续 Backspace 删两个逗号、提交 |

## 3. 运行结果

最新一次：`pnpm adversarial:e2e` 正常完成，摘要：

```text
{ NOTE: 1 }
```

- 无 TRAP、无 ERROR、无 pageerror；
- 160 步 fuzz 无状态卡片不变量违规（cursor 越界、E 无 focus、T 有 focus、选区不一致均未出现）；
- fuzz 结束帧 `"， "`，纯键盘 Ctrl+A + Backspace 可清空；
- 所有场景最终均可只靠键盘退出/恢复；鼠标并非必需。

## 4. 关键发现

### 4.1 硬陷阱：本轮未发现

在覆盖的键盘输入、标点、多符号 gap、尾部保护、高谬空围栏/窗口、选区、emoji、fuzz 中，没有发现“用户一旦进入就无法通过当前键盘操作域脱离”的状态。每个场景的退出路线如下：

| 状态 | 键盘脱离路线 |
|---|---|
| 内部逗号（保护区内，如 `你好，你好`） | E 内 ←/→ 逐字穿过保护块及逗号；可在逗号前/后插入；到保护块边界才进 T；Backspace 在块边界进 T；T 右移跳过 gap |
| 内部逗号（保护区外，如 25 字报告文本） | ① T 光标在 gap 后 token 首按 Backspace 只删逗号；② Shift+ArrowRight（选中 gap 前一 token）再 ArrowRight（折叠选区到 gap 起点）+ 输入，可在保留逗号时插入；③ Tab×5 →「更多」→ ArrowDown → Enter 切字符模式后逐字移动；④ 原生 Home/End/Ctrl+Arrow 也可辅助定位 |
| 多符号 gap（gap 内两个标点） | T ArrowRight 从 gap 前一 token 起点或 gap 起点均跳到 gap 后 token 首；到 gap 后 token 首后 Backspace 逐个删除 gap 字符；`你好，，你好` 在保护区内时 E 直接逐字穿过两个逗号；Shift+Right + Right 可键盘落到 gap 起点 |
| 行尾标点（`你好，` / `你好，，`） | T 右移可到最后一个 token 尾/gap 起点；Delete 删 gap 字符，Backspace 在帧尾/gap 后删；右侧可继续按 → 逐码点走完尾 gap；E 中在逗号前输入可保留逗号；Ctrl+Z 恢复 |
| 行首标点（`，你好`） | T ArrowLeft 可回落到 gap 起点 0；Delete 删前导逗号；E 内可定位到逗号后插入 |
| 纯标点/纯空格帧 | Control+Home 后 ArrowRight 逐码点移动（本轮修复了“无 token 时 ArrowRight 完全不动”）；Delete 从前往后删、Backspace 从后往前删；多次 Ctrl+Z 可恢复 |
| 高谬空围栏/空的文本 | 第一次 Enter 关闭 open fence；第二次 Enter 提交空帧换行；高谬标点可用 Backspace 删除后同样退出；不会卡在空 fence |
| 高谬范围覆写窗口 | Enter 结算窗口并丢弃未覆写旧稿；再 Enter 提交；Space 也可结算；不会留下不可退出的 window |
| 跨 gap 选区 | 方向键折叠选区；Backspace/Delete 删选区；Ctrl+A + Backspace 清空；Ctrl+Z 恢复 |
| 字符模式 | Tab 到「更多」用键盘打开菜单，ArrowDown 到「按字符编辑」+ Enter；之后 ← 逐字符移动，可到逗号前（A10 实测） |

### 4.2 唯一的 NOTE：gap 起点按 Backspace 删除前一个 token

A14：鼠标在逗号 gap 起点（10）点击后：

```text
cursor=10, text="…你好，你好…"
Backspace → text 少了前一个 "你好"（[8,10]），cursor=8
Ctrl+Z → 完全恢复
Delete    → 只删逗号，cursor=10
```

这是 token-boundary 套件的自然结果：光标在 gap 起点时，其前面的单位是前一个 token；Delete 才删光标后的逗号。该操作**可一步撤销**，不是不可逆陷阱；但用户如果期待 Backspace 从左侧“删逗号”会惊讶。建议在帮助/状态提示中说明“gap 边界：Backspace 删前一 token，Delete 删后一字符”，或后续统一 gap 编辑语义。

### 4.3 软陷阱（低可发现性）：纯方向键不能进入 gap

这是本轮最值得注意的“拟似陷阱”：

- 普通 T 方向键的落点只有 token 起点（与尾部保护块内字符）；**不会再停在 gap 起点/内部**：
  - 从 gap 前一 token 起点按 → 会直接跳到 gap 后 token 首（这是用户要求修复的行为）；
  - 从 gap 后 token 起点按 ← 是 T 左移 4 token，不会停在 gap；
- 因此对于“保护区之外”的 gap，纯方向键无法把光标放进 gap，也无法停在逗号前；只能：
  1. 用 **Shift+ArrowRight 再 ArrowRight** 把光标折叠到 gap 起点（当前操作域中的键盘路线，A2 实测）；
  2. 或 Tab 到「更多」切**按字符编辑**（A10 实测，需要 5 次 Tab + 菜单键盘导航）；
  3. 或鼠标点 gap。
- 这些路线都不是显式按钮/快捷键，也没有可见的模式指示；用户很容易以为必须用鼠标。

**日常无意陷入的可能性：中等偏高**。触发条件很普通：

- 在较长的中文句子中键入逗号/句号（保护块只覆盖最后四个可保护字符，句子前面的 gap 都在保护区外）；
- 用户只用 ←/→ 移动，想回到逗号前修改/插入；
- 他们不知道 Shift+→ 再 → 的折叠路径，也没有发现 Tab 菜单/字符模式。

**但是否无法脱离：不是**。至少四条键盘路径可用（Shift+Right+Right、Tab 菜单切字符模式、原生 Home/End/Ctrl+Arrow、鼠标作为额外路径），且删除标点可直接在 gap 后 token 首按 Backspace；最坏也能 Ctrl+Z 恢复。所以是“体验上像陷阱、操作域里有出口”的软陷阱，不是硬陷阱。

### 4.4 其他观察

- **E→T 在尾随标点处的跳转**：`你好，` 输入后处于 E 时按 ←，会先退出 E，T 左移 4 token 直接从 3 跳到 0；想停到逗号前需要再用 → 走到最后 token 尾/gap 起点（2），或先 Backspace 删逗号。不是不可恢复，但违反“← 移动一个单位”的直觉。
- **模式不可见**：E/T、Token/字符、高谬/低误、Backspace 套件都只存在于状态卡/菜单，没有常驻 UI；用户不知道当前为什么 ← 是 1 字、4 token、还是跳 token 首，容易误判。此前已提出模式徽标需求，尚未落地。
- **高谬 Space 是门控**：高谬模式按 Space 不会输入空格（按设计）；可以 Tab 到「高谬模式」菜单切回低误或用「按字符编辑」等；这是文档化设计，不算无意陷阱，但缺少可见提示。
- **Fuzz**：160 步混合操作没有非法状态；Undo/Redo、Ctrl+A、Backspace/Delete、Home/End、Ctrl+Arrow 都能收敛回可清理状态。fuzz 只覆盖键盘链路，没有覆盖高谬模式切换与菜单操作的随机组合。

## 5. 本轮红队过程中修复的问题

1. **保护区内夹 gap 时不再只逐字最后一个字**：受保护四字现在按“所有受保护 token 的并集（含中间 gap）”形成字符级编辑块；`你好，，你好` 在 E 中 6→5→4→3(gap)→2(gap)→1→0 全部逐字，四个保护字全部可回跳（A1 实测，补运行时测试）。
2. **无 token / 尾部 gap 时 ArrowRight 不再失效**：`stepTokenRightLanding` 在纯 gap 帧、最后一个 token 之后的尾部 gap 按码点前进，不再原地不动（A6、A4、A2 实测，补测试）。
3. **S12 场景文案更新**：多符号 gap 现在位于保护区内时 E 直接逐字穿越；T 模式下用 Shift+Right + Right 落到 gap 起点，再验证 → 跳过整个 gap。
4. **测试与文档**：新增 `pnpm adversarial:e2e`、运行时测试（尾部保护夹 gap 的逐字回跳、纯 gap/尾部 gap 的右移）；无 TRAP 发现。

## 6. 建议（尚未实现，供决策）

按对“原旨/日常误入”的影响排序：

1. **常驻可见模式状态**：在控制区显示 `低误/高谬 · Token/字符 · T/E · Backspace 套件`（或至少 T/E 与 editMode），并给模式切换一个键盘快捷键（不必 Tab 五次）。这会直接消除“为什么 ← 这次走 1 字、那次走 4 token”的不确定性。
2. **显式 gap 进入手势**：文档化并测试 `Shift+ArrowRight`（选完整 token）再 `ArrowRight`（折叠到 token 尾/gap 起点），或新增一个专用键盘动作（如 `Alt+←/→` / “进入 gap 编辑”）进入 gap；现在这条路径只是选区折叠的副产品，不够显式。
3. **gap 编辑提示**：在状态提示/帮助中写清：gap 后 token 首 `Backspace` 删 gap 字符；gap 起点 `Backspace` 删前一 token，`Delete` 删逗号；`Ctrl+Z` 可恢复。
4. **尾随标点处 E← 的行为**：明确/调整是否应先到 gap 再跳 T；当前 E←直接进入 T 左移 4 token 对用户来说像“跳过头”。
5. **随机测试扩展**：后续可增加高谬模式 + 菜单切换的随机 fuzz（本轮只随机键盘普通模式；高谬场景用定向用例覆盖）。

## 7. 复现

```powershell
pnpm dev
pnpm adversarial:e2e
```

输出报告位于 `artifacts/adversarial-report-*.json`，包含每一步状态卡、fuzz 历史与全部 NOTE/WARN/TRAP。
