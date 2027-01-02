# MDViewer 路线图与块交互设计

> 当前版本：`0.6.0` · 文档更新：2027-01-02
> 状态：`[x]` 已完成 · `[~]` 进行中 · `[ ]` 待做 · `[—]` 已移出范围
> 本文档分两部分：**路线图**（第一、二、四节）与 **块操作手柄设计方案**（第三节，借鉴飞书块级交互）。
> 每完成一项：补齐对应 `scripts/verify-*.mjs` / `tests/*.test.ts` 用例 → 跑全量验证 → 更新第六节提交记录。
> 本版基于对 0.2.9 – 0.3.0 代码库的实测核对（构建体积、依赖引用、测试基线）重写，不再沿用上一版的估算值。

---

## 一、项目现状（0.2.x）

### 编辑内核与 Live Preview

- CodeMirror 6 + Lezer Markdown：Live Preview（渲染态、光标进入显源码）与源码模式一键切换，支持页面缩放、固定/自适应宽度与左/中/右对齐
- 行内：粗体 / 斜体 / 删除线 / 行内代码 / 链接 / 自动链接（尖括号 `<https://...>`、`<邮箱>` 与 GFM 裸 URL、`www.`、裸邮箱，正文 / 表格单元格 / HTML 容器共用一套行内渲染层）/ 高亮 / 上下标（GFM `~x~` `^x^` 与 `<sub>` `<sup>`）/ 行内 HTML 标签（`<b>` `<mark>` `<kbd>` `<small>` 等成对标签按语义样式渲染，`<br>` / 行内 `<img>` / `<a>` / 注释隐藏）/ 行内公式（KaTeX 懒加载）
- 块级：标题、引用、有序 / 无序 / 任务列表、分割线、代码块（语言徽章菜单、行号开关、围栏隐藏与独立头部）、表格、块级公式、HTML 区块（`<details>` / `<div>` 包裹 Markdown 正文、引用与列表内 HTML 块、块内嵌套 SVG、`video` / `audio` 媒体、安全 style 子集、编辑就地更新与点击定位）
- 表格：常驻可编辑 widget，单元格就地编辑（按点击落光标，输入即时写回文档并统一走 CodeMirror 单一撤销栈）、Tab / Shift-Tab 换格、内联格式与公式渲染；紧跟表格且不含 `|` 的无空行普通文本行按段落渲染，不并入表格；行 / 列悬停握柄点击出专属菜单（插入 / 删除 / 列对齐、行列移动兜底项），按住拖动可排序整行 / 整列（4px 阈值分流、间隙指示线、Esc 取消、边缘自动滚屏）；右上角红色垃圾箱整表删除
- 图形：内联 SVG 清洗与 Shadow DOM 隔离、引用 SVG 图片暗色反色、Mermaid 懒加载 + 缓存 + 主题跟随 + 错误回退；SVG / Mermaid / 图片共用放大预览窗口（缩放、平移、适应窗口）
- 资源：粘贴 / 拖入图片自动落盘并插入相对路径；独立 Web 退化为 Blob
- 导航：大纲（搜索过滤、全部折叠 / 展开、公式标题、HTML 块内 `<h1>`–`<h6>`、滚动高亮跟随）、标题 slug 与锚点跳转 / 复制链接（显式 `id` 优先作为锚点目标）
- 搜索：`@codemirror/search` 面板已接入并按主题着色（`src/theme.ts` 的 `.cm-search`），`highlightSelectionMatches()` 已启用

### 协议与可靠性（0.2.7 – 0.2.9 新增）

- **换行符归一化**：宿主 → webview 统一转 LF 后下发，webview → 宿主按文档自身 EOL 换算偏移与插入文本；CRLF 文档恢复增量编辑，文件换行符保持原样（`src/protocol.ts` + `extension/src/markdownEditorProvider.ts`）
- **单一撤销历史**：表格单元格编辑取消本地快照栈，输入逐次写回文档并进入 CodeMirror 历史；宿主菜单 / 命令触发的原生撤销 / 重做经 `history` 消息转发给活动 webview 的 CM 历史执行，宿主 `WorkspaceEdit` 栈不再与 CM 分叉
- **表格编辑期不重建 DOM**：通过 `WidgetType.updateDOM` 就地更新其它单元格，保留正在输入的可编辑节点，焦点与输入法合成不丢失
- **公式边界判定**：公式区间内的 `*` / `=` 不再被解析为强调 / setext 标题；公式块内的假标题不进大纲、锚点与标题样式
- **公式宏兼容**：补 `\circled` → `\textcircled{#1}` 等价宏，兼容 MathJax / wasysym 写法
- **外部改写兜底**：文档变更事件之外增加文件监听，外部程序直接写盘也能对齐（文档有未保存修改时不覆盖）

### VS Code 扩展与宿主集成

