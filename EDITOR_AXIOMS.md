# 输入栈编辑器公理（Editor Consensus Axioms）

> ** 晚更新**：编辑器/按键的最终规范已冻结在 [CONTRACT_V2.md](CONTRACT_V2.md)，讨论过程见 [MEETING_NOTES_EDITOR_V2.md](MEETING_NOTES_EDITOR_V2.md)。本文保留编辑器的设计原则与历史推理；其中关于**双击 token、Ctrl+Shift 选区/翻转、Alt 抓取、gap 模型、Shift 在 Token 模式的选择**等旧条目已被 CONTRACT_V2 取代，冲突时以 CONTRACT_V2 为准。

状态：**设计原则/历史草案**（v2；键位以 CONTRACT_V2 为准）
依据：红队审计（[ADVERSARIAL_REVIEW.md](ADVERSARIAL_REVIEW.md)）+  与用户逐条确认的方向。
范围：普通模式/新手默认体验；Token 模式、高谬模式、高谬围栏/window、候选替换、Alt Token 抓取、行移动等为其上的可关闭功能层。

> 一句话：**默认让用户认为它是一个普通文本编辑器；唯一需要先学的新定义是 Enter 出栈。其它重定义默认关闭、逐步披露、始终可见。**

---

## 1. 用户只需先学三件事

1. 我在这里输入文字；
2. 方向键按**实际字符族**移动，输入就是插入，Backspace/Delete 按字符删；
3. **Enter 是出栈**（提交帧并清空）；干净帧尾一次 Enter 即可。

除此之外的 token、Alt 抓取、粗/细跳、高谬、候选、热键，都属于“打开后才需要学”的层。

---

## 2. 公理

### E0 最小惊讶 / 默认编辑器共识

默认体验遵循现代文本编辑器共识：字符输入、方向键移动、Shift 选字符、Backspace/Delete、Ctrl+Z/Y、Ctrl+A/C/V、Home/End、鼠标点击定位、选区内输入替换选区。例外必须列在本公理中，且显式可见。

**测试**：默认配置下，用户不需要知道 token/gap/protection/高谬 也能完成“输入一句话 → 修改单字 → 删除一个标点 → Enter 出栈”。

### E1 字符族是唯一默认移动/删除单位

- ←/→、Shift+←/→、Backspace/Delete、Home/End 落点全部对齐 **Unicode grapheme cluster（字素簇）**。
- 用户不需要维护组合字符边界：`😀`、`👨‍👩‍👧‍👦`、`e`+组合重音都是一个单位。
- ←/→ 对称可逆：`→` 后 `←` 回到原位（边界除外）；Shift 使用与普通移动相同的单位。
- 不再有默认的 ←4/→1、E 内逐字/T 内跳 token 的隐藏切换。

**待实现**：`Intl.Segmenter` grapheme 引擎替换当前 code-point 边界；cursor/selection 永远是字素边界。
**测试**：家庭 emoji、ZWJ、组合音标、中文、全角标点在移动/删除/撤销/选区/鼠标点击下不拆分。

### E2 输入即插入，不是替换

普通输入永远在光标处插入；只有存在选区或显式调用“替换/候选”才替换整段。`entryReplaceEnabled`（token 首输入替换）在新手模式关闭，仅作为高级功能显式开启。

**测试**：光标停在任意 token 首/尾/内部直接输入，旧文本保留；选区内输入才替换选区。

### E3 默认删除是字符级，token 删除是功能

新手模式 Backspace/Delete 按字符族删一个单位。`token-boundary` / `range-overwrite` 属于高级 Backspace 套件；切换必须可见，且不得依赖隐藏的 E/T 状态。

**测试**：默认 Backspace 只删一个 grapheme；在标点前后不会意外删整词；切到 token 套件时状态可见。

### E4 视觉完整保留，但新手不执行 token 操作

- 新手模式**保留完整 token 视觉逻辑**：下划线、尾部四个受保护字的特殊显示、Token 边界都可见。
- 但新手模式下方向键/输入/删除/选择**不对 token 执行任何动作**（默认字符模式；Token 移动/抓取通过 Ctrl/Ctrl+Shift 或切换 Token 模式显式发生）；视觉是 Token 概念的预览，不是当前默认操作单位。
- 因为视觉单位与实际字符单位不同，界面必须有明确说明（状态/图例/模式徽标），不得让用户误以为方向键按 token 跳。

**测试**：新手模式截图/状态中下划线和保护四字仍在；方向键逐字走，输入不替换 token，BS 不删 token；状态明确显示当前为字符模式。

