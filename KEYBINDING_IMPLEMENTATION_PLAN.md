# 键位与输入法方案（历史草案，已被 CONTRACT_V2 取代）

> ** 晚更新**：本文保留早期“Ctrl+Shift 选择、Shift 在 Token 模式选 token、双击 token、Alt 抓取、gap 作为特殊对象”等草案，仅作历史背景。**最终规范见 [CONTRACT_V2.md](CONTRACT_V2.md)，讨论过程见 [MEETING_NOTES_EDITOR_V2.md](MEETING_NOTES_EDITOR_V2.md)**；如与本文冲突，以 CONTRACT_V2 为准。

状态：历史草案，已被 [CONTRACT_V2.md](CONTRACT_V2.md) 取代  
关联：[EDITOR_AXIOMS.md](EDITOR_AXIOMS.md)、[KEY_AVAILABILITY.md](KEY_AVAILABILITY.md)、[IME_PRIORITY_TEST.md](IME_PRIORITY_TEST.md)

## 0. 最终决策摘要

1. **默认字符模式**：←/→ 字符族移动，Shift 字符选择；**Ctrl+←/→ = Token 移动**，**Ctrl+Shift+←/→ = Token 抓取/选区**。
2. **Token 模式翻转 Ctrl 逻辑**：←/→ Token 移动，Shift Token 选择/抓取；**Ctrl+←/→ = 字符族移动**，**Ctrl+Shift+←/→ = 字符族选择**。这样 Token 模式也拥有纯键盘的字符级移动/选择，不必退出模式。
3. **占用 Ctrl+Shift+←/→ 并排除原生干扰**：原生 Ctrl+Shift+←/→ 是真实有效的编辑器按词选择（只认空格，不认中文标点/中文词间距），对中文创作几乎无用；我们把它接管为 Token 抓取。必须在 `ctrl` 早退之前拦截，`preventDefault` + `stopPropagation`，阻止原生按词选择/移动及 selectionchange 回灌；组合期间（IME composing）不处理。
4. **Alt+A / Alt+D 不占用**：实测 VS Code Webview 宿主空闲；但按最终方案当前用不上，留给未来其他方向性操作。Alt+S 已被 VS Code 菜单占用；Alt+←/→ 有宿主切换风险；Alt+WASD/右 Alt/右 Shift 均不作为默认。帮助/图例中明确告知用户“Alt+A/D 未被本工具占用、暂时用不上”，且不假设中文用户知道它们。
5. **F 键只是可选加速**：F2/F3/F4/Shift+F4/F7/F8；非新手必学。模式/候选/粗跳都有可见控件或候选卡入口。
6. **不需要全局重绑定、不需要宿主 keybinding**：所有主操作在输入栈 Webview 本地处理；焦点离开输入栈后 VS Code/浏览器原行为不变。
7. **Shift+WASD 不采用**（微软拼音优先）；右 Shift 不假设可用；右 Alt 待定但当前不用。
8. 只有 **Enter 出栈** 是必须首先学习的新定义；其他都遵循编辑器共识或可选加速。

## 1. 最终键位表

### 1.1 普通移动与选区

| 当前模式 | ← / → | Ctrl+← / Ctrl+→ | Shift+← / Shift+→ | Ctrl+Shift+← / Ctrl+Shift+→ |
|---|---|---|---|---|
| **字符模式（默认）** | 字符族移动 | **Token 移动** | 字符族选择 | **Token 抓取/选择** |
| **Token 模式** | **Token 移动** | **字符族移动** | **Token 抓取/选择** | 字符族选择 |

规则：

- **Ctrl 永远把移动粒度翻转到当前模式的相反粒度**；Shift 始终跟随对应的移动粒度。
- Token 模式默认 ←/→ 每次 1 个 token（左右对称）；旧的“左 4 token / 右 1 token”粗/细跳作为独立可选功能（默认关闭，F8/设置可开），不再影响默认 Token 移动。
- Token 模式只改变移动/选区粒度；Backspace/Delete、输入替换等仍由 Backspace 套件、`entryReplaceEnabled` 等**独立可见开关**控制，不随切换模式暗改。
- 双击任何 token：选择整个 token（两种模式都成立，编辑器双击选词共识）。
- Home/End：帧首/帧尾；单行帧。
- 光标/选区永远落在字素边界；Token 移动/选择落在可见 token 边界（下划线/受保护单字）；多符号 gap 下版本特殊 token 再扩展。