- 自定义编辑器 `mdviewer.markdownEditor`，命令：`Open with MDViewer`、`Open Source in New Tab`、`Set as Default Editor for Markdown`、`Restore VS Code Default Editor for Markdown`
- 主题、排版跟随 VS Code（`editor.*` 含 `[markdown]` 覆盖，热更新）；独立 Web 跟随系统明暗
- 双向增量同步（串行 `editQueue`）、撤销历史隔离与宿主原生撤销转发 CM 单一历史栈、多编辑器广播、外部改写 / 写盘兜底刷新
- 配置项：`mdviewer.defaultMode`、`mdviewer.defaultWidthMode`、`mdviewer.editorWidth`、`mdviewer.editorAlign`、`mdviewer.imageSaveDir`、`mdviewer.codeLineNumbers`、`mdviewer.darkInvertSvg`（共 7 项，与 `extension/package.json` 一致）
- 发布：`npm run package:extension` 打包 `.vsix`，GitHub Release 流程（0.6.0 为当前 Latest）

### 质量与工程（0.3.0 实测基线）

- Biome lint + 两侧 `tsc --noEmit` + Vitest 单测 + Playwright E2E（`verify-ui / layout / resize / outline / svg / vscode-webview / extension`）+ `bench.mjs` 基准
- **Lint（Biome）**：全绿（Windows / ubuntu 一致）——`.gitattributes` 已把 Biome 受检范围（`*.ts` / `*.mjs` / `*.css` / `*.json`）固定为 LF 检出，与 Biome 默认的 LF 格式化对齐
- **单测**：21 个测试文件 / 180 条用例，全绿
- **E2E**：7 个脚本共 **308 条断言全绿**（ui 85 / layout 27 / resize 16 / outline 14 / svg 9 / vscode-webview 75 / extension 82）；路径断言已改为与分隔符无关的比较，光标持久化偶发项已修复（见 A5）
- `.workbuddy/` 已列入 `.gitignore`（仅本地留存），对外记录以 `extension/CHANGELOG.md` 与 git log 为准

---

## 二、路线图总览

| 优先级 | 编号 | 事项 | 状态 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| 紧急 | A0 | **修复 Windows 本地 `npm test` 红灯** | `[x]` | 已完成：新增 `.gitattributes` 固定 LF 检出 + 路径断言改为与分隔符无关的比较；全量 `npm test` 在 Windows 与 ubuntu 均全绿 |
| 近期 | A1 | **块操作手柄（借鉴飞书）** | `[ ]` | 见第三节；先做 P1 点击菜单，拖拽放 P3 |
| 近期 | A2 | 设置面板 | `[ ]` | 宿主侧 7 项配置已热更新，缺的是独立 Web 与通用项的应用内面板 |
| 近期 | A3 | 快捷键与文本补全 | `[ ]` | `autocompletion()` 已启用但无补全源；补移动 / 复制 / 删行、标题级别、自动配对 |
| 近期 | A4 | 搜索替换升级 | `[ ]` | 面板已按主题着色；补替换全部 / 正则 / 全词 / 计数，并解决 Live 下匹配被遮挡 |
| 近期 | A5 | 修复光标位置持久化偶发丢失 | `[x]` | 已完成：拖拽大纲宽度不再清掉编辑器自己的 DOM 选区（根因 `removeAllRanges()`）；新增回归断言，链式连跑 10 次全绿 |
| 中期 | B1 | 首屏瘦身 | `[ ]` | **原定前提有误**（实测 language-data 注册表仅占入口 chunk 约 31 kB），改按实测拆解重定目标 |
| 中期 | B2 | 回归与基准扩展 | `[ ]` | 万行文档、超长单行、多表格、大量公式 / 图形基准 + 真实文档回归集 |
| 中期 | B3 | 多扩展横向压测与真实数据基准 | `[ ]` | 对比内置预览 / MPE / Vditor 等，同机隔离环境、可复现报告 |
| 延后 | C1 | 块拖拽重排 | `[ ]` | 原第 17 项，并入手柄设计的 P3 |
| 延后 | C2 | 思维导图视图 | `[ ]` | 基于标题与列表层级生成、可交互、可导出 |
| 延后 | C3 | 导出带样式的 HTML / PDF | `[ ]` | 扩展侧另存为，自包含样式与图片 |
| 延后 | D1 | 表格拖拽落位动画（FLIP） | `[ ]` | 拖拽排序已可用，仅观感优化；见第四节 |

> 已移出 / 已完成说明：原「可编辑表格」已由 0.2.x 的常驻可编辑表格落地，不再单列；原「块手柄（+ / 拖拽点）」因加号与 Enter 重复、六点无实际行为，已整体移除（含 `mdviewer.showBlockHandle` 设置），由 A1 重新设计。

---

## 三、块操作手柄（借鉴飞书）设计方案

### 3.1 背景

