# 讨论纪要 — 编辑器与按键 V2

状态：本轮讨论纪要（后续讨论在末尾追加小节）。
对应契约：[CONTRACT_V2.md](CONTRACT_V2.md)。  
目的：记录从“红队审计/编辑器心智”到最终键位、Token 模型、抓取移动、范围覆写与内核边界的决策、纠错和未决项；便于在完成前端/sidebar 设计后回到本上下文继续实现。

---

## 1. 起点：用户心智与公理

- 用户目标：普通模式让用户把输入栈当作“按方向键以 token 为单位移动的特殊编辑器”；低学习成本，默认遵循现代编辑器共识，只有少数产品定义例外。
- 审计暴露的旧问题：
  - ←4 token / →1 token 不对称且不可逆；
  - E/T 隐藏状态改变方向键/Backspace 语义；
  - 普通方向键进不了 gap，需要 Shift+Right+Right 或 Tab 菜单；
  - token 首输入替换整 token；
  - Backspace token 删除/gap 边界不对称；
  - 模式不可见、Enter/Space 多例外；
  - 高谬切换清空 undo；
  - 安全默认：新手模式应关闭 token 首替换、token-boundary Backspace、粗/细跳等，保留 token 视觉但不默认执行 token 动作。
- 形成 `EDITOR_AXIOMS.md` v2 草案与 `KEYBINDING_IMPLEMENTATION_PLAN.md`；后续本纪要的最终决定覆盖其中键位/选区/Alt 等旧草案。

## 2. 探索过的按键与宿主/IME 实测

### 2.1 宿主层（VS Code 1.151.1，隔离 profile，`pnpm keys:probe`）

- F2/F3/F4/Shift+F4/F7/F8：Webview 收到，无宿主 UI 副作用；F1 打开命令面板；F6 移动焦点；F5/F9–F12 为调试/断点/全屏/定义/刷新等高风险键，不采用。F 键定稿为**可选加速**，不是新手必学。
- Shift+W/A/S/D：Webview 收到但输入大写；微软拼音优先级高于应用（`English Switch Key=4`，Shift 中英切换），用户物理实测会激活微软拼音 → 不采用。右 Shift 不能假设绕过。
- Alt+A/Alt+D：宿主空闲（无菜单/无文本/无切标签）；Alt+W 空闲；**Alt+S 打开 VS Code 菜单**；Alt+←/→ 在真实使用中有宿主/用户键位风险，需重绑/焦点作用域，不作默认。
- 右 Shift/右 Alt：DOM `event.code=ShiftRight/AltRight, location=2` 可区分；组合键只有布尔 modifier，应用需跟踪左右；VS Code 原生 keybinding 不区分左右；物理 IME 未验证。
- Ctrl+←/→、Ctrl+Shift+←/→：Webview 收到（ctrl=true / ctrl+shift=true），宿主无 UI 副作用。
- 用户物理复验/修正：最初以为 Ctrl+Shift+←/→ 只执行 Shift 选择；后重新观察发现是**原生按词选择真实有效，但只认空格、不认中文标点和中文词间距**，中文下几乎不可用。决定占用 Ctrl+Shift+←/→ 并排除原生干扰。
- `focusedView` context 在 Webview iframe 聚焦时不生效（扩展 keybinding 的 when 实测未触发）；自定义焦点 context 的方案保留但**默认方案最终不需要宿主 keybinding**。
- Alt+Up/Down 的 Webview 可达性/原生命令转发尚未实测，列为实现前验证项。

### 2.2 物理 IME 限制

- 本会话 `cua.getCapabilities.systemInput=false`；Playwright/CDP 合成按键无法驱动 Windows TSF/微软拼音。已新增 `ime-priority-probe.html` + `IME_PRIORITY_TEST.md` 供物理测试；Shift+WASD 的 IME 抢占由用户实测确认。
- 发现微软拼音注册表 `English Switch Key=4`；其他脚本/全角字符在 Intl.Segmenter 中的 word-like 行为由代码检查确认。

## 3. 键位与模式方案的演进

### 3.1 早期草案（已被取代）

- 默认字符模式，Ctrl+←/→ Token 移动，Ctrl+Shift+←/→ Token **选择/抓取**，双击选 Token，F 键可选，Alt+A/D 可选游戏移动，Alt+←/→ 焦点作用域可选。
- Token 模式曾定：plain Token、Ctrl 字符、Shift Token 选择、Ctrl+Shift 字符选择（翻转 Ctr/Shift）。
- 后来改为 Shift 永远字符选择（见 3.3）。

### 3.2 Ctrl+Shift 由“选择”改为“抓取并移动”

- 用户澄清：Ctrl+Shift+←/→ 不是选择，而是**抓取并移动**，类似 Alt+↑/↓ 移动行，用于**调换语序**；原生按词选择对中文感知低。
- Ctrl+Shift 永远抓 Token，不抓字符；现代中文按词，文言文 tokenizer 可能切成单字，但抓字无意义。
- 因此不再有“Ctrl+Shift 选择 Token”；抓取移动本身就是调换语序的工具；`Shift` 只做字符选择。

### 3.3 Shift 永远字符选择

- 用户明确：`Shift+←/→` 很容易操作，接近中文用户习惯；**Shift 选择永远选择字符**，两模式一致。
- 原“Token 模式 Shift=Token 选择、Ctrl+Shift=字符选择”的翻转取消。Token 模式：plain ←/→ Token 移动、Ctrl+←/→ 字符移动、Shift 字符选择、Ctrl+Shift Token 抓取移动。
- 双击 token 选择后来也被取消（见 3.6）。

### 3.4 Ctrl 翻转逻辑

- 用户要求：Token 移动模式也要拥有纯键盘字符级移动 → 翻转 Ctrl 逻辑：
  - 字符模式：plain=字符，Ctrl=Token；
  - Token 模式：plain=Token，Ctrl=字符。
- Token 模式默认 Token 移动左右对称 1 token；旧左4/右1粗/细跳作为独立可选功能（默认关，F8）。
- Token 模式只改移动/选区粒度，不随模式暗改 Backspace/输入替换；这些是独立可见开关。

### 3.5 Alt 与 F

- Alt+A/D：宿主空闲，但最终**不占用**；留给未来其他方向性操作，当前用不上；帮助需告知用户“未占用、留作未来方向性操作”，不假设中文用户知道。
- Alt+←/→ 不作为默认；Alt+S 被菜单占用，不能 Alt+WASD 全组；Shift+WASD/右 Shift/右 Alt 不用。
- F 键（F2/F3/F4/Shift+F4/F7/F8）保留为可选加速；不注册宿主 keybinding；主操作 Webview 本地；无需全局重绑；F 键需要 Fn 可完全不用。

### 3.6 双击、多选区与代理容器

- **不新增自定义双击 token 选择**：鼠标拖曳足够精确；原生双击如产生选区仅为普通字符选区。
- **不支持 Ctrl 多选区/多光标/不连续片段**：只做单一连续选区；Ctrl+click 不追加选区（建议忽略或普通单击，绝不形成多选区）；Ctrl+Shift 已用于抓取移动。
- **暂不实现代理容器**：需求不足以断言；当前文本权威 + 单选区 + 快照 + retokenize 足够；GrabMovePlan 瞬时完成。代理仅在将来高谬冻结窗口抓取/拖拽预览/跨编辑保持 token 身份时再评估。
- 选区入口：鼠标拖曳、Shift 字符选择；不提供双击 token；Ctrl+Shift 抓选区或当前 token。

## 4. 新 Token 模型与 P 交换

### 4.1 模型

- 所有非汉字、非英文字母、非数字字符都是符号；连续任意符号（含空格；不要求同类）合并为一个特殊 token；符号组整体移动，不可从中间插入/拆开。
- 不做广泛兼容：RTL、竖排、伊斯兰变体、西班牙语注音等全部按符号/颜文字字符处理。
- gap 不再作为独立特殊对象；空 gap 不存在；原 gap 容器可复用为 `sym`/symbol token；Token 移动应能停留在符号 token 上。
- 字符级编辑与普通编辑器一致，可进入符号 token 内部逐字编辑；Token 级移动/抓取把符号组当整体。
- 代码检查：当前 `tokenizeText` 已按连续非 word 字符分组（可复用）；但 `rawWordRanges` 把 Intl 所有 word-like（阿/俄/日/韩/重音拉丁/全角等）都当 token，需要 Han+ASCII 字母数字白名单过滤。
- 当前 `StateElementKind` 只有 token|gap，`tokenElements` 排除 gap，`stepToken*` 跳过 gap；这是内核需改的重点。

### 4.2 P 模型与纠错

- 用户选 **P**：不再单独处理符号；所有 token 一起换，相邻 token 可能是符号 token。
- 无选区例子：
  - `张三，李四` 抓李四左移一步 → `张三李四，`（与 `，` 交换）；
  - `你好，，世界` 抓世界左移一步 → `你好世界，，`（与整个 `，，` 交换）；
  - `一，二，三` 抓三左移一步 → `一，二三，`；两步 → `一，三二，`。
- 选区例子：
  - `一，二，三` 选 `二，三`（token [二][，][三]）：左移一步与第一个 `，` 交换 → `一二，三，`；左移两步再与 `一` 交换 → `二，三一，`。
  - 用户先写 `二三一`，后确认实际想表达 **`二，三一，`**，并说之前“多做了一次移动”；双方核对后确认 `二，三一，` 是 P 连续两次相邻 token 交换的结果、一步是 `一二，三，`；P 自洽、矛盾解除。
  - 整 token 选区/跨 token 选区整体作为块；一步跨一个相邻 token；选区拆 token 时把选区整体当临时单位（如 `好世`、`好`），移动后 tokenize；`好世` 左移 → `好世你界`，`好` 左移 → `好你`。
  - 选区覆盖多个 token 的块左移（如选 `二，三`）按 P 逐步结果如上；不是按选区大小跨多格。

## 5. Backspace / 范围覆写 / Y1

- 用户决定：移除 `range-overwrite` 套件选项；不需要专门配置；普通 Backspace/Delete 保持旧语义；**Ctrl+Backspace / Ctrl+Delete** 在 window 内从光标延伸到围栏边界，触发旧稿范围覆写（沿用旧范围覆写语义）。
- 旧稿覆写只在 window 内算；open fence 不算；**暂不实现隐式闭合 window**（可在实现后的第一个小版本再议）；普通模式完全不监听 Ctrl+Backspace/Delete（走旧行为/原生）。
- Y1 保留语义；箭头出现逻辑仍需配置；不再由 `backspaceSuite=range-overwrite` 单独决定启用。
- 「是的仍然按原来的」：window 内旧稿/Y1/覆写/Enter 结算等旧语义保留；普通 Backspace 在 window 仍按旧规则。
- 待确认：Ctrl 方向与左/右边界、Y1 保留侧关系；open fence 下 Ctrl 行为；空行相关等。

## 6. Alt+↑/↓ 行移动

- 用户要求：当前行非空时 Alt+↑/↓ 依旧可以移动当前行；焦点在输入栈时原生不生效，需要恢复。
- 结论：走 **VS Code 原生行移动**，完全仿照焦点不在栈时；目标/活动编辑器当前行非空时按原生语义；不自定义交换规则；输入栈文本不变；目标编辑器 undo 原生。
- 实现归前端+扩展宿主（不进内核）；需验证 Webview 是否收到 Alt+↑/↓、调用 `editor.action.moveLinesUpAction/Down` 的焦点/目标解析、空行行为、执行后焦点恢复。
- ↑/↓ 无 Alt 不做模式/候选；保留给未来非空行压栈/行移动。

## 7. 前端/内核拆分与代理容器结论

### 7.1 归属

- **前端 Webview**：键位识别、preventDefault/stopPropagation、IME composing 守卫、selectionchange 防回灌、单选区/禁 Ctrl 多选、模式/候选/帮助/指示灯、Alt+↑/↓ 转发、工作区 UI。
- **扩展宿主**：Alt+↑/↓ 调用 VS Code 原生命令；工作区配置 `.vscode/text-creation-input-stack.json`；焦点 context（若未来需要）与侧栏。
- **内核**：grapheme；tokenizer 白名单过滤/符号单位集合；高层 `move-unit`；`token-grab-move`（GrabMovePlan）；`window-range-overwrite`；undo 快照 settings/跨模式；旧 E/T/左4右1/跳过 gap 的协调与测试迁移。

### 7.2 内核现状

可直接复用：文本权威、快照/撤销、dispatch 记录历史、扁平容器、deleteTextRange、retokenize、选区 anchor、桥接队列、窗口旧稿/Y1 基础设施。

不能直接支持：
- 旧 E/T/editMode 导航（T 左4右1、跳过 gap；E 字符、T token；Shift 在 T 选 token）；
- tokenizer 分类过滤/符号 token 单位；
- 抓取移动无接口；`retokenize` 在 activeFence 时拒绝；首版建议只在无 activeFence/window 生效；
- Ctrl+Backspace/Delete：StateEvent 无 ctrl 修饰；`startWindowOverwrite`/`windowY1Active` 被 suite 绑住；
- undo 跨模式：setErrorMode 清空历史；快照缺 settings；
- grapheme 未实现。

### 7.3 代理容器

- 决定：**现在不做持久代理容器**；用瞬时 `GrabMovePlan`：tokenizer 单位列表 → block（选区或当前 token，允许拆 token 的选区整体）→ 相邻 token 交换 → nextText/新选区 → 写文本/retokenize/一次 undo。
- 当前单选区 + 文本权威 + 平坦容器 + 快照足够；代理容器会引入映射/身份/retokenize/冻结窗口复杂度，需求不足。
- 仅当未来出现高谬冻结窗口抓取、拖拽预览、跨编辑保持 token/选区身份、多选区等需求时再评估。

## 8. 已确认/待确认清单（截至本轮）

### 已确认

- 默认字符模式；两条模式轴；Ctrl 翻转；Shift 永远字符；Ctrl+Shift 永远抓 Token；Token 模式 plain Token 对称 1 步；粗/细跳可选默认关。
- P 模型；所有符符合并 symbol token；空格算符号；连续任意符号一个；多符号不拆；字符编辑可进入符号组。
- 抓取规则：选区优先/否则当前 token；选区拆 token 整体临时单位；一步一个相邻 token；移动后 tokenize；undo 一按一步；单连续选区；无双击 token；无 Ctrl 多选；无代理容器。
- Alt+A/D 不占用/保留；Alt+←/→/Shift+WASD/右修饰键不默认；F 键可选；↑↓/数字不绑定；Alt+↑/↓ 原生行移动。
- 旧稿覆写只 window；Ctrl+BS/Del 作为触发；range-overwrite 套件取消；普通 BS/Del 旧语义；普通模式不监听；Y1 保留、可配置；不隐式 window（首版）。
- Ctrl+Shift 原生按词选择排除；无全局重绑；主操作 Webview 本地；工作区配置只存 profile/features；Alt+A/D 帮助说明。
- 内核先行；前端可延后；不做代理容器。

