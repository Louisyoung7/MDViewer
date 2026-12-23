# MDViewer 后续路线清单

> 基线：`1e4b141`（阶段一 1–3 项、阶段二第 4/5/7/8/9 项、表格增强与 SVG/Mermaid 放大预览窗口均已落地并提交；Live Preview 编辑、VS Code 扩展桥接、主题排版跟随、图片粘贴、KaTeX 公式、锚点导航、代码块细节、内联 SVG、Mermaid 渲染、放大预览窗口、表格可编辑 widget 与行列/对齐命令）
> 当前进度：阶段一 3/3 完成；阶段二 4/5/6/7/8/9 全部完成（表格增强 M7 + M8 + M9、公式边界与引用图片编辑态渲染均已落地并提交），阶段三、四、五待做。
> 状态：`[ ]` 待做 · `[~]` 进行中 · `[x]` 已完成。按推荐执行顺序排列，每完成一项补上对应验证脚本用例与提交记录。

---

## 阶段一：成为完整 VS Code 扩展（已完成，待用户真实 VS Code 验收）

- [x] **1. 主题与排版跟随 VS Code**
  - [x] webview 界面颜色改为语义 CSS 变量（`style.css` 的 `--bg` / `--panel` / `--fg` / `--accent` …），在 `body.vscode-dark / vscode-light / vscode-high-contrast*` 下映射到 `--vscode-*` 宿主变量；`theme.ts` 里所有硬编码色值已清除
  - [x] 亮色 / 暗色 / 高对比主题切换时实时生效（纯 CSS 变量，不刷新、不需消息）
  - [x] 从 `editor.*` 配置（含 `[markdown]` 语言覆盖）读取并下发：`fontFamily`、`fontSize`、`lineHeight`、`tabSize`、`wordWrap`；`onDidChangeConfiguration` 热更新，通过 CSS 变量 `--md-font-*` + Compartment 重配置折行/Tab；`lineHeight` 按 VS Code 语义换算（0 自动、<8 为字号倍数、≥8 为像素，结果取整并钳制到 8–150px，修复 TRAE 默认 1.73 被误当 2px 导致正文行高塌陷）
  - [x] 独立 Web 模式跟随 `prefers-color-scheme`（One Dark Pro 暗色 / One Light 风格亮色），保留原暗色为深色默认
  - [x] 验收：`verify-vscode-webview.mjs` 覆盖主题变量切换、排版热更新与恢复、独立 Web 亮/暗色板；`verify-ui / verify-layout / verify-resize` 通过
  - 注意：`editor.wordWrap` 为 `off`（VS Code 默认）时不折行、横向滚动；设为 `on` / `bounded` / `wordWrapColumn` 启用折行。`editor.fontFamily` 会同时作用于正文与代码字体

- [x] **2. 打包 `.vsix` 并补齐扩展入口**
  - [x] `extension/package.json`：`publisher`（louisyoung7）、`license` MIT、`icon`（`media/icon.png` 128×128）、`keywords`、`categories`；移除 `private`
  - [x] 仓库根 `README.md` + `LICENSE`；扩展目录 `extension/README.md` + `LICENSE` + `.vscodeignore`
  - [x] 命令：`MDViewer: Open with MDViewer`（资源管理器右键 `.md` / `.markdown` 可见）、`MDViewer: Open Source in New Tab`（编辑器标题栏铅笔按钮，新标签页用默认文本编辑器打开源码并与 MDViewer 实时同步）、`Set as Default Editor for Markdown`（写用户级 `workbench.editorAssociations`，保留其它已有项；也支持在 `settings.json` 的 `workbench.editorAssociations` 中直接配置）、`Restore VS Code Default Editor for Markdown`
  - [x] 配置项（`contributes.configuration`，均已生效）：`mdviewer.defaultMode`、`mdviewer.showBlockHandle`、`mdviewer.defaultWidthMode`、`mdviewer.editorWidth`、`mdviewer.editorAlign`
  - [x] 打包脚本：`npm run package:extension`（版本检查 → 类型检查 → Biome lint → `build:all` → `vsce package --no-dependencies`），产物 `extension/mdviewer-0.1.0.vsix`（最近一次打包约 383 文件 / 约 2.6MB，含 KaTeX 与 Mermaid 惰性 chunk；阶段二公式落地时为 183 文件 / 1.57MB），`*.vsix` 已加入 `.gitignore`；`.gitignore` 改为只忽略 `extension/media/webview/` 以保留图标
  - [x] 验收：`verify-extension.mjs` 校验 manifest、图标/README/LICENSE 存在、命令注册与执行、setAsDefault/restore 配置合并逻辑；vsix 打包成功
  - 待办（真实宿主）：用户执行 `code --install-extension extension/mdviewer-*.vsix` 后走查命令与设置项。粘贴图片保存目录配置随阶段二第 4 项一起加