### E5 渐进披露：重定义默认关闭、独立开关、工作区配置

- 新手模式是一套**工作区配置预设**：写入当前工作区 `.vscode/text-creation-input-stack.json`（与旧 `.vscode/text-input-stack.json` 候选替换配置分开）。
- 预设给出推荐首选项；具体功能有独立开关，可覆盖预设；配置文件可编辑、可迁移。
- 默认关闭/默认不启用：粗/细跳、token 首替换、token-boundary 删除、高谬模式、Y1/范围覆写/窗口、候选替换主动操作、Alt Token 抓取、gap 特殊 token 实体化、数字/F 热键干扰普通输入。
- 设置界面计划注册在左侧扩展栏视图。

**测试**：新工作区首次打开生成默认配置；改配置后行为对应变化；关闭所有高级开关后只剩编辑器共识 + Enter。

### E6 模式维度与键位分层

两条独立模式轴：

| 维度 | 取值 | 默认（新手） |
|---|---|---|
| 编辑单位 | 字符 / Token | 字符 |
| 错误模式 | 普通 / 高谬 | 普通 |

- **↑/↓ 不再做模式切换，也不再用于候选选择/确认**；保留给未来“非空行文本压栈/行移动/多行导航”，当前版本不赋予模式切换职责。
- **数字键放弃热键方案**：0–9 就是字面数字。
- **主操作：Ctrl 翻转当前模式粒度，全部在 Webview 本地处理，不需要宿主 keybinding / 全局重绑定**：

| 当前模式 | ← / → | Ctrl+← / Ctrl+→ | Shift+← / Shift+→ | Ctrl+Shift+← / Ctrl+Shift+→ |
|---|---|---|---|---|
| **字符模式（默认）** | 字符族移动 | **Token 移动** | 字符族选择 | **Token 抓取/选择** |
| **Token 模式** | **Token 移动**（默认 1 token，左右对称） | **字符族移动** | **Token 抓取/选择** | 字符族选择 |

- 规则：**Ctrl 永远翻转到当前模式的相反粒度**；Shift 跟随对应粒度；双击 token 在两种模式下都选择整个 token；Home/End 帧首帧尾；Ctrl+Z/Y、Ctrl+A/C/V 等保持编辑器共识；Enter 是唯一核心新定义。
- Token 模式也拥有纯键盘字符级移动/选择（Ctrl / Ctrl+Shift）；字符模式也拥有 Token 移动/抓取（Ctrl / Ctrl+Shift）；不必为另一种粒度退出模式。
- **占用 Ctrl+Shift+←/→ 并排除原生干扰**：原生按词选择只认空格、不认中文标点/中文词间距，对中文创作几乎无用；Ctrl+←/→/Ctrl+Shift+←/→ 实测宿主不拦截且用户实测原生有效。实现必须在 `ctrl` 早退之前拦截，`preventDefault` + `stopPropagation`，阻止原生按词移动/选择及 selectionchange 回灌；IME composing 时不处理。
- Token 模式只翻转移动/选区的默认粒度；Backspace/Delete、输入替换等仍由独立可见的套件/开关控制，不随模式暗改。
- **F 键只是可选加速键，不是新手必须记忆的操作**（可见模式控件/菜单、候选卡点击/聚焦是主入口）：

| 键 | 动作 |
|---|---|
| F2 | 字符 ↔ Token 模式（也可点击可见控件） |
| F3 | 普通 ↔ 高谬（也可点击可见控件） |
| F4 / Shift+F4 | 选下一个 / 上一个候选（也可点击候选卡） |
| F7 | 确认替换（也可点击候选卡） |
| F8 | 粗/细跳功能独立开关（默认关；也可在设置面板开） |

- ** 真实 VS Code 1.151.1 隔离宿主实测**（`pnpm keys:probe`）：Webview 聚焦时 F2/F3/F4/F7/F8 与 Shift+F4 抵达 Webview，无宿主 UI 变化；F1 打开命令面板、F6 移动焦点（不采用）；F5/F9–F12 是调试/断点/全屏/定义/浏览器刷新等风险键（不采用）。Ctrl+←/→ 与 Ctrl+Shift+←/→ 也抵达 Webview，无宿主 UI 变化（见 [KEY_AVAILABILITY.md](KEY_AVAILABILITY.md)）。
- **Shift+W/A/S/D** 不采用：微软拼音的 Shift 中英文切换高于应用；右 Shift 不假设可绕过；且会输入大写字母。右 Alt 待物理验证但当前不用。详见 [KEY_AVAILABILITY.md](KEY_AVAILABILITY.md)。