### 待实现前/实现中确认

1. Alt+↑/↓：空行 no-op vs 原生；目标选区；Webview 可达性/原生命令/焦点恢复。
2. Y1 与 Ctrl+Backspace/Delete 的精确方向/保留侧关系；open fence 的 Ctrl 行为；隐式 window 后续小版本。
3. Grab-move 在 activeFence/window 与 E/T 下的范围（首版建议普通、无 fence/window；E 先 exitToT）。
4. Token 边界“当前 token”取右侧（建议）；抓取后光标相对偏移/选区焦点；Token 模式 E 内 Shift 字符选择细节。
5. 符号白名单严格为 Han+ASCII 字母数字（全角/重音/其他脚本归符号）已在契约写明，待 tokenizer 实现确认。
6. Backspace token-boundary 新模型下删整个 symbol token 还是旧 gap 逐字；旧套件兼容。
7. 模式切换 undo、settings 快照；高谬窗口范围变换。
8. F 键/候选/粗跳具体 UI；工作区 schema/左侧设置。
9. 真实物理键盘 + 微软拼音复验 Ctrl+Shift 抓取、Ctrl+Backspace、Alt+↑/↓、Ctrl/Alt 键行为。

## 9. 后续工作约定

- 后续讨论（例如前端/sidebar 设计）在本上下文分支之外进行时，新的决定请追加到本纪要的对应小节；涉及规范变化时同步修订 `CONTRACT_V2.md`，并更新版本号。
- 回到实现时以 `CONTRACT_V2.md` 为唯一规范；`EDITOR_AXIOMS.md`、`KEYBINDING_IMPLEMENTATION_PLAN.md` 的旧键位/双击/Alt 草案仅作历史背景。
- 实现顺序：grapheme → tokenizer/symbol 单位 → move-unit → grab-move → window range-overwrite → undo → 桥接/前端键位/Alt 宿主流 → 测试/真实 host/IME 复验。

## 10. 追加：Token 下划线统一 + 替换面板重构

### 10.1 Token 常驻视觉改为全部下划线

用户决定：

- 所有 token 常驻都用下划线表达，**包括符号和保护**；不再用琥珀框表达 symbol。
- 保护四字使用**断开的下划线**（dashed），不再用“不画线”表达保护。
- 建议下划线语法（已写入 CONTRACT_V2 §9 与效果图 v3）：
  - word token：连续实线（淡紫/靛色 2px）；
  - symbol token：连续实线（琥珀 2px），符号文字可保持琥珀色；连续符号组作为整组时下划线连续覆盖；
  - 保护四字：每个受保护单字 Token 各自一条断开（dashed）下划线（淡紫 2px），仍为单字符 Token；
  - 选区/抓取块是独立状态，可用背景高亮叠加，不当作 token 类型；空格 symbol 也有下划线（线本身表示范围）；
  - 不再保留“symbol 无 word 下划线 / 保护字无下划线”的旧规则。

### 10.2 替换面板重构

用户指出旧候选面板“确实有些简陋”。讨论后建议替换旧 `A/B/C × 1–4 网格 + ↑选候选/↓替换`：

- **面板头**：`替换` + 命中数（`3 处命中`）；右侧可选 `F4 下一候选` / `Shift+F4 上一候选` / `F7 替换`；不出现 ↑/↓ 候选键。
- **当前命中 Hero（A）**：`A` + `当前命中` + 当前文本（如 `账号`）+ 等宽拼音键（`zhang,hao`）；候选 chips：`账号 [默认]`、`帐号 [选中]`、`帐户`、`账户`；选中候选高亮，默认候选有 `默认` 小标；底部提示点击候选替换与 `F7 替换为「帐号」`、`Ctrl+Z 撤销`。
- **其他命中（B/C）**：紧凑行（槽位徽标 + 命中文本 + 拼音键 + 候选 chips，默认候选可标默认）；点击行/候选可聚焦/替换；不再占大网格。
- **空态**：无命中时保留面板，用虚线空态区说明“没有可替换的词 / 输入配置中的词语拼音后，候选会出现在这里”；不再出现“空”网格。
- **别名默认**：用文字 `别名默认 她` 取代单独 `D` 状态；候选 `默认` 保留；`设为默认` 仅 alias 可用。
- **交互建议（待确认）**：点击候选 = 直接替换（IME 式，可撤销）；点击其他命中行聚焦；F4/Shift+F4 切换选中，F7 替换选中/默认；若更希望“单击选中 + 显式替换按钮”，仅改点击语义、视觉结构不变。`Enter` 仍是出栈，不在面板里变成替换；不使用 ↑/↓ 候选。

### 10.3 产物

- 新效果图：[design/editor-keymap-mockup-v3.png](../design/editor-keymap-mockup-v3.png) / [源文件](../design/editor-keymap-mockup-v3.html)；包含全部下划线语法 + 新替换面板 + 原键位/抓取示例。
- `CONTRACT_V2.md` §9 已更新下划线语法，并新增 §9.1 替换面板设计提案；v2 效果图保留为历史。
- 这些是视觉/交互设计提案，尚未实现；实现时替换面板的“点击直替 vs 选中+确认”仍需最终确认。

## 11. 追加：替换面板沿用原格式 + 中文字号实测 + 行内第一替换项小字

### 11.1 替换面板格式

- 用户认为替换面板格式**可以沿用原来的 A/B/C × 候选列表方案**；v3 效果图中的 Hero 卡片/chips 重设计不采用，保留为历史探索。
- 但 ↑/↓ 已从候选操作释放，因此**操作逻辑需要重新思考**：
  - 鼠标：点击候选直接替换（推荐；可 Ctrl+Z）；点击行/候选聚焦或跨行替换；若更谨慎可改为“单击选中 + 替换/F7 确认”，待最终确认。
  - 键盘可选加速：F4 下一候选、Shift+F4 上一候选、F7 确认替换；不使用 ↑/↓ 候选；Enter 仍是出栈；不新增多候选同时替换。
  - 控件区去掉 `↑ 选候选` / `↓ 替换` 的 key-glyph 按钮（可保留无箭头 glyph 的“替换”/别名默认/Enter 提交）；空位可淡化，不误导为可点击候选。
- `CONTRACT_V2.md` §9.1 已改写为“沿用原格式，重新设计操作逻辑”。

### 11.2 中文字号实测

用户询问中文可读最小像素。新增测试页与图片：

- [design/chinese-size-legibility.png](../design/chinese-size-legibility.png) / [HTML](../design/chinese-size-legibility.html)
- 环境：Windows 96 DPI（100% 缩放，CSS px = 物理 px），微软雅黑，深色 UI；样本 9/10/11/12/13/14/16px，含 `账号/帐号/帐户/账户`、`他她它`、`慢慢走吧`、`魑魅魍魉`、`警察藏赢囊`。
- 观察：
  - **13px**：复杂/生僻字清晰；作为行内小字的最终默认；
  - **12px**：短候选词可读、可作为缩小下限；复杂字偏密；
  - **11px**：临界，仅简单短字 + 高对比 + 500 字重 + 高 DPI/≥125% 缩放可考虑，不用于复杂字/长文；
  - **9–10px**：不用于可靠信息；9px 可能凭轮廓/词组被读者潜意识识别，但依赖预测，不能作为可读性保证。
- **用户最终决定**：行内“第一替换项”小字**默认 13px，允许被缩放**；高 DPI 设备渲染像素数不等于 CSS px，CSS px 不是物理像素点；用户可缩放/系统缩放；9px 仍可能凭轮廓和词组“猜出”，但不承载关键信息。

### 11.3 匹配项上方“第一个替换项”小字（设计提案）

- 位置：匹配 token 正上方 3–4px，居中；绝对定位/预留空间，不引起正文重排；12px（专注 13px）；轻微背景/内边距可读；不加下划线。
- 显示条件：仅当光标在匹配范围内或 hover 该匹配时显示；失焦/离开隐藏；只显示当前匹配（不同时显示所有命中）；可轻微淡入。
- 内容：显示**第一个与当前文本不同的候选**（`账号` 上方显示 `帐号`，不重复显示 `账号`）；若候选[0] 相同则跳到第一个不同项；F4 选中其他候选时是否跟随选中候选待定；无不同候选/无命中则隐藏；可加极小 `→`/`↗`。
- 语义：只读提示，不抢点击；完整候选仍在原 A/B/C 面板；Enter 仍出栈；是否允许点击小字直接替换待定。
- 已写入 CONTRACT_V2 §9.2，效果示意见 `chinese-size-legibility.png` 下方 12px/13px 专注态样例。

## 12. 追加：13px 默认 + 原格式替换面板效果图 v4

### 12.1 行内小字最终决定

- **默认 13px，允许被缩放**（用户/系统缩放、高 DPI 设备渲染更多物理像素；CSS px 不等于物理像素点）。
- 用户补充：中文特征多，自己实际仍能潜意识识别 9px 文本（多基于轮廓与词组猜测）；这修正了“9px 完全不可读”的绝对说法，但 9–10px 仍不作为可靠信息/关键操作字号；12px 可作缩小下限，13px 为默认。
- 已更新 `chinese-size-legibility.html/png` 的 13px/12px/9px 标注与说明；契约 §9.2 同步。

### 12.2 效果图 v4

- 用户要求：替换面板沿用原方案再优化并适配新版。新增：
  - [design/editor-keymap-mockup-v4.png](../design/editor-keymap-mockup-v4.png) / [HTML](../design/editor-keymap-mockup-v4.html)
- v4 保留 v3 的**所有 token 下划线语法**（word 连续淡紫 / symbol 连续琥珀 / 保护断开淡紫 / 选区叠加）。
- 替换面板恢复原 A/B/C × 候选 1–4 表格形态并优化：
  - 保留 A/B/C、候选数字、D 徽标、`D = 她`、`设为全局别名默认`、空位 `空`；
  - 增加每行“命中”列：当前文本 + 等宽拼音键 + A 行 `当前` 标记；
  - 候选格变为可点击按钮：点击直接替换；A 行默认 `账号` + 已选 `帐号` 高亮；B 行 `她` 带 D；
  - 控件区去掉 ↑/↓；`F7 替换为「帐号」`、F4/Shift+F4 可选加速；`Enter` 仍出栈；
  - 未采用 v3 的 Hero 卡片/其他命中卡片；v3 仅历史。
- 主编辑器状态：`账号` 选区/当前命中；其上方显示 **13px** `↗ 帐号` 第一替换项小字（仅专注时显示、默认隐藏、允许缩放）；其余 token 全部下划线；`慢慢走吧` 断开下划线。
- 已更新 CONTRACT_V2 的相关文件与 §9.1/§9.2；v4 为表格/提示细节稿，v5 为当前完整紧凑方案。

## 13. 追加：完整紧凑方案 V5

用户要求：做一版**完整方案**；新样式要**尽量压小、少挤占上下空间**，**左右允许放很多**。据此完成 [design/editor-keymap-mockup-v5.png](../design/editor-keymap-mockup-v5.png) / [HTML](../design/editor-keymap-mockup-v5.html)，并写入 CONTRACT_V2 §9.3。

### 13.1 布局决定（设计稿）

- **顶栏 32px 一行**：brand / 字符·Token 分段 / 普通·高谬分段 / Backspace chip / 简短键位提示 / `?` 帮助 / `更多` / `Enter 出栈`；去掉堆叠的下方控制条。
- **编辑器约 74px 一行**：正文约 29px；全 token 下划线；顶部预留 13px 行内第一替换项提示位；提示仅专注显示；不造成高度跳动。
- **替换区按需展开**：
  - 替换头 28px 一行：`替换` + 命中数 + 点击/撤销提示 + F7/F4/Shift+F4 + D + 设为默认；没有独立底部控制条、没有 ↑/↓ 按钮。
  - A/B/C 固定三行，行高 30px；移除单独的列标题行（序号在格内），以省高度；每行 = 槽位 + 命中列（当前文本、拼音、当前标记）+ 候选格。
  - 候选格仍是原格式：序号 + 文字 + 默认/D；已选高亮；空位极淡 `空`。
  - 列数自适应：1584px 显示 8 列（A 行 8 个，B/C 6 个 + 两空位），1266px 约 6 列；更宽继续增加；超出横向滚动，不增行高。`CandidateQueueView` 原固定 4 槽需改为可扩展列数，但 A/B/C 行结构不变。
- **实际测量（v5 DOM）**：有命中总高 228px（含面板边框）；无命中替换区整段隐藏，只留顶栏 + 编辑器 108px；无空表、无空白占位。
- 保留行内 13px 提示（默认 13px、可缩放、仅专注/hover 显示、跳过相同文本候选）与全部 token 下划线（word 实线淡紫 / symbol 实线琥珀 / 保护字断开淡紫）。

### 13.2 文件

- 当前完整效果图：v5（上方链接）；v4 是表格/提示细节稿；v3 的 Hero 替换面板仍为历史否决稿。
- `CONTRACT_V2.md` §9.3 已记录完整布局、纵向预算、横向规则与当前 `CandidateQueueView` 固定 4 槽的改造提示。
- 尚未改行为代码；下一步实现时可先从 `CandidateQueueView` 动态列数 + `app.ts` 顶栏布局 + 替换区条件显示入手。

## 14. 追加：固定高度 + 3/8 候选区 + 3 列候选（V6）

用户对 V5 的实际使用修正：