- [x] **3. 撤销/重做与宿主机同步一致性**
  - [x] **修复关键竞态**：扩展侧用串行 `editQueue` 依次执行 `applyEdit`，快速连续输入/粘贴不会因前一条未落盘而误判不同步、回滚文本；保存（按钮 / Ctrl+S）也排在队列之后，不会保存旧内容
  - [x] **修复历史污染**：远端回放（`update` 与 init 初始文本）加 `Transaction.addToHistory.of(false)`，不再进入 CodeMirror 撤销历史；webview `Ctrl+Z` 只撤销本地编辑，远端追加内容保留
  - [x] **增量校验**：应用前校验 `applyWebviewEdits(syncedText, changes) === text`，过期基线 / 越界 / 重叠增量直接丢弃并回发宿主真值（`protocol.ts` 新增纯函数 `applyWebviewEdits`）
  - [x] dirty 状态：`onDidChangeTextDocument` / `onDidSaveTextDocument` 统一同步（去重），保存后圆点复位
  - [x] 多编辑器同文档：A 编辑 → B 收到 `update`；B 基于新基线编辑 → A 收到 `update`；B 基于过期基线发送 → 被丢弃并回发宿主真值
  - [x] 验收：`verify-extension.mjs` 覆盖串行队列、保存等待队列、失效增量回退、webview 撤销/重做增量、宿主原生撤销回放、多编辑器广播/过期校验，全绿；`verify-vscode-webview.mjs` 新增真实键盘 `Ctrl+Z / Ctrl+Y` 历史隔离用例，全绿
  - 修复（真实宿主冒烟）：VS Code webview 预载会把 Ctrl/Cmd+Z 转发给宿主触发 `CustomEditorInput` 原生撤销，与 CM 撤销并发导致 `applyEdit` 失败、弹「应用编辑失败」；`src/vscode-bridge.ts` 在 document 冒泡阶段拦截撤销/重做键不让其到达 window 预载（输入框保留浏览器原生撤销；按钮/空白处直接作用于 CM），`markdownEditorProvider.ts` 中 `applyEdit` 失败改为静默对齐；测试见 `verify-vscode-webview.mjs` 的 preload 模拟与 `verify-extension.mjs` 的 `applyEditFailure`
  - 修复（磁盘外部改写不刷新）：VS Code 对「仅 dirty 变化」和「整体重载文档」都会发出 `contentChanges` 为空的事件，原实现据此直接 return，导致 AI 助手等外部程序改写磁盘文件后 webview 收不到 `update`、只能重开文件；改为统一以文本比对决定是否回放，`verify-extension.mjs` 新增 `diskReloadUpdate` 用例（75 项检查全绿）
  - 修复（文件监听兜底）：外部程序（如 Trae AI 助手）直接写盘时 VS Code 未必重载文本文档、不触发 `onDidChangeTextDocument`，仅靠文档事件仍会漏刷新；`markdownEditorProvider.ts` 增加 `createFileSystemWatcher` 监听当前文件（60ms 防抖），读盘与文档文本比对：文档未修改则整篇替换对齐并保存清除脏标记，webview 落后时补发 `update`，文档有未保存修改时不覆盖；`verify-extension.mjs` 新增无文档事件的磁盘改写与 dirty 保护用例（78 项检查全绿）
  - 说明：真实 VS Code 里 webview 内 Ctrl+Z/Ctrl+Y 走 CM 历史并经 WorkspaceEdit 回写（已验证）；宿主菜单 / 快捷键触发的原生撤销走 `update` 回放（已验证）。宿主自身撤销栈按 `WorkspaceEdit` 分组，与 webview 分组粒度不保证一致，属已知设计边界；真实宿主菜单撤销需要用户顺手验证

---

## 阶段二：写 Markdown 的高频缺口

- [x] **4. 粘贴 / 拖入图片**
  - [x] 剪贴板图片（`Ctrl+V`）与拖入图片文件：VS Code 模式由扩展写入相对目录（同目录或配置的 `assets/`），返回相对路径并插入 `![](path)`
  - [x] 自动生成不冲突文件名（时间戳/哈希），重名不覆盖
  - [x] 独立 Web 模式退化为 Blob/dataURL 或提示
  - [x] 验收：粘贴截图后立刻在 Live Preview 显示、文件落盘、保存后重新打开路径仍有效；补 `verify-vscode-webview` / `verify-extension` 用例
  - 实现：`src/image-paste.ts` 在 `view.dom` 捕获阶段拦截含图片的 paste / drag / drop，普通文字与非图片文件不受影响；`EditorHost.saveImage?` + `protocol.ts` 的 `saveImage / imageSaved / imageError` 异步请求-响应（`vscode-bridge.ts` 的 `createVsCodeHost` 维护 pending 表，15s 超时）；扩展 `saveImageToDisk` 校验 base64/格式/大小（≤25MB），按 `mdviewer.imageSaveDir`（相对文档目录，默认 `assets`；显式留空才写同目录；自动过滤 `..`/绝对路径）建目录，文件名 `image-YYYYMMDD-HHmmss-<8位hex>.<ext>`，`fs.stat` 冲突循环追加 `-1/-2…`；非 `file://` 文档返回 imageError；独立 Web 用 `URL.createObjectURL` 并用 toast 提示仅本次会话有效。粘贴/拖入插入是一次可撤销 transaction，自动走增量同步与草稿持久化。
  - 验证：`verify-extension` 覆盖 assets/ 与同目录落盘、字节一致、首候选冲突追加 `-1`、非法 base64/不支持格式拒绝；`verify-vscode-webview` 覆盖粘贴 `saveImage` 往返、base64 一致、相对路径渲染（`md-demo.svg` naturalWidth=640）、错误回退不改文档+toast、拖入落点插入、文字粘贴不触发；`verify-ui` 覆盖独立 Web Blob 兜底提示与 1×1 PNG 渲染、拖入图片不触发 FileManager 打开文件；全部套件与两侧 tsc、`build:all` 通过
  - 待办（真实宿主）：用户真实 VS Code 里粘贴截图 / 拖入图片后确认文件落盘与相对路径重新打开仍可显示

