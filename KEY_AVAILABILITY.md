# 按键可用性实测（VS Code Host）
脚本：`scripts/key-availability-probe.mjs`（`pnpm keys:probe`）  
环境：VS Code **1.151.1**，隔离临时 user-data / extensions / workspace；扩展以 `--extensionDevelopmentPath` 加载；输入栈正式 Webview 聚焦；默认用户键位（仅一条无关的 `ctrl+alt+k` 用户绑定未带入隔离 profile）；Windows + Edge/Electron。

> 结论先行：**F2、F3、F4、Shift+F4、F7、F8** 实测可抵达 Webview 且未观察到宿主 UI 副作用；**F1、F6** 实测被宿主占用；**F5、F9–F12** 属宿主/浏览器高风险键，不纳入默认。Alt+←/→ 在默认隔离 profile 的合成按键下抵达 Webview，但按你的实际 VS Code 使用习惯/真实键盘仍需重绑定并复验。
>
> **最终方案（ 定稿，见 [KEYBINDING_IMPLEMENTATION_PLAN.md](KEYBINDING_IMPLEMENTATION_PLAN.md)）**：主操作为字符/Token 模式下 **plain 箭头 = 当前模式粒度、Ctrl+箭头 = 翻转粒度、Shift 对应选择**；字符模式 Ctrl+Shift+←/→ = Token 抓取，Token 模式 Ctrl+←/→ = 字符移动；全部 Webview 本地，不注册宿主 keybinding。**占用 Ctrl+Shift+←/→ 并 `preventDefault` 排除原生按词选择干扰**。**Alt+A/D 不占用、留作未来其他方向性操作**（当前用不上；Alt+S 被菜单占用）；Alt+←/→、Shift+WASD、右 Shift/右 Alt 当前均不绑定。

## 实测结果

方法：在真实 VS Code 隔离窗口中打开输入栈 Webview，在 workbench 和 Webview 两层注入 capture 阶段 `keydown` 监听；`page.keyboard.press` 发送按键；记录 Webview 是否收到、workbench 是否收到、`defaultPrevented`、活动标签页、命令面板/查找/调试条/通知/对话框/窗口外框尺寸/焦点元素变化。每个键测试前重新聚焦 Webview；测试后清理弹层。

| 键 | Webview 收到 | 观察到的宿主/UI 副作用 | 结论 |
|---|---|---|---|
| **F2** | 是 | 无 | **可用**：字符/Token |
| **F3** | 是 | 无 | **可用**：普通/高谬 |
| **F4** | 是 | 无 | **可用**：选下一个候选 |
| **Shift+F4** | 是 | 无 | **可用**：选上一个候选（候选操作配套） |
| **F7** | 是 | 无 | **可用**：确认替换 |
| **F8** | 是 | 无 | **可用**：粗/细跳开关 |
| F1 | 是 | 命令面板弹出（`quickInput=true`，焦点变 input） | **不可用/不采用**：VS Code 帮助命令面板 |
| F5 | 是 | 空调试会话中无可见变化 | **不采用**：VS Code 启动调试 / 浏览器刷新，真实会话风险高 |
| F6 | 是 | 焦点元素变为 `native-edit-context` | **不采用**：宿主焦点切换行为 |
| F9 | 是 | 空调试会话中无可见变化 | **不采用**：VS Code 切换断点（调试会话） |
| F10 | 是 | 空调试会话中无可见变化 | **不采用**：VS Code 单步跳过（调试会话） |
| F11 | 是 | 合成测试未改变窗口外框 | **不采用**：VS Code 全屏/浏览器全屏，真实键盘可能触发 |
| F12 | 是 | 合成测试无可见变化 | **不采用**：VS Code 转到定义/DevTools |
| Alt+ArrowLeft | 是（altKey=true） | 默认隔离 profile 中未切换标签; 活动标签仍 `a.txt` | **必须重绑定后再用**（见下） |
| Alt+ArrowRight | 是（altKey=true） | 同上 | **必须重绑定后再用** |
| **Shift+W** | 是（key=W, code=KeyW, shift=true） | 无宿主 UI 副作用；**当前帧文本 `"" → "W"`** | 宿主未占用，但**被大写文本输入占用**（见下） |
| **Shift+A** | 是（key=A, code=KeyA, shift=true） | 无宿主 UI 副作用；**当前帧文本 `"" → "A"`** | 同上 |
| **Shift+S** | 是（key=S, code=KeyS, shift=true） | 无宿主 UI 副作用；**当前帧文本 `"" → "S"`** | 同上 |
| **Shift+D** | 是（key=D, code=KeyD, shift=true） | 无宿主 UI 副作用；**当前帧文本 `"" → "D"`** | 同上 |
| **Ctrl+ArrowLeft** | 是（ctrl=true, key=ArrowLeft） | 无：未切标签/未弹查找/未开命令面板/无焦点变化 | **共识候选**：编辑器词移动；可作 token 移动 |
| **Ctrl+ArrowRight** | 是（ctrl=true, key=ArrowRight） | 无 | **共识候选**：同上 |
| **Ctrl+Shift+ArrowLeft** | 是（ctrl=true, shift=true） | 无 | **共识候选**：按词/token 扩选 |
| **Ctrl+Shift+ArrowRight** | 是（ctrl=true, shift=true） | 无 | **共识候选**：同上 |
| **Esc** | 是（key=Escape, code=Escape, keyCode=27, target=`.editor-content`, defaultPrevented=false） | 本次探针前宿主通知仍显示；按 Esc 后通知被关闭（workbench 层无 keydown 记录，但宿主通知消失） | **Webview 可收到**：可作取消/关闭临时状态的候选键；但 Esc 也可能被宿主用于关闭通知/弹层，不应假定独占；需定义明确语义并保留可见退出方式 |