### 1.2 其他操作

| 手势 | 行为 | 说明 |
|---|---|---|
| Ctrl+Z / Ctrl+Y | 撤销/重做 | 模式切换不清空历史（E9） |
| Ctrl+A / Ctrl+C / Ctrl+V | 全选/复制/粘贴 | 编辑器共识 |
| Enter | 出栈 | 唯一核心新定义；空帧换行；非帧尾只回尾；高谬围栏为高级例外 |
| Alt+A / Alt+D | **不绑定，保留** | 宿主空闲但当前用不上；帮助注明“未被占用，留给未来其他方向性操作”；不假设用户知道 |
| Alt+←/→ | 不绑定 | 不要求全局重绑；若未来要用，仅作焦点作用域可选高级方案 |
| Shift+W/A/S/D | 不绑定 | 微软拼音优先；不采用 |
| 右 Shift / 右 Alt | 不绑定 | 当前不用；物理 IME 未定 |
| ↑/↓ | 不绑定 | 保留给未来非空行压栈/行移动 |
| 数字键 | 字面数字 | 不做热键 |
| F1/F5/F6/F9–F12 | 不绑定 | 宿主/浏览器占用或高风险 |

### 1.3 可选加速键（非必需，UI 需有可见入口）

| 键 | 动作 | 等价可见入口 |
|---|---|---|
| F2 | 字符 ↔ Token 模式 | 可见模式控件/菜单 |
| F3 | 普通 ↔ 高谬 | 可见模式控件/菜单 |
| F4 / Shift+F4 | 下一个/上一个候选 | 候选卡点击/聚焦 + Enter |
| F7 | 确认替换 | 点击候选卡 |
| F8 | 粗/细跳独立开关（默认关） | 设置面板 |

快捷键只在 Webview 聚焦时生效；F 键实测安全（F2/F3/F4/F7/F8、Shift+F4 无宿主 UI 副作用）。F 键需要 Fn 的键盘可完全不用，主操作（含 Token 移动/抓取）不需要 Fn。

## 2. 事件处理顺序（必须排除原生干扰）

```
keydown (editor focus)
  │
  ├─ event.isComposing / keyCode 229 / composing ? ──> 忽略应用热键，交给 IME 原生
  │
  ├─ ctrl + (ArrowLeft|ArrowRight)  [可带 shift]
  │      → event.preventDefault
  │      → event.stopPropagation / stopImmediatePropagation（按需）
  │      → dispatch move-by-unit:
  │            plain unit = 当前模式单位（字符模式=char，Token模式=token）
  │            flipped unit = 相反单位
  │            shift ? 选择 : 移动
  │      → 不执行原生 Ctrl/ Ctrl+Shift 词移动/词选择
  │      → 不触发额外的 selectionchange 回灌（见下）
  │
  ├─ 其他 F2/F3/F4/Shift+F4/F7/F8 可选键
  │      → preventDefault；dispatch 对应动作（可选加速）
  │
  └─ 既有 Enter/Backspace/Delete/Space/Click 等
```

### 排除 Ctrl+Shift+←/→ 干扰的要点

1. **拦截位置**：当前 `app.ts` 的 `if (ctrl) { ... return; }` 会先吞掉未识别 Ctrl 键且不 `preventDefault`；必须把 Ctrl+Arrow/ Ctrl+Shift+Arrow 的处理放在这个早退之前。
2. **`preventDefault` 是必须的**：原生 Ctrl+Shift+←/→ 在包含空格/英文词的文本上会真实执行按词选择；中文下几乎不可用，但我们仍要完全排除它。`preventDefault` 阻止浏览器默认选择/移动。
3. **`stopPropagation`/`stopImmediatePropagation`**：阻止其他 keydown 监听者（宿主/编辑器）继续处理；根据真实 host 测试决定是否同时需要 `stopImmediatePropagation`。
4. **`selectionchange` 防护**：原生选择会触发 selectionchange → 现有 `setSelectionFromUI` 可能把原生选区回灌为我们的选区。期望 `preventDefault` 后原生选择不变化；实现后需用含空格/英文/中文混合文本的用例确认**没有额外 selectionchange 选中原生词**。必要时在 editor surface 加“本次 Ctrl+箭头已被应用接管”的短窗口标记，忽略该窗口的 selectionchange。
5. **重复按键/长按**：每次 keydown 只 dispatch 一个 token/char 单位；可用 keydown.repeat 正常连续移动；不要一次触发两个动作。
6. **选区方向**：Shift 的锚点/光标规则与现有编辑器一致；Ctrl+Shift 在字符模式抓取 token，Token 模式抓取 token（Shift），Ctrl+Shift 为字符选择；折叠/删除/输入替换沿用现有选区共识。
7. **IME**：Ctrl+Shift+←/→ 在物理键盘上的微软拼音行为已由用户实测“真实有效”；实现后仍需在中文输入法下复验（组合中不处理、不与原生词选择叠加）。
8. **focus 边界**：全部在 Webview 本地处理，无 `contributes.keybindings`；焦点回到普通编辑器时 Ctrl+←/→、Ctrl+Shift+←/→ 仍为 VS Code 自己的词移动/词选择，不受影响。