- [x] **5. KaTeX 公式渲染**
  - [x] 行内 `$...$` 与块级 `$$...$$` 在 Live Preview 渲染为公式 widget；块级公式编辑态源码显示在上方、下方继续渲染，行内公式只露源码
  - [x] KaTeX 资源懒加载，不拖慢首屏；解析失败回退显示原源码
  - [x] 不误伤普通文本里的 `$`（货币、行内代码、代码块、转义 `\$`）
  - [x] 验收：新增公式示例到 `sample.ts`，Playwright 覆盖行内/块级/失败回退/光标进入露源码
  - 实现：新增 `src/lazy-render.ts`（`LazyRenderer`：资源懒加载只加载一次、按 key 缓存 HTML、`invalidate()` 代际丢弃过期结果、失败交给 `onError`，供后续 Mermaid 复用）；`src/math.ts` 用 `import("katex")` + 动态 `import("katex/dist/katex.min.css")` 懒加载（构建拆出独立 `katex-*.js` / `katex-*.css` 与字体资源）；行内 `findInlineMathInLine` 保守规则（开头 `$` 后非空白、结尾 `$` 前非空白且后面不跟数字、跳过转义 `\$` / `$$` / 代码 / URL），块级由 `mathField` StateField 整块扫描 `$$...$$`（跳过围栏/缩进代码块、空行终止未闭合块）并以 block widget 渲染；`live-preview.ts` 在可见行预收集跳过区间、跳过公式区间内的 markdown 修饰避免 decoration 重叠，块级公式点击 widget 或光标进入块内部时源码保留在上方可编辑、块末尾挂块级 widget 在下方继续渲染，移出恢复纯渲染（严格内部选区，文档首尾边界不误激活；点击 widget 时显式把光标落在公式内容行）；行内公式保持原样仅露出源码；解析失败显示原源码 + 波浪下划线 + `title` 错误信息；`emptyCursorKey` 对含 `$` 的行附加光标位置保证进出公式即时刷新
  - 验证：`verify-vscode-webview` 新增页面 7：行内 2 / 块级 2 KaTeX 渲染、错误公式回退且不改文档、货币 `$5 和 $10` / 转义 `\$x\$` / 行内代码 / 围栏代码不误判、点击行内公式露源码且移开恢复、点击块级公式后源码在上方且图形继续渲染、移开恢复、纯文本文档首屏无 KaTeX 资源且首次出现公式后才加载；`verify-ui` 新增 `standaloneMath`（样例公式渲染、行内点击露源码、块级点击上方源码下方渲染与恢复）；`verify-layout / verify-resize / verify-extension` 回归通过，页面 0 报错；两侧 `tsc` 0 错误、`build:all` 通过；另用静态服务验证构建产物动态 CSS/字体正常加载

- [x] **6. 表格增强（分三步）**（M7 + M8 已提交 `1e4b141`，M9 握柄与解析修复已提交 `245224e`）
  - [x] **第一步**：单元格内联格式（粗体、斜体、行内代码、删除线、链接、行内 `$...$` 公式）在表格 widget 中按样式渲染
  - [x] `Tab / Shift-Tab` 在相邻单元格间跳转并进入源码编辑
  - [x] 表格命令：上方/下方加行、左侧/右侧加列、删行/删列、列对齐（`:---` `:---:` `---:`），接入顶栏「表格操作」按钮与表格 widget 内菜单（源码模式与 Live 模式均可用；v0.2.5 起表格右上角改为红色垃圾箱整表删除按钮）
  - [x] **第二步**：可编辑表格 widget —— 表格常驻渲染为 HTML table，点击单元格就地编辑（显示该格 Markdown 源码，Enter / 失焦写回、Esc 取消、Tab / Shift+Tab 换格），编辑期间其余单元格与表格操作按钮保持渲染可用；源码态编辑路径由顶部「源码模式」显式保留
  - 说明（设计修正）：最初 M7 采用「点击露源码、widget 让位」，导致进入编辑后扩展操作按钮消失；用户指出这与所见即所得目标冲突，故重做为常驻 widget + 单元格就地编辑。`src/table.ts` 用模块级 `activeCellEdit` / `lastCell` 管理编辑态与命令目标（编辑期间不 dispatch 以免 widget 重建打断输入，提交时只替换 trim 后的内容区间并转义裸 `|`）；`tableClickHandler` 点击后调 `editTableCell`，注意 `closest("[contenteditable]")` 会误命中 CM 的 `.cm-content`，必须限定 `.cm-md-table-cell-editor`；`live-preview.ts` 的 `tableField` 简化为常驻渲染（移除 active/dirty 让位逻辑），源码真值变化时重扫；`main.ts` 在保存 / 切模式 / 替换文档 / 格式化前先提交未写回的单元格
  - [x] 验收：`verify-ui` 补表格格式化、Tab 导航与行列操作；`verify-vscode-webview` 页面 13 覆盖真值回写 / 远端不回声 / 撤销；`bench.mjs` 加 60 行表格基准
  - 实现：新增 `src/table.ts`（表格模型解析按未转义 `|` 切分，兼容全空单元格；`renderTableInline` 用 DOM API 渲染受限内联格式并过滤 `javascript:` 等协议、`isSafeExternalUrl` 把控外链，且先用 `findInlineMathInLine` 切出行内公式再解析其它标记（否则 `$T_s=1/R_B$` 的成对下划线会先被 `_..._` 斜体规则吃掉），公式复用 `renderMathInto` 的 KaTeX 懒加载 / 失败回退管线；`tableNavigateCell` 首末格跳出表格；`tableClickHandler` 接管 mousedown，按单元格的 `data-row/data-col` 把光标放进对应源码格（表格 widget 的 `ignoreEvent()` 必须为 `false`，否则 CM 的 `eventBelongsToEditor` 会在处理器之前丢掉事件）；`runTableAction` 的全部命令只做 `view.dispatch`，原生进入撤销历史与增量同步；删表头被拒绝以免破坏 markdown 表格结构）；`live-preview.ts` 的 `TableWidget` 接入内联渲染与工具按钮，`keymap.ts` 的 Tab / Shift-Tab 先走单元格跳转再回退列表缩进，`main.ts` / `index.html` 接入顶栏菜单，`theme.ts` 补充表格内联格式与菜单样式，`sample.ts` 增加表格增强样例
  - 验证：`verify-ui` 的 `tableEnhance` 全绿（strong/em/code/del/link、3 个行内 KaTeX 公式 0 失败、点击单元格就地编辑且表格/公式/按钮保持渲染、Tab 换格与 Shift+Tab 回退、Enter 写回源码、编辑态下直接执行加行命令、源码模式显示 markdown、加行/加列/对齐/删列/删行、撤销）；`verify-vscode-webview` 页面 13 的 7 项 checks 全绿（含 3 个行内公式、就地编辑写回宿主 1 条 edit、宿主回放不回声、`Ctrl+Z` 撤销加列）；`verify-extension / verify-layout / verify-resize` 回归通过，页面 0 报错；两侧 `tsc` 0 错误、`build:all` 通过
  - 基准（本机）：60 行含内联格式的表格整篇写入 5.7ms，选区移动 p50/p95/max = 0.1/0.3/0.4ms，连续 5 次「下方插入行」命令 p50/p95/max = 2.0/5.7/5.7ms，表格常驻渲染无需反复重建，>50 行操作不卡顿
  - [x] **第三步（M9）**：行/列悬停握柄与专属菜单 + 行列命令解析修复（已提交 `245224e`）
    - 握柄：表头每列上方、每个数据行左侧留出悬停触发区，鼠标移到附近显形六点握柄；点击列握柄打开列菜单（在左边/右边插入一列、删除列、居左/居中/居右，当前对齐高亮）、点击行握柄打开行菜单（在上方/下方插入一行、删除行），无需先把光标放到某行/某格；菜单操作按「表格序号 + 行/列」定位，提交未写回的单元格编辑后依然准确
    - 修复「点插入行/列后现有内容消失」：`parseTableModel` 改为按 GFM 规则拆分单元格（兼容省略首尾管道符、转义 `\|`、全空单元格、紧跟表格的普通文本行），分隔行对齐解析共用同一拆分；渲染层 `parseTable` 复用同一解析避免两边不一致；列增删整表重建时把各行补齐到统一列数，防止畸形行丢内容
    - 单元格进入就地编辑替换 DOM 后，提交 / 取消会重新挂载握柄；顶栏「表格操作」保留通用菜单兜底
    - [x] **v0.2.5 表格修复**：空单元格用 CSS 伪元素占位撑起行高（插入行 / 列不再偏矮）；点击单元格按点击坐标落光标不再全选整格，编辑框内置本地撤销 / 重做栈（`Ctrl/Cmd+Z`、`Shift+Z` / `Y`，兼容 IME 合成输入，栈空交回 CodeMirror 历史）；右上角「⋯」改为红色垃圾箱按钮，`deleteTable` 单步删除整表并清理相邻空行，工具按钮层级提到列握柄之上避免点击被挡；`tests/table.test.ts` 新增整表删除与空单元格单测，`verify-ui` 新增 `tableFixes` 7 项断言
    - 修复表格单元格内行内公式含 `|`（如绝对值 `$|\vec J_d|$`）被误拆成多列：`splitTableRow`、单元格写回 `escapeCellText` 与列增删后的 `cellPosInText` 统一复用 `findInlineMathInLine` 识别公式区间，公式内的 `|` 不作分隔符也不被转义；`tests/table.test.ts` 新增回归用例
    - 验证：`verify-ui` 新增 `tableHandles` 10 项 checks 全绿（握柄数量与悬停显形、列/行专属菜单与对齐高亮、无首尾管道符表格列插入保留首尾内容、行插入保留内容、编辑中直接点握柄提交后插列、Esc 后握柄恢复、紧跟表格文本不被吞）；`verify-vscode-webview` 页面 13 新增 `handleColInsert` 通过（宿主真值回写与内容保留）；`verify-layout / verify-resize / verify-extension / bench` 全部通过，页面 0 报错；两侧 `tsc` 0 错误、`build:all` 通过（主 chunk 约 740KB）