> Esc 实测见报告 `artifacts/key-availability-*.json`（VS Code 1.151.1 隔离 profile；脚本已加入 `Escape` 探测项）。`webviewSaw=true`、`workbenchSaw=false`，Webview 收到 `keydown Escape`；同时先前遗留的宿主通知在按键后关闭，说明宿主侧仍可能对 Esc 有行为。

## 如何解读“Webview 收到”与“宿主也处理”

- 有些键（例如 F1）虽然 Webview 也收到了 `keydown`，宿主仍同时执行了自己的命令（命令面板弹出）；所以“Webview 收到”不等于安全。
- F5/F9–F12 在本次**无调试会话**的隔离窗口里没有观察到可见动作，不等于它们在真实有调试会话/真实键盘/浏览器中安全。它们是 VS Code 的调试/断点/定义/全屏键，且浏览器开发页的 F5/F11/F12 更危险；因此保守排除。
- F2/F3 在 Webview 聚焦时未触发 VS Code 的 rename/find-next（这些默认只在编辑器文本焦点上下文生效）；真实使用中必须保证焦点在输入栈 Webview，并由扩展 keybinding 作用域限制。
- 本次是 Playwright/CDP 合成按键，可能绕过 Electron 菜单加速键/OS 级快捷键；**F11/F12/F5 的真实键盘行为没有因此得到安全证明**。
- 隔离 profile 未带入你的用户键位（你当前用户 `keybindings.json` 只有一条 `ctrl+alt+k`，与 F 键无关）。真实 VS Code 中若你/其他扩展重绑了这些 F 键，以你的 Keybindings 为准。

## Shift+W/A/S/D：宿主没占用，但文本输入占用

最新一次 `pnpm keys:probe`（报告 `artifacts/key-availability-*.json`）增加了这四个键：

- 四个键都以 `key=W/A/S/D, code=KeyW/KeyA/KeyS/KeyD, shiftKey=true` 抵达输入栈 Webview；
- workbench 没有收到，命令面板/查找/调试条/标签页都没有变化；VS Code 默认没有占用它们；
- **但是当前帧分别插入了大写 `W`、`A`、`S`、`D`**（测试中 `""→"W"` 等，验证后已用 Ctrl+A/Backspace 清掉）。

这意味着：

1. **它们不是“空闲键”**：在文本编辑器里，Shift+W/A/S/D 就是输入大写 W/A/S/D（`WASD`、`Save`、`Add`、`Data` 等词都需要）。如果把它们全局绑定为移动热键，用户将无法在不切输入法/不用 Caps Lock/不粘贴的情况下直接打出这些大写字母。这与“默认是普通编辑器”的公理冲突。
2. 若只把它们做成**可选的“移动模式”键位**（例如某个显式模式开启后 Shift+WASD 才移动，默认关闭），可以避开大写输入冲突；但这是额外学习成本，不应进 L0 默认。
3. **中文输入法风险未测**：Windows 中文输入法/微软拼音中 Shift 常被用于中英文切换，Shift+W/A/S/D 在真实 IME 下可能先切换输入法模式或产生不同事件；Playwright 合成输入不能代表真实 IME，必须在你的真实环境里用物理键盘复验。
4. 因此当前默认仍推荐：**F2/F3/F4/Shift+F4/F7/F8** 做模式与候选；Token 移动用 **Alt+←/→（重绑定）**。Shift+WASD 最多作为可选键位/显式移动模式，不默认占用。