1. **尺寸不能来回跳**：无命中自动收起会造成目视位置变化；改为**始终固定尺寸**，无命中共用相同高度（空态显示固定提示，右侧功能区原位、按钮置灰），行内提示位也始终预留。
2. **横向过多**：V5 候选表占满整行且 8 列过宽；改为**候选区 3/8、右侧功能区 5/8**（1584px 下约 594 / 990px），按固定 3:5 网格，不靠内容撑宽。
3. **句级单行编辑器**：输入栈不换行、只接受句级文本，进一步收紧：编辑器字号 **29 → 24px**，编辑器高度 **74 → 56px**；顶栏 30px；底栏固定 112px；总高 **200px**（含边框）。
4. **候选列数**：用户反馈多数词只有 1 个替换目标，4 列空置率约 70%，考虑缩减为 3 列。结论/建议：**采用固定 3 列**（A/B/C 三行 × 3 列）：3 列覆盖常见 1–3 个目标；4+ 在候选区内横向溢出/滚动；单目标行空置率约 75% → 66.7%，仍偏高，因此空位建议留白、不反复写“空”；每列更宽也更易读。若后续统计几乎全是 1 个目标，可再评估 2 列 + 溢出，但当前 3 列是稳妥折中。不做动态列数，避免位置跳动。
5. **右侧 5/8 功能区**：顶部 当前命中 A 张三 → 张叁；三行 28px：F7/F4/Shift+F4 + 点击提示；D=她/设为默认/Ctrl+Z；更多/帮助/Enter 出栈。所有功能原位保留，不再使用 ↑/↓ 候选。

产物：

- [design/editor-keymap-mockup-v6.png](../design/editor-keymap-mockup-v6.png) / [HTML](../design/editor-keymap-mockup-v6.html)（当前完整方案；含“有命中”和“无命中”两个同为 200px 的状态）。
- 实测 v6：app 200px；顶栏 30 / 编辑器 56 / 底栏 112；候选区 593px、功能区 989px。
- CONTRACT_V2 §9.3 已替换为 V6 固定高度方案；v5 的 8 列/自动收起标记为历史。

## 15. 追加：新手完整 / 进阶双模式 · 提示改到下方 · 取舍边界 · Esc 实测

用户新方向：

1. **不要强制所有情况使用顶部导航栏**；延续**右下功能面板**概念。顶栏仍有更多信息价值，保留为**新手完整模式**；**进阶模式无顶栏**。
2. **第一替换项小字改到下方**（token 下方），释放编辑器上沿，让栈内文本更贴近行上下文。
3. 明确哪些东西既不需要鼠标也没理由用鼠标（纯信息/状态、鼠标型边缘项）：**不为它们分配进阶模式的按键**；新手放顶栏/边缘，进阶移除；其留白要像主动留白，不画空框/不写“空”/不觉得缺了一块。
4. 询问 Esc 能否收到。

### 15.1 新效果图 V7

- [design/editor-keymap-mockup-v7.png](../design/editor-keymap-mockup-v7.png) / [HTML](../design/editor-keymap-mockup-v7.html)
- **新手完整模式 202px**：顶栏 30px（品牌、模式分段、Backspace 状态、键位提示、帮助）+ 编辑器 58px（24px 字、提示在 token 下方）+ 底栏 112px（3/8 候选 + 5/8 完整右下功能面板）。
- **进阶模式 172px**：无顶栏；编辑器 58px（正文上沿贴近上下文；下方预留提示）+ 底栏 112px（3/8 候选 + 5/8 功能区）；右侧仅右下角核心键位提示 `F4/Shift+F4 候选 · F7 替换 · Enter 出栈`，其余为主动留白（同表面、极轻渐变、无空框/占位文案）。
- 两个模式内部高度固定；切换模式导致的高度变化是显式动作；命中/提示都不改变尺寸。
- 行内提示改到 token 下方：编辑器顶部 padding 22→5px；下方预留；13px 提示 `↘ 张叁`；正文 24px 不变；顶部无须再为提示留空。V6 的编辑器高度 56→58 以容纳下方提示。提示默认隐藏、仅匹配聚焦/hover。
- 保留：底栏 3/8 候选 + 5/8 功能；A/B/C 三行 × 3 列；第 4+ 候选左区横向溢出；空位留白；全部 token 下划线；13px 默认可缩放。

### 15.2 进阶模式取舍分类（写进 CONTRACT_V2 §9.4）

- **移除、不分配进阶按键**：品牌、模式状态标签、Backspace 状态、键位提示文本、命中计数、当前命中摘要、D 状态、帮助 ?、更多 ▾、设为全局别名默认等纯信息/状态与鼠标型边缘项。顶栏的模式按钮不在进阶显示（F2/F3/F8 既有可选键位是否保留仍按原键位契约，不为这些信息项新增键）。
- **进阶保留的核心键盘操作**：文本输入、Backspace/Delete、字符/Token 移动与抓取、Shift 字符选择、Ctrl+Shift 抓取、Enter 出栈、F4/Shift+F4/F7 替换；点击候选仍可作效率入口。
- 右侧留白处理为同一深色表面+极轻渐变；核心提示右下对齐；不画空框、不写占位、不留虚线框。

### 15.3 Esc 可达性实测

- 脚本 `scripts/key-availability-probe.mjs` 新增 `Escape` 探测并重跑；报告 `artifacts/key-availability-*.json`。
- 结果：**Webview 收到** `keydown Escape`（`code=Escape`, `keyCode=27`, target `.editor-content`, `defaultPrevented=false`）；`webviewSaw=true`、`workbenchSaw=false`。
- 但宿主先前遗留的**通知**在按 Esc 后关闭；说明宿主也可能用 Esc 关闭通知/浮层，不能假定独占。结论：**可以收到 Esc**，适合作为“取消/关闭临时状态/退出提示”的候选键（需定义语义+可见替代），不建议单独用 Esc 切换模式；宿主弹层存在时可能先被宿主消费；Esc 语义尚未冻结。
- `KEY_AVAILABILITY.md` 已加 Esc 行与说明；脚本变化已提交。

### 15.4 待确认

- 进阶模式中 F2/F3/F8 等既有可选键是否仍生效（目前保留原键位、不新增）；模式切换进/出进阶的入口（设置/命令/新手边缘控件）待定。
- Esc 的最终语义（取消替换选中？关闭候选区？退出高谬窗口？）待定；先用“取消/关闭临时状态”候选定位。
- 候选区在进阶是否保留点击替换：当前设计保留；若纯键盘进阶可再收敛。

## 16. 追加：V8 反L型、提示回到上方、进阶去掉「替换」、琥珀降饱和

用户查看 V7 实际展示后的反馈与修正：

1. **顶栏功能全部移到右下，反L型排列**，而不是 V7 那样“没有”：进阶无顶栏，5/8 右区右下角形成 `┐` 反L——上横放原顶栏功能（字符/Token、普通/高谬、Backspace：字符、`?` 帮助）；右列放核心操作（F4/Shift+F4 候选、F7 替换、Enter 出栈）；余下内部是主动留白（同表面+极轻渐变，无空框/占位）。
2. **提示回到 token 上方**：实际显示放在下方会影响下划线；撤销 V7 的“下方显示”，恢复 `↗ 张叁` 在 token 上方，顶部重新预留 13px 提示位（编辑器上内边距 22px），提示出现/消失不推挤正文和下划线。
3. **进阶去掉「替换」二字**：候选区在进阶不显示 `替换` 标题，释放该空间；候选三行从 28→32px，底栏从 112→96px；进阶总高 172→154px。
4. **黄色降饱和**：琥珀主色 `#e8c84b` → `#cdbb80`（RGB 205,187,128），背景 rgba 同步；降低刺眼感，保持可读。

### 16.1 最终尺寸（V8）

- 新手完整模式 **200px**：顶栏 30 + 编辑器 56 + 底栏 112 + 边框 2。
- 进阶模式 **154px**：编辑器 56 + 底栏 96 + 边框 2；无顶栏、候选区无「替换」标题；3 行 × 32px 候选；3/8 候选 + 5/8 功能不变。
- 每个模式内部固定；切换模式才改变高度；提示始终在上方预留位。
- 保留：24px 单行编辑器、3 列 A/B/C 候选、全部 token 下划线、13px 默认可缩放、Esc 可达性结论。

### 16.2 产物

- [design/editor-keymap-mockup-v8.png](../design/editor-keymap-mockup-v8.png) / [HTML](../design/editor-keymap-mockup-v8.html)
- `CONTRACT_V2.md` 新增 §9.5（当前）并标 §9.4 V7 为历史；§9.4.4 的 Esc 实测继续有效。
- `MEETING_NOTES_EDITOR_V2.md` 本节；V8 效果图已包含两模式、反L、降饱和色板和所有尺寸说明。
- 未改行为代码；`CandidateQueueView` 后续需改为 3 列与模式变体。

## 17. 追加：三个套件常驻右侧 · 导航栏只放提示 · 配色重新分级（V9）

用户反馈：

1. **三个功能套件设置应常驻右侧功能面板，不跟随模式变换**：即 V8 中的 `字符/Token`、`普通/高谬`、`Backspace：字符`。V8 新手把它们放在顶栏、进阶才放反L，属于随模式迁移；V9 修正为两模式都常驻右侧功能面板顶部。
2. **导航栏仅放置提示**：新手完整模式的顶栏只留纯文字键位提示（`提示` + Ctrl/Shift/Ctrl+Shift/Enter/Alt+A/D/F4/F7 等），不放模式分段、Backspace chip、`?` 或任何功能按钮；进阶无顶栏。
3. **颜色**：V8 全局降饱和的 `#cdbb80` 显得像加滤镜/发灰发绿，用户让助手自行决定，保持当前元素情况下重新配色。

### 17.1 V9 方案

- [design/editor-keymap-mockup-v9.png](../design/editor-keymap-mockup-v9.png) / [HTML](../design/editor-keymap-mockup-v9.html)
- 新手完整模式 200px：顶栏 30px 仅为提示文字；编辑器 56px；底栏 112px（3/8 候选带 `替换` 标题 3×28 行 + 5/8 功能）。右侧功能头部 26px = 三个常驻套件 + 当前命中摘要 + D=她；下三行 = 替换/默认/入口。
- 进阶 154px：无顶栏；候选区无 `替换` 标题，3×32px；右 5/8 反L：上横 = 同样三个常驻套件 + `?`；右列 = F4/Shift+F4 候选、F7 替换、Enter 出栈；余下主动留白。
- 导航栏与功能彻底解耦：新手顶栏只有文字提示；套件设置和所有功能在右侧面板/右下反L；进阶不再“没有套件”，也不会因为换模式换位置。
- 配色：不再全局降饱和。主强调改用较暖的铜金 **`#d6aa66`**（RGB 214,170,102）；背景保持中性炭黑，word 线段保持淡紫；套件激活态改用**低饱和暖色染底 + 细描边 + 暖白字**，不再铺大块实心黄；仅 Enter 出栈等唯一主动作保留实心铜金，F7/候选选中为描边/轻染，小面积徽标可实色。减少的是高饱和色面积和层级，不是蒙一层灰。
- 其余不变：提示在 token 上方（13px、预留、不推挤下划线）、24px 单行编辑器、3 列 A/B/C、第 4+ 左区溢出、模式内固定高度、Esc 实测可收到但语义未冻结。

### 17.2 产物

- CONTRACT_V2 新增 §9.6（当前），§9.5 V8 标记为历史；v9 效果图当前。
- 纪要本节 §17；仍未改行为代码。

## 18. 追加：恢复鲜艳颜色，但只用描边+高透明填充；实心仅给活跃目标/少数焦点（V10）

用户对 V9 配色的反馈：

- 仍觉得整体像加了一层滤镜；**应允许鲜艳的颜色**，但**不要出现鲜艳的色块**，除了**正在高度活跃中的目标**（例如替换面板的序号）或**少数经过考量的纯色色块作为视觉焦点**。
- 要求“把颜色恢复，但是沿用这一版的描边加高透明度填充”，保持当前元素与布局。

### 18.1 V10 决定

- **颜色恢复**：主强调回到鲜艳琥珀 `#e8c84b`（RGB 232,200,75）；标题眉色回 `#df6661`；中性炭黑底、淡紫 word 下划线、蓝色选区保留；不再用 V9 铜金 `#d6aa66` 或 V8 灰黄 `#cdbb80`。
- **默认 = 描边 + 高透明度同色填充 + 清亮文字**：
  - 激活套件：约 9–10% 透明染底 + 1px 同色描边 + 浅亮字；
  - F7：约 7% 染底 + 琥珀描边；
  - 选中候选：约 9% 染底 + 1px 琥珀描边，白亮字；
  - 默认标签、D 徽标：描边 + 轻染；
  - B/C 槽位仍只描边。
- **仅允许的实心鲜艳块（小面积、精心选择）**：
  - 当前高度活跃目标标记：选中候选的序号（如 `2`，实心琥珀小方块、深色字）；当前命中槽位 `A` / 当前命中摘要 A 徽标；
  - 极少数视觉焦点：唯一主按钮 `Enter 出栈`（实心琥珀）以及进阶右下的小型 Enter 键帽。
  - 其余不得出现大面积实心鲜艳块；不再把 F7、模式分段、选中行、默认标签、D 徽标做成实心。
- 布局完全沿用 V9：新手顶栏仅提示；三个套件常驻右侧功能面板；进阶无顶栏、右下反L；各模式固定 200/154px；进阶候选无「替换」标题；提示在 token 上方；3 列；Esc 结论不变。

### 18.2 产物

- [design/editor-keymap-mockup-v10.png](../design/editor-keymap-mockup-v10.png) / [HTML](../design/editor-keymap-mockup-v10.html)
- CONTRACT_V2 新增 §9.7（当前），§9.6 标记为 V9 结构稿；v10 效果图为当前。
- 纪要本节 §18；未改行为代码。

## 19. 追加：Enter 改深蓝低亮；活跃替换项只高亮边框（V11）

用户查看 V10 后的修正：

1. **出栈按钮不必高亮、不必黄色，使用深蓝色**：V10 中 `Enter 出栈` 是实心琥珀主按钮，现在改为低亮深蓝，不抢焦点。
   - 新手右下按钮：背景 `#263a55`、细蓝边 `#3c5678`、浅蓝白字 `#d7e3f5`；无发光。
   - 进阶右列 Enter 键帽同样深蓝低亮；功能/位置不变。
2. **活跃替换项（V10 图中的高亮 2）不使用序号高亮，只高亮边框**：
   - 选中候选的序号保持普通灰字，取消 V10 的实心琥珀序号底；
   - 选中候选由 `1px 琥珀边框 + 约 6% 轻染 + 提亮文字` 表示，边框是主要焦点。