- [x] **7. 锚点链接与标题导航**
  - [x] 标题生成稳定 slug，支持中文/重复标题去重（`src/anchors.ts`：GitHub 风格 slug 保留中文、去标点、空白转 `-`、同名标题追加 `-1/-2`；按文档对象缓存索引）
  - [x] 点击 `[xx](#标题)` 或 `Ctrl+点击` 滚动到对应标题并定位光标（渲染态点击即跳，编辑态 `Ctrl/Cmd+点击` 跳；支持 URL 编码锚点；`scrollIntoView y:start`）
  - [x] 悬停标题显示锚点/复制链接；不存在锚点给出提示而非静默（标题行右侧绝对定位按钮，点击复制 `#slug` 并 toast；失效锚点 `未找到锚点：#xxx`）
  - [x] 验收：Playwright 覆盖点击跳转、中文标题、重复标题、失效锚点（`verify-vscode-webview` 页面 8：中文/编码/重复标题 `#重复标题-1` 跳转、编辑态普通点击不跳而 Ctrl+点击跳、失效锚点 toast、悬停显隐与复制、标题含标点 slug `c-与-ros2`；`verify-ui` 新增 `standaloneAnchors`；全部 0 报错）

- [x] **8. 代码块细节**
  - [x] 点击语言徽章可切换/选择语言（常用语言列表 + 自由输入）：新增 `src/code-block.ts` 解析出 `CodeBlock` 模型（语言 / meta / CodeInfo 区间）与 `COMMON_LANGUAGES` 注册表；徽章改为按钮，点击打开 `.cm-md-lang-menu`（搜索输入框 + 常用语言列表 + 键盘上下/Enter/Esc，点击外部/滚动自动关闭），只改写围栏 `CodeInfo` 区间，保留其他 meta token；`text/plaintext` 等纯文本输入规范化为清除语言
  - [x] 未识别语言回退纯文本不高亮，不报错：`editor.ts` 的 `codeLanguages` 改用 `resolveCodeLanguage` 精确匹配名称/别名（返回 null 即纯文本，避免 `text` 被模糊匹配成 LaTeX）；未知语言徽章带虚线下划线 + 提示，已实测未知块 0 个高亮 token、已知语言动态加载后正常高亮
  - [x] 可选行号开关（按代码块或全局配置）：`mdviewer.codeLineNumbers` 进 `EditorSettings`（`codeBlockSettingsField` StateField 热更新，切换源码/预览模式不丢）；围栏 meta 的 `linenos` / `nolinenos` 逐块覆盖；行号用 `Decoration.line({ attributes: { data-ln } })` + CSS `::before` 绝对定位渲染，折行对齐、不参与选中；徽章菜单复选框按块写入/移除 meta
  - [x] Mermaid 代码块见第 9 项（与内联 SVG 共用 SVG 清洗、主题与懒渲染管线）
  - [x] 代码块独立区域体验：围栏与语言标记全程隐藏（不随光标/选区露出），起始围栏行改造成 28px 头部条，语言徽章与复制按钮固定在头部右上角，结束围栏行折叠为零高度；`Ctrl/Cmd+A` 在代码块内只选中当前 `CodeText` 正文（再按一次回退为全选整篇）；隐藏围栏行的光标自动弹回可见正文，首行 Backspace / 末行 Delete / 紧邻正文的边界删除被拦截，避免把隐藏围栏并进正文；代码块底色改由 `::before` 承载且 `z-index: -3` 压在 CM 选区层（`-2`）之下，选区高亮可见且仍位于文字下方
  - 验证：`sample.ts` 新增 `json linenos` 示例；`verify-vscode-webview` 新增页面 9（菜单打开/列表/输入框/视口内、列表选择与自由输入切换语言、非法输入报错不改文档、键盘选择、清除语言保留 `nolinenos` meta、单块行号开关、全局 `codeLineNumbers` 热更新、编辑态仍隐藏围栏且行号/头部保留、头部点击落首行代码、`Ctrl+A` 选代码块正文/再按全选文档、上下方向键跳过隐藏围栏、首行 Backspace / 末行 Delete 边界保护、选区层与伪元素层级关系）；`verify-ui` 新增 `standaloneCodeBlocks`（含头部/尾部/层级字段）；`verify-extension` 覆盖配置读取与热更新；回归全绿、页面 0 报错，主 chunk 体积基本不变（666KB）