## 右 Shift / 右 Alt 是否区分

最新一次 `pnpm keys:probe` 报告：`artifacts/key-availability-*.json`。在真实 VS Code 1.151.1 Webview 聚焦下：

| 组合 | Webview 收到的关键事件 | 结果 |
|---|---|---|
| RightShift+W | `Shift / ShiftRight / location=2`，随后 `W / KeyW / shift=true` | 抵达，无宿主 UI 副作用；**仍输入大写 `W`** |
| RightShift+A | `Shift / ShiftRight / location=2`，随后 `A / KeyA` | 同上 |
| RightShift+ArrowLeft | `Shift / ShiftRight / location=2`，`ArrowLeft / shift=true` | 抵达，无宿主 UI；选择/移动行为未被抢占（当前是浏览器原生） |
| RightAlt+ArrowLeft | `Alt / AltRight / location=2`，随后 `ArrowLeft / alt=true` | 抵达，无宿主 UI；本次合成环境未触发 AltGr/Ctrl+Alt，也未切标签 |
| RightAlt+ArrowRight | 同上 | 同上 |
| RightAlt+W | `Alt / AltRight / location=2`，随后 `W / KeyW / alt=true` | 抵达，无宿主 UI；**不输入文本**（当前无应用绑定） |

结论：

1. **DOM 事件能区分左右**：修饰键自身的 keydown 有 `event.code = "ShiftRight" / "AltRight"`、`event.location = 2`（左=1）；但后续字母/方向键事件只有 `shiftKey/altKey` 布尔值，**没有左右信息**。应用必须跟踪修饰键 down/up（看 `code`）并维护“右 Shift/右 Alt 是否按下”的状态，失焦时清零。
2. **VS Code 原生 keybinding 语法基本只认 `shift`/`alt`，不认左右**；如果走扩展 keybinding，右 Alt+←/→ 很可能仍被当作 Alt+左/右解析/被宿主占用。**只有 Webview 本地 keydown 能可靠区分左右**（前提交互不经过宿主 keybinding）。
3. **IME 侧仍未解决，且不能只靠 DOM 判断**：
   - 微软拼音的 `English Switch Key=4` 是“Shift”，注册表没有左右之分；右 Shift 很可能同样切换中英文/触发拼音组合，不能假设右 Shift 可绕过 IME；
   - 右 Alt 通常不触发微软拼音的 Shift 切换，看起来有潜力（如 RightAlt+WASD 作为游戏式移动），但真实键盘上右 Alt 是否为 AltGr、系统/输入法是否先处理、在 VS Code 中是否被当成 Alt 菜单等，本会话因 `systemInput=false` **无法用物理键盘/微软拼音验证**；
   - 必须真实物理测试：分别在微软拼音中文/英文模式、英文键盘布局下按 LeftShift+W、RightShift+W、RightAlt+W、LeftAlt+W，记录页面 keydown/composition/input 和 IME 是否切换；未验证前不把右 Shift/右 Alt 设为默认。
4. 因此右 Shift 不是“Shift+WASD 的避风港”；右 Alt+WASD 只能作为待物理验证的可选实验键位，不作为默认。

## 共识键位：Ctrl+←/→ 作为 Token 移动（推荐主方案）

最新实测（同一隔离 VS Code 1.151.1）：

- `Control+ArrowLeft/Right`、`Control+Shift+ArrowLeft/Right` 均抵达 Webview（`ctrl=true`，ArrowLeft/Right），workbench 未收到，未切标签、未弹查找/命令面板，无焦点变化。
- 这正是现代编辑器的 **Ctrl+←/→ = 按词移动** 共识；把“词/token”定义为 tokenizer 的可见 token，用户不需要额外记忆新键，也不占用一个“本来空闲”的 Ctrl 组合。
- 在普通编辑器/终端中，Ctrl+←/→ 仍是 VS Code 词移动；只有输入栈 Webview 聚焦时，我们的 Webview 本地 keydown 把它解释为 token 移动。**不需要全局重绑定、不需要工作区 keybinding、不需要焦点作用域 host keybinding**（至少默认方案如此）。
- 这与 F 键形成对比：F2/F3/F4/F7/F8 是可选加速键，需要 Fn 且非编辑器共识；Ctrl+←/→ 是用户本来就会的词移动，且不需要 Fn。
- 因此建议：**主 token 移动 = Ctrl+←/→，token 选区 = Ctrl+Shift+←/→，双击选择 token；F 键只做可选加速；Shift+WASD/Alt+arrow 不做默认。**