## 3. 运行时动作

新增/重组高层意图：

| 意图 | 触发 | 行为 |
|---|---|---|
| `move-unit` | ←/→、Shift+←/→、Ctrl+←/→、Ctrl+Shift+←/→ | `unit: "char" \| "token"`；`direction: ±1`；`extend: boolean`；由 UI 按当前模式与 Ctrl/Shift 计算 unit |
| `token.selectAtPoint` | 双击 token | 选择整个 token |
| `mode.toggleEdit` | F2 / 可见控件 | 字符 ↔ Token；模式指示立即更新；不改变基础字符/Token 移动表之外的行为；不清 undo |
| `mode.toggleError` | F3 / 可见控件 | 普通 ↔ 高谬；不清 undo |
| `candidate.next/prev/confirm` | F4/Shift+F4/F7、候选卡 | 候选选择/替换 |
| `feature.toggleCoarseJump` | F8 / 设置 | 可选粗/细跳；默认关闭 |
| `token.grab` | 未来 Alt+drag 等 | 当前无默认键；Alt+A/D 保留；不进入本阶段 |

实现方式建议：

- 当前 `move` 命令按 E/T/character 状态分派，语义与新“字符/Token 模式”表不完全一致；新增明确的 `move-unit`（或重构现有 `move`）让 runtime 按传入 `unit` 移一步，避免隐藏 E/T/T 4-token 旧规则干扰。
- UI 的 `handleKeyDown` 统一读取当前可见模式（runtime settings.editMode）计算 `unit`：`ctrl ? opposite(defaultUnit) : defaultUnit`；Shift 只决定 extend。
- Token 移动/选区边界：建议按可见 token（下划线/受保护单字）的**起点/终点**，光标在 token 内先吸附到边界；方向对称；不默认跨 4 个 token。
- 字符移动/选区依赖 grapheme 引擎（见 E1；若尚未落地，先按现有字符实现并标注）。
- 模式指示器必须可见（字符/Token、普通/高谬、Backspace 套件等），否则 Ctrl 翻转/箭头单位变化会变成隐藏模式。F2/F3 只是可选快捷键，UI 控件是主入口。

## 4. Alt、右 Alt/右 Shift 与“告诉用户”

- 当前最终方案**不绑定 Alt+A/D、不绑定 Alt+←/→、不绑定右 Alt/右 Shift、不绑定 Shift+WASD**。
- **Alt+A/D 的处理方式**：保持未占用，留给未来其他方向性操作；在当前玩法里用不上。帮助/状态图例中注明：“Alt+A/D 未被本工具占用，暂时没有作用，可留给未来方向性操作；不要求记忆”。不假设中文用户知道 Alt+A/D。
- Alt+S 已被 VS Code 菜单占用；不能 Alt+WASD 全组。
- Alt+←/→ 若要保留只能走焦点作用域 host keybinding（Webview focus/blur → 自定义 context）；当前不做，不影响主方案。
- 右侧修饰键：DOM `event.code=ShiftRight/AltRight, location=2` 可区分；VS Code keybinding 不区分左右，微软拼音对右 Shift/右 Alt 的真实行为未物理验证；当前不用。

## 5. 实施阶段

### Phase 0（已完成）
- 宿主实测：Ctrl+←/→、Ctrl+Shift+←/→ 均抵达 Webview，无宿主 UI；F2/F3/F4/Shift+F4/F7/F8 可用；F1/F6/F5/F9–F12 不用；Alt+A/D 空闲、Alt+S 菜单占用；Shift+WASD 被 IME 占用；`focusedView` 不适用于 Webview iframe。
- 物理 IME 测试页/协议就绪；Alt 是否可用不再是主方案前置条件（Alt 已决定暂不用）。

