# 依赖与包选型计划

> 状态：方案稿；代码冻结，**尚未安装新包或修改 package.json**。本文件明确拟装包、已用包、只用运行时能力的项目和不采用的方向。
> 原则：核心控制流/状态语义必须自持；通用文本、Unicode、分词、差异、打包等能力用运行时或成熟包。相关边界见 [CORE_SCOPE.md](CORE_SCOPE.md)。

## 1. 当前已安装

来自 `package.json`：

- 运行时依赖：`pinyin-pro@^3.29.5`
- 开发依赖：`typescript@^7.1.2`、`vite@^8.4.4`、`vitest@^5.1.2`、`playwright-core@^1.66.1`、`esbuild@^0.28.2`、`@types/node`、`@types/vscode`

## 2. 已决定使用、不需要额外安装的能力

| 能力 | 采用方式 | 说明 |
|---|---|---|
| UTF-8 / UTF-16 编解码 | `TextEncoder` / `TextDecoder` | 浏览器与 Node 内置；不自写编码表 |
| 字素/单词边界基础 | `Intl.Segmenter` | 当前 Tokenizer 已在用；自然语言中文分词单独评估 |
| Unicode 归一化 | `String.prototype.normalize` | 拼音归一化已使用 |
| JSON 配置 | `JSON.parse` / `JSON.stringify` | 配置格式为 JSON，不是 JSONC |
| DOM、Selection、IME、剪贴板 | 浏览器/VS Code API | 不引入编辑器/输入法引擎 |
| 文件、路径、时间、随机数 | Node 标准库 / `crypto.randomUUID` | 不引入 lodash/uuid 等通用包装 |
| VS Code 集成 | `vscode` API + 当前扩展宿主架构 | 不重造命令/视图/宿主 |

这些不是“没有依赖”，而是**运行时已提供的能力**；不为了统一形式再包一层库。

## 3. 建议新增的包（解冻后，经验证再安装）

### 3.1 中文分词：`jieba-wasm`

**拟定版本与依据**