### 关于“Ctrl+Shift+←/→ 实际表现像 Shift+←/→”

用户物理测试发现 Ctrl+Shift+←/→ 当前执行的是 Shift+方向键的选择效果。**这不代表它被宿主占用；相反，这证明组合键到达了页面并执行了浏览器原生默认行为**：

- 实测事件：`ControlLeft (ctrl=true)` → `ShiftLeft (ctrl=true, shift=true)` → `ArrowLeft (ctrl=true, shift=true)`，target 为 `.editor-content`；workbench 没有收到，也没有宿主 UI 变化。
- 当前 `app.ts` 的 `handleKeyDown` 一旦检测到 `ctrl`，只处理 `z/y/b/i/u`，其余 **直接 return，不调用 `preventDefault`**。所以 `Ctrl+Shift+←/→` 落到 Chromium contenteditable 的原生 Shift/词选择，再由现有 selectionchange 同步成我们的选区——看起来像“Ctrl 被忽略了”，其实是**应用还没接管**。
- 修复方式：把 Ctrl+←/→ 与 Ctrl+Shift+←/→ 的判断放到 `ctrl` 分支返回之前（或先做统一键表匹配），对匹配的组合 `event.preventDefault` + `stopPropagation`，dispatch token 移动/选区；这样原生 Shift 选区不会再发生，结果才是 token 选区。
- 结论：**Ctrl+←/→ 和 Ctrl+Shift+←/→ 在 VS Code Webview 聚焦时都是宿主空闲、可被应用接管的**；目前看到的 Shift 效果只是默认回退，不是占用。

## Alt+A / Alt+D（以及 Alt+W/S）

最新一次 `pnpm keys:probe` 报告：`artifacts/key-availability-*.json`。VS Code 1.151.1 隔离宿主、输入栈 Webview 聚焦：

| 组合 | Webview 收到 | 宿主/UI 副作用 | 当前帧文本 | 结论 |
|---|---|---|---|---|
| **Alt+A** | 是（AltLeft 后 `A/KeyA, alt=true`） | 无：无菜单、无命令面板、无切标签、无查找/调试/通知 | 不变（不输入文本） | **宿主侧空闲** |
| **Alt+D** | 是（AltLeft 后 `D/KeyD, alt=true`） | 同上 | 不变 | **宿主侧空闲** |
| Alt+W | 是（`W/KeyW, alt=true`） | 无 | 不变 | 空闲 |
| **Alt+S** | 是，但 | **打开 VS Code 菜单**（`menu=true`，焦点 `action-menu-item`） | 不变 | **被占用，不能用作热键** |
| Alt+←/→ | 是 | 默认隔离 profile 中未切标签 | 不变 | 需重绑/焦点作用域，不作主方案 |
| Ctrl+←/→、Ctrl+Shift+←/→ | 是 | 无 | 不变 | 共识主方案（见前） |

结论：

- **Alt+A、Alt+D 在 VS Code Webview 聚焦时是空闲的**（实测无宿主副作用、不输入字符）；Alt+W 也空闲；**Alt+S 被 VS Code 菜单占用**，所以不能把 Alt+WASD 四个当完整一组。
- Alt+A/D 不经过微软拼音的 Shift 切换，且不需要 Fn，作为**可选的游戏式 Token 左/右移动**很合适；但 `Alt+S` 已被占，不能做 Alt+WASD 全组；`Alt+D` 在独立 Edge/Chrome 中通常是“聚焦地址栏”，浏览器开发页不自带 VS Code host 的隔离，不能用；产品目标 VS Code Webview 下实测可用。
- 仍需真实物理键盘 + 微软拼音复验：Alt 单独按下/松开是否会激活菜单栏、Alt+A/D 是否被 IME/系统菜单拦截、用户真实 profile 是否自定义了这些键；未验证前作为默认关闭的可选键位，不影响 Ctrl+←/→ 主方案。
- 用法建议：**主方案 Ctrl+←/→（共识词移动）**；可选 `Alt+A/D` 作为游戏式左右移动（Webview 本地处理，不注册宿主 keybinding）；Alt+Shift 组合在 Windows 可能切换输入语言，不建议用于选区；选区继续用 Ctrl+Shift+←/→、双击 token 或 Shift+点击。

