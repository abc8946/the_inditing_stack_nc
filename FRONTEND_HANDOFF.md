# 前端设计 → 内核/正式实现 · 交接说明
用途：把“前端设计讨论”的成果交给**前端设计讨论之前的实现上下文**（继续 CONTRACT_V2 内核/正式前端实现）。新上下文从这里开始读即可。

---

## 1. 一句话给新上下文

**UI 设计阶段已经结束；本交接是设计阶段结束时的记录。目前，内核基础（grapheme、symbol token、move-unit、GrabMovePlan、window range overwrite、undo settings、V12 候选/默认他命令）和正式 V12 前端已实现，V12 已是 VS Code 扩展默认 Webview UI（详见文末 §10）。仍开放：物理键盘/微软拼音实测；保护四字/Intl 分词已由用户确认（尊重保护单字 token；按实际 tokenizer，Shift 字符选择无 token 语义），V12 细节（hover/溢出/≥960px 响应式）已补齐；不要把历史 mockup 或原型的内存逻辑当成生产实现。**

---

## 2. 阅读顺序（权威优先级）

1. [CONTRACT_V2.md](CONTRACT_V2.md) — 编辑器/按键/Token/抓取/范围覆写/撤销/视觉/边界的总契约；**行为冲突以它为准**（§9.9 V12 为当前 UI 相关；§9.1–§9.8 为历史演进）。
2. [UI_V12_SPEC.md](UI_V12_SPEC.md) — **当前 UI 唯一描述文件**（布局尺寸、双模式、右下反L、他字按钮、提示、颜色、交互、开放项、验收清单）。
3. [design/editor-prototype-v12.html](design/editor-prototype-v12.html) — 当前**可交互前端原型**；[初始截图](design/editor-prototype-v12.png)、[设计 token](design/ui-v12-tokens.json)。
4. [MEETING_NOTES_EDITOR_V2.md](MEETING_NOTES_EDITOR_V2.md) — 讨论纪要与每次纠错过程（§20–§21 为 V12 / 他字按钮下移；更早是历史）。
5. [KEY_AVAILABILITY.md](KEY_AVAILABILITY.md) — VS Code 实测（F 键、Ctrl+Shift、Alt、Esc）；物理 IME 仍需真实键盘复验。
6. 历史/参考：`EDITOR_AXIOMS.md`、`KEYBINDING_IMPLEMENTATION_PLAN.md`（旧键位，已被取代）、`CONTRACT.md`（V1）、`KEY_AVAILABILITY` 相关报告、旧 mockup v2–v11。

---

## 3. 前端设计阶段最后定下的 UI 要点（速览）