- 旧实现：段落左侧悬停出现 `+`（下方插入空行）与 `⠿` 六点按钮（只有 `cursor: grab`，没有任何逻辑）。问题：`+` 与 Enter 新建行重复、`⠿` 是摆设，两个按钮占位且误导。
- 处理（0.2.6 已发布）：删除 `index.html` 的 `#block-handle`、`src/main.ts` 的悬停定位与插入逻辑、`src/style.css` 的 `.block-handle` 样式、`EditorSettings.showBlockHandle` 及扩展配置项，回归测试改为断言其不存在。
- 目标：参考飞书，把左侧手柄做成 **块类型状态标签 + 操作入口（后续可扩展为拖拽把手）**，但只保留对纯 Markdown 文件有意义的操作。

### 3.2 对通用建议的修正（落地前提）

1. **不需要 VS Code 覆盖层 / MDotion**：本项目 webview 本身就是 Vite + CodeMirror + 自绘 DOM，手柄与菜单都是自研元素，直接用 `view.coordsAtPos` 定位、`document.body` 挂 fixed 菜单即可。
2. **块 ≠ 单行**：围栏代码块、块级公式、多行引用 / 列表、HTML 区块跨多行，块边界必须用 Lezer 语法树 + 现有 `findCodeBlockAt` 等识别，否则删 / 转会拆坏围栏。
3. **裁剪飞书能力**：H1–H9、字体色 / 背景色、块链接（除标题锚点外）、分享、对齐在本地 `.md` 中没有可持久化语义，不做。
4. **表格不重复做手柄**：`src/table.ts` 的行 / 列握柄点击出菜单已可用，块手柄在表格区域让位，仅统一菜单视觉。
5. **拖拽是独立大件**：多行块移动、落点指示线、列表序号重排、撤销分组、表格排除，单独作为 P3 评估。

### 3.3 设计原则

- **悬停只显形，点击才弹菜单**：鼠标划过不闪菜单；菜单打开期间手柄保持高亮，点外 / Esc / 滚动关闭。
- **单一撤销事务**：所有块操作一次 `view.dispatch`，进入 CodeMirror 历史，自动走 VS Code 增量同步。**与 0.2.7 之后的表格编辑保持同一条历史栈，不再引入任何本地快照栈。**
- **菜单外壳复用**：沿用 `openTableMenu` 的定位、碰撞翻转、事件清理与 `.cm-md-table-menu` 样式体系（后续可抽公共 `popup-menu` 工具）。
- **只列真实可执行的项**：不可用的操作置灰或隐藏，不展示占位菜单项。

### 3.4 分期计划

#### P1 · 块手柄 + 点击菜单（核心，优先）

**交互**

- 鼠标悬停某个块 → 该块左侧（文本起始位置外侧约 26px）浮现单个 22px 手柄按钮（六点 `⠿` 或 `⋮⋮`，圆角 hover 底色）；移出编辑器淡出。
- 点击手柄 → 弹出块菜单，顶部显示块类型标签（如 `标题 2`、`正文`、`无序列表`、`代码块`），下方为操作项。
- 菜单打开时冻结手柄对应块；滚动 / 改变窗口 / 点外 / `Esc` 关闭；视图切换（live ↔ source）时关闭。
- 拖拽重排在 P3 之前**不实现**，手柄不显示 `cursor: grab`。

**块识别（`detectBlockAt(state, line)`）**

| 块类型 | 标题标签 | 边界 |
| :--- | :--- | :--- |
| 标题 | `标题 N` | 当前行，含 `#` 前缀 |
| 正文段落 | `正文` | 单个连续段落（遇空行 / 其他块终止） |
| 无序 / 有序 / 任务列表项 | `无序列表` / `有序列表` / `任务列表` | 该项对应行（含缩进与前缀），P1 不做多行列表项合并 |
| 引用 | `引用` | 连续 `>` 行 |
| 代码块 | `代码块` | 整段围栏（起始围栏行到结束围栏行，未闭合到块尾） |
| 块级公式 | `公式` | `$$...$$` 整块 |
| HTML 区块 / 内联 SVG / Mermaid | `HTML 区块` / `SVG` / `Mermaid` | 复用已有 field 识别的范围（Mermaid 即整个围栏） |
| 表格 | — | 不显示块手柄（交给表格行 / 列握柄） |
| 空行 | `正文` | 当前空行 |

**菜单项（P1）**

| 操作 | 行为 | 备注 |
| :--- | :--- | :--- |
| `转换为 ▸`（hover 子菜单） | 正文 / 标题 1 / 标题 2 / 标题 3 / 无序列表 / 有序列表 / 任务列表 / 引用 / 代码块 | 先剥离已有行首前缀（标题、列表、任务、引用），再套目标前缀；代码块用围栏整块包裹；表格、公式、HTML / SVG / Mermaid 块不提供该子菜单 |
| `复制块` | 在当前块下方插入一份相同内容的副本（代码块含围栏） | 结果光标 / 视图保持在原块 |
| `删除块` | 删除整个块并合并多余空行 | 单步可撤销；删除后光标落在相邻有效行 |

> 旧 `+` 的“在下方插入”功能默认不做（Enter 已覆盖）；如后续有需求，再作为 P2 菜单项补上。