## 中文输入法优先级：Shift+WASD 为什么不能作为默认

环境检查：当前 Windows 已安装简体中文 + 微软拼音（`zh-Hans-CN`，`InputMethodTips` 指向微软拼音）；微软拼音设置 `HKCU\Software\Microsoft\InputMethod\Settings\CHS` 中 `English Switch Key = 4`，即 Shift 是中英文切换键。你的物理实测也观察到 Shift+WASD 激活了微软拼音；这与上述配置一致。

> 本轮限制：`cua.getCapabilities.systemInput = false`（系统级键鼠输入被禁用），Playwright/CDP 合成事件也无法驱动 Windows TSF/微软拼音。因此本轮**没有**在桌面上用物理键盘重新跑一遍微软拼音；以下“优先级”结论来自你的物理实测、当前 IME 配置、VS Code/Chromium 输入路径与现有 composition 测试，而不是一次伪造的合成 IME 测试。

实际优先级（高 → 低）：

1. **Windows 输入法/语言层（最高）**：Shift 的按下先由微软拼音/TSF 处理；中文模式下 W/A/S/D 进入拼音组合，页面收到的是 composition 事件（`isComposing`、`keyCode 229`/`Process`）；英文模式下 Shift 又先切换中英文。`preventDefault` 发生在 DOM keydown，**无法抢在 TSF 之前**，也无法取消 Shift 的 IME 切换。应用现有的 `handleKeyDown` 在 `event.isComposing || composing || keyCode === 229` 时直接 return，不会把组合字母当热键。
2. **Electron/VS Code 宿主层**：命令面板、焦点切换、调试、全屏等宿主命令；扩展 keybinding 也在这一层之后/之中解析。VS Code/扩展同样不能越过 Windows IME。F1 实测可同时被 Webview 看到并打开命令面板，说明宿主和 Webview 不一定是互斥关系，但 IME 组合期间字母不会变成普通热键。
3. **Webview DOM 层**：页面 `keydown`、`beforeinput`、`input`、`preventDefault`。只有前两层未消费的键才到这里。
4. **应用状态机**（最低）。

因此：

- Shift+WASD 的失败不是“VS Code 某个默认键位冲突”这么简单，而是 **微软拼音高于整个应用**：中文创作时 Shift+WASD 会先切输入法/进入拼音组合，无法作为可靠的移动热键；中/英文状态下行为还会交替变化。
- 它也不适合用全局重绑定解决——那样会破坏写代码时的输入；即使能按工作区重绑，中文 IME 激活时仍会被 IME 抢走。
- **决定：默认不采用 Shift+WASD。** 如果未来真的要做“游戏式移动”，只能作为显式关闭的额外实验键位，并且必须用真实微软拼音+物理键盘复验；当前不进入 L0/L1 默认。

## 焦点作用域、工作区重绑定与不破坏原有工作

你担心的核心是：VS Code 原生键位是用户级的，不能按工作区重绑；如果为了输入栈全局改 F/Alt，就会破坏写代码时的快捷键。

更合适的方案是 **按焦点限定作用域，而不是全局重绑定**：

- **Webview 内直接处理的键**（F2/F3/F4/Shift+F4/F7/F8）：只有焦点在输入栈 Webview 内才会送到我们的 `keydown`；焦点回到普通编辑器时，这些键仍是 VS Code 原来的功能，无需改用户键位，也无需切换配置。
- **必须走宿主命令的键**（例如 Alt+←/→）：不要要求用户全局重绑 Alt；应让扩展贡献 keybinding + 命令，并用 `when` 限定“仅输入栈 Webview 聚焦时”。这样在普通编辑器/终端里 Alt+←/→ 仍是原来的 VS Code 行为，只有创作时在输入栈内才是 Token 移动。
- **工作区级配置**（`.vscode/text-creation-input-stack.json`）控制该工作区是否启用这些绑定/功能；扩展通过 `setContext` 维护自定义 context key，keybinding 的 `when` 同时检查 `textCreationInputStack.webviewFocused` 和该工作区开关。进入别的项目/写代码不需要手动切模式；焦点不在输入栈时全部恢复宿主行为。

本轮实测了 `focusedView` 上下文（临时给扩展加 keybinding，用 `pnpm keys:probe` 同类隔离宿主测试）：