### Phase 1：最终键位表与原生干扰排除
- 在 `app.ts` 的 ctrl 早退之前接管 Ctrl+←/→ / Ctrl+Shift+←/→；`preventDefault` + `stopPropagation`；dispatch `move-unit`（按模式翻转）。
- 普通 ←/→、Shift+←/→ 按当前模式单位走 `move-unit`；Token 模式 ←/→ 1 token；移除旧 T 左 4 token 对默认的影响（粗/细跳改为可选 F8/设置）。
- 删除 ↑/↓ 的候选/模式处理；数字字面；F2/F3/F4/Shift+F4/F7/F8 可选接入；候选卡/可见控件入口。
- 验证：含空格/英文/中文/标点混合文本下，Ctrl+Shift+←/→ 只产生我们的 token 选区；无原生词选择、无双选区；Ctrl+←/→ 同理。
- **原生干扰专项测试**：中文无空格、中文有逗号、英文单词、空格边界、多符号 gap、跨保护块；断言选区范围正好是 token 边界，没有额外 selectionchange 回灌。

### Phase 2：模式翻转与可见模式
- 实现字符/Token 模式翻转（plain vs Ctrl）；Token 模式纯键盘字符级移动（Ctrl）与字符选择（Ctrl+Shift）。
- 模式控件/指示灯可见；F2 可选；切模式不清 undo；不暗改 Backspace/输入替换（仍由独立开关）。
- 双击 token 选择；Token 模式 Shift 抓取。

### Phase 3：工作区配置、帮助与指示
- `.vscode/text-creation-input-stack.json` profile/features；帮助/图例写清：字符模式、Token 模式、Ctrl 翻转、Ctrl+Shift 抓取、Alt+A/D 未占用保留、F 键可选。
- 面板指示灯：当前模式、普通/高谬、套件、粗跳、围栏/window、提交状态等。
- 左扩展栏设置视图（后续）。

### Phase 4（后续）
- Alt+drag token 抓取、gap 特殊 token、行移动/压栈、粗/细跳功能、焦点作用域 Alt+箭头（仅当验证通过且有必要）。

## 6. 验收测试

| 测试 | 期望 |
|---|---|
| 字符模式：←/→、Shift、Ctrl+←/→、Ctrl+Shift+←/→ | 字符移动/选择；Ctrl 得到 token 移动/抓取；无原生词选择叠加 |
| Token 模式：←/→、Shift、Ctrl+←/→、Ctrl+Shift+←/→ | token 移动/抓取；Ctrl 得到字符移动/字符选择；纯键盘无需退出模式 |
| Ctrl+Shift+←/→ 于含空格的英文/中英混合文本 | 只选我们的 token；不触发原生按词选择；无额外选区和 selectionchange 回灌 |
| Ctrl+Shift+←/→ 于无空格中文/标点文本 | 正常 token 抓取；不依赖原生空格分词 |
| 双击 token | 选中整个 token；输入替换选区；Backspace 删除选区 |
| 微软拼音组合中按 F/Ctrl 组合 | 不触发应用动作；IME 正常；提交后正常 |
| 普通编辑器焦点 | Ctrl+←/→、Ctrl+Shift+←/→ 仍是 VS Code 词移动/词选择；F2/F3 等仍原功能 |
| 模式切换 | 模式指示变化；箭头规则按表变化；不清 undo；不改变 Backspace/输入替换开关 |
| Alt+A/D | 无应用绑定、无默认动作；帮助注明保留；Alt+S 不触发扩展动作 |
| 工作区切换 | 功能配置按工作区；写代码无键位残留 |

## 7. 仍待物理/实现验证

1. **微软拼音 + Ctrl+Shift+←/→**：用户已实测原生有效；实现后复验我们的 `preventDefault` 能否完全排除原生选区/IME 干扰（系统级输入在本会话禁用，不能代按）。
2. **Ctrl+←/→ 在用户真实 profile 是否被其他扩展占用**：默认隔离 profile 空闲；普通编辑器仍走 VS Code。
3. Token 模式与现有 E/T、Backspace 套件、`entryReplaceEnabled` 的边界：本方案明确**模式只改移动/选区粒度**，不暗改删除/输入；相关高级开关独立。
4. 字符族引擎、双击、选区锚点、长按 repeat、Home/End 细节。
5. F 键可选加速与候选卡 Tab/Enter 细节；左扩展栏设置视图。