- [x] **9. SVG 与 Mermaid 渲染（分两块）**
  - **SVG**
    - [x] 图片形式 `![](diagram.svg)` / `<img src="diagram.svg">`：复用现有图片 widget 与 `resourceBase` 解析，验证 VS Code webview（`img-src ${webview.cspSource}`）与独立 Web 相对路径都能显示；加载失败回退替代文字；作为 `<img>` 加载时浏览器天然不执行 SVG 内脚本（`live-preview.ts` 新增单行独立 HTMLBlock `<img>` 解析并复用 `ImageWidget`）
    - [x] 内联嵌入 `<svg>...</svg>`（Markdown HTML block，及块内单独的 `<svg>` 片段）：新增 `src/svg.ts` 的 `svgField` StateField 扫描 HTMLBlock 与 Paragraph（覆盖多行纯 SVG 块、`<div>` 等块内整行 `<svg>` 片段、单行完整 `<svg>...</svg>` 以及段落中行内片段），非编辑态渲染为 `SvgWidget`；光标/选区进入范围或点击图形时源码保留在图形上方（原编辑区可编辑，图形继续渲染在源码下方；行内片段紧随源码后渲染），移出恢复纯图形；所有 Markdown 图片引用与独立 HTML `img`（含 SVG 与普通位图）均在编辑态保留源码于上方并继续显示图片；不改文档真值；编辑源码时图形实时按新源重渲染
    - [x] 安全清洗（内联 SVG 必须走这条）：`sanitizeSvg` 用 `DOMParser("image/svg+xml")` 解析并拒绝 DOCTYPE/ENTITY；检测到 `<script>`、`<foreignObject>`、`iframe/object/embed/form`、SMIL 动画、`on*` 属性、`javascript:`/`vbscript:`/`data:text/html`、外部 `href`/`xlink:href`/`src`（仅允许 `#id` 与 data:image 位图）、外部 `url()`、`@import`、`expression()` 等即整体回退显示原始源码并带 `title`/`data-svg-error` 说明；解析失败同样回退
    - [x] 样式与 ID 隔离：渲染结果放入 Shadow DOM（基础样式 `contain: paint` 防止 fixed 溢出），作者 `<style>` 不污染编辑器 UI，`:root` 映射为 `:host`；`rewriteSvgIds` 为每个实例生成 `md-svg-N-` 前缀，重写 `id`、`url(#id)`（属性与 CSS）、`href/xlink:href="#id"`、`aria-labelledby/describedby` 与 CSS `#id` 选择器，同文档多张 SVG 渐变 / clipPath 互不串用
    - [x] 懒渲染与主题：复用 CodeMirror 视口虚拟化，离开渲染视口的 SVG widget 不创建 DOM / 不解析；`currentColor` 与宿主 CSS 变量可自然继承（`svgColor === textFill` 验证），不强制改作者自带配色
    - [x] 验收：`sample.ts` 新增 `### SVG 图形` 样例（图片与 HTML `<img>`、渐变 + 文本 + clipPath + 两图同 ID + 含 `<script>`/`onload` 的恶意样例）；`verify-vscode-webview` 新增页面 10：`![]` 与 `<img>` 均加载 640×170、3 个块渲染 + 1 个段落行内 SVG、同 ID 前缀不同且 `fill`/`clip-path` 引用匹配各自渐变、作者 `#id` 选择器与 `:root` 变量生效、`currentColor` 等于宿主 `color`、外层 `.cm-content` 未被作者样式污染、点击后源码可见且位于图形上方、图形保持渲染、文档不变、移开恢复、引用 SVG（Markdown 图片与 HTML `img`）点击后源码在上方且图片仍渲染、所有 Markdown 引用图片（含普通位图）与独立 HTML `<img>` 点击后源码在上方且继续渲染（`refRaster`）、修改 `stop-color` 后重渲染为 `#00ffff`、恶意脚本/外链/解析失败 3 例均回退源码且 `window.__svgXss` 为空；`verify-ui` 新增 `standaloneSvg` 与 `standaloneImageBelow`（位图与独立 HTML `<img>` 点击源码在上、图片在下继续渲染、点击下方图片保持编辑态、移开恢复）；`verify-layout / verify-resize / verify-extension` 回归通过，页面 0 报错；两侧 `tsc` 0 错误、`build:all` 通过（主 chunk 666KB → 681KB）
  - **Mermaid**
    - [x] ```` ```mermaid ```` 代码块在非编辑态渲染为图 widget（渲染结果是 SVG，复用上面的清洗与插入管线），光标进入或点击图形时源码保留在上方可编辑、图形继续渲染在源码下方（与内联 SVG / 块级公式一致），离开后按新源码重新渲染
    - [x] 按需懒加载 mermaid：单独打包为动态 chunk，文档首次出现 mermaid 块才加载，不拖慢首屏；验证 VS Code webview CSP（`script-src ${webview.cspSource}`）下动态 `import()` 可用，不可用时回退代码高亮
    - [x] 主题跟随 VS Code 亮/暗/高对比：用 `themeVariables` 映射 `--bg/--fg/--accent` 等语义色，主题切换时使缓存失效并重渲染；独立 Web 跟随 `prefers-color-scheme`
    - [x] 异步渲染队列与缓存：按「源码 hash + 主题 + 容器宽度」缓存 SVG；文档快速修改或滚动离开时取消/丢弃过期渲染；语法错误或渲染异常回退显示原代码块 + 错误提示，不弹崩溃、不影响继续编辑
    - [x] 安全与布局：`securityLevel: 'strict'` + DOMPurify，禁用点击回调/外链；图宽度自适应编辑区，超宽横向滚动；图过大时限制最大高度
    - [x] 体积与性能评估：记录 mermaid chunk 体积、首次渲染耗时、冷启动到可输入耗时（`bench.mjs`）；若体积超预期，评估只注册常用图类型或点击/落焦才渲染
    - [x] 验收：`sample.ts` 增加 flowchart + sequenceDiagram + 一个错误语法样例；Playwright 覆盖渲染、源码切换、主题切换、错误回退、多图缓存、文档修改后重渲染；确认首屏主 chunk 体积不增加
    - 实现：新增 `src/mermaid.ts`（只在 `mermaidField` StateField 中扫描 `FencedCode` 且语言为 `mermaid`）：`MermaidWidget` 非激活态用 block replace widget 渲染，激活态在块末尾 `b.to` 挂块级 widget（`cm-md-mermaid-below`）让图形继续渲染在源码下方；`mermaidClickHandler` 点击图形/错误回退块把光标放进代码正文，`live-preview.ts` 在非激活态跳过该块的代码块装饰、激活态交回代码块界面；widget 挂载前先同步查缓存，点击切换编辑/非编辑态不触发重渲染也不闪现加载态；`code-block.ts` 注册 Mermaid 语言与徽章提示；`editor.ts` 挂载 `mermaidField` / `mermaidClickHandler` / `mermaidThemePlugin`。动态 `import("mermaid")` + `import("dompurify")`（失败重置可重试）；`render()` 传 `theme: "base"`、`securityLevel: "strict"`、`suppressErrorRendering: true`、`themeVariables`（从 `--bg/--code-bg/--fg/--fg-strong/--fg-dim/--accent/--table-border` 读取并混合出 primary/secondary/note 色，`fontFamily` 取编辑器计算样式）；SVG 经 DOMPurify（`USE_PROFILES: svg/svgFilters`、禁 `foreignObject/script/...` 与 `on*`）再用 `sanitizeSvg` 校验，`mountMermaidSvg` 复用 `rewriteSvgIds` + open Shadow DOM，按自然宽高设置尺寸并限制 viewport `maxHeight: 720px` / `overflow: auto`。缓存键 = 主题签名 + 8px 宽度档位 + 源码 hash（上限 60 条 FIFO，主题切换清空并递增代际丢弃进行中结果）；`enqueueMermaid` 串行队列（队内二次查缓存，同图重复块命中缓存）；`ResizeObserver` 首次回调立即按真实内容宽度渲染、后续宽度档位变化 120ms 防抖重渲染；widget `destroy` 取消 rAF/定时器/RO 并丢弃过期结果。错误回退为带头部（badge `mermaid` + `渲染失败`）、错误消息与原始代码的卡片，点入代码块编辑；空 mermaid 块回退「Mermaid 内容为空」并在点击时补空行。theme 插件监听 body class/style、head 与 `prefers-color-scheme`（40ms 防抖比较签名）。`main.ts` 暴露 `__mdMermaidStats / __mdMermaidReset` 供测试与基准读取渲染次数/缓存命中数。
    - 踩坑：超宽 SVG 的固有宽度会把 CodeMirror 的 `.cm-content`（flex 子项 `min-width: auto`）撑宽，导致容器宽度跳变与二次渲染；给 `.cm-md-mermaid-viewport` 加 `contain: inline-size` 后内容区宽度稳定、超宽图只在 viewport 内横向滚动（`scrollWidth > clientWidth`），同时首帧只渲染一次（3 块 3 次 render）。
    - 验证：`verify-vscode-webview` 新增页面 11（flowchart / 同图重复块 / sequenceDiagram / 另一 flowchart / 错误语法：渲染 5 块含 1 错误回退、共享缓存 `renders=4 / cacheHits=1`、Shadow DOM 内无 `foreignObject/script`、宽高与内容正确、viewport `overflowX=auto` / `maxHeight=720px`、内容区宽度不被撑宽、错误消息与原始代码、文档不变；`vscode-dark`→`vscode-light` 主题变量切换后矩形填充色变化、缓存清空全量重渲染；点击图形后源码显示在上方（line 4、头部 28px、徽章 `mermaid` + 提示）且下方仍有 `cm-md-mermaid-below` 图形（位于源码之下、含 SVG，5 块不变、`belowCount=1`、不增加 render）；移开后缓存命中恢复（`belowCount=0`）并保持文档不变；改「开始节点」为「新开始节点」后重渲染为新文本且 render 次数 +1；错误回退块点击同样源码在上、`cm-md-mermaid-below` 错误回退在下，移开恢复错误回退；编辑态修改源码后下方图形实时按新源码重渲染）与独立 `report.mermaidLazy`（纯文本文档 0 块、无 mermaid/dompurify 资源、render=0；`update` 插入 mermaid 后按需加载 `mermaid.js` + `dompurify.js` 并渲染）；`verify-ui` 新增 `standaloneMermaid`（样例 3 块含 1 错误回退、点击图形后源码在上、下方图形继续渲染（`belowCount=1`）、移开恢复、`emulateMedia` 亮→暗配色变化与重渲染）；`bench.mjs` 新增 `mermaidDev`（首次渲染 / 第二次渲染耗时与统计）、`coldStart`（开发服务器冷启动到可输入）、`bundle`（读取构建产物：主 chunk 字节、assets 总量、独立静态服务实测首次 Mermaid 懒加载字节/chunk 数与 built 冷启动/首渲染耗时）。
    - 体积与性能记录（本机）：主 chunk `698,271 → 712,890` bytes（+14.6KB，仅为 mermaid 封装/主题/样例；Mermaid 与 DOMPurify 均在动态 chunk，未进主 chunk）；首次出现 Mermaid 块时按需加载 35 个 chunk 共约 `513KB`（decoded，最大 `index-*.js` 296KB + `flow-parser` 42KB + `render` 39KB + `purify` 32KB），构建后首渲染约 79ms、冷启动到可输入约 113ms（本地静态服务，headless Chromium）；`bench.mjs` 开发服务器首次渲染约 58ms、缓存块第二次约 13ms；产物 assets 375 个文件共约 5.83MB（Mermaid 全量图类型拆分为大量惰性小 chunk，仅加载实际用到的图类型，未做子集注册）；放大预览窗口（`366853d`）后主 chunk 约 721KB（+约 8KB，全部为预览窗口逻辑与样式），VSIX 2.6MB / 383 文件。
  - **放大预览窗口**（SVG 内联图形 / 引用 SVG 图片 / Mermaid 共用；已完成，提交 `366853d`）
    - [x] 图形右上角悬停出现「放大」按钮：新增 `src/preview-window.ts` 的统一 `createPreviewButton` / `openPreviewWindow`，SVG 块（外层 `cm-md-svg-outer` 包一层，因 Shadow DOM 宿主的 light DOM 子节点不渲染）、引用 SVG 图片（`ImageWidget`）、Mermaid 图表（`MermaidWidget`）接入；点击按钮 `stopPropagation` 不改变光标、不切入源码编辑态；加载中/错误回退的图形不显示按钮
    - [x] 独立预览窗口：没有用 `window.open`（VS Code webview 不允许弹新窗口），而是 `position: fixed` 模态窗口（头部标题 + 工具栏，遮罩 + 阴影 + 圆角），`Esc` / 关闭按钮 / 点击遮罩关闭，打开时锁定 `body` 滚动并在关闭后恢复焦点；图形克隆进预览窗口自己的 Shadow DOM，SVG 作者样式（`:host` 变量）与当前主题配色保持
    - [x] 缩放与平移：`−` / `+` 按钮、`适应窗口`（大图等比缩小、小图最多放大 3 倍）、`100%` 实际大小、滚轮以指针位置为锚点缩放（`exp(-deltaY*0.0015)`，范围 0.05x–32x）、双击在适应窗口与 100% 间切换、拖拽平移、键盘 `+` / `-` / `0` / `F` / `Esc`；显示实时缩放百分比
    - [x] 验证：`verify-vscode-webview` 新增页面 12：SVG / 引用 SVG 图片 / Mermaid 按钮存在且悬停显形（错误 SVG 无按钮、错误/加载 Mermaid 按钮 `display:none`）；点击 SVG 按钮打开 `kind=svg` 窗口（Shadow DOM 含 SVG、300% 适应窗口）、光标与文档不变且不出现代码块头部；`+` 变大、`−` 变小、`100%` 回到 1x、`适应窗口` 恢复、滚轮缩放、拖拽平移、双击切换、`Esc` 关闭并恢复 `body` 滚动；Mermaid 预览 `kind=mermaid`（标题含首行 `flowchart LR`）放大有效且不切换源码/不改变块状态、关闭按钮关闭；引用 SVG 图片预览 `kind=image`（`img` 加载、自然尺寸有效）、点击遮罩关闭；`verify-ui` 新增 `standalonePreview`（Mermaid / SVG / 引用 SVG 图片预览、缩放、适应窗口、Esc/关闭按钮）；其余既有页面回归通过，页面 0 报错；两侧 `tsc` 0 错误、`build:all` 与 `package:extension` 通过
  - 说明：Mermaid 输出即 SVG，和「内联 SVG」共用同一套清洗、ID 隔离与主题适配；导出 HTML/PDF（第 18 项）时 Mermaid 直接内联渲染后的 SVG 即可自包含

---

## 阶段三：打磨

- [ ] **10. 设置面板**
  - [ ] 面板项：字体、字号、行高、Tab 宽度、折行开关、自动保存、默认 live/source、块手柄显隐
  - [ ] VS Code 模式走 `contributes.configuration` 热更新；独立 Web 模式走 `localStorage`
  - [ ] 验收：改设置即时生效、刷新/重开保持、不覆盖已有持久化字段

- [ ] **11. 快捷键与文本补全**
  - [ ] `Alt+↑/↓` 移动行/块、`Shift+Alt+↓` 复制行、`Ctrl+Shift+K` 删行、`Ctrl+1..6` 标题级别
  - [ ] 插入引用 / 分割线 / 任务项 / 表格快捷命令
  - [ ] 自动配对 `*`、`` ` ``、`[`、`(`；选中文字输入包裹符直接包裹
  - [ ] 验收：`verify-ui` 补键位用例，确认不与 CM 自带键位冲突（自定义 keymap 保持 `Prec.high`）