3. 实心琥珀只剩当前命中的小型 A 徽标（当前 A 槽位 / 当前命中摘要 A）；B/C 槽位、F7、激活套件、默认/D 徽标等仍是描边/轻染/文字。
4. 其余沿用 V10/V9：鲜艳琥珀 `#e8c84b` 只用于描边/透明染底/文字；中性炭黑底、淡紫 word 下划线、蓝色选区；三个套件常驻右侧；新手顶栏只有提示；进阶反L；各模式固定 200/154px；提示在 token 上方；3 列候选；Esc 结论不变。

产物：

- [design/editor-keymap-mockup-v11.png](../design/editor-keymap-mockup-v11.png) / [HTML](../design/editor-keymap-mockup-v11.html)
- `CONTRACT_V2.md` 新增 §9.8（当前），§9.7 V10 标为历史；纪要本节 §19。
- 未改行为代码。

## 20. 追加：D → 他字按钮；前端交互原型 V12（用户交互一起做）

用户提出新增功能并进入前端创作环节：

1. **`D` 应改为“他字按钮”**，点击后切换正在使用的默认他（默认代词）。
2. 现在可以在功能面板中塞入一些功能，**用户交互相关也一起做掉**。

### 20.1 D → 单字默认按钮

- 移除 `D` 字母徽标、`D = 她` 状态和候选上的 D 标记。
- 改为右侧功能面板顶部的**单字按钮**（新手头部 / 进阶反L上横，同一常驻位置）：初始显示 `他`；点击按 `他 → 她 → 它 → 他` 循环默认代词；B 行候选的 `默认` 小签随当前默认移动；当前默认初始由 `她` 改为 `他`。有微小 `↻` 角标提示可点，title 说明点击切换。
- 由他字按钮直接切换默认，替代原 `设为全局别名默认` 按钮；不再使用 D 字母。若未来需要显式设置动作可另加，但本版不保留。

### 20.2 可交互前端原型 V12

- 文件：[design/editor-prototype-v12.html](../design/editor-prototype-v12.html)；初始截图：[design/editor-prototype-v12.png](../design/editor-prototype-v12.png)
- 独立 HTML/CSS/JS 原型，已用 Playwright 实测：初始他按钮显示 `他`；连续点击 → `她` → `它` → `他`，B 行默认标签同步；编辑器匹配 token 可点击切换当前命中；F4 循环候选；F7 替换；Ctrl+Z 撤销；点击 B 行候选直接替换；切换进阶后 app 高度 154px；帮助弹层可打开、Esc 关闭；无 JS 页面错误。
- 已实现交互：
  - 他字按钮循环默认他（标签、按钮字形同步；进撤销历史）；
  - 点击任意候选直接替换（选中候选仅边框 + 轻染，序号不点亮）；
  - F4 / Shift+F4 选候选，F7 替换，Ctrl+Z 撤销；
  - 点击编辑器匹配 token 切换当前命中；inline hint 只显示在当前命中 token 上方；
  - 字符/Token、普通/高谬分段可点击，Backspace chip 可循环，F2/F3 快捷键；
  - 更多/帮助弹层；Enter 出栈演示反馈；Esc 关闭弹层/提示；
  - 评审工具栏切换新手/进阶模式、重置示例（工具栏不属于产品 UI）；
  - 所有原型撤销为内存历史，非内核撤销。
- 布局/配色完全沿用 V11：新手 200px，进阶 154px；三个套件常驻右侧功能面板；导航栏仅提示（新手）；无顶栏（进阶）；右下反L；提示在 token 上方；3/8 候选 + 5/8 功能；3 列；Enter 深蓝低亮；活跃候选只亮边框；鲜艳琥珀描边/高透明染底；唯一实心琥珀为当前命中 A 徽标。
- 仍需明确：本原型**尚未接入 `src/` 正式扩展前端、VS Code 宿主或内核**；后续正式实现时默认切换/撤销/替换必须走真实内核语义，不复用原型内存状态。

### 20.3 产物

- 原型 [design/editor-prototype-v12.html](../design/editor-prototype-v12.html) + 初始截图 [design/editor-prototype-v12.png](../design/editor-prototype-v12.png)。
- `CONTRACT_V2.md` 新增 §9.9（当前 V12 交互原型 + 他字按钮）；§9.8 V11 标为历史静态稿。
- 纪要 §20；尚未改正式行为代码。

## 21. 追加：他字按钮下移到底部，与进阶统一

- 用户要求“把他字替换放到下面，保持和进阶模式统一”。
- 已修改 V12 交互原型：
  - 新手完整模式：从右侧头部移除他字按钮，移到右侧功能面板**底部入口行**，在 `Enter 出栈` 左侧；按钮 25×23。
  - 进阶模式：从反L上横移除他字按钮，移到右下反L右列**最底行**，与 `Enter` 键帽并排（他在左，Enter 在右）；紧凑 22×18。
  - 两模式中按钮均在右侧功能面板底部、紧邻 Enter；三个套件仍常驻右侧顶部/上横；头部/上横不再有他字按钮。
- 行为不变：点击循环 他→她→它→他；B 行默认标签跟随；候选/F4/F7/Ctrl+Z 等交互正常。已重新用 Playwright 验证两模式按钮位置（新手按钮 y≈235、进阶 y≈191，均在各自功能面板底部）与点击交互无错误，并更新初始截图。
- `CONTRACT_V2.md` §9.9.3 记录修订；原型 [design/editor-prototype-v12.html](../design/editor-prototype-v12.html)、截图 [design/editor-prototype-v12.png](../design/editor-prototype-v12.png) 已更新。

## 22. 追加：回到实现上下文 · 后端第一轮

- 用户确认：新手/进阶入口走工作区配置；Backspace chip 正式循环为 `字符 ↔ Token 边界`（不再出现 range-overwrite）；他字按钮只循环 `他/她/它`、初始 `他`；替换项目前只通过配置文件配置。
- 已创建长期目标并开始内核实现（未接正式 UI/宿主）；本轮完成：
  - `src/kernel/graphemes.ts`：grapheme 边界工具，并替换原有 codepoint 边界 helper；
  - tokenizer：仅 Han + ASCII 字母/数字 为 word；其他全符号；连续任意符号仍整组；gap 容器即新模型 symbol token 的兼容形态；
  - `StateRuntime.moveByUnit(unit, direction, extend)`：绕过旧 T/E 隐藏导航；char=grapheme、token=word+symbol；Token 模式可 Ctrl 字符移动；Shift 由 UI 传 char；
  - `StateRuntime.grabMove(direction)`：GrabMovePlan（P 相邻交换、选区拆 token 临时块、多符号整体、重分词、光标/选区跟随、一按一 undo）；首版只在 normal 且无 activeFence/window 生效；不使用代理容器；
  - `windowRangeOverwrite(direction)`：Ctrl+Backspace/Delete 旧稿标记到 window 边界，不再要求 range-overwrite 套件；旧 suite 路径保留兼容；`y1Enabled` 独立配置并接入 `windowY1Active`；
  - `RuntimeSnapshot` 增加 settings（errorMode/editMode/backspaceSuite/entryReplaceEnabled/y1Enabled/retokenizeOnExit/protectCount），`setErrorMode` 不再清 undo；`restoreSnapshot` 恢复 settings/清 editTokenRange；
  - `KernelCommand` 新增 `move-unit`/`grab-move`/`window-range-overwrite`，桥接 `stateKernelCommands` 接入；
  - 新增 `tests/v2-editor-units.test.ts`（20 tests）；全量 `pnpm typecheck` + `pnpm test`：13 文件 / 309 tests 通过；旧 289 tests 未破。
- **实现发现（需要用户确认/后续修订）**：
  1. 默认保护四字若启用，短例 `张三，李四` 里四个汉字全是受保护单字 token；`grabMove` 以保护后的单字为 token，所以不会把“李四”当两字整体。当前实现遵循“保护四字=单字符 token”；P 示例测试在 `protectCount:0` 下验证。若希望抓取/Token 移动无视保护，需要另行决定。
  2. `Intl.Segmenter` 在该上下文把 `李四` 切成 `李`+`四`（`张三，李四` → 张三 / ， / 李 / 四）；即使用户关闭保护，`张三，李四` 也不是“张三/李四”两 token。P 单测改用稳定分词例子 `你好，世界`（→ 你好 / ， / 世界）并新增了 tokenizer 边界说明。是否修改契约示例/增加词典需定。
  3. 目前仍待实现：V12 候选/默认他/撤销命令（focus-match、choose-candidate、prev candidate、cycle pronoun 等）、Alt+↑/↓ 宿主转发、正式前端 V12 移植、真实 host/IME 复验。
- 下一步：继续 V12 候选/默认他内核命令 + 桥接，再按交接顺序做窗口 Y1 细节、Alt 行、正式前端 V12；在新决定前不修改 CONTRACT_V2 的 P 示例，只在纪要记录上述实现发现。

### 22.1 同轮追加：V12 候选/默认他内核命令（第二轮）

- `StateRuntime` 新增：`focusMatch(matchId)`、`chooseCandidate(matchId,targetIndex)`、`selectPreviousCandidate`、`cycleDefaultPronoun`；`getDefaultTargetInfo` 对别名默认做有效目标校验，初始默认 `他`（仅他/她/它固定循环）；其他别名不含这些字时回退到自身候选，不产生无效替换。
- `RuntimeSnapshot` 加入 `aliasDefault`；`cycleDefaultPronoun` 使用强制历史步骤，Ctrl+Z 可撤销默认他切换并恢复候选选中；redo 同步恢复。
- `KernelCommand`/`stateKernelCommands` 新增 `select-previous-candidate`、`focus-match`、`choose-candidate`、`cycle-default-pronoun`；旧 `select-next-candidate`/`persist-alias-default` 保留兼容。
- 新增 `tests/v12-candidate-kernel.test.ts`（7 tests）；全量 `pnpm typecheck` + `pnpm test`：14 文件 / 316 tests 通过。
- 仍未做：UI 的 V12 渲染/交互接入、Alt 行转发、状态卡的 V12 字段（如 y1Enabled）投影、屏幕/宿主测试；下一步继续桥接/宿主与正式前端。

### 22.2 继续（Round 2）：Alt+↑/↓ 原生行移动宿主转发

- 新增 `src/extension/activeLineMove.ts`：解析目标编辑器、确认当前行非空、`showTextDocument(preserveFocus:true)` 后执行 `editor.action.moveLinesUpAction` / `moveLinesDownAction`，并将目标选区同步回 tracker。
- `KernelClient` 新增可选 `moveActiveLine(direction)`；VscodeBridge 发送 `{type:"move-active-line", direction}`；`WebviewToHostMessage` 增补类型；StateSessionHost / FormalSessionHost 均处理该消息（不进入内核、不改输入帧）。
- `app.ts` 的 Alt+↑/↓（无 Ctrl/Shift）在 IME 守卫后调用宿主转发；其余 Alt 组合不处理。
- `pnpm typecheck` + 全量 `pnpm test`：14 文件 / 316 tests 通过。
- 仍需真实 VS Code host 复验：Alt+↑/↓ 是否到达 Webview、原生行移动结果/多行选区/撤销/焦点恢复；当前实现选择空行 no-op（按“当前行非空”）；若原生体验要求空行也移动，后续可改。

### 22.3 Round 3：V12 正式前端第一版（通过 `?ui=v12` 挂载）

- 新增 `src/ui/formal/v12Ui.ts`：以真实 `KernelClient`/`FormalView`/`EditorSurface` 驱动的 V12 正式界面壳：
  - 新手完整（200px）/ 进阶（154px）布局；顶栏仅文字提示；底部候选 3/8 + 功能 5/8；固定 3 列候补表；新手三行/进阶右下反L；三个套件常驻右侧；他字按钮在底部紧邻 Enter（两模式）；inline hint 浮层在命中 token 上方（13px）；深蓝 Enter / 琥珀描边轻染 / 全 token 下划线（受保护 dashed）。
  - 真实内核命令接入：点击候选 `choose-candidate`、点击编辑器匹配 `focus-match`、F4/F7、Ctrl+Z、他字按钮 `cycle-default-pronoun`、F2/F3、套件点击、Backspace chip `字符 ↔ Token 边界`、Enter；点击匹配后聚焦 hint。
  - V12 新键位：plain char/token、Ctrl 翻转、Shift 永远 char、Ctrl+Shift `grab-move`、Ctrl+Backspace/Delete 仅在 window 状态发送 `window-range-overwrite`、Alt+↑/↓ 走宿主转发、Ctrl/Shift+方向 `preventDefault+stopPropagation`、IME composing 守卫。
  - 真实 contenteditable 输入/IME/paste/选择同步沿用 EditorSurface；新增 `src/ui/formal/styles/v12.css`（从 V12 原型提取并增加正式 editor host 样式）。
- `main.ts`：本地开发默认仍为旧 UI；`/formal.html?ui=v12`（可加 `&layout=advanced`）启用 V12 正式界面，本地 V12 预览默认 `editMode:character`/`backspaceSuite:character`。VS Code Webview 也可带 `ui=v12` 挂载（扩展默认 URL 尚未切换）。
- 已用 Playwright + 实际页面验证：初始渲染、输入 `张三他` 后真实匹配/候选/选中/inline hint、他字按钮循环、点击候选直接替换、Ctrl+Z、F4/F7、F2、Ctrl+←（保护四字下为单字符 token，故 6→5）、Shift+←、Ctrl+Shift+← 抓取「世」→ `你好世，，界`、Ctrl+Z 恢复；进阶布局实测 app=154 / 编辑器 56 / 底栏 96 / rlTop=true、pronoun 位于右列；无页面错误。`pnpm test`（316）和 `pnpm build` 通过。
- 仍是预览：**正式默认尚未切换**，旧 `FormalUi` 与旧测试仍使用原路径；工作区配置/模式持久化、V12 的 4+ 候选溢出/hover hint、正式测试迁移、扩展默认 URL 与 VSIX 重装尚未完成。V12 UI 仍依赖未回答的保护/分词假设（P 测试用 protectCount:0；默认保护下 token 移动按保护单字）。

### 22.4 Round 4：V12 成为扩展默认 UI + 工作区配置

