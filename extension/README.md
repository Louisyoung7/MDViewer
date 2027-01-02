# MDViewer Markdown

Obsidian 风格的 Markdown **Live Preview** 编辑器（CodeMirror 6）：文档真值始终是纯 Markdown，渲染态显示，光标点到哪就露出哪里的源码；强调编辑与点击的流畅度，不追求 Typora 式整块所见即所得。

## 功能

- **Live Preview / 源码模式**：标题、粗体/斜体/删除线、行内代码、链接（含尖括号 `<https://...>` / `<邮箱>` 与 GFM 裸链接，正文、表格单元格与 HTML 容器内嵌 Markdown 一致渲染）、图片、引用、分割线、列表、任务列表（可点击勾选）、表格（可编辑渲染态 widget：单元格点击按光标位置就地编辑，支持粗体/斜体/行内代码/删除线/链接/行内公式，单元格输入即时进入 CodeMirror 统一撤销历史（格内 `Ctrl/Cmd+Z` 按编辑器规则分组撤销，不再有独立本地栈）；悬停表头或行左侧出现握柄，点击打开该列/该行的插入、删除、对齐与移动菜单，按住拖动可排序整行/整列（4px 阈值分流、间隙指示线、Esc 取消、边缘自动滚屏，列对齐随列移动，松手一次写入、一步撤销）；右上角红色垃圾箱按钮一键删除整张表格并可撤销；空单元格自动撑起行高，行列数不齐时补空单元格；单元格内 `Tab` / `Shift+Tab` 换格，行内公式中的 `|`（如绝对值）不误拆单元格）、围栏代码块（按语言高亮 + 可点击语言徽章 + 复制按钮）；编辑器标题栏铅笔按钮可在新标签页用默认文本编辑器打开源码并与 MDViewer 实时同步。
- **代码块**：围栏与语言标记始终隐藏，起始围栏行呈现为代码块顶部条（语言徽章 + 复制按钮在右上角），结束围栏行折叠；点击语言徽章打开选择菜单（常用语言列表 + 搜索/自由输入，支持键盘上下与 Enter），切换语言只改写围栏语言标记；点击菜单里的「显示行号」按块开关行号（写入围栏 meta 的 `linenos` / `nolinenos`）；未识别语言与 `text` / `plaintext` 回退为纯文本，不高亮也不报错；代码块内 `Ctrl/Cmd+A` 只选中当前代码块正文（再按一次全选整篇），首行 Backspace / 末行 Delete 不会破坏隐藏围栏；选区高亮绘制在代码块底色之上、文字之下，不再被代码块背景盖住。
- **数学公式**：行内 `$...$` 与块级 `$$...$$` 由 KaTeX 渲染，行内公式点击或光标进入露出源码；块级公式点击或光标进入时源码显示在上方可编辑，公式继续渲染在下方，移出后恢复纯渲染；KaTeX 按需懒加载（纯文本文档首屏不加载），解析失败回退显示原始源码；货币 `$5`、转义 `\$`、行内代码与代码块中的 `$` 不误判；公式内的 `*` 不再被配成强调标记，公式块内独占一行的 `=` 也不产生假标题。
- **图形放大预览**：SVG 内联图形、引用 SVG 图片与 Mermaid 图表右上角悬停出现「放大」按钮，点击弹出独立预览窗口（不依赖 `window.open`，webview 内可用；普通位图不显示该按钮）；窗口内可等比缩放（工具栏 `−` / `+` / 适应窗口 / 100%，滚轮或 `Ctrl+滚轮` 以指针位置为锚点缩放，双击切换适应窗口与实际大小）、拖拽平移，`Esc`、关闭按钮或点击遮罩关闭；预览直接克隆已渲染好的 SVG / 图片，不重新解析、不触发重渲染，配色跟随当前主题；渲染失败/加载中的图形不显示该按钮。
- **Mermaid 图表**：围栏语言为 `mermaid` 的代码块在非编辑态渲染为图形（在 Shadow DOM 中，超宽横向滚动、最高 720px 滚动），点击图形或光标进入后源码显示在上方可编辑（代码块界面），图形继续渲染在源码下方，离开后按新源码重渲染；mermaid 与 DOMPurify 仅在文档首次出现 Mermaid 块时动态加载（独立 chunk，纯文本文档不加载），渲染串行排队并按「源码 + 主题 + 容器宽度」缓存结果；主题跟随 VS Code 亮/暗/高对比（`themeVariables` 映射语义色）与独立 Web 的 `prefers-color-scheme`，切换时失效缓存并重绘；`securityLevel` 为 `strict`，SVG 再经 DOMPurify 与内联 SVG 同款清洗管线；语法错误或渲染失败时回退为代码块外观 + 错误提示，点击仍可继续编辑；支持 flowchart、sequenceDiagram 等 Mermaid 内置图类型。
- **图片与 SVG 图形**：所有 Markdown 引用图片（如 `.png` / `.svg` 文件）与独立 HTML `img` 标签复用图片 widget 与资源解析；点击或光标进入后，单独占行的引用源码显示在图片上方并可编辑、图片继续渲染在下方（混排在文字中时紧跟源码之后），移出恢复纯渲染；内联 `<svg>...</svg>`（HTML block、块内独立片段或行内完整片段）在非编辑态只显示图形，点击或光标进入后原始 Markdown 源码显示在图形上方（行内片段紧跟源码），图形继续渲染；SVG 经 `DOMParser` 解析并拒绝 `<script>` / `<foreignObject>` / `on*` / `javascript:` / 外部引用 / `@import`，危险或解析失败回退显示源码；作者 `<style>` 置于 Shadow DOM 内，`id` 与 `url(#id)` / `href="#id"` 按实例加前缀隔离；`currentColor` 与 `:root` CSS 变量可自然继承，不强制改作者配色。
- **锚点链接与标题导航**：标题自动生成 GitHub 风格 slug（保留中文、标点过滤、重复标题追加 `-1`/`-2`）；渲染态点击 `[文字](#标题)` 或任意状态 `Ctrl/Cmd+点击` 即滚动到对应标题并定位光标，支持 URL 编码锚点；失效锚点以 toast 提示而非静默；悬停标题右侧出现锚点按钮，点击复制 `#slug`。
- **左侧大纲**：按标题层级生成；搜索过滤（匹配标题及其祖先，支持清空与无匹配提示）、单按钮全部折叠 / 展开切换（图标与提示随状态变化）、当前章节高亮跟随、点击跳转（标题停在视口约 30% 高度处）；标题内 `$...$` 行内公式按 KaTeX 渲染；**拖拽右边缘调整宽度**（160–640px，双击恢复 288px，支持键盘 `←` / `→` / `Home`）；公式块内独占一行的 `=` 不生成假标题。
- **渲染页面缩放**：编辑区支持 `Ctrl/Cmd + 滚轮` 以指针位置为锚点缩放渲染页面（50%–300%），基于 CSS `transform: scale()` 实现并自动持久化比例，缩放后鼠标点击定位保持准确。
- **页面宽度与对齐**：自适应铺满 / 固定宽度（360–2000px）与左 / 中 / 右对齐，作用于整块编辑面；固定宽度超出可用区域时自动收缩，不会被右侧侧边栏遮挡。
- **跟随 VS Code**：界面配色实时跟随当前主题（亮色 / 暗色 / 高对比）的 `--vscode-*` 变量；字体、字号、行高、Tab 宽度、折行读取 `editor.*`（含 `[markdown]` 语言覆盖）并热更新。
- **输入手感**：列表 / 任务 / 引用回车自动续写、空项退出、`Tab` / `Shift+Tab` 缩进、`Ctrl/Cmd+B / I / K`、`Ctrl+S` 保存、`Ctrl+F` 搜索、顶栏格式化工具条。
- **粘贴 / 拖入图片**：剪贴板截图（`Ctrl+V`）或拖入图片文件自动写入当前 Markdown 同级目录下的 `assets/`（可用 `mdviewer.imageSaveDir` 改名，留空则保存到同目录），自动生成时间戳+哈希不冲突文件名并插入 Markdown 图片引用（`![]` + 相对路径）；独立 Web 模式退化为 Blob 地址并提示仅本次会话有效。
- **同步与安全**：webview 增量编辑 → `WorkspaceEdit` 串行应用；外部修改（文件重载、其他编辑器、磁盘外部改写）以最小差异回放且不进入撤销历史；VS Code 菜单 / 命令的原生撤销重做被拦截并转发为 `history` 消息交给 webview 的 CodeMirror 历史执行（单一历史栈），外部程序直接写盘未触发文档重载时由文件监听读盘比对兜底；支持同一文档多编辑器并排；外链仅允许 `http(s)` / `mailto`；CRLF 文档同样能正常增量编辑，宿主与 webview 的换行符空间在协议边界统一换算。