- 无条件 `Shift+F9 -> workbench.action.showCommands` 能触发（命令面板打开），证明扩展 keybinding 正常加载；
- 但 `when: focusedView == 'textCreationInputStack.formalView'`、`focusedView == 'textCreationInputStack'`、`activeWebviewPanelId == ...`、`focusedView =~ /textCreationInputStack/` 在 Webview iframe 聚焦时**都没有触发**。`focusedView` 不适合用来识别 iframe 内的焦点。
- 因此不要依赖 `focusedView`；应使用扩展自己维护的 context key：Webview `focus/blur` → 发消息给扩展 → `setContext('textCreationInputStack.webviewFocused', true/false)`，keybinding `when` 使用该 context key。
- 尚未验证的点：当焦点在输入栈时，带该自定义 context 的 Alt+←/→ 扩展 keybinding 是否能压过 VS Code 的默认 Alt 绑定（需要实现后用真实 host 测试）；如果压不过，不使用 Alt+←/→ 作为默认，也不要求用户全局重绑，改用不会与宿主冲突的键位。

## Alt+←/→：焦点作用域重绑定，不做全局改键

- 你已确认：在你的 VS Code 使用中 Alt+←/→ 有既定“切标签”语义，且多数程序员熟悉；裸 Webview keydown 不能作为可靠绑定。
- 实测在默认隔离 profile + 合成按键下，Alt+←→ 抵达 Webview 且没有切换标签；但这不足以推翻真实键盘/宿主可能先截获或与浏览器历史冲突的风险。
- 实现策略：通过扩展命令 + 受控 keybinding，只在输入栈 Webview 聚焦时接管（使用扩展维护的 `textCreationInputStack.webviewFocused` context key）；**不要求用户全局重绑 Alt**，也不让它在普通编辑器里改变切标签/后退行为。Alt+Shift+←/→ 作为 Token 选区同套处理。
- 需要实现后验证：带自定义 focus context 的 Alt+←/→ 是否压过 VS Code 默认 Alt 绑定；若压不过，就不使用 Alt 作为默认，改用不会冲突的键位，仍不做全局改键。物理键盘复验一次。

## 推荐映射（共识优先）

### 主操作：全部 Webview 本地处理，不需要任何全局/宿主键位绑定

| 手势 | 动作 | 依据 |
|---|---|---|
| ← / → | 按字符族移动 | 编辑器共识 |
| Shift+← / Shift+→ | 按字符族选择 | 编辑器共识 |
| **Ctrl+← / Ctrl+→** | **按 token 移动** | 编辑器“按词移动”共识；实测宿主不拦截 |
| **Ctrl+Shift+← / Ctrl+Shift+→** | **按 token 选择** | 编辑器“按词选择”共识 |
| 双击 token | 选择整个 token | 编辑器双击选词共识 |
| Home / End | 帧首/帧尾 | 编辑器共识（单行帧） |
| Ctrl+Z/Y、Ctrl+A/C/V | 撤销/重做、全选/复制/粘贴 | 编辑器共识 |
| Enter | 出栈（唯一核心新定义） | 产品定义 |
| Alt+拖动 token（后续） | 抓取/移动 token（鼠标直接操作） | 直接操作，非记忆热键 |

### 可选加速键（非必需，可在 UI/Tooltip 里提示）

| 键 | 动作 |
|---|---|
| F2 | 字符 ↔ Token（也可点击可见模式控件） |
| F3 | 普通 ↔ 高谬（也可点击可见模式控件） |
| F4 / Shift+F4 | 下一个 / 上一个候选（也可点击候选卡） |
| F7 | 确认替换（也可点击候选卡） |
| F8 | 粗/细跳独立开关（默认关；也可在设置面板开） |

> F 键只是给熟练用户的可选加速，不是 L0 必须记忆的操作；F2/F3/F4/Shift+F4/F7/F8 实测在 Webview 聚焦时可用。F6（确认替换）实测会移动焦点，已废弃并被 F7 取代。
> Alt+←/→ 不再作为默认 Token 移动；如果以后仍想保留，按“焦点作用域 host keybinding”方案作为可选高级功能，不要求用户全局重绑定。

## 你的键盘与 Fn

- 主操作（方向键、Ctrl+←/→、双击、Enter）**全部不需要 Fn**，也不需要 F 键。
- F2/F3/F4/F7/F8 只是可选加速；你的键盘需 `Fn+F2` 等。如果不想按 Fn，可以完全不使用这些 F 键，改用界面按钮/菜单/候选卡；也可开 Fn-lock。

## 复现

```powershell
pnpm keys:probe
```

报告输出到 `artifacts/key-availability-*.json`（包含每个键的两层事件、UI before/after、焦点变化与结论）。