- [ ] **12. 搜索替换升级**
  - [ ] 统一搜索面板暗色/亮色样式，确保 `Ctrl+F / Ctrl+H` 入口到位
  - [ ] 替换全部、匹配计数、大小写、正则、全词开关可用
  - [ ] 当前匹配在 Live Preview 下不被 decoration 遮挡
  - [ ] 验收：多匹配替换、正则替换、替换后撤销正常

- [x] **13. 大纲增强**
  - [x] 大纲搜索过滤
  - [x] 单按钮全部折叠 / 全部展开切换
  - [x] 标题内 `$...$` 公式渲染与点击跳转定位到视口 30% 高度
  - [x] 超长文档（>300 标题）跟随与展开性能回归

---

## 阶段四：性能与工程

- [ ] **14. 首屏瘦身**
  - [ ] 替换 `@codemirror/language-data` 全量解析器：内置常用 10~15 种语言，其余按需动态加载/懒加载
  - [ ] 消除 644KB 主 chunk 告警，记录构建产物体积前后对比
  - [ ] 基准：新增“冷启动到可输入”耗时（`bench.mjs`）

- [ ] **15. 回归与基准扩展**
  - [ ] `bench.mjs` 增加：万行文档、超长单行、多表格密集文档、大量公式（阶段二后）
  - [ ] 新功能均补 Playwright / 扩展 mock 验证用例
  - [ ] 保留并更新手工验收清单（主题、vsix 安装、真实 VS Code 行为）