**技术落点**

- 新增 `src/block-menu.ts`：`detectBlockAt`（回退用行前缀正则，优先语法树 / 现有 field 区间）、`turnIntoBlock`、`duplicateBlock`、`deleteBlock`、`openBlockMenu`（DOM 菜单 + 事件清理，复用 `.cm-md-table-menu` 样式）。
- `src/main.ts`：重新接入 hover 跟踪（`posAtCoords` → 行 → 块 → 手柄定位），点击手柄调 `openBlockMenu`；不再新增配置项，除非有明确需求。
- `src/style.css`：`.block-handle` 单按钮样式与激活态；如需抽公共菜单样式，和 `table.ts` 一起复用。
- `src/table.ts`：不改行为；表格区域 hover 时不显示块手柄。
- **与 0.2.7 的衔接**：块操作只发一条 `view.dispatch`，写入路径复用表格已统一的「即时写回 + `updateDOM` 原地刷新」约定，避免再次出现「撤销后表格仍显示旧文本」这类需要额外刷新事务的旧问题。
- **与 0.2.9 的衔接**：宿主 / webview 两侧已按 LF 归一化，块操作自身不处理 EOL；CRLF 文档按现有协议边界下发即可。

**验收**

- `tests/block-menu.test.ts`（新增）：块识别（标题 / 段落 / 各类列表 / 多行引用 / 未闭合代码块 / 块级公式 / 表格不显示）；转换矩阵（正文↔标题↔列表↔引用↔代码块）；删除 / 复制边界（首行、末行、文档唯一块、代码块围栏成对删除）。
- `scripts/verify-ui.mjs`：悬停出单按钮 → 点击出菜单且标题正确 → 转标题 2 → 复制块行数变化 → 删除块并可 `Ctrl+Z` 恢复；表格行不显块手柄；Esc / 点外关闭；**CRLF 文档中同样可编辑、撤销后无回灌**。
- `scripts/verify-vscode-webview.mjs`：菜单操作经宿主回写为单条 edit、宿主回放不回声、撤销正常。
- 全量 `npm test` 通过，0 页面报错。

#### P2 · 快捷增强（按需）

- 菜单内 `在下方插入`（按类型选择：正文 / 标题 / 列表 / 代码块）。
- 块上移 / 下移（菜单项 + `Alt+↑/↓`，与 A3 共用实现）。
- `复制块链接`：标题块基于 `src/anchors.ts` 生成 `#slug` 复制并 toast；非标题块不可用。
- 多行引用 / 多行列表项的整块转换、缩进加减。

#### P3 · 拖拽重排（原 C1）

- 按住手柄拖拽：拖拽幽灵 / 落点指示线；松手将源块 range 移动到目标位置，单事务可撤销。
- 规则：代码块 / 公式 / HTML / Mermaid 整块移动；列表项移动后同层有序序号重排；表格不参与块拖拽；拖拽经过折叠标题不展开。
- 键盘等价物：`Alt+↑/↓` 移动块。
- 需单独评估性能与多点触控，不阻塞 P1 / P2。

### 3.5 风险与边界

- **Live Preview 与源码模式差异**：源码模式下行前缀直接可见，手柄仍按块定位，转换后前缀变化立即反映；切换模式时主动关闭菜单。
- **光标在块内**：渲染态下光标激活块时该块会显源码，块范围以文档真值为准而非 DOM。
- **HTML 区块 / 内联 SVG**：范围识别复用 `src/html-block.ts` / `src/svg.ts` 的规则，避免仅按行切分导致半截删除。
- **撤销与同步**：一次操作只发一条 `dispatch`；菜单开启前先提交活动表格单元格（`commitActiveTableCell`）。

---

## 四、其余待办要点

### A0 修复 Windows 本地 `npm test` 红灯 `[x]`

`npm test` = lint → typecheck → 单测 → E2E。原先在 Windows 上**两处**红灯（CI 跑在 `ubuntu-latest`，一直看不到），现已全部修复。

**问题 1 · Biome 格式检查（64 个文件）** ✅

- **现象**：`npm run lint` 报 64 个文件「需要格式化」，差异只有行尾。本机 `core.autocrlf=true`，检出后受检文件都是 CRLF，而 Biome 默认按 LF 格式化（`biome.json` 未设 `formatter.lineEnding`）。
- **影响**：`npm test` 在第一步就中断，后面的单测 / E2E 根本跑不到，容易被误判成代码风格问题。
- **做法（已落地）**：新增 `.gitattributes`，只对 Biome 受检范围固定 LF——

  ```gitattributes
  *.ts    text eol=lf
  *.mjs   text eol=lf
  *.css   text eol=lf
  *.json  text eol=lf
  ```

  与 `biome.json` 的 `files.includes` 对齐；Markdown 不在 Biome 范围内，保持原有检出方式。
- **注意**：仓库内的**内容**本来就是 LF（索引 `i/lf`），变的只是 Windows 工作区的检出形态——换机 / 新克隆会直接拿到 LF，无需再转换；已有克隆执行一次 `git checkout -- .` 即可生效。