- `main.ts`：VS Code Webview 默认使用 V12（`?ui=legacy` 可开发回退）；本地浏览器开发仍默认旧 UI（`?ui=v12` 预览，避免旧 smoke 立即失效）。Provider 会在 `#app` 注入 `data-ui` 与 `data-v12-layout`；旧 kernel 回退时自动 `data-ui=legacy`。
- 新增 `src/extension/workspaceUiConfig.ts`：
  - 路径 `.vscode/text-creation-input-stack.json`（与替换配置 `.vscode/text-input-stack.json` 分开）；
  - 字段：`profile`（novice/advanced）、`editMode`（character/token）、`errorMode`（normal/high）、`backspaceSuite`（character/token-boundary）、`entryReplaceEnabled`、`y1Enabled`；支持 `recommended` 块 + 顶层覆盖；非法/缺失回退 V12 安全默认（novice/character/normal/character/false/false）。
- 扩展激活时读取工作区配置并应用到 runtime（editMode/errorMode/backspaceSuite/entryReplaceEnabled/y1Enabled）；Provider 读取 profile 注入初始布局。当前为激活/打开视图时读取，运行中改文件需后续 watch 热更新。
- `StateRuntime` 新增 `setEntryReplaceEnabled` / `setY1Enabled`。
- 新增 `tests/workspace-ui-config.test.ts` 4 tests；全量 `pnpm typecheck` + `pnpm test`：15 文件 / 320 tests 通过；`pnpm build` 通过。
- 注意：`pnpm smoke:state-formal` 需先启动 `pnpm dev`（本次未启动故连接被拒，非代码失败）；旧浏览器 smoke 默认走旧 UI 未受影响；VS Code host smoke 需按 V12 选择器迁移后再验证。

### 22.5 Round 5：工作区配置热更新 + V12 浏览器 smoke

- `FormalWebviewViewProvider` 保存已解析 WebviewView，新增 `refreshHtml` 按最新 profile 重新注入 HTML 并重载 Webview；`dispose` 清理。Host/runtime 状态保留，配置变化只重建壳。
- 扩展用 `workspace.createFileSystemWatcher` watch `.vscode/text-creation-input-stack.json` 的 create/change/delete，`reloadUiConfig` 重新应用 editMode/errorMode/backspaceSuite/entryReplaceEnabled/y1Enabled → `host.notify` → `provider.refreshHtml`。初始激活同样走该函数。
- 旧 smoke 重新验证（启动 `pnpm dev`）：`pnpm smoke:state-formal`、`pnpm smoke:formal` 均通过（本地浏览器默认旧 UI 不受影响）。
- 新增 `scripts/v12-ui-smoke.mjs` + `pnpm smoke:v12`：真实浏览器 + 本地 StateRuntime，验证 V12 输入、候选、他字循环、点击候选替换/撤销、Ctrl+← 保护单字 token 移动、Shift+← 字符选择、Ctrl+Shift+← 抓取/撤销、进阶 154/56/96 尺寸、页面无错误；已运行通过。
- 仍待：VS Code host/webview smoke 迁移与运行、VSIX 安装/重装、真实 IME 物理测试、P/分词两处语义确认、正式测试/红队迁移。

### 22.6 Round 6：真实 VS Code host/webview smoke 适配 V12 并通过

- `scripts/vscode-smoke-runner.cjs`：next kernel 默认设置断言改为 V12 的安全默认 `editMode:"character"`、`errorMode:"normal"`、`backspaceSuite:"character"`（读取不到工作区 UI 配置时的默认）。真实 host 的 native adopt、Enter 提交、新行光标、空帧提交、debug state card 等既有断言保留并通过。
- `scripts/vscode-webview-smoke.mjs`：适配 V12 默认 UI：输入 `你好` 后断言 `.app` 为 `app novice`、底部他字按钮初始 `他`；state card 的 `adopt-text` 断言从旧 token/E 模式改为 `mode:"T"`、`editMode:"character"`。原生输入、Enter 提交、目标文档写入与帧清空继续通过。
- 实际运行结果：
  - `pnpm smoke:vscode` 的 extension-host smoke：next 与 legacy 均通过；
  - 首次 webview smoke 因测试脚本误用 `assert.equal`（自定义 assert 非 node assert）失败，已改为 `assert(...)` 后重跑 `pnpm smoke:vscode-webview`，**通过**。
- 结论：扩展默认 V12 后，真实 VS Code Webview 可加载 V12、正常输入、真实 host 提交 `你好\n`；不是仅浏览器模拟。
- 仍待：物理键盘/微软拼音 IME 复验（Ctrl+Shift 抓取、Ctrl+Backspace、Alt+↑/↓）、VSIX 重新打包安装、正式 UI/红队场景迁移、两处语义确认。

### 22.7 Round 7：VSIX 打包/安装 + V12 高谬窗口箭头回退修复

- `pnpm package:vsix` 成功生成新 `artifacts/text-creation-input-stack.vsix`（41 files，约 597KB），包含 V12 UI chunk；并用 VS Code CLI `--install-extension --force` 安装成功。**用户现有 VS Code 窗口需重新加载窗口后才运行新 VSIX。**
- 修复 V12 正式 UI 在高谬 fence/window 中的方向键：`v12Ui.ts` 在 `view.state.fence` 存在时，对普通←/→（及 Ctrl+←/→）回退旧 `move` 命令以保留高谬 fence/window 退出与 Y1 边界语义；Ctrl+Shift+←/→ 在冻结 fence/window 中按首版限制 no-op（不抢原生按词选择）。`moveByUnit` 本身仍保持 activeFence 拒绝。
- 实际浏览器验证（`?ui=v12`）：
  - F3 进高谬、输入 `abcd` → open fence；
  - Space → window；
  - ← 从 cursor4 → 3（旧 move 生效，非 no-op）；
  - Ctrl+Backspace → 在 window 标记 oldDraft `[0,3]`、cursor0、`overwriteStarted:true`；无页面错误。
- 已重新运行 `pnpm smoke:vscode`（extension-host next/legacy 通过）与 `pnpm smoke:vscode-webview`（V12 默认通过）；本轮新增修复后跑 `pnpm typecheck` / 全量测试待提交前确认。

### 22.8 Round 8：V12 业务场景 E2E + 单字素簇 bug 修复

- 新增 `scripts/v12-scenario-e2e.mjs` + `pnpm scenario:v12`（先 `pnpm dev`），通过真实 V12 UI + state card 跑 8 组业务场景：
  1. 默认 character/normal/character；组合字符 `e\u0301` 输入、←/→ 按一个 grapheme 移动；
  2. 字符模式 plain char、Ctrl 跨整个 symbol token；F2 进 Token 模式 plain token；Token 模式下 Shift+← 仍只选一个字符；
  3. Ctrl+Shift grab symbol token + 选区跟随 + Ctrl+Z；
  4. 他字按钮循环、候选点击替换、undo；
  5. F3 高谬 → open fence → Space window → ← 旧 move → Ctrl+Backspace oldDraft；
  6. Enter 提交：local preview 通过 `client.finishCommit` 模拟宿主事务完成后清帧，`lastCommit.insertedText = 你好\n`；
  7. Backspace chip 字符 ↔ Token 边界；
  8. 进阶布局带真实匹配：154/56/96、反L、他字按钮、候选行。
- 场景测试发现并修复真实内核 bug：`graphemeBoundaries("e\u0301")` 曾错误返回 `[0,1,2]`——成功用 Intl.Segmenter 分出一个 grapheme 时，因 boundaries.length===1 误入 codepoint fallback。修复为记录 `usedSegmenter`，仅在分段失败/无 Segmenter 时 fallback；新增「整段只有一个多码元 grapheme（é、ZWJ emoji）」单测。`tests/v2-editor-units.test.ts` 21 tests。
- 验证：`pnpm scenario:v12` 通过（8 场景族）；`pnpm typecheck` 通过；全量 `pnpm test` 15 文件 / **321 tests** 通过。
- 旧 `scenario:e2e`/`adversarial:e2e` 仍是旧 UI 路径，新 V12 业务场景以 `scenario:v12` 起步；后续继续补齐高谬/候选/红队对抗项。

### 22.9 Round 9：本地 V12 预览默认设置对齐 + Y1 独立开关单测 + VSIX 刷新

- `main.ts` 的本地 V12 预览 StateRuntime 默认补上 `entryReplaceEnabled:false`、`y1Enabled:false`，与工作区 V12 安全默认一致；验证 Token 模式下光标在 token 起点输入 `x` 时得到 `x你好`（不是替换整 token），`entryReplace:false`、mode E。
- `tests/v2-editor-units.test.ts` 新增 Y1 独立开关测试：`errorMode:high` + `backspaceSuite:"character"` + `y1Enabled:true` 建 window 后，ArrowLeft 走窗口边界，`windowY1.y1.keptSide="left"`、cursor=0，证明 Y1 不再依赖旧 range-overwrite suite。测试文件 22 tests，全量 **15 文件 / 322 tests** 通过。
- 重新跑 `pnpm scenario:v12`（先 `pnpm dev`）通过 8 场景族；`pnpm typecheck` + `pnpm build` 通过。
- 重新 `pnpm package:vsix`（596.77KB，41 files，包含 grapheme 单字素修复、本地默认与 Y1 变更）并 `--install-extension --force` 安装成功；**用户需重新加载 VS Code 窗口以运行此最新构建**。
- 仍未做：V12 范围更全的红队对抗脚本（当前 8 场景族 + smoke 覆盖核心）、物理 IME 实测、改工作区配置的真实 host 自动化；保护/分词两处语义仍待用户确认。

### 22.10 Round 10：V12 红队对抗套件 + 弹层 Esc 焦点缺陷

- 新增 `scripts/v12-adversarial-e2e.mjs` + `pnpm adversarial:v12`（先 `pnpm dev`），6 组键盘陷阱验证：
  1. 光标 0 处 Ctrl+Shift+← 不泄漏原生选择、不改文本；
  2. Token 模式在 token 起点输入 `x` 得到 `x你好`（非替换整 token），Ctrl+Z 撤销回 `你好`；
  3. 输入 `甲` → F2 → F3 → F3 → Ctrl+Z 仍撤销文本，不被模式切换清空；
  4. 普通模式 Ctrl+Backspace 不创建 window/old-draft；
  5. open fence 下 Ctrl+Backspace 不隐式变 window、不创建 old-draft；
  6. 点帮助后 Esc 关闭弹层且不改文本。
- 第 6 项首次失败：点击「帮助」后焦点在按钮上，原 Esc 监听只在编辑区 keydown，无法关闭弹层。修复：V12Ui 在 `document` capture 阶段监听全局 keydown，modal 打开时 Esc 关闭 modal 并重新聚焦编辑器；dispose 移除监听。
- 运行结果：`pnpm adversarial:v12` 通过（6 组族）；`pnpm typecheck` + 全量 **15 文件 / 322 tests** 通过；`pnpm build` 通过；重新 `pnpm package:vsix` 并安装成功（596.82KB）。
- 仍需用户重新加载 VS Code 窗口；物理 IME 复验与保护/分词两处语义确认仍待用户。

### 22.11 Round 11：交接文件实现状态回填 + 物理 IME 能力复核

- 回填权威文档，避免后续把这批文档误认为“尚未接入”：
  - `CONTRACT_V2.md` 头部状态 + 新增 §15「实现进度回填」：已实现/已接入、已验证证据、仍开放项（物理 IME、保护/分词语义、hover/溢出/窄宽度、V12 首版 fence 限制、旧 legacy 路径）。
  - `UI_V12_SPEC.md` 头部/§1 状态 + 新增 §15：V12 已移植为正式 UI 并成为 VS Code 默认，列明已验证与未完成细节。
  - `FRONTEND_HANDOFF.md` 头部当前说明 + 新增 §10 实现回填；`README.md` 顶部状态更新为当前 V12/内核状态。
- 重新检查 CUA：`cua.getCapabilities.systemInput = false`（sessionLocked=false）。本会话仍无法通过 CUA 真实驱动微软拼音/物理键盘；不能把合成键盘/隔离 VS Code smoke 当作物理 IME 复验。物理复验保持待用户执行，协议见 `IME_PRIORITY_TEST.md`。
- 本轮未改行为代码；文档同步提交，目标保持 active（物理 IME、用户两项语义确认与若干 V12 细节仍开放）。

### 22.12 Round 12：真实 VS Code 工作区配置热更新自动化验证

- 扩展 `scripts/vscode-webview-smoke.mjs`：
  - 启动参数改为同时打开临时 workspace 目录与 target 文件（`--new-window workspaceDir targetPath`），使 `vscode.workspace.workspaceFolders` 可用，同时保持目标编辑器。
  - 在已打开 V12 novice Webview 并完成 `你好\n` 提交后，测试运行中创建 `.vscode/text-creation-input-stack.json`：`profile:"advanced", editMode:"token", backspaceSuite:"token-boundary", ...`。
  - 等待 Webview 重载为 `.app.adv`，并断言 `.rl-column .default-pronoun-btn`（底部他字）存在；等待/断言 state-card JSONL 出现 `command:"external"` 且 `editMode:"token"`、`backspaceSuite:"token-boundary"`，证明 watcher → runtime 设置应用 → Provider.refreshHtml 真实生效。
- 首次失败：测试用 `--new-window targetPath` 只打开了单文件，没有 workspaceFolder，故扩展 watcher 为 null；确认不是配置热更新代码失败。改为同时打开 workspaceDir 后，`pnpm smoke:vscode-webview` 通过（包含 novice 输入/提交 + 热更新 advanced）。
- 至此真实 VS Code 验证覆盖：host next/legacy smoke、V12 Webview 默认输入/Enter、工作区配置热更新到 advanced/token 布局；物理 IME 仍需用户实测。

### 22.13 Round 13：hover 触发 inline hint（只预览，不改变聚焦/F7）

- `V12Ui` 增加 `hoveredMatchId`；EditorSurface content 上监听 `mousemove`（用 hitTestMatchAtPoint 找命中）与 `mouseleave`；仅当悬停命中变化时刷新 hint。
- `hintInfo(view)` 显示逻辑：悬停命中优先（可从 queue 或 state.matches 合成只读行），否则回退 focused；`focusedHintInfo(view)` 单独用于命中摘要、F7 按钮/F7 键，保证悬停不会改变当前命中/选中候选/F7 目标。非聚焦行悬停显示其默认候选（如与当前文本相同则显示第一个不同候选）。
- 浏览器验证：输入 `张三他` 后 focused hint「↗ 她」；鼠标移到 `张三` 文本上 → 「↗ 张叁」，focusMatchId/candidateTargetIndex 不变；移出编辑区 → 回到「↗ 她」；无页面错误。已作为 `scenario:v12` 第 9 组族「hover-preview-does-not-steal-focus」固化。
- 运行：`pnpm smoke:v12`、`pnpm scenario:v12`（9 族）、`pnpm adversarial:v12`（6 族）通过；`pnpm typecheck` + 15 文件 / 322 tests + build 通过；重新打包/安装 VSIX（597.13KB，需重载 VS Code 窗口）。
- 剩余未做：4+ 候选横向溢出、窄宽度响应式；物理 IME 仍待用户实测；保护/分词两处语义待确认。