- **双模式**：新手完整模式 200px（顶部仅文字提示 + 编辑器 56px + 底栏 112px + 边框）；进阶模式 154px（无顶栏 + 编辑器 56px + 底栏 96px + 边框）。每个模式内部固定尺寸，命中/聚焦/提示不跳动；仅显式切换模式才改变高度。
- **右侧功能面板**：新手头部 26px + 3 行；进阶无顶栏、右下反L（上横 26px + 右列）；其余主动留白（同表面极轻渐变，无空框/占位）。
- **三个功能套件常驻右侧顶部**：`字符/Token`、`普通/高谬`、`Backspace：字符`；两模式都放右侧（新手头部 / 进阶反L上横），不随模式迁移，**导航栏仅文字提示**（新手）；进阶无导航栏。
- **底栏 3/8 候选 + 5/8 功能**（1584px 下约 593 / 989px）；候选 A/B/C 三行 × **固定 3 列**；新手带 `替换` 标题行 26px + 行高 28px，进阶**没有「替换」二字**、直接三行 32px 铺满底栏 96px；第 4+ 候选左区横向溢出，不侵入右区。
- **他字按钮**（替代 D 徽标、`D=她`、`设为全局别名默认`）：单字默认代词按钮，初始 `他`，点击循环 `他 → 她 → 它 → 他`，B 行候选 `默认` 描边标签跟随。位置：**两种模式右侧功能面板底部、紧邻 Enter 左侧**（新手底部入口行 25×23；进阶右列底行 22×18）。点击进入原型撤销历史；正式实现必须走内核。
- **行内第一替换项**：在匹配 token **上方**（`↗ 张叁`）；13px 默认、允许缩放；顶部预留位置、不推挤正文/下划线；仅当前聚焦匹配显示（原型通过点击匹配 token 聚焦；hover 未单独实现）。
- **候选表**：A/B/C，固定 3 列；序号 + 候选文字 + 默认签；选中候选只 **1px 琥珀边框 + 约 6% 轻染**（序号不点亮、不实心）；点击候选直接替换（原型）；F4/Shift+F4 选候选、F7 替换、Ctrl+Z 撤销；Enter 出栈，不做替换。
- **颜色**：鲜艳琥珀 `#e8c84b` 回来，但默认 = 描边 + 高透明同色填充 + 清亮文字；**唯一实心琥珀**是当前命中 A 小徽标；**Enter 出栈=低亮深蓝 `#263a55`/边 `#3c5678`/字 `#d7e3f5`**，不黄色、不高亮；不做全局去饱和滤镜；不铺大面积鲜艳实心块。
- **全部 token 常驻下划线**：word 淡紫实线；symbol 琥珀实线（连续任意符号/空格一组）；保护四字各自断开虚线淡紫；选区独立叠加。
- **Esc**：实测 Webview 能收到（`key=Escape`, keyCode 27, target `.editor-content`, `defaultPrevented=false`；报告 `artifacts/key-availability-*.json`）；宿主可能同时用于关闭通知/浮层，不能假定独占；语义尚未冻结；原 prototype 用 Esc 关闭弹层/提示演示，不是模式切换键。
- **核心键位**见 CONTRACT_V2 §3–§5：字符模式 plain 字符 / Ctrl Token / Shift 字符选择 / Ctrl+Shift 抓取移动 Token；Token 模式 plain Token / Ctrl 字符 / Shift 永远字符选择 / Ctrl+Shift 永远抓取移动 Token；F4/Shift+F4/F7 可选；Alt+A/D 保留；Alt+↑/↓ 原生行移动。

---

## 4. 当前实现状态（非常重要）

| 项目 | 状态 |
|---|---|
| V12 可交互原型 | **已完成**：独立 HTML/CSS/JS，位于 `design/editor-prototype-v12.html`；交互已用 Playwright 点击验证，无页面脚本错误 |
| 正式前端 `src/ui/formal/` | **尚未接入 V12**；仍是旧 UI/旧键位行为；不要假定原型交互已存在 |
| 内核新模型（grapheme、symbol token、move-unit、grab-move、window-range-overwrite、Y1 解耦、undo settings 等） | **尚未实现**；按 CONTRACT_V2 §11–§12 推进（详见讨论纪要及早期实现上下文） |
| KernelCommand / 桥接 / 宿主 | **尚未接入 V12 交互**（他字按钮、候选点击/F键、撤销等需要真实命令与状态） |
| `CONTRACT_V2` 文档 | 已定稿并有 §9.9 V12 双模式/他字按钮/交互原型描述 |
| 旧 V1/V1.1 测试 | 旧模型基线；新模型会要求重写（不要直接照搬旧断言，例如 skip-gap/左4右1/旧 E/T 等） |

(注：设计阶段只改文档/原型；没有修改正式行为代码。)

---

## 5. 原型里可交互的清单（仅供 UI移植对照）

- 点击 `他` 字按钮：循环默认他（初始 他→她→它→他）；B 行默认标签同步；可撤销；
- 点击候选：直接替换对应匹配 token；活动命中切换；撤销历史；
- 点击编辑器匹配 token（张三/他/他们）：切换当前命中，inline hint 显示在当前 token 上方；
- `F4` / `Shift+F4` 循环候选；`F7` 替换；`Ctrl+Z` 撤销；
- 右侧套件点击：字符/Token、普通/高谬、Backspace chip 循环；`F2`/`F3` 切换；
- `更多` 弹层、`帮助`/`?` 弹层、`Enter` 出栈演示反馈、`Esc` 关闭弹层/提示；
- 评审工具栏：新手完整/进阶、重置示例（**不是产品 UI**）。
- 原型状态与撤销都在内存里；**不要复制这段逻辑到正式实现**，只参考交互形态；真实撤销、默认切换、替换、模式切换必须经内核与宿主。

