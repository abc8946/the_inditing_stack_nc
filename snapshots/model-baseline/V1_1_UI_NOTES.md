# V1.1 UI 显示扩展记录

> **历史实现记录**：本文记录 V1.1 已实现的显示设计，不是当前目标模型。业务理由见 [BUSINESS_SCENARIOS.md](BUSINESS_SCENARIOS.md)，冲突/弃用条目见 [DEPRECATED_LEDGER.md](DEPRECATED_LEDGER.md)。
>
> `CONTRACT.md` v1.0 仍是行为冻结依据。本文件记录冻结后新增的正式界面显示设计；它不改变 V1.0 的历史原文，也不把显示扩展冒充成 V1.0 原有内容。

## 1. 范围

以下内容属于 V1.1 的界面显示扩展，已在正式 UI 中实现：

- 编辑器 token 下划线：每个 token 独立下划线，端点留断口；低饱和青/靛两色交替；gap 不画，低误模式光标左侧保护的四字符不画；保护字符不消耗交替序号。
- 命中底纹：普通 `rgba(255,255,255,.055)`；当前焦点 `rgba(255,255,255,.105)` 加细边；命中可跨 token/gap。
- 高谬围栏底纹：不画边界签、括号或标签。
  - 未闭合：平涂红 `rgba(223,102,97,.12)`。
  - 处理窗口：底色 `rgba(223,102,97,.08)` + 135° 剖面线，线 `rgba(223,102,97,.22)`，线宽 9px、周期 12px。
- 红光标：仅当光标位于围栏/窗口范围内时使用 `#b93c37`；无围栏或范围外恢复系统色；空围栏只有红光标。
- 图层顺序：围栏底纹 → 命中底纹 → token 下划线 → 正文/删除线 → 光标。
- 不做导航反馈、常驻当前 token 高亮、input 组合区自定义下划线、根据内容判断拼音/英文。
- 高谬模式不关闭替换扫描和候选队列。
- 处理窗口内待覆写旧稿：尚未覆写的字符保持正文位置；被覆写字符从正文消失；新字保持正常样式。
  - 旧稿正文通过 CSS Custom Highlight API 降低对比度（`#a2a5ac`）；浏览器不支持时退回普通正文颜色。
  - 旧稿删除线由底纹覆盖层画出（`underlay-box.old-draft`，1.5px 低饱和红）。
  - 覆盖到旧稿的 token 下划线保留但减弱（`tok.old-token::after`，透明度 0.45）；新字 token 不变。
  - 旧稿范围来自内核 `window.oldDraftRanges`，投影到 `EditorModel.oldDraftRanges`，UI 只负责绘制。
  - 业务规则见 [V1_1_HIGH_MISS_WINDOW.md](V1_1_HIGH_MISS_WINDOW.md)；Y1 边界状态卡与高谬箭头菜单的 Backspace 套件入口已实现。

## 2. 实现结构

- `src/projection/formalView.ts`：把内核公开信息包装为 `FormalView`。
- `src/projection/editorModel.ts`：把 `FormalView` 投影成 token/gap 分段、命中范围、围栏范围和红光标条件。
- `src/ui/formal/editor/`：受控 `contenteditable` 输入表面、DOM ↔ 文本偏移映射、组合态处理、底纹覆盖层。
- `src/ui/formal/components/`：候选队列、分体高谬按钮、更多菜单、菜单控制器。
- `src/ui/formal/layout/`：270/200/180/153 高度基线、2:1 分隔条、整体缩放。

显示状态只来自内核/纯投影；CSS 和 DOM 不重新计算扫描、候选或围栏业务规则。

## 3. 与内核的边界

本轮补充的内核显示接口：

- `getCandidateQueue(limit?)`
- `getFenceDisplayRange`
- `getCursorInFence`

窗口存在期间，`getFenceDisplayRange` 返回“围栏起点到当前帧末”：按已确认的窗口规则，新字超过旧稿长度仍属于窗口，窗口不会自动结束。待覆写旧稿的范围另由 `SessionState.window.oldDraftRanges` 提供，并投影为 `FormalView.oldDraftRanges` / `EditorModel.oldDraftRanges`。按钮、CSS 和 DOM 都不推断旧稿范围。

另外修正了空围栏内重新输入时围栏起点被错误右移的问题：在围栏起点纯插入字符仍属于围栏内部，围栏起点保持不动。该修正与“已输入后删空但围栏仍在”“空围栏只剩红光标”的既有语义一致，不新增行为。

## 4. 待后续实现

- 若需要完全还原样张光晕，再增加自绘光标覆盖层；当前使用原生光标加 `caret-color`。
- 旧稿低对比 highlight、旧稿 token 下划线减弱与完全消耗后的清理已纳入正式 UI 冒烟验证。

窗口内的鼠标移动、离开与失焦不结束窗口；窗口由 Enter、Space、左方向键越出左边界、窗口外实际文本输入、显式切换低谬模式等路径按规则结算。右方向键到达窗口最右端后不结束窗口。