### 22.14 Round 14：第 4+ 候选左区横向溢出（固定 3 列、行高不变）

- 修改 `v12Ui.ts` 候选表行结构：每行 = 固定 slot 单元格 + 一个 `.cand-strip` 横向滚动容器；渲染该行全部候选按钮（不再 slice 3）；按钮 `flex: 0 0 33.3333%`，前 3 个正好占满可见宽度，第 4+ 在左区内部横向滚动；`.cand-strip` 隐藏滚动条、行高由 td 固定，候选区/应用高度不变；标题提示「左右滚动查看其余候选」。
- `v12.css` 末尾追加 `.cand-strip`/`.cand-strip-cell` 样式；`v12-scenario-e2e.mjs` 第 10 组族：经 `client.send({type:"set-config",...})` 用 5 个候选的 `zhang,san` 配置，输入 `张三`，断言 `.cand`=5、scrollWidth>clientWidth、candidate pane 高度不变、scrollLeft>0、点击第 4 个「张参」可替换为 `张参`。
- 运行通过：`pnpm scenario:v12`（10 族）、`pnpm smoke:v12`、`pnpm adversarial:v12`（6 族）；`pnpm typecheck` + 15 文件 / 322 tests + build 通过；重新打包/安装 VSIX（597.21KB，需重载 VS Code 窗口）。
- 仍剩：窄宽度响应式未定；物理 IME 待用户实测；保护/分词两处语义待确认。

### 22.15 Round 16：用户确认语义、实测双显示器、V12 宽度场景与 E2E 重跑

- 用户回答：
  1. 保护四字：选择 **A**，尊重保护四字为单字符 token；并再次确认相邻交换对称（王五右移/赵左移结果相同）。
  2. 分词：选择 **A**，按 tokenizer 实际 token 为准；若不符合预期用户可按住 Shift 按字符选择，此时没有 token 语义；不增加词典。
  3. 响应式：允许实际测量双显示器；默认 1920×1080 展开左侧文件视图，允许一定程度调大左侧栏但不支持极端情况。
- 实际测量（Windows Forms Screen + 96 DPI）：
  - `\\.\DISPLAY1`：1920×1080 @ (3200,0)，96 DPI，非主屏；
  - `\\.\DISPLAY8`：1280×854 @ (0,0)，96 DPI，主屏。
  - 默认 1920×1080 展开左侧文件视图：扣除 VS Code activity bar（约 48px）与默认左侧栏（约 300px）后，Webview 宽度约 1572px；V12 root 内 app 约 1536px。支持 Webview 宽度 **≥960px**（对应左侧栏约 900px 以内，足够“允许一定程度调大”）；更窄为极端不支持。
  - 浏览器实测宽度 1572/1480/1400/1320/1240/1120/1040/960（novice/advanced）无页面横向溢出、固定高度保持 200/154；960px 截图目视 novice/advanced 关键控件均可见。
- 新增长期场景第 11 族 `responsive-panel-widths-on-1920-desktop`：novice/advanced × 1572/1400/1240/960 检查无文档横向滚动、app 高度 200/154、底部高度 112/96、app/他字按钮不越界、候选区不塌缩。
- **用户要求的 E2E 重跑**：在 `pnpm dev` 下 `smoke:v12`、`scenario:v12`（11 族）、`adversarial:v12`（6 族）通过；`pnpm test` 322 tests 通过；随后做真实 VS Code smoke 与 VSIX 刷新。
- 文档修订：CONTRACT_V2 §4.2/§13 中 P 示例改为稳定分词 `你好，世界`，清理 `张三，李四` 作为必然 token 的误导；§15.3 关闭保护/分词两项待确认并记录 960px 支持；UI_V12_SPEC §15、FRONTEND_HANDOFF §10 同步。
- 用户已收到 VSIX 的说明；物理键盘/微软拼音仍需用户实机复验。

### 22.16 Round 16 验证收尾（用户要求 E2E 先跑）

- 在 `pnpm dev` 下实际重跑：`pnpm smoke:v12` 通过、`pnpm scenario:v12` 通过（11 族，含 1920 桌面 responsive 宽度 1572/1400/1240/960 × novice/advanced）、`pnpm adversarial:v12` 通过（6 族）。
- `pnpm typecheck` 通过；`pnpm test` 15 文件 / 322 tests 通过。
- 真实 VS Code 重跑 `pnpm smoke:vscode`：extension-host next/legacy 均通过，V12 Webview smoke（含默认 novice 输入提交 + 工作区配置热更新到 advanced/token）通过。
- 重新 `pnpm package:vsix`（597.21KB）并 `--install-extension --force` 安装成功。用户已确认收到之前 VSIX；**当前最新 VSIX 需重新加载 VS Code 窗口后运行**，然后请做物理键盘/微软拼音复验。
- 显示测量：双显示器为 1920×1080@96DPI（DISPLAY1，非主屏）与 1280×854@96DPI（DISPLAY8，主屏）；按默认 1920 左侧文件视图展开估算 Webview 约 1572px，V12 支持 ≥960px。测量时临时恢复了用户 VS Code 窗口读取截图，随后已最小化回原状态；未在用户窗口输入。

### 22.17 用户实机反馈：完全没有下划线（根因 + 修复）

- 用户截图：真实 VS Code 的 V12 Token 模式输入大量「你好」，文字白色、无任何下划线，无法判断 token 边界，测试搁置。已只读查看用户仍打开的运行时窗口（未输入、未关闭），并在本地 V12 的 Token 模式稳定复现。
- 根因：**下划线 CSS 存在但被 56px 编辑器带裁掉**。修复前几何：`.v12-editor-host` 高 56px、`overflow:hidden`；`.editor-content` padding-top22 + line-height31.2 + `.tok` padding-bottom3 + border-bottom2 = 58.2px，token bottom 比 host bottom 多 2~3px；border 落在裁切区外。Word/symbol/protected 的 border 样式计算值均正确，所以此前只看颜色/计算样式的检查漏掉了视觉裁切。
- 同时发现：`.v12-inline-hint-float { display:inline-flex }` 覆盖了 HTML `hidden` 属性，无命中时仍渲染空提示小角；加入 `[hidden]{display:none}` 修复。
- 修复（`src/ui/formal/styles/v12.css` + `v12Ui.ts`）：
  - `.v12-editor-host .editor-content`：padding `20px 16px 0`，line-height `1.2`；
  - `.tok`/`.gap`：`padding-bottom:0`，保留下划线 2px；受保护仍 dashed；
  - hint：更紧凑 padding/line-height，`hidden` 强制隐藏；`refreshHint` 对 top 做 ≥0、left 做边界 clamp；
  - 修复后几何：host bottom 137、tok bottom 132、gap bottom 131（单位 px），全部位于 56px 带内；截图 `你好你好，再见` 中前 4 字淡紫实线、`，` 琥珀实线、`再见` 淡紫虚线清晰可见，空提示角消失。
- 回归：
  - `v12-scenario-e2e.mjs` 新增第 12 族 `token-underlines-visible-inside-56px-editor-band`：检查 word solid/symbol 2px/protected dashed、各 bottom ≤ host bottom、hidden hint display none；通过。
  - `vscode-webview-smoke.mjs` 增加真实 VS Code Webview 中的下划线几何断言（首个 token 为受保护 dashed 也接受，关键是不被裁切），`pnpm smoke:vscode-webview` 通过。
  - 全量：`pnpm typecheck`、`pnpm test`（15 文件 / 322）、`pnpm smoke:v12`、`pnpm scenario:v12`（12 族）、`pnpm adversarial:v12`（6 族）通过。
- 已重新打包并安装 VSIX（597.3KB）；用户需重新加载 VS Code 窗口后复验；用户当前旧运行时窗口可关闭/重载，问题已可稳定复现并修复。

### 22.18 用户反馈跟进：单下划线、高谬开放/窗口差异、Bksp 反转按钮、嵌入模式去黑边

1. **双下划线 → 单下划线**：根因是正式页仍加载旧 `editor.css`，旧 `.editor-content .tok::after` 又画了一根 teal/indigo 线；V12 又用 border-bottom 画了淡紫线。修复：`v12.css` 增加 `.v12-editor-host .editor-content .tok::after { display: none !important; }`，V12 每 token 只保留一根 border-bottom（受保护 dashed）。
2. **高谬开放期/窗口期区别显示**：
   - 开放期：V12 underlay 平涂红底 `rgba(223,102,97,.13)` + 顶部细红边；光标红；
   - 窗口期：V12 underlay 斜线 hatch `repeating-linear-gradient(135deg,...)` + 红边；光标红；
   - 新手提示栏显示「高谬 · 开放期」/「高谬 · 窗口期」/「高谬 · 未开围栏」徽标；功能面板头部（进阶为右下反L上横）同步显示对应徽标。
   - 修复 `renderChrome` 动态刷新 topbar。
3. **Backspace / Ctrl+Backspace 反转按钮**：
   - `RuntimeSettings` 新增 `backspaceInverted`（默认 false），进入 snapshot/settings；新增 `setBackspaceInverted`；`KernelCommand` 新增 `set-backspace-inverted`，桥接已接；`SessionState`/StateCard/StateView 投影该字段。
   - 工作区 `.vscode/text-creation-input-stack.json` 支持 `backspaceInverted`（默认 false；recommended/顶层覆盖）；扩展激活/热更新时应用。
   - V12 功能面板（新手入口行 / 进阶反L上横）添加「反转 Bksp：开/关」按钮；点击发命令即时切换当前会话（配置字段可作为持久默认）。
   - 反转语义：inverted=true 时 window 内普通 Backspace 触发 `window-range-overwrite(-1)`，Ctrl+Backspace 执行普通 `delete-backward`（window 外普通 Backspace 仍普通删除）；Ctrl+Delete/Delete 不反转。
4. **VS Code 标签页/底部面板黑边**：V12 在真实 Webview 中加 `.v12-embedded` 类；`.v12-root.v12-embedded` padding 0、background transparent；`.app` width100%/max-width none/border0/border-radius0/box-shadow none；本地浏览器预览保留原有演示背景与边距。真实 VS Code Webview smoke 增加嵌入模式断言。
- 验证：`pnpm scenario:v12` 通过（**14 族**，新增第 13 族高谬开放/窗口徽标/underlay/光标、第 14 族反转按钮与 Ctrl/Backspace 行为；第 12 族增加 tok::after display none）；`pnpm smoke:v12`、`pnpm adversarial:v12`、`pnpm typecheck`、`pnpm test`（15 文件 / 322 tests）通过；`pnpm smoke:vscode-webview` 通过（含单下划线 pseudo none、嵌入模式 padding/border 断言）；VSIX 已重新打包安装（598.05KB），需重载 VS Code 窗口。

### 22.19 Round 17 用户反馈：红色关联提示、进阶可切回、工作区配置持久化

- **红色关联提示**：高谬套件按钮（inactive 红字、active 红描边/红底）与「反转 Bksp」按钮统一使用 `#df6662` 系红色；标题/帮助解释「高谬 window 内反转 Backspace（旧稿范围）与 Ctrl+Backspace（普通删除）」，用户可凭同色识别关联。
- **模式切换**：新手顶栏右侧增加「进阶模式」按钮；进阶右下反L上横增加「新手模式」按钮；点击立即本地切布局，同时通过 VscodeBridge 发送 `{type:"set-ui-profile", profile}`；StateSessionHost/FormalSessionHost 接收并调用扩展回调 `saveWorkspaceUiProfile`，把 `profile` 写入 `.vscode/text-creation-input-stack.json`（保留其余字段）。工作区 watcher 触发 runtime settings 应用与 Provider.refreshHtml，重载后仍保持所选 profile。
- 新增 `saveWorkspaceUiProfile` 与单测（保留 editMode/backspaceInverted/custom，缺失文件夹返回 false）；全量测试更新为 **15 文件 / 323 tests**。
- 场景新增第 15 族 `red-cue-for-high-miss-and-inversion-and-layout-toggle`：断言高谬/反转红色样式、点高谬激活、点反转后显示「开」且红色、新手→进阶→新手切换按钮文案与 `.app` 类变化。
- 真实 VS Code Webview smoke 扩展：配置热更新进入 advanced 后点击 `.rl-top .v12-layout-btn`，等待 Webview 重载回 `.app.novice`，并读取工作区文件确认 `profile === "novice"`，**通过**。
- 验证：`pnpm typecheck`、`pnpm test`（323）、`pnpm smoke:v12`、`pnpm scenario:v12`（15 族）、`pnpm adversarial:v12`（6 族）、`pnpm smoke:vscode-webview`（含切换回新手与配置文件写回）通过；重新打包/安装 VSIX（598.67KB），需重载 VS Code 窗口。

### 22.20 Round 17 续：左侧栏设置视图 + 红色关联 + 进阶切回 + 配置持久化验证