---

## 6. 建议的继续顺序（跟 CONTRACT_V2 §12 一致）

1. **内核先做**：grapheme 引擎 → tokenizer symbol/word 单位（Han+ASCII 字母数字白名单）→ 高层 `move-unit` → `grab-move`（GrabMovePlan，普通无 fence/window 首版）→ `window-range-overwrite`/Y1 解耦 → undo settings 入快照/跨模式不清历史。
2. **桥接/命令/宿主**：新增 `KernelCommand`、`stateKernelCommands`、`messages`、`StateSessionHost` 队列；Alt+↑/↓ 宿主原生行移动另做；Esc 语义待明确后再接。
3. **正式前端移植 V12**：`app.ts` 的新键位、IME/selectionchange 守卫；`CandidateQueueView` 固定 3 列 + 右侧功能面板/反L布局 + 模式变体；`controls.ts` 改为右下功能面板（持久套件、他字按钮、F7/F4、撤销、更多/帮助）；内联提示；固定高度 200/154；颜色 tokens。
4. **真实测试**：内核单元/场景；正式前端 smoke；VS Code host/IME 物理复验；旧测试按新模型重写。
5. 完成一轮后更新 `UI_V12_SPEC.md`、prototype、`CONTRACT_V2`、`MEETING_NOTES_EDITOR_V2`。

---

## 7. 易踩坑 / 不要回退

- 不要把 **三个套件** 放回顶部；新手顶栏仅提示；进阶无顶栏。
- `他` 字按钮必须在**两种模式底部、紧邻 Enter 左侧**；不要放回头部/上横。
- 不再有 `D` / `D=她` / `D` 徽标 / `设为全局别名默认`（被替代）；初始默认他、点击循环。
- 不要把 inline hint 改到 token 下方（会干扰下划线）。
- 固定 3 列、3/8 + 5/8；不要恢复 4/8 列或自动收起/自动伸缩；每个模式内部固定高度。
- 不要大面积鲜艳实心色块；不要整体去饱和；Enter 用深蓝不高亮；活跃候选只亮边框（序号不点亮）；唯一实心琥珀是当前命中 A。
- 旧 `KEYBINDING_IMPLEMENTATION_PLAN.md`、旧 mockup 的键位/面板/颜色只能作历史背景，不能覆盖 V12/Contract V2。
- 物理 IME（微软拼音）与真实键盘仍需用户实际复验；探针只证明合成键盘/隔离环境中 Webview 收到事件（Esc 还观察到宿主通知被关闭）。

---

## 8. 上一轮设计阶段（前端讨论）产物索引

- 说明文件：[UI_V12_SPEC.md](UI_V12_SPEC.md)
- 交互原型：[design/editor-prototype-v12.html](design/editor-prototype-v12.html)
- 初始截图：[design/editor-prototype-v12.png](design/editor-prototype-v12.png)
- tokens：[design/ui-v12-tokens.json](design/ui-v12-tokens.json)
- 总契约：[CONTRACT_V2.md](CONTRACT_V2.md)
- 纪要：[MEETING_NOTES_EDITOR_V2.md](MEETING_NOTES_EDITOR_V2.md)
- 按键实测：[KEY_AVAILABILITY.md](KEY_AVAILABILITY.md)
- 旧静态稿（最后一张）：[design/editor-keymap-mockup-v11.png](design/editor-keymap-mockup-v11.png)（历史，不含他字按钮）

---

## 9. 给新上下文的最小启动提示（可直接复用）