- [ ] **20. 多扩展横向压测与真实数据基准**
  - [ ] 选取代表性对比对象（至少 3 个：VS Code 内置 Markdown 预览、Markdown Preview Enhanced、vscode-office / Vditor 等，可按实际安装情况调整），同机、同 VS Code 版本、隔离 profile/禁用无关扩展，记录扩展版本与提交号
  - [ ] 统一测试文档集与场景：空文档冷启动、1k/10k/100k 行文档、超长单行、多表格密集文档、大量公式 / SVG / Mermaid、图片密集文档；覆盖打开、滚动、输入、选区移动、粘贴大段文本、切换 Live / 源码模式、保存与外部修改回放
  - [ ] 统一指标与采集方式：冷启动到可输入、首次完整渲染耗时、滚动长帧 / 掉帧率、输入延迟 P50/P95、内存占用与扩展宿主 CPU、主 chunk 与 VSIX 体积；用 Playwright/CDP trace 或浏览器性能指标采集，所有数据附环境信息（OS、CPU、内存、VS Code 版本、测试文档 hash）
  - [ ] 结果可复现：`bench.mjs` 扩展或新增 `scripts/bench-compare.mjs`，输出 JSON/CSV 与汇总表格；每组至少 3 轮取中位数/P95，报告只展示真实测量数据，明确测试限制与差异因素，不以单次结果下结论
  - [ ] 验收：一条命令生成横向对比报告；结果写入文档作为性能基线，后续性能改动用手工或定期基准与发布前对比，防止引入卡顿回归