- **左侧栏设置视图**：新增 `src/extension/settingsWebviewProvider.ts`（activity bar 容器 `textCreationInputStackSettings`，视图 `textCreationInputStack.settingsView`「工作区设置」；命令 `textCreationInputStack.openSettings`「打开输入栈设置」）。表单字段：界面布局 profile、移动粒度 editMode、错误模式 errorMode、Backspace 套件 backspaceSuite、反转 Backspace/Ctrl+Backspace `backspaceInverted`（红色说明）、Token 首输入替换整 token `entryReplaceEnabled`、高谬 window Y1 `y1Enabled`；提供「保存到工作区配置」「填入安全默认值（仍需保存）」；保存经 `saveWorkspaceUiConfig` 写入 `.vscode/text-creation-input-stack.json`（保留未知字段），配置 watcher 应用并刷新主 Webview/侧栏；无工作区时提示无法保存。替换词条仍指到 `.vscode/text-input-stack.json`，避免误导。
- **红色关联**：高谬段按钮/激活框/状态徽标/underlay 与「反转 Bksp」按钮统一红色系；按钮标题与帮助弹层解释高谬 window 内反转关系（普通 Backspace ↔ Ctrl+Backspace，不反转 Delete）。新增 `.v12-invert-btn` 红色基础/激活样式，高谬按钮 `high-red` 样式。
- **进阶可切回**：新手顶栏右侧「进阶模式」、进阶反L上横「新手模式」；点击立即本地 `setLayout`，并通过 `VscodeBridge.setUiProfile` 发送 `{type:"set-ui-profile",profile}`；StateSessionHost/FormalSessionHost 回调 → 扩展 `saveWorkspaceUiProfile` 写回配置 `profile`，watcher 触发 Provider.refreshHtml/设置侧栏刷新。即使 Webview 后续重载也保留所选布局。
- **真实 VS Code 验证**：`vscode-webview-smoke.mjs` 扩展：配置热更新进入 advanced → 点击 `.rl-top .v12-layout-btn` → 重载为 `.app.novice` 且文件 `profile="novice"`；再点击 activity bar「文本创作输入栈设置」打开侧栏设置（按 aria-label 找到），把 `editMode` 选为 `character`、勾选 `backspaceInverted` 并提交 → 工作区配置实际变为 `editMode:"character", backspaceInverted:true`。`pnpm smoke:vscode`（host next/legacy + webview）通过；host runner 增加 openSettings 命令断言。
- 其他验证：`pnpm typecheck` 通过；`pnpm test` 15 文件 / **323 tests** 通过（新增 saveWorkspaceUiProfile 单测）；`pnpm smoke:v12`、`pnpm scenario:v12`（15 族，新增第 15 族红色关联与布局往返）、`pnpm adversarial:v12`（6 族）通过。
- 重新打包/安装 VSIX（**602.1KB**，含 sidebar 设置视图/extension 变更），需重载 VS Code 窗口；侧栏入口为活动栏中的「文本创作输入栈设置」图标，或命令面板「打开输入栈设置」。

### 22.21 Round 18：↑/↓ 透传、Tab 替换焦点模型、候选去自身与 Backspace 移除条目

- **↑/↓ 透传**：`activeLineMove.ts` 新增 `moveTargetCursorInEditor`；host message `{type:"move-target-cursor",direction,select}`；State/Formal host 均处理；VscodeBridge/KernelClient 新增 `moveTargetCursor`；V12 编辑区 ArrowUp/ArrowDown（非 Ctrl/Alt）调用它，`event.shiftKey` 传 select；Ctrl+↑/↓ 不处理。真实 host smoke runner 增加断言：光标上移 + Shift+Down 扩选；并恢复选区继续既有提交 smoke（`pnpm smoke:vscode` 通过）。
- **删除替换专用热键**：V12 移除 F4/Shift+F4/F7 keydown 分支、F7/下一候选/上一候选按钮与提示条 F4/F7 文案；旧内核命令保留给 legacy UI。
- **Tab 焦点模型**：候选按钮 `tabindex=-1`，仅替换面板打开时可聚焦；分段组件采用 radiogroup roving tabindex（active 项 tabindex=0，其余 -1；Arrow/Home/End 在组内切换并保持焦点）；套件顺序为 编辑模式 → 错误模式 → 固定「替换…」按钮（新增 `open-replace-panel`）；出栈按钮保持最后受控焦点。
- **替换面板**：`open-replace-panel` 打开后聚焦首个候选；文档 capture 的 global keydown 在 panel 内拦截 Tab/Shift+Tab 循环、Backspace 移除当前候选所在 match（`dismiss-match` → `StateRuntime.dismissMatch`，只改 runtime.matches，不改正文/配置/历史）、Esc 关闭回编辑区；选择候选/点击外部关闭 panel；编辑器 mousedown 关闭 panel。焦点恢复使用 `pendingReplaceFocusIndex`。
- **候选去自身**：V12 `visibleCandidates` 过滤 candidate===match.text；显示序号按可见候选重排；默认标签仅默认候选可见时显示；候选计数/行按可见候选渲染；原 kernel 候选数组仍保留目标原始顺序/索引，`data-index` 仍映射原始 targets index。hover/当前命中的 inline hint 使用第一个可见候选；无自身候选的行不显示。
- **测试**：新增 scenario 第 16 族 `tab-replacement-focus-model-and-self-exclusion`（Tab1=编辑分段、Tab2=错误分段、Tab3=替换…；Enter 进 panel；Tab 循环；Backspace 移除一 match 且不改 text；Enter 替换并回编辑区；Esc 退出；候选不含 他/张三）；更新 v12-ui-smoke 去掉 `.cand.is-selected` 断言并验证 self 不含；overflow 场景候选数由 5 改为 4（当前文本 张三 自身被过滤）。`pnpm scenario:v12`（16 族）、`smoke:v12`、`adversarial:v12`（6 族）、`pnpm smoke:vscode`（host next/legacy + Webview，含 Up/Down host 命令）通过；`pnpm typecheck` / `pnpm test`（15 文件 / 323 tests）通过。
- 依赖：SortableJS 1.15.7 + @types/sortablejs 1.15.9 已安装并提交（49fa240），尚未接 UI；别名气泡拖拽 MVP 按 A 方案（列表吸附）设计。
- 重新打包/安装 VSIX（含上述 V12/host 改动），需重载 VS Code 窗口；物理 IME 仍待用户实测。

### 22.22 Round 19：任意别名默认气泡 + SortableJS 拖拽排序 + GUI 替换配置

- **工作区 UI 配置字段**：新增 `pinnedAliases: string[]`（气泡托盘顺序）与 `aliasDefaults: Record<string,string>`（每个 alias 的默认用词）；parser 校验并保留未知字段；`saveWorkspaceUiConfig` 保存；新增 `saveWorkspaceAliasState` 局部写回。
- **内核**：`RuntimeSettings` 增加 `aliasDefaults`、`pinnedAliases`；新增 `effectiveAliasDefault`、`getAliasItems`、`cycleAliasDefault(aliasKey)`、`setAliasDefaults`、`setPinnedAliases`；`getDefaultTargetInfo` 改用 per-alias 有效默认（ta 保留他/她/它特例与旧 `aliasDefault` 兼容）；snapshot 纳入 `aliasDefaults`，cycle 为 undoable；投影 `aliasItems`/`pinnedAliases` 加入 SessionState/StateCard。新增 `cycle-alias-default`、`set-pinned-aliases` KernelCommand 与桥接；StateSessionHost 通过 `onAliasStateChange` 回调将状态写回工作区配置。
- **V12 别名气泡托盘**：功能面板中渲染 `pinnedAliases`（排除 `ta`，它继续使用底部专用他字按钮），每个 alias 一个金色小气泡显示当前默认词；点击发 `cycle-alias-default` 循环该 alias 自己的候选，焦点保留在气泡；气泡拖动用 **SortableJS 1.15.7** 做列内吸附排序，松手发 `set-pinned-aliases` 持久化顺序。当前 UI“默认 vs 当前命中”：editorModel 对 `kind:"alias"` 且当前文本===有效默认的命中取消 focus 高亮；其他仍高亮。
- **气泡位置**：新手功能面板右下、他字/Enter 左侧；进阶反L右列左侧；后续 UI 精修可再调整叠放/样式。
- **GUI 替换配置**：新增活动栏同一容器第二个视图 `textCreationInputStack.replacementView`「替换配置」+ `ReplacementSettingsProvider` + `replacementConfigEditor.ts`。表单列出每个条目的拼音键/kind/候选列表/删除，可新增、编辑、删除；每个 alias 有「显示在功能面板气泡」勾选（ta 禁用；保存写 pinnedAliases）。保存经 `parseReplacementConfig` 校验，写 `.vscode/text-input-stack.json`；写回 UI pinnedAliases；`configLoader.load`/watch 热更新主输入栈。纯 helper 单测覆盖解析/写回/校验。
- 验证：`pnpm typecheck` 通过；`pnpm test` **16 文件 / 326 tests** 通过；`pnpm scenario:v12` 通过（**17 族**，新增第 17 族别名气泡默认/循环/默认相同不高亮 + SortableJS 拖拽排序）；`pnpm smoke:v12`、`pnpm adversarial:v12`（6 族）、`pnpm smoke:vscode`（host next/legacy + Webview）通过；重新打包/安装 VSIX（**620.08KB**，需重载 VS Code 窗口）。
- 说明：GUI 替换配置视图目前通过纯 helper 单测与 build/host smoke 验证，尚未在真实 VS Code smoke 中单独点击该第二视图；重载后如发现侧栏表单问题再补。`ta` 别名不显示在通用气泡托盘（沿用既有专用他字按钮）；气泡位置为初版，后续按用户确认做 UI 精修。

### 22.23 Round 20：原始中文为权威文本的新替换配置格式

- **用户确认的格式**：接近方案 A，但普通替换自动写入时每行四个词；别名每个独占一行；解析不限制用户手工排版。
- **新规范格式**：
  ```json
  {
    "replacements": ["张三", "张叁", "張三", "李四", "李肆", "王五"],
    "aliases": { "他": ["他", "她", "它"], "某": ["甲", "乙", "丙"] }
  }
  ```
- **解析**：`replacements` 是扁平原始中文词数组；每个词用 `buildPinyinStream`/pinyin-pro 自动推导拼音，再按推导出的拼音自动归组（同音词互为候选，如 张三/张叁/張三 → `zhang,san`；李四/李肆 → `li,si`；王五 → `wang,wu`）；组内按首次出现顺序，候选队列过滤自身。`aliases` 为原始中文别名 → 完整候选/循环数组；别名拼音也自动推导；重复推导拼音（例如普通替换里出现“张三”又别名“张叁”）报错。顶层纯字符串数组也可直接作为 `replacements`（无别名）。`ReplacementItem` 新增 `sourceText`（权威原始匹配名）；`key` 仍为派生拼音键，兼容 aliasDefaults/pinnedAliases/扫描器。
- **兼容**：旧拼音键格式、原始中文键的对象形式继续可读；GUI 读旧格式后显示原始中文名，保存时统一写成新规范格式。`defaultConfigText` 保留旧演示格式供 legacy 测试。
- **人类可读自动写入**：`replacementConfigEditor.ts` 新增 `formatReplacementConfigText`：`replacements` 每行四个（`JSON.stringify` 引号转义），最后一行剩余项；`aliases` 每个别名独占一行；空数组写 `[]`/`{}`。写回仍经 `parseReplacementConfig` 校验。
- **GUI 替换配置**：列改为原始中文匹配项名；普通组按拼音分组展示，保存时合并写回扁平 `replacements`；别名写回 `aliases`；气泡勾选传输用原始别名名，扩展保存后按派生 key 写入 `pinnedAliases`（`resolvedKey` 映射）。设置页说明更新为“请在替换配置视图编辑”。
- **验证**：`pnpm typecheck` 通过；`pnpm test` **16 文件 / 329 tests** 通过（新增 raw canonical 解析、自动归组、扫描匹配、GUI 4-per-line 格式化/写回/校验测试）；本地 V12 验证 canonical 配置可命中并驱动别名气泡循环；`pnpm scenario:v12`（17 族）、`smoke:v12`、`adversarial:v12`（6 族）、`pnpm smoke:vscode`（host next/legacy + Webview）全部通过。VSIX 重新打包/安装（约 622.4KB），需重载 VS Code 窗口。
- 说明：GUI 替换配置第二视图仍未在真实 VS Code smoke 中单独点击；helper 单测/构建/现有 smoke 通过。

### 22.24 Round 21：普通项改为锚点（同拼音高亮 + 右键替换），候选只属于别名

- **用户澄清的设计**：普通替换不是候选组；用户填写锚定原始字符串（如“张三”），系统自动映射拼音；任何拼音为 `zhang,san` 的汉字组（如“张叁”）都高亮，右键该高亮组可替换成“张三”。候选队列/气泡只属于别名。
- **内核/投影**：`StateRuntime.getAliasCandidateQueue(limit)` 只取 `kind:"alias"` 的 matches 生成 A/B/C（`getCandidateQueue` 保留给 legacy/旧测试）；`FormalView.aliasQueue` 由 `stateView` 填充；V12 候选面板/焦点/hint 只读取 `aliasQueue`，普通项不出现在候选面板。`EditorHitRange.kind` 新增 normal/alias；`EditorSurface` 为普通项 underlay 加 `anchor` 类；V12 CSS `.underlay-box.hit.anchor` 琥珀色高亮；普通项不再有 focus 蓝底。`hitSummary` 在无别名聚焦时显示“锚点 N 处高亮 · 右键替换”。
- **右键菜单**：V12 新增 `.v12-context-menu`（app 内、fixed、role=menu）。editor contextmenu 通过 `hitTestMatchAtPoint` 找到命中；菜单列出 `item.targets` 中不等于当前文本的锚点（别名也可用同机制列出候选）；`context-replace` 发 `choose-candidate`；支持 Esc/点外关闭；点击后焦点回编辑区。锚点自身若只有自身一个 target 且当前文本等于它，则无菜单（无操作）；普通锚点与别名组均可右键。
- **候选隐藏**：V12 候选面板无别名命中时显示“暂无别名候选”；`fetchHint`/行内 hint 只为别名显示；普通锚点只高亮、无候选/hint。
- **GUI 适配**：`replacementConfigEditor` 读取时普通项按每个锚点词拆分为独立项（无候选，仅原始中文词），别名仍一组含 targets；写回普通项只存 source 词到扁平 `replacements`，忽略普通项候选（避免误导）；别名写 `aliases`；provider 普通项隐藏候选输入框，仅别名显示候选循环输入；注释与帮助文案更新（普通=锚点右键替换，别名=候选/气泡）。
- **测试**：新增 V12 scenario 第 18 族 `ordinary-anchors-highlight-homophones-and-right-click-replace`：canonical 配置 `replacements:["张三","李四","王五"], aliases:{他:["他","她","它"]}`；输入 `张叁李肆他` 验证两个锚点高亮、候选面板仅别名候选（她/它）、右键张叁→张三、右键李肆→李四。同步更新既有 V12 smoke/scenarios（把普通候选点击改为锚点右键；hover 用例改为别名 hover；候选溢出改用别名；Tab 场景 Backspace 后无别名候选、Esc 退出，再输入新别名测试 Enter/Esc）。新增 kernel 单测 `getAliasCandidateQueue` 排除普通锚点。`pnpm typecheck` 通过；`pnpm test` **16 文件 / 330 tests** 通过；`pnpm scenario:v12` 通过（**18 族**）；`smoke:v12`、`adversarial:v12`（6 族）、`pnpm smoke:vscode`（host next/legacy + Webview）通过。VSIX 打包/安装 **约624.1KB**（需重载 VS Code 窗口）。
- 说明：普通锚点右键替换后不会立即重新扫描新文本，因此替换后的锚点文本通常要等下一次输入/编辑才会重新高亮（既有内核 applyMatchReplacement 不触发 rescan；本轮未改变）。若希望替换后立刻重新高亮，可后续调整。