**测试**：字符模式 / Token 模式下四组方向键（plain、Ctrl、Shift、Ctrl+Shift）分别按上表工作；含空格/英文/中文/标点文本下 Ctrl+Shift+←/→ 只产生我们的 token 选区，不触发原生按词选择/额外 selectionchange；切模式不清 undo、不暗改删除/输入。

### E7 Token 抓取、Alt 与右侧修饰键（当前均非默认）

- 主 Token 抓取/选择：字符模式为 **Ctrl+Shift+←/→**，Token 模式为 **Shift+←/→**；双击 token 两种模式都选择整个 token。
- **Alt+A / Alt+D**：宿主实测空闲，但最终方案**不占用**；留给未来其他方向性操作，当前用不上。帮助/图例要告诉用户：“Alt+A/D 未被本工具占用，暂时无作用，可留给未来方向性操作”，且不假设中文用户知道它们。**Alt+S 已被 VS Code 菜单占用**，不可凑 Alt+WASD。
- Alt+←/→ 同样不绑定；若未来要用，只能核心外焦点作用域 host keybinding（见 E13），不要求全局重绑。
- 右 Shift / 右 Alt：DOM `event.code` 可区分（`ShiftRight`/`AltRight`，`location=2`），但组合键只有布尔 modifier；VS Code keybinding 无可靠左右区分；IME 物理行为未验证；当前均不用。
- 鼠标 Alt+拖动 token 等直接操作留作后续，不进入当前默认。

**测试**：Ctrl/Shift 组合按上表实现；双击选择 token；Alt+A/D 无应用动作且帮助注明保留；Alt+S 不触发扩展；右 Shift/右 Alt 不绑定；普通编辑器/终端焦点下 Ctrl+←/→、Ctrl+Shift+←/→ 恢复 VS Code 行为。

### E8 Gap：当前仅分析，不是硬边界；下版本再实体化

- 当前版本：**空 gap 完全不可见**；非空 gap 只是 token 边界/文本分析中的概念，**没有实际个体 token**；不把标点当硬性句子边界，不做特殊吸附/停靠/删除处理。
- 标点/分隔符可用于文本分析（如短句、逻辑分割），但分析结果当前不改变基本编辑行为。
- 普通字符方向键自然经过所有标点/空格；不存在 gap 鼠标专属位置。
- 下一个版本再把 gap 作为**特殊 token**实体化；保留其作为短句/逻辑边界吸附载体的特殊性；届时再定义边界集合、分组、吸附动作与测试。
- “他们都算”指分析层可识别所有标点分隔符；不等于当前版本把 gap 当边界实体或硬约束。

**测试**：默认方向键可逐字符经过 `，。！？、；：` 和多符号 gap；空 gap 不产生容器/token；当前没有因 gap 产生的特殊吸附；下版本特殊 token 再补专门测试。

### E9 撤销/重做跨模式保留

- 模式切换（字符↔Token、普通↔高谬）、套件切换、F 键动作、显示切换**不得清空 undo/redo**。
- 撤销恢复文本、光标、选区、容器、保护投影及必要模式状态。
- 任何破坏性操作可撤销，或明确提示不可撤销并确认。

**测试**：编辑 → 切高谬/切 Token/再切回 → Ctrl+Z 仍能撤销编辑；redo 一致；切换后有可见状态但无历史丢失。

### E10 Enter 是唯一核心例外；帧内不再允许换行

- 帧是单行：**不实现 Ctrl+Enter 帧内换行**（放弃）；输入/粘贴不得在帧内静默产生换行。
- 干净帧尾 Enter：一次出栈，提交内容并清空帧。
- 空帧 Enter：向目标写入换行（这是目标文本换行，不是帧内换行）。
- 非帧尾 Enter：只回到帧尾，不提交；有选区时 Enter 先处理选区/回尾，不提交。
- 高谬 open fence/window：第一次 Enter 关闭/结算围栏，第二次 Enter 才提交；属于高级范围，且状态/光标颜色可见。
- “围栏先提交有明确的跳过窗口期定义”：保留该定义；是否不提交可由光标颜色判断；光标颜色/状态进入图例与测试。
- 未来将允许用户移动行/将非空行文本压栈：行/帧关系另行定义；↑/↓ 留给该能力，不再被模式切换占用。