**问题 2 · E2E 路径断言（1 条）** ✅

- **现象**：`scripts/verify-extension.mjs` 断言 `localResourceRoots` 中存在以 `/extension/media` 结尾的路径；Windows 下 mock 产生的是 `…\extension/media`（`path.join` 用反斜杠 + mock 的 `Uri.joinPath` 用正斜杠），字符串比较不成立。
- **做法（已落地）**：断言统一走 `normFsPath()` 归一化分隔符后再比较；**未改生产代码** `extension/src/webviewHtml.ts`——其行为与 `extension/tests/webviewHtml.test.ts`（已断言 `file:/ws/docs`）一致。
- **验收**：`npm test` 在 Windows 与 ubuntu 均为全绿。

### A2 设置面板

- **现状**：VS Code 侧 7 个 `mdviewer.*` 配置项已通过 `contributes.configuration` 下发并热更新；独立 Web 只有 `localStorage` 里的布局 / 模式等零散状态，尚无统一入口。
- **面板项**：字体、字号、行高、Tab 宽度、折行开关、自动保存、默认 live / source
- VS Code 模式走 `contributes.configuration` 热更新；独立 Web 走 `localStorage`
- **验收**：改设置即时生效、刷新 / 重开保持、不覆盖已有持久化字段

### A3 快捷键与文本补全