### 22.25 Round 22：真实用户工作流 + 恶意输入测试，以及暴露出的输入缺陷修复

- 新增 `scripts/v12-real-usage-e2e.mjs`（`pnpm usage:v12`，5 条真实工作流）：校读文章锚点（账号/截止/其他 + 他）、仅 Tab 候选替换代词、剪贴板多行粘贴后原位修复、别名气泡与锚点并排编辑、普通英文/数字/标点输入不被锚点干扰。
- 新增 `scripts/v12-hostile-e2e.mjs`（`pnpm hostile:v12`，10 条恶意/破坏性场景）：XSS HTML 载荷（锚点/候选/气泡/菜单）、坏配置原子回滚、右键无操作、重叠前缀最长匹配、自指别名/空候选安全 no-op、面板焦点被外部夺走、菜单打开时撤销、同步连点气泡、1200 字/800 hits 大文章、正则元字符锚点。每项打印 PASS/FAIL 及原因；最终 10/10 通过。完整评估表见 `TEST_EVALUATION_V12.md`。
- **真实缺陷 1（多行粘贴）**：`handlePaste` 之前直接把 `\r\n?` 规范为 `\n` 后 adopt，导致内核 text 出现帧内换行而 contenteditable innerText 吞掉换行；违反单行帧契约。修复：连续 `\n+` 折叠为一个空格后 adopt（`v12Ui.ts handlePaste`）。真实 ClipboardEvent 粘贴场景验证。
- **真实缺陷 2（空格后单词错位）**：非组合态输入 `Hello` + Space + `world` 时，Space 经 kernel 渲染为尾部 gap；下一次原生 input 在 contenteditable 的 gap 中把 `world` 插到了空格前，内核结果 `"Helloworld "`。修复：`handleKeyDown` 默认分支对非组合态（函数顶部已 early-return isComposing/keyCode229）、无 Ctrl/Alt/Meta 且 `key.length===1` 的可打印键 `preventDefault` 后派发 `insert-text`（Space 仍走 press-space）；不再让浏览器原生修改分段 DOM。IME 组合路径不变，但物理 IME 仍需实机复验。副作用：文本键入撤销每字符一步。
- **真实缺陷 3（陈旧右键菜单）**：菜单开启后撤销/输入会导致旧菜单仍显示已过期 match 操作；且简单“任何 view 更新都关菜单”会被右键自身 selectionchange 立刻关闭。最终实现 `contextMenuSignature = [id,text,kind,targets].join`；`handleView` 仅在目标不存在或签名变化时关闭菜单；右键自身同步保留菜单，undo/文本/配置变化则关闭。右键菜单仍在无不同目标时不打开。
- **测试断言自身修正（非产品缺陷）**：XSS 元素计数限制 `.v12-root`（排除 Vite 注入的 dev script）；坏配置原子性用 `runtime.config.items.length`（StateCard 无 itemCount）；撤销粒度按每字符更新。
- **回归**：`pnpm typecheck`；`pnpm test` 16 文件/330 tests；`pnpm scenario:v12` 18 族；`smoke:v12`；`adversarial:v12` 6 族；`pnpm smoke:vscode` host next/legacy + Webview；`usage:v12` 5/5；`hostile:v12` 10/10（大文章 settle ~2.46s）；全部通过。VSIX 重新打包/安装约 624.35KB（需重载窗口）。
- 未覆盖：物理 IME 自动验证、超大规模性能上限、真实 VS Code 中第二侧栏视图点击；右键替换后不立即 rescan 的既有行为未改。

### 22.26 Round 23：Alt+Backspace 删除当前字符左侧字符；气泡新需求待澄清

- 用户询问 Alt+Bksp 是否占用：本工具此前未占用（V12 alt 分支仅处理 Alt+↑/↓，其余放行；OS/VS Code 原生是否有绑定需实机确认）。
- 已实现 `StateRuntime.deleteLeftNeighborCharacter`：普通模式、折叠光标且位于 grapheme 边界时，删除“光标左侧当前字符”的左侧一个 grapheme；例 `魍魉| → 魉|`（删魍留魉）。E 模式、高谬 fence/window/tailSentinel、选区、非边界光标、不足两个左侧 grapheme 均安全 no-op；一次 undo/redo。使用 `graphemeBoundaries`/previous boundary，支持 emoji grapheme。新增 KernelCommand `delete-left-neighbor`、桥接、V12 alt 分支 `event.key==="Backspace" && !shiftKey` preventDefault+stopPropagation 后派发；帮助文案补充。新增 `tests/delete-left-neighbor.test.ts`（4 tests）与 usage 第 6 条真实流程。
- 验证：`pnpm typecheck`；`pnpm test` 17 文件/334 tests；`pnpm usage:v12` 6/6；`scenario:v12` 18 族；`smoke:v12`；`adversarial:v12` 6 族；`pnpm smoke:vscode` host next/legacy + Webview；VSIX 重新打包/安装约 625.13KB（需重载窗口）。物理 Alt+Bksp 实机与 IME 仍需用户确认。
- 用户新提出但**尚未实现**的气泡/配置需求：无自动时限；横向自由、竖向最多三行；气泡宽度跟随目标文字长度、可指定颜色；拖到垃圾桶决定是否生效（移除面板）；仅面板上气泡内的替换项生效；普通锚点也可作为气泡放进面板；询问 JSON 数组中间单行注释 → 标准 JSON 不支持、当前解析器严格 JSON.parse 会拒绝；可改 JSONC（建议 jsonc-parser 保注释），需确认 GUI 保存如何保留注释。
- 待用户确认：气泡初始放置/激活规则（是否所有配置项默认上屏；垃圾桶移除后如何重新启用）；普通锚点气泡点击行为；颜色存储位置（配置项对象 vs 工作区 bubble 元数据）；三行的行内 x 定位/吸附；ta/旧配置迁移；JSONC 与 GUI 保存规则。当前代码尚未改为“仅面板气泡生效”。

### 22.27 Round 24：创建基线 tag，开始 Bubble V2 后端基础（未完成 UI/自动替换）

- 已在提交 f22c8e5 创建并推送 annotated tag `v12-pre-bubble-panel-v2`（实现前基线）。
- 已完成后端第一阶段：
  - 安装 `jsonc-parser@3.3.1`；`parseReplacementConfig(string)` 用 JSONC parse，允许 `//` 注释与尾随逗号（注释仅备注）。
  - 新原始配置前缀：`#_` = 停用+隐式（唯一合法停用隐式写法）、`_` = 启用隐式、`#` = 停用显式、无前缀 = 启用显式；非法组合报错。`ReplacementItem` 增 `anchors`（普通锚逐项 enabled/implicit）及 `enabled/implicit`（别名）；`ReplacementConfig.managedActivation` 标识新格式。旧拼音键配置仍走 legacy 始终生效，不破坏既有测试。
  - `RuntimeSettings` 增 `bubbleLayout`（identity -> {row 0..2,x,color?}）、`implicitMatchesEnabled`（默认 true）、`highMissAutoReplaceEnabled`（默认 true）。`StateRuntime.rescan` 对 managed 配置过滤：普通锚 enabled 且 (面板气泡存在 || implicit&&隐式总开关)；别名 enabled 且同条件；面板锚点在同拼音组排序中优先置顶。新增 `getBubbleEntries`、setBubbleLayout/setImplicitMatchesEnabled/setHighMissAutoReplaceEnabled；KernelCommand/StateCard/StateView/SessionState 投影增字段。
  - `workspaceUiConfig` 增 `bubbleLayout`、`implicitMatchesEnabled`、`highMissAutoReplaceEnabled`、`bubblePanelInitialized` 默认/解析/保存；`saveWorkspaceBubbleState`；StateSessionHost onBubbleStateChange 写回；extension reloadUiConfig 应用；settings 旧视图保存时保留新字段（避免擦掉）。
  - `replacementConfigEditor` 读写带 enabled/implicit 的标志和前缀；provider 条目增启用/隐式复选框（"显示在功能面板气泡"仍是旧 pinnedAliases 逻辑）。新增 `tests/bubble-v2-backend.test.ts`；更新 workspace-ui-config/replacement-editor 测试。
- 验证：`pnpm typecheck` 通过；`pnpm test` **18 文件 / 338 tests** 通过。**未打包安装新 VSIX**（避免半成品停用现有 canonical 配置的生效；上一已安装 VSIX 仍为 f22c8e5 附近版本）。
- 尚未实现（后续）：V12 进阶三行气泡面板/自由横向拖动/垃圾桶前缀写回/颜色/下划线/唯一拼音校验报错；工作区初始化一次放置代词气泡并在进阶隐藏旧按钮；高谬窗口结束自动替换 hook + 右键撤销；JSONC 注释保留式 GUI 写回；旧 pinnedAliases/ta 与新 bubble 体系衔接；真实 VS Code smoke/新 VSIX。

### 22.28 Goal round 1–3：Bubble V2 面板、高谬自动替换与右键撤销落地中

- V12 新气泡系统（managedActivation 配置）：进阶模式渲染 `.v12-bubble-panel`，三行（row0 top0 / row1 top22 / row2 top44），第二三行间红色分割线；horizontal free x (px) + 纵向吸附三行；持久化 bubbleLayout {row,x,color?}；普通锚气泡文本下划线；颜色 input type=color；同拼音多气泡在 UI 直接显示错误并隐藏冲突气泡；拖到垃圾桶发 `set-bubble-entry-enabled`，运行内存下设为 disabled，host 回调重写替换配置前缀（当前写回仍会丢 JSONC 注释，后续需保留式编辑）；拖到其他行/横向位置发 `set-bubble-layout`。新手模式隐藏所有通用气泡/旧 alias tray（managed）；进阶隐藏旧专用他按钮；代词气泡初始化一次（extension 启动时若未 initialized，则找 enabled alias 他，默认 row0 x8，写回 bubblePanelInitialized=true）。
- 新鼠标拖动为自研 Pointer Events（非 SortableJS；旧 legacy alias tray 继续使用 SortableJS 以保旧测试）；右键任意 `.v12-bubble` 触发 `undo-last-auto-replacement` 命令；键盘激活仍保持旧流程。
- 高谬自动替换：新增 `StateRuntime.autoReplaceInWindow`，由 stateHandlers windowFenceControlHandler 的 Space 正常结束分支在 `finalizeFence(false)` 前调用；只对 `bubbleLayout` row===2 且 enabled 的气泡（普通锚点目标=anchor text；别名目标=当前默认词）替换窗口内所有匹配命中；autoBatch 抑制内层 applyMatchReplacement 的逐条历史；外层 dispatch 记录一次 undo，undoAutoFlags 标记 auto-replacement 历史；`undoLastAutoReplacement` 仅当 top flag 为 true 时执行 undo（A 方案）；Enter/finalizeFence 不调用 autoReplace。工作区/运行时 highMissAutoReplaceEnabled 默认 true；settings 表单新增控制项。
- 生效/优先级：新 managed 配置 bare = explicit enabled；`_` implicit enabled；`#` disabled explicit；`#_` disabled implicit；`implicitMatchesEnabled` 总开关默认 true；`getBubbleEntries` 投影供 UI；runtime rescan 过滤非激活并 bubble anchor 置顶；host onBubbleStateChange 保存 workspace config；settings 旧表单保存保留 bubbleLayout 等字段；新增 workspace 配置字段/解析。
- 左侧替换配置 GUI：条目新增启用/隐式复选框与前缀读写；pinned checkbox 对 managed bubbleLayout 进行“上屏/取下”映射（新上屏默认 row0，x 递增）；default GUI 普通项在 JS 里新建时 implicit 暂需手动勾选（自动默认写 _ 仍待补）。
- 新增测试：`tests/bubble-v2-backend.test.ts`、`tests/high-miss-auto-replace.test.ts`、`scripts/v12-bubble-v2-e2e.mjs`（`pnpm bubble:v12`）、`scripts/v12-auto-replace-e2e.mjs`（`pnpm auto:v12`）；更新 usage/hostile/scenario 使用新前缀配置；本地全过：typecheck；tests 19 文件/342；scenario 18 族；smoke；adversarial；usage 6；hostile 10；bubble:v12；auto:v12。真实 VS Code smoke/VSIX 尚未重新打包安装。
- 待完成：JSONC 注释保留式写回（当前 GUI/垃圾桶重写丢注释）；GUI 新普通项自动显式 `_` 维护；真实 VS Code smoke + VSIX；部分 legacy 边界/`pinnedAliases` 与 bubbleLayout 迁移；自动替换仍基于当前 this.matches（未在 hook 内重新 scan；有测试覆盖 Space 正常流程）；高谬自动化右键 A 后续编辑安全已由 E2E 覆盖。

### 22.29 Goal round 4：收尾 Bubble V2

- JSONC 注释保留：`replacementConfigEditor` 对含注释的 canonical 配置使用 jsonc-parser 结构化 modify/applyEdits，改值/改前缀/改别名键/增删条目时保留注释；无注释文件仍使用 4-per-line 可读格式化；新增单测覆盖注释保留、别名键前缀切换、追加普通项。
- GUI 新建普通项默认隐式复选框勾选（自动写 `_` 前缀）；已有显式条目保持显式。
- 扩展宿主：resolved jsonc-parser ESM bundle 修复 (build-extension.mjs mainFields ["module","main"])；真实 VS Code host next/legacy + Webview smoke 通过。
- 元数据对账：extension 在替换配置重载后 `reconcileWorkspaceBubbleMetadata` 清理已从配置删除的 bubbleLayout/aliasDefaults；垃圾桶前缀停用条目仍在配置中，身份保留，元数据不清理。
- settings 表单新增 implicitMatchesEnabled / highMissAutoReplaceEnabled 开关（defaults 填入也包含）。
- 最终验证：pnpm typecheck；pnpm test 19 文件 / 343 tests；浏览器 bubble/auto/usage/hostile/scenario 通过；pnpm smoke:vscode 通过。VSIX 重新打包/安装后需重载 VS Code 窗口。