**测试**：帧内无法产生换行（输入、粘贴、IME、撤销/重做）；干净帧尾一次 Enter 提交；空帧写 `\n`；非帧尾只回尾；高谬两步；选区不误提交。

### E11 状态可见：面板指示灯 + 光标颜色 + 设置视图

- 面板放行为模式指示灯，不限于：编辑模式（字符/Token）、错误模式（普通/高谬）、Backspace 套件、新手/预设、粗/细跳开关、高谬围栏/window、跳过窗口期、提交 pending/目标不可用、Alt Token 抓取可用性、候选队列等。
- 光标颜色是状态的一部分：例如围栏/是否不提交/高谬等；必须有图例。
- 设置/首选项放在左侧扩展栏视图（像其他扩展）；工作区配置文件同步这些设置。
- 用户不需要记忆隐藏状态；模式灯与按键行为必须一致。

**测试**：每种模式/状态切换后指示灯和光标颜色同步；状态卡片字段与 UI 一致；图例存在。

### E12 新工作区配置（`.vscode/text-creation-input-stack.json`）

建议结构（待实现时冻结；与 `.vscode/text-input-stack.json` 的候选替换配置分开）：

```json
{
  "profile": "novice",
  "recommended": {
    "editMode": "character",
    "errorMode": "normal",
    "backspaceSuite": "character",
    "entryReplaceEnabled": false,
    "coarseJump": false,
    "gapMode": "analysis-only"
  },
  "overrides": {
    "coarseJump": false
  }
}
```

- `recommended` 是新手模式推荐首选项；`overrides` 是用户独立开关覆盖。
- 新工作区默认写入；读取失败/缺失时回退安全默认（字符/普通/字符删除/不替换）。
- 后续左侧视图读写该文件；与 VS Code `.vscode/settings.json` 的扩展设置（configPath/stateCardPath/kernel）互补。

### E13 键位重绑定的现实约束

- VS Code 原生键位绑定是**用户级**（Keyboard Shortcuts / `keybindings.json`）；工作区 `.vscode/settings.json` 不是任意按键的 keybinding 文件。
- **默认方案不需要 `contributes.keybindings`，也不需要用户改任何 VS Code 键位**：主操作（←/→、Shift、**Ctrl+←/→**、Ctrl+Shift+←/→，按当前模式翻转粒度；Home/End、Ctrl+Z/Y、A/C/V、Enter、F2/F3/F4/Shift+F4/F7/F8 可选键）全部在输入栈 Webview 的 keydown 内处理。焦点不在输入栈时事件到不了这里，VS Code/浏览器原行为完全不变；天然按焦点/工作区隔离，不在“写代码/创作”间切换。
- **排除原生干扰**：Ctrl+←/→/Ctrl+Shift+←/→ 必须在 `ctrl` 早退之前 intercept；`preventDefault` + `stopPropagation` 阻止原生按词移动/选择及 selectionchange 回灌；因为原生按词选择真实有效（只认空格），不能让它与我们的 token 选区叠加。Alt+A/D 在 Webview 中不绑定、不 preventDefault，保持未占用保留。
- 只有未来可选的 Alt+←/→ 等宿主键才需要扩展 keybinding；若要实现，采用扩展维护的焦点 context（Webview focus/blur → `setContext('textCreationInputStack.webviewFocused')`）限定仅输入栈聚焦时生效，不做全局重绑。实测：无条件 `Shift+F9 -> showCommands` 扩展 keybinding 生效；`when: focusedView == ...` 在 Webview iframe 聚焦时不生效，故不依赖 `focusedView`。Alt 焦点作用域是否能压过 VS Code 默认 Alt 绑定仍待实现后真实 host 验证；压不过就不提供，不影响主方案。
- 工作区 `.vscode/text-creation-input-stack.json` 负责 profile/features 与是否启用该工作区功能；不假装它是 VS Code 原生 keybinding。IME（微软拼音）优先于整个应用，任何扩展 keybinding 也不能越过；Shift+WASD 因此不采用。
- 右 Shift/右 Alt：Webview DOM 的 `event.code`（`ShiftRight`/`AltRight`）可区分；组合键本身只有布尔 modifier，需应用跟踪左右状态。VS Code keybinding/IME 对左右的区分不可靠/未物理验证，默认不用。

**测试**：VS Code 中聚焦输入栈按 Ctrl+←/→、Ctrl+Shift+←/→、F 键只触发本扩展；焦点回到普通编辑器/终端后，Ctrl+←/→ 仍为 VS Code 词移动、F 键恢复 VS Code 功能；无需任何全局重绑；工作区配置只控制功能开关。