- 包：[jieba-wasm](https://www.npmjs.com/package/jieba-wasm)，当前版本 2.4.0，MIT，[npm registry 元数据](https://registry.npmjs.org/jieba-wasm/latest)。
- 它是 jieba-rs 的 WASM 绑定，exports 包含 Node、浏览器、Deno；支持 `cut`、`cut_all`、`cut_for_search`、`tokenize`、`add_word` 等接口（以实际版本 README/类型声明为准）。
- 相比原生 `@node-rs/jieba`，WASM 可在 Webview（浏览器）和扩展宿主（Node）使用同一实现，避免两套分词结果；相比 `Intl.Segmenter`，支持自定义词典/固定分词结果，便于离线确定性和真实样本验证。

**为什么需要它**

- 业务要求 token 粒度约为两个中文字符/一个英文单词；当前实测 `Intl.Segmenter("zh-Hans", { granularity: "word" })` 对 `张三很饿，他看到街边有嗯` 的输出为 `张三 / 很 / 饿 / ， / 他 / 看到 / 街 / 边 / 有 / 嗯`，与“张三/很饿”的业务预期不一致，且 ICU 实现/词典不提供自定义词典的项目控制。
- 旧业务讨论明确要求：分词器要可打包、离线确定、支持自定义词典，并用真实文本样本验证；不是把分词变体写死到状态机中。
- 业务目标仍是“token 是业务上可理解的单位”，不是追求固定两字；最终需要样本集验证。

**安装前的验证门槛**

1. 用真实小说文本/人名样本比较 `jieba-wasm` 与当前 `Intl.Segmenter` 的 token 结果，确认粒度符合业务目标；
2. 验证 Webview（Vite）与扩展宿主（esbuild）都能加载 WASM；
3. 检查 VSIX 体积/资源路径；`jieba-wasm` unpacked 约 16 MB，需确认不破坏扩展打包；
4. 验证自定义词典（人名、术语、别名）与完全离线运行；
5. 验证失败则回退 `Intl.Segmenter` 并记录风险，不引入不可用的依赖。

**边界**

- 分词器只在 Tokenizer 适配层使用，不把状态机语义（token/gap、E、窗口）放进包；
- 分词器的字典/配置不能直接改变容器状态，必须通过内核的 tokenize 规则进入状态机；
- 禁止把分词结果当作“用户没有编辑就不变”的自动来源判断。

### 3.2 文本差异：`fast-diff`

- 包：[fast-diff](https://www.npmjs.com/package/fast-diff)，当前 1.3.0，Apache-2.0；类型随包提供。
- 用途：替换/封装当前手写的 `diffText`，用于原生输入同步、粘贴/IME 后的文本变化定位；差异算法是通用能力，不属于核心状态语义。
- 注意：包只计算 diff；如何把 diff 映射到 E/容器/撤销事务仍由内核决定。
- 如果解冻后确认当前小帧的 `diffText` 已足够且不需要多段 diff，可跳过；不把它作为状态机正确性的替代。

### 3.3 打包工具：`@vscode/vsce`（开发依赖）

- 包：[@vscode/vsce](https://www.npmjs.com/package/@vscode/vsce)，当前 4.1.1，MIT；[npm registry 元数据](https://registry.npmjs.org/@vscode/vsce/latest)。
- 当前 `package:vsix` 用 `pnpm dlx @vscode/vsce`，会临时下载。建议把 `@vscode/vsce` 固定为 devDependency，便于离线、可复现打包。
- 注意：vsce 4.1.1 的 `engines.node >= 22`，只影响开发机；当前开发环境 Node 26 满足。扩展运行时 `engines.node` 仍由 `package.json` 决定，不随 devDependency 改变。

### 3.4 建议的安装命令（解冻后由负责人确认）

```powershell
pnpm add jieba-wasm@2.4.0 fast-diff@1.3.0
pnpm add -D @vscode/vsce@4.1.1
```

在代码冻结解除并确认分词验证通过前，不执行这些命令，也不改 `package.json`/锁文件。

## 4. 明确不新增的包/方向

| 方向 | 不采用 | 原因 |
|---|---|---|
| 状态机库 | XState 等 | 我们有自有状态卡/容器 fops/撤销语义；库不能替代三态/所有权/窗口规则 |
| 不可变状态库 | Immer | 当前帧很小，全量快照/显式复制更简单；引入库不解决语义 |
| 配置校验库 | Zod 等 | 配置结构小，JSON 校验可在适配层完成；不引入 DSL |
| JSONC | jsonc-parser | 当前配置契约是 JSON；若改成 JSONC 再单独讨论 |
| 原生中文分词 | `@node-rs/jieba` / `nodejieba` | 原生 N-API 不能直接运行在 Webview；若用则需扩展宿主服务，当前优先 WASM |
| 字素替代库 | grapheme-splitter 等 | 当前 `Intl.Segmenter` 可用；如需跨运行时固定版本再评估 |
| 通用工具库 | lodash、uuid | 运行时/标准库足够 |
| 拖拽/富文本 | 编辑器框架 | 正式 UI 是受控 contenteditable，不重造编辑器 |
| 专用状态算法 | D2 嵌套容器 | 已决定暂不推进（[D4_FLAT_MODEL.md](D4_FLAT_MODEL.md)） |

## 5. 与状态机的关系

- `jieba-wasm` 决定“文本切为哪些 token/gap 候选”，但不决定容器边界、T/E、哨兵、窗口、fall_E 或 undo。
- `fast-diff` 只给出文本变化，不决定 E 会话是否合并、选区映射、撤销事务。
- `@vscode/vsce` 只打包，不改变业务规则。
- 所有包调用都应通过适配层；核心状态机不以第三方类型作为公开状态（见 [CORE_SCOPE.md](CORE_SCOPE.md)）。

## 6. 当前结论

**必须保持的运行时依赖**：`pinyin-pro`。  
**拟新增运行时依赖**：`jieba-wasm`（经验证后）、`fast-diff`。  
**拟新增开发依赖**：`@vscode/vsce`。  
**无需新增**：Unicode 编解码/字素/归一化/JSON/IME/DOM/VS Code 包装、状态机库、不可变库。

当前只写方案，未安装、未改锁文件、未改 `package.json`。