## 使用

1. 安装：从 GitHub Releases 下载 `mdviewer-<version>.vsix` 后执行 `code --install-extension <下载的 .vsix>`；本地开发可用 `npm run package:extension` 生成 `extension/mdviewer-*.vsix` 再安装。
2. 打开方式：
   - 编辑器右上角「Open With…」选择 **MDViewer Markdown Editor**；
   - 资源管理器右键 `.md` / `.markdown` → **Open with MDViewer**；
   - 命令面板 `MDViewer: Open with MDViewer`；
   - 想把 MDViewer 设为默认：命令面板 `MDViewer: Set as Default Editor for Markdown`（写入用户级 `workbench.editorAssociations`）；恢复用 `MDViewer: Restore VS Code Default Editor for Markdown`；也可直接在 `settings.json` 中配置默认关联：

```json
"workbench.editorAssociations": {
  "*.md": "mdviewer.markdownEditor",
  "*.markdown": "mdviewer.markdownEditor"
}
```

   删除对应条目即可恢复 VS Code 默认文本编辑器。
   - 编辑器标题栏的铅笔按钮 **Open Source in New Tab**（命令面板同名命令）会在新标签页用默认文本编辑器打开当前文档源码，并与 MDViewer 实时同步。

## 设置

| 设置项 | 默认 | 说明 |
| --- | --- | --- |
| `mdviewer.defaultMode` | `live` | 新文档初始视图模式：`live` / `source`（已有持久化状态时以持久化状态为准） |
| `mdviewer.defaultWidthMode` | `auto` | 新文档默认宽度模式：`auto` / `fixed` |
| `mdviewer.editorWidth` | `860` | 固定宽度模式下的编辑面宽度（360–2000px） |
| `mdviewer.editorAlign` | `center` | 固定宽度模式下编辑面的对齐：`left` / `center` / `right` |
| `mdviewer.imageSaveDir` | `assets` | 粘贴 / 拖入图片的保存目录（相对当前 Markdown 文件所在目录）；默认同级 `assets/`，留空表示同目录，支持多级如 `assets/images` |
| `mdviewer.codeLineNumbers` | `false` | 代码块是否默认显示行号；单个代码块可用围栏语言后的 `linenos` / `nolinenos` 覆盖（也可通过语言徽章菜单切换） |

排版相关直接沿用 VS Code 配置：`editor.fontFamily`、`editor.fontSize`、`editor.lineHeight`、`editor.tabSize`、`editor.wordWrap`（也可在 `[markdown]` 作用域覆盖）。`editor.wordWrap` 为 `off` 时长行不折行、横向滚动；设为 `on` / `bounded` / `wordWrapColumn` 则启用折行。`editor.lineHeight` 遵循 VS Code 语义：`0` 自动，小于 `8` 视为字号倍数，大于等于 `8` 视为像素值（下限 `8px`）。

## 已知限制 / 后续

完整路线见仓库根目录 `ROADMAP.md`：首屏瘦身、块拖拽重排、导出 HTML/PDF 等仍在计划中。