> 恢复 CONTRACT_V2 的内核与正式实现。UI 设计讨论已结束，当前 UI 规格以 `UI_V12_SPEC.md` 与 `design/editor-prototype-v12.html` 为准（双模式、右下反L、三套件常驻右侧、固定 3 列 3/8+5/8、提示在 token 上方、他字按钮在右下底部、深蓝 Enter、鲜艳琥珀描边+高透明填充、活跃候选只亮边框）。先按 CONTRACT_V2 §12 做内核，再接正式前端/宿主；不要把原型内存逻辑或历史 mockup 当成生产实现。完整交接见 `FRONTEND_HANDOFF.md`。

## 10. 实现回填（设计交接之后）

前文 §1–§9 是设计阶段结束时的交接；以下为后续实现结果：

- 内核已实现并单测：grapheme、symbol token（Han+ASCII 字母/数字白名单）、move-unit、GrabMovePlan/P 抓取、window range overwrite、y1Enabled、undo/settings、focusMatch/chooseCandidate/selectPreviousCandidate/cycleDefaultPronoun；`pnpm test` 15 文件 / 322 tests。
- 正式 V12 界面已移植到 `src/ui/formal/v12Ui.ts` + `styles/v12.css`，使用真实 KernelClient/FormalRuntime；VS Code Webview 默认 V12，本地浏览器 `?ui=v12` 预览；旧 `FormalUi` 保留本地/回退。
- 工作区配置 `.vscode/text-creation-input-stack.json` 已实现（profile、editMode、errorMode、backspaceSuite、entryReplaceEnabled、y1Enabled；recommended/覆盖；watch/reload）。
- Alt+↑/↓ 宿主原生移动已实现；全局 Esc 关闭 V12 modal 已修复；高谬 fence/window 中 V12 普通箭头回退旧 move/Y1 语义。
- 验证：`smoke:v12`、`scenario:v12`、`adversarial:v12`、`smoke:state-formal`、`smoke:formal`、真实 `smoke:vscode` host + webview 通过；VSIX 已打包/安装（需重载 VS Code 窗口）。
- 仍开放（详见 CONTRACT_V2 §15.3）：物理键盘/微软拼音实测（CUA systemInput=false，需用户实机验证）。用户已确认保护四字为单字符 token、分词按实际 tokenizer（不符预期用 Shift 按字符选择）；hover hint、4+ 候选横向溢出、窄宽度（实测 Webview ≥960px，1920×1080 默认左侧文件视图约 1572px，可容忍适度扩大左侧栏；极端更窄不支持）已实现/验证；真实 host 下工作区配置热更新已由 `pnpm smoke:vscode-webview` 自动化验证（运行中写 `.vscode/text-creation-input-stack.json` → `.app.adv` + runtime settings）。旧 scenario:e2e/adversarial:e2e 保留 legacy 路径。
- 左侧活动栏设置视图已实现（`settingsWebviewProvider.ts`，保存工作区 `.vscode/text-creation-input-stack.json`）；布局切换按钮写回 profile（真实 VS Code smoke 验证 novice→advanced→novice）；V12 后续视觉/交互：单下划线（禁用旧 tok::after）；高谬开放期/窗口期差异（平涂/斜线 + 状态徽标 + 红光标）；`backspaceInverted` 与「反转 Bksp」按钮；VS Code 嵌入模式 full-bleed 去外层黑边（local 预览保留边距）。





- 最新：↑/↓ 与 Shift+↑/↓ 已透传到目标编辑器原生光标（Ctrl 不做）；F4/Shift+F4/F7 已从 V12 移除，替换改为 Tab 固定焦点顺序（编辑模式分组→错误模式分组→替换入口→面板内 Tab/Enter/Backspace/Esc）；候选队列过滤自身；dismiss-match 仅移除候选条目。别名气泡拖拽已安装 SortableJS 1.15.7（尚未接 UI）；GUI 替换词条、标记/Bookmarks、弹性高度仍待做。


- 最新测试：新增 usage:v12（5 条真实用户工作流）与 hostile:v12（10 条恶意输入场景），评估报告见 TEST_EVALUATION_V12.md；同时修复多行粘贴产生帧内换行、英文/中文空格后原生输入错位、陈旧右键菜单三个真实缺陷；物理 IME 仍需实机验证。