---

## 阶段五：延后的大件（已达成共识，非近期）

- [ ] **16. 思维导图视图**：基于标题与列表层级生成、可交互、可导出
- [ ] **17. 块拖拽重排**：拖动手柄移动段落 / 列表项 / 代码块
- [ ] **18. 导出带样式的 HTML / PDF**：扩展侧另存为，自包含样式与图片
- [ ] **19. 可编辑表格**：见第 6 条第二步（提前到近期时需要重新评估交互与性能）

---

## 建议执行顺序

1. 阶段一（1 ✓ → 2 ✓ → 3 ✓）：已完成
2. 阶段二（4 ✓ → 5 ✓ → 9 ✓ → 6 ✓ 含 M7/M8）：补写作高频缺口全部完成（粘贴图片、公式、SVG/Mermaid、表格增强与可编辑表格）；下一步阶段三
3. 阶段三 → 阶段四（含第 14 项首屏瘦身、第 15 项基准扩展、第 20 项多扩展横向压测与真实数据基线）：打磨与性能
4. 阶段五按需挑选，不排期

## 提交记录（阶段一后半 ~ 阶段二当前）

- `f9b5c10` 阶段一 1–3：主题排版跟随、vsix 打包、撤销同步与 Ctrl+Z 冲突修复
- `0f29932` 第 4 项：粘贴 / 拖入图片（默认保存到 `assets/`）
- `d6973be` 第 5 项：KaTeX 行内与块级公式渲染
- `53d60a3` 第 7 项：锚点链接跳转与标题锚点复制
- `2f9ffbe` 第 8 项：代码块语言菜单、行号与独立区域体验
- `68e7f95` 第 9 项 SVG：内联 SVG 清洗/ID 隔离、引用 SVG 编辑态保留渲染
- `0660bc7` 修复长文档块级公式 / SVG / 表格漏识别；块级公式编辑态源码在上、下方继续渲染
- `8a194fc` 第 9 项 Mermaid：懒加载、缓存、主题跟随、错误回退，编辑态源码在上图形在下
- `366853d` 第 9 项放大预览窗口：SVG / Mermaid / 引用 SVG 图片独立模态窗口（缩放、平移、适应窗口）
- `1e4b141` 第 6 项表格增强 M7 + M8：常驻可编辑表格 widget / 单元格就地编辑 / 内联格式与公式 / Tab 导航 / 行列对齐命令与菜单
- `245224e` 第 6 项 M9：表格行/列悬停握柄与专属菜单、无首尾管道符与紧跟文本行表格解析修复
- `8179653` / `485a8b1` / `995d09e` 工程化收尾（Biome/Vitest/E2E 断言、CI 与发布流程）、断言兼容调整与 README 重写
- 引用图片编辑态：所有 Markdown 引用图片（含普通位图）与独立 HTML `<img>` 和 SVG / 多行公式一样，源码在上、渲染在下（独占一行）；混排图片紧跟源码之后（`76ec260`）
- 行高语义兼容：按 VS Code 语义换算 `editor.lineHeight`（0 自动、<8 倍数、≥8 像素、8–150px），修复 TRAE 默认行高 1.73 被误当 2px 的问题（`8002944`）
- `e0b3ef4` 渲染 README 头部等 HTML 区块（`src/html-block.ts`）
- 表格单元格行内公式 `|` 不再误拆列；块级 widget 留白由 `margin` 改为 `padding`，修复 CodeMirror 高度测量偏移导致的点击定位错行
- 编辑器标题栏 `Open Source in New Tab` 铅笔按钮与 `settings.json` 默认关联配置说明；发布 `v0.1.1`
- 下一项：阶段三第 10 项「设置面板」

## 完成定义（每项通用）

- [ ] 两侧 `tsc --noEmit` 0 错误，`npm run build:all` 通过
- [ ] 相关 `scripts/verify-*.mjs` 全绿、0 页面报错
- [ ] 已更新 `.workbuddy/memory/YYYY-MM-DD.md`
- [ ] 用户确认后在 `main` 提交，提交信息 `feat/fix: ...`