- **现状**：`src/keymap.ts` 已有 Mod-a（代码块优先选中）、Backspace / Delete（围栏边界保护）、Enter（列表 / 任务 / 引用续写）、Tab / Shift-Tab（换格 / 缩进）、Mod-b / i / k；`src/editor.ts` 已启用 `autocompletion()`，但**没有任何补全源**，实际只提供 CM 默认的标识符补全。
- **待补键位**：`Alt+↑/↓` 移动行 / 块、`Shift+Alt+↓` 复制行、`Ctrl+Shift+K` 删行、`Ctrl+1..6` 标题级别
- 插入引用 / 分割线 / 任务项 / 表格快捷命令
- 自动配对 `*`、`` ` ``、`[`、`(`；选中文字输入包裹符直接包裹
- Markdown 补全源：链接路径、标题层级、任务项、常用围栏语言
- **验收**：`verify-ui` 补键位用例，自定义 keymap 保持 `Prec.high` 且不与 CM 冲突

### A4 搜索替换升级

- **现状**：搜索面板已接入并按主题着色（`src/theme.ts` 的 `.cm-search`），`highlightSelectionMatches()` 已启用，选区匹配可见。
- **待补**：替换全部、匹配计数、大小写、正则、全词开关（CM 默认能力已具备，缺的是面板层入口与统一视觉）
- 当前匹配在 Live Preview 下不被 decoration 遮挡
- **验收**：多匹配 / 正则替换后撤销正常

### A5 修复光标位置持久化偶发丢失 `[x]`

- **现象**：`scripts/verify-vscode-webview.mjs` 的「布局变更保存字段」断言期望持久化光标 `cursor: 7`，实测偶发拿到 `cursor: 0`。2026-12-27 实测：脚本**单独运行 4 次全绿**，但**连续跑整条 `npm run verify` 链时约一半概率复现**（链式 3 次里失败 2 次）→ 属于负载敏感的时序问题，与 A0 的行尾 / 路径断言无关。
- **根因（已定位）**：在 mock 的 `setState` 上挂带调用栈的日志后复现，拿到完整写入序列——

  1. `cursor: 7`（`onCursor`，初始化落位）
  2. `cursor: 7`（`saveOutlineWidth`，拖拽大纲宽度落盘）
  3. **`cursor: 0`（`onCursor`，来自一次 CodeMirror dispatch）** ← 元凶
  4. `cursor: 0`（`saveEditorLayout`，写布局时把被污染的值一起落盘）

  第 3 步的根子在 `src/main.ts` 拖拽大纲宽度的收尾逻辑：原先用 `window.getSelection()?.removeAllRanges()` 清掉拖拽可能残留的文本选区。拖拽的 `pointerdown` 已 `preventDefault()`，**编辑器全程保持焦点**，这一句会把编辑器自己的 DOM 选区一并清掉；CodeMirror 随即把状态里的光标同步到 0，`onCursor` 再把这个 0 写进持久化状态。于是**拖一次大纲宽度，编辑器光标就跳回文档开头，重开文件也不再回到原位**。
- **修复（已落地）**：新增 `clearStrayTextSelection()`，只在选区**不属于编辑器**（不在 `.cm-editor` 内）时才清；编辑器自己的选区一律保留。生产代码只改这一处，`onCursor` 的写入逻辑与断言强度均未放宽。
- **回归断言**：`scripts/verify-vscode-webview.mjs` 新增「大纲拖拽与布局变更后光标保持不变」——同时断言编辑器实际光标与持久化光标仍为 7。
- **验收**：链式 `npm run verify` 连续 10 次全绿（修复前约 50% 失败）；全量 `npm test` 退出码 0，E2E 断言数由 300 增至 301。

### B1 首屏瘦身（按实测重定目标）

- **实测基线（0.2.9，`npm run build:webview`）**
  - 入口 chunk `index-*.js`：**764 kB**（gzip **260 kB**），CSS 约 22 kB
  - KaTeX **262 kB**、Mermaid **296 kB**，均为懒加载 chunk，**不进首屏**
  - 构建产物共 **314 个 JS chunk / 4.65 MB**（磁盘），其中约 180 个是各语言解析器
- **原定前提有误**：`@codemirror/language-data` 的静态注册表只有 **32 kB 源码**。实测把 `src/code-block.ts` 的静态 import 换成空数组后，入口 chunk 只从 764 kB 降到 **733 kB（gzip 251 kB）**——注册表只值约 **31 kB**。而各语言解析器**本来就是独立懒加载 chunk**，纯文本文档一个都不会加载 → 验收里的「纯文本文档不加载多余语言包」**当前已满足**。
- **入口体积的真实构成**（sourcemap 原始源码统计）
  - `@codemirror` 1070 kB（`view` 492.5、`state` 143.9、`language` 94.8、`autocomplete` 87.9、`commands` 82.7、`search` 47.8）
  - `@lezer` 391 kB（`markdown` 87.5、`common` 84.1、`lr` 71.6、`javascript` 79.0、`highlight` 29.2）
  - 本项目 `src/` 338 kB（约 20%：`table.ts` 48.1、`live-preview.ts` 44.9、`mermaid.ts` 29.1、`main.ts` 27.4、`theme.ts` 24.1）
- **修订后的目标**
  1. 消掉 `>500 kB` 的 chunk 告警：入口 764 kB 仍触发 Vite 警告，需要显式 `chunkSizeWarningLimit` 策略或真正的拆分
  2. 用自建「常用 10–15 种语言」映射替换 `language-data` 静态注册表：省约 31 kB，同时让 VSIX 少带约 300 个语言 chunk
  3. 评估 `@codemirror/autocomplete`（87.9 kB）与 `@codemirror/view` 中非必需部分能否按需加载——取决于真实功能取舍，不做无条件砍
  4. 本项目自身的大模块（`table.ts` / `live-preview.ts`）都在首屏路径上，拆分前先确认能按需加载
- **验收**：记录构建前后入口 chunk 对比；纯文本文档的网络请求不含任何语言解析器 chunk；`build:all` 无大 chunk 告警回归

### B2 回归与基准扩展

- `bench.mjs` 增加：万行文档、超长单行、多表格密集、大量公式 / SVG / Mermaid
- **真实文档回归集**：0.2.7 – 0.2.9 的三个修复（表格后文本行、`=` 假标题、公式 `*`）全部来自真实笔记，说明真实文档是最高产的缺陷来源。建议固化一组样本夹具（DSP 笔记含 MathJax 宏、公式含 `=` / `*`、表格后紧跟正文、CRLF 文件、嵌套 SVG / Mermaid），每修一类边界就在夹具里留一个样本 + 一条断言
- 新功能均补 Playwright / 扩展 mock 用例；保留手工验收清单（主题、vsix 安装、真实宿主）

### B3 多扩展横向压测

- 对比对象至少 3 个（内置 Markdown 预览、Markdown Preview Enhanced、vscode-office / Vditor 等，按实际安装调整），同机同 VS Code 版本、隔离 profile
- 统一文档集与场景（空文档、1k / 10k / 100k 行、超长单行、多表格、公式 / 图形、图片密集；打开、滚动、输入、选区、粘贴、切模式、保存、外部回写）
- 指标：冷启动到可输入、首渲染、掉帧、输入延迟 P50/P95、内存与 CPU、chunk / VSIX 体积；输出可复现 JSON/CSV 与汇总报告（每组 ≥3 轮取中位数/P95）
- 验收：一条命令生成对比报告并写入文档作为性能基线

### C2 / C3（延后）

- 思维导图视图：基于标题与列表层级生成、可交互、可导出
- 导出带样式的 HTML / PDF：扩展侧另存为，自包含样式与图片（Mermaid 直接内联渲染后的 SVG）

### D1 表格拖拽落位动画（FLIP）

- **现状**：行 / 列握柄拖拽排序已落地（4px 阈值分流 click、间隙指示线、Esc 取消、边缘自动滚屏、菜单移动兜底项），松手时经单次 `dispatch` 整表重建；`TableWidget.eq` 为 false 导致 CM 重建 widget DOM，落位有轻微闪变。
- **目标**：drop 后受影响的行 / 列从旧位置平滑滑到新位置（约 150ms ease），消除闪变；不改变文档真值与单步撤销语义。
- **做法（FLIP）**：松手前记录旧单元格 rect（`First`）→ dispatch 后在 `view.requestMeasure` 或下一帧读取新表 DOM rect（`Last`）→ 对每个 cell 施加 `transform: translate(dx, dy)` 抵消位移（`Invert`）→ 下一帧移除 transform 并加 150ms 过渡（`Play`），结束后清理样式。
- **关键约束**：页面缩放用 `transform: scale` 加反比补偿，rect 是视口坐标而 cell 的 CSS transform 处于缩放容器的局部坐标系，位移量须除以缩放倍数（或改用 fixed 克隆层动画）；遵循弱动效模式跳过动画；连续拖拽需先取消上一次动画并清理残留 transform；FLIP 只做视觉位移，不触碰 CM 高度测量。
- **验收**：Playwright E2E 断言拖拽后行 / 列平滑落位且无残留 transform、弱动效模式下跳过；happy-dom 的 `getBoundingClientRect()` 全零，单测只覆盖动画状态清理。

---

## 五、建议执行顺序

1. A1 块手柄 P1（点击菜单）→ P2 快捷增强 → 按反馈决定 P3 拖拽
2. A2 设置面板 → A3 快捷键与补全 → A4 搜索替换
3. B1 首屏瘦身（按实测目标）→ B2 基准与回归集扩展 → B3 多扩展横向压测
4. C2 / C3 / D1 / P3 按需排期，不阻塞主线

> A0（Windows 本地验证链路）与 A5（光标位置持久化偶发丢失）已修复，已从待办中移除。

> 0.2.7 – 0.2.9 连续三个版本都是「真实文档触发」的修复（表格边界、公式解析边界、换行符协议边界），而非新功能。排期时给 B2 的回归集留出与功能同等的优先级。

---

## 六、版本与提交记录

### 0.6.0（行内渲染统一，2027-01-02）

- `4986ce5` 统一行内 Markdown 渲染层并修复尖括号自动链接不可见：新增 `markdown-config.ts` / `autolink.ts` / `inline-render.ts`，删除 `table.ts` 的正则 tokenizer 与 `html-markdown.ts` 的手写行内扫描器；`html-inline.ts` 排除自动链接误判，`live-preview.ts` 修正 `URL` 节点装饰与 `findLinkAt`；新增 `tests/autolink.test.ts`（8 条）
- `bab6aa8` 同步 AOCI 认知条目（新增 4 条、更新 8 条）与基线
- 文档对齐 0.6.0：单测基线由 172 条增至 180 条（21 个测试文件），E2E 基线维持 308 条，本轮未新增 verify 断言

### 0.5.0（表格专项，2027-01-02）

- `f8ac222` 修复表格重扫门控（逐字输入 / 前一行补表头 / 无首管道粘贴）、多表 Tab 换格错位、编辑框内 mousedown 光标定位
- `f562c97` 行列数不齐的表格按全表最大列数补空 `<td>` 渲染
- `7822b70` `tableField` 增量重扫与单元格逐格渲染缓存
- `a69e935` 行 / 列握柄拖拽排序（4px 阈值分流、间隙指示线、Esc 取消、边缘滚屏）与菜单移动兜底项；FLIP 落位动画列为 D1 延后
- `5e912a8` / `1bbc32f` 同步表格拖拽现状并将 FLIP 落位动画列为 D1 延后项，补第六节提交记录
- 文档对齐 0.5.0：单测基线由 149 条增至 172 条（20 个测试文件），E2E 基线维持 308 条，本轮未新增 verify 断言

### 0.4.0

- `91c2e9a` 抽出统一 HTML 渲染策略层 `html-policy.ts`：标签 / 属性白名单、URL 安全校验、安全 style 子集，行内渲染、表格单元格与块级重建共用一份策略
- `ac6b4c2` 行内 HTML 渲染与表格单元格支持：成对标签按语义样式渲染并隐藏字面量、`<br>` / 行内 `<img>` / `<a>`、注释隐藏；单元格 HTML 与公式 / Markdown 混排
- `c9c2664` HTML 块模型统一：任意层级区域扫描、`<details>` / `<div>` 内嵌 Markdown、块内嵌套 SVG、`updateDOM` 就地更新（`<details>` 状态保留、清洗模板缓存）、点击按 DOM→源码偏移定位
- `94887bd` HTML 标题进大纲与锚点（显式 `id` 优先）、安全 style 子集与标题 `id` 开放、常用属性补全、`video` / `audio` 安全源渲染（CSP `media-src` 增加 `https:`）
- 本文档同步至 0.4.0：单测由 102 条增至 149 条（E2E 基线维持 308 条，本轮未新增 verify 断言）

### 0.3.0

- `68523e9` 公式块边界解析更稳健：闭合 `$$` 后仅吸收 `\tag` / `\label` / `\nonumber` / `\notag` 等编号指令，单行 `$$...$$` 后跟标点或正文时后缀保留在公式旁，清洗零宽字符与异常空白；渲染失败时在公式下方直接显示 KaTeX 报错原因
- `db7ee1b` + `adbe44f` 块级内容（公式 / Mermaid / HTML / SVG / 图片）进入与退出编辑态增加入场过渡与高度平滑：用块级 widget 的 `margin-top` 承担高度差（不动 CodeMirror 测量的元素高度），动画结束归零并 `requestMeasure` 对齐高度图；弱动效模式跳过全部动画
- 本文档同步至 0.3.0：E2E 基线由 301 条增至 308 条（ui 78 → 85），单测由 99 条增至 102 条

### 0.2.10

- `4682440` 修复 Windows 本地 `npm test` 红灯：新增 `.gitattributes` 把 Biome 受检范围（`*.ts` / `*.mjs` / `*.css` / `*.json`）固定为 LF 检出（仓库内容本身一直是 LF，未发生任何行尾变化）；扩展 E2E 的 `localResourceRoots` 断言改为经 `normFsPath()` 归一化分隔符后比较，不再依赖 POSIX 路径写法
- `032dcf8` 修复拖拽大纲宽度会清掉编辑器自己的 DOM 选区、导致光标跳回文档开头并污染持久化状态的问题（根因 `removeAllRanges()`）；新增「拖拽与改布局后光标保持不变」回归断言
- 本文档同步至 0.2.10 并按实测重写（A0 / A5 标记完成），E2E 基线由 300 条增至 301 条

### 0.2.9

- `74502b8` 统一宿主与 webview 换行符空间，CRLF 文档恢复增量编辑
- `a27746f` 公式块内 `=` 行产生的假标题不进大纲、锚点与标题样式
- `aeeff43` 公式里的 `*` 不再被误判为强调标记，正文不再误变斜体
- `0ef0dc1` VS Code 调试配置改为本地保留，不随仓库分发
- `88d4a54` 同步 README 中的公式、换行符与调试说明
- 本文档补齐 0.2.7 – 0.2.9 记录，并按实测核对重写现状与 B1 目标

### 0.2.8

- `2fc9236` 兼容 MathJax `\circled` 宏，避免 DSP 公式报错回退

### 0.2.7

- `bfc3432` 表格单元格统一撤销历史与渲染刷新；宿主撤销 / 重做转发 CM 单一历史栈；表格后紧跟的无管道符文本行按段落渲染

### 0.2.6

- `4cab2af` 移除左侧块手柄（`+` 与 `⠿`）：删除 `#block-handle`、`mdviewer.showBlockHandle` 设置与相关逻辑 / 样式 / 测试；扩展配置读取与 README / CHANGELOG 同步更新
- 本文档重写：对齐现状、清理重复与错位编号，新增第三节块手柄设计方案

### 0.2.5（`cd1007b`）

- `b887b01` 表格空行等高、单元格点击落光标与格内撤销栈、右上角整表删除按钮

### 0.2.4（`601757c`）

- `2270f8f` 外部写盘用文件监听兜底刷新渲染

### 0.2.3（`4247368`）

- `7b7243f` 外部改写磁盘文件后同步刷新渲染

### 0.2.2（`8e2dbff`）

- `e9c7a97` 行内 `<sub>` / `<sup>` 渲染
- `8d1e907` 暗色主题反转引用 SVG 图片（`mdviewer.darkInvertSvg`）
- `c6e24a8` 内联 SVG 深色墨水自动适配主题
- `376b583` 大纲高亮跟随滚动并自动滚入可视区

### 0.2.1（`31d0886`）

- `9e6e893` 表格行内公式 `|` 不误拆列、块级 widget 高度测量修复
- `e0b3ef4` HTML 区块渲染（README 徽章 / 居中排版）

### 0.2.0 及之前

- `88f7126` 大纲增强（搜索、公式标题、跳转定位）
- `3a15cbf` 页面缩放改用 transform 修复定位偏移
- `f9b5c10` 阶段一：主题排版跟随、vsix 打包、撤销同步与 Ctrl+Z 冲突修复
- `0f29932` 粘贴 / 拖入图片；`d6973be` KaTeX 公式；`53d60a3` 锚点导航
- `2f9ffbe` 代码块语言菜单 / 行号 / 独立区域；`68e7f95` / `8a194fc` / `366853d` SVG、Mermaid 与放大预览窗口
- `1e4b141` / `245224e` 表格可编辑 widget、行列对齐命令、行 / 列握柄菜单
- `8179653` / `485a8b1` / `995d09e` 工程化（Biome / Vitest / CI / README 重写）；`76ec260` 引用图片编辑态；`8002944` 行高语义兼容

---

## 七、完成定义（每项通用）

- 两侧 `tsc --noEmit` 0 错误，`npm run build:all` 通过
- 相关 `scripts/verify-*.mjs` / `tests/*.test.ts` 全绿、0 页面报错；**Windows 本地 `npm test` 同样必须全绿（A0 修复前无法达成）**
- 已更新 `extension/CHANGELOG.md` 与 `README.md`；`.workbuddy/` 仅本地留存，不作为交付物
- 用户确认后在 `main` 提交，提交信息 `feat/fix: ...`