### E14 公理可测试

每条公理映射到运行时测试 + scenario E2E + adversarial E2E：

- 字符族移动/删除/撤销一致；
- 输入不删额外文本；
- 默认 Backspace 不删 token；
- `→←` 可逆；
- 模式切换不清 undo；
- 默认 ↑/↓/数字/F 键不改变行为；
- Alt Token 只在聚焦时接管；
- 帧内无换行；
- 所有状态可见、光标颜色有图例。

---

## 3. 功能分层

| 层 | 内容 | 默认 |
|---|---|---|
| L0 新手/日常 | 字符族编辑、输入即插入、字符删除、Enter 出栈、空帧换行、标准选择/复制/撤销；**保留 token 视觉但不生效** | 开 |
| L1 创作/进阶 | Token 模式（plain=Token、Ctrl=字符、Shift=Token 抓取、Ctrl+Shift=字符选择；双击 token）、高谬模式、候选替换、Y1/窗口、粗/细跳、句子分析/未来 gap 特殊 token、行移动；F2/F3/F4/F7/F8 仅作可选加速 | 关（可独立开） |
| L2 调试/专家 | 状态卡片、投影、内部验证、标记覆盖层 | 调试开关 |

原则：**L1 的每个能力都必须有可见状态、独立开关、可撤销/可退出；L0 不需要知道 L1 的存在。**

---

## 4. 当前实现差距与实施顺序

1. **Grapheme 引擎**：替换 code-point 边界；移动、选区、Backspace/Delete、鼠标落点、tokenizer 位置、保护四字计数、撤销恢复统一用字素簇；补家庭 emoji/组合字符测试。
2. **新手预设 + 工作区配置**：`.vscode/text-creation-input-stack.json` 读写；默认 profile novice；`character` 编辑、`character` 删除、`entryReplaceEnabled=false`；与现有 `.vscode/text-input-stack.json` 候选配置分离。
3. **默认行为收口**：新手模式下普通方向键按字符；不 token 首替换；不 token 删除；保留 token 视觉并加“仅视觉/字符模式”提示。
4. **键位层**：移除 ↑/↓ 候选与模式切换；数字恢复字面；**主入口改为 Webview 本地处理**：字符模式 plain=字符/Ctrl=Token、Token 模式 plain=Token/Ctrl=字符，Shift 对应选择；**Ctrl+←/→/Ctrl+Shift+←/→ 在 ctrl 早退前 intercept + preventDefault 排除原生按词移动/选择干扰**；双击 token；F2/F3/F4/Shift+F4/F7/F8 可选加速（已用 `pnpm keys:probe` 在隔离 VS Code 1.151.1 验证 Ctrl+箭头与 F 键可达、宿主无 UI 副作用）；默认不加 `contributes.keybindings`，不做全局重绑；**Alt+A/D 不占用、保留给未来方向性操作**；Alt+arrow/Alt+drag 均不作当前默认。
5. **撤销跨模式**：快照纳入模式/suite/entryReplace 等；移除高谬切换清空历史；回归 adversarial undo 场景。
6. **状态可见**：面板指示灯 + 光标颜色图例；左侧扩展栏设置视图；配置同步。
7. **gap**：当前保持分析-only、无实体 token；下一版本再落特殊 token 与吸附。
8. **行移动/非空行压栈**：后续版本；帧内永久禁止换行；↑/↓ 留给行/栈导航。
9. **红队回归**：更新 adversarial 场景以适配新手默认（不再出现“必须靠 Shift 进 gap/切字符模式”的默认软陷阱），并新增 grapheme/Alt/undo/配置/帧内换行拒绝测试。

---

## 5. 仍需实现时定稿的细节

- F 键可选加速初测为 F2/F3/F4（Shift+F4）/F7/F8；待实现后真实键盘复验；候选标签 A/B/C/D 是否保留。主入口是否还需要 F 键作为默认，由 UI 可见控件/候选卡/模式按钮承担。
- Alt Token 抓取的手势：优先 `Alt+拖动 token`（鼠标直操）；右 Alt/右 Shift 的真实 IME 行为待物理复验；Alt+←/→ 仅作为可选高级方案，不默认。
- 工作区级自定义热键是否由扩展自建映射；VS Code 原生重绑为用户级。
- 多行粘贴：拒绝、规范化还是未来按行压栈（当前不得产生帧内换行）。
- 下版本 gap 特殊 token 的边界分析、分组与吸附动作。
- 顶部/底部面板与左侧扩展栏视图的具体布局。
