# MDViewer

基于 **CodeMirror 6 + Lezer Markdown** 的 Live Preview Markdown 编辑器，两种运行形态：

- **VS Code 扩展**（`extension/`）：通过 `CustomTextEditorProvider` 接管 `.md` / `.markdown` 编辑器，界面与排版跟随 VS Code 主题和 `editor.*` 配置。
- **独立 Web 应用**：`npm run dev` 启动，在浏览器里直接打开 / 保存 / 拖拽 Markdown 文件；亮色 / 暗色跟随系统外观。

文档真值始终是纯 Markdown 字符串，渲染只是叠加在编辑器上的 decoration：光标进入某个节点时露出源码，其余保持渲染态，兼顾可读性与大文件编辑性能。

## 开发

环境：Node.js 20+（开发时使用 22.x）。依赖安装后常用脚本：

```bash
npm install             # 安装 Web 侧依赖与打包工具 @vscode/vsce
npm run dev             # 独立 Web 开发服务器 (http://127.0.0.1:5173)
npm run typecheck       # Web + 扩展两侧 TypeScript 类型检查
npm run build:all       # 构建 webview 产物 (extension/media/webview) 与扩展脚本 (extension/dist)
npm run package:extension # 构建并打包 extension/mdviewer-<version>.vsix
```

在 VS Code 中打开仓库根目录，按 **F5** 运行「运行 MDViewer 扩展」即可用 Extension Development Host 调试（`preLaunchTask` 会先执行 `npm run build:all`）。

安装到日常 VS Code：

```bash
npm run package:extension
code --install-extension extension/mdviewer-0.1.0.vsix
```

## 目录结构

```
src/                 编辑器 webview 前端（Vite + TypeScript，框架无关）
  editor.ts          CodeMirror 状态、排版（字体/折行/Tab）Compartment、Live/Source 切换
  live-preview.ts    Live Preview ViewPlugin、表格 StateField、图片/任务列表 widget
  code-block.ts      代码块模型：语言注册表、语言徽章与选择菜单、行号配置
  math.ts            KaTeX 公式：行内 `$...$` 扫描、块级 `$$...$$` StateField、失败回退
  svg.ts             内联 SVG：HTMLBlock / 段落内 `<svg>` 块渲染、XML 安全清洗、ID 前缀隔离、Shadow DOM 样式隔离
  mermaid.ts         Mermaid 图表：围栏块渲染、按需懒加载、串行队列与缓存、主题映射、错误回退
  preview-window.ts  图形独立预览窗口：SVG / 引用 SVG 图片 / Mermaid 共用，克隆已渲染图形，支持缩放、拖拽平移、适应窗口与 100% 重置
  anchors.ts         标题锚点：GitHub 风格 slug（中文/重复去重）、`#anchor` 解析
  lazy-render.ts     重型渲染基础设施（懒加载 / 缓存 / 过期丢弃 / 失败回退）
  theme.ts           编辑器语义样式（全部走 CSS 变量，跟随 VS Code 主题）
  outline.ts         左侧大纲树（折叠、活跃项二分查找）
  keymap.ts          列表续写 / 缩进 / 快捷键
  format.ts          行内格式、标题、引用、表格等命令
  file.ts            独立 Web 的文件闭环（File System Access API + 草稿）
  host.ts / protocol.ts / vscode-bridge.ts   宿主抽象与 VS Code webview 桥接
  image-paste.ts     粘贴 / 拖入图片（扩展落盘相对路径，独立 Web 退化为 Blob URL）
  main.ts / style.css / sample.ts           界面编排、语义色板、示例文档
extension/             VS Code 扩展包（CustomTextEditorProvider、命令、配置、图标）
scripts/               验证脚本（verify-*.mjs / bench.mjs，基于 Playwright 与 mock 宿主）
ROADMAP.md             后续功能与改进清单
```

## 验证脚本

先在另一个终端启动 `npm run dev`（默认 `http://127.0.0.1:5173`），并确保已 `npm run build:all`：

```bash
node scripts/verify-ui.mjs            # 核心 UI 与 Live Preview 渲染
node scripts/verify-resize.mjs        # 大纲拖拽宽度
node scripts/verify-layout.mjs        # 页面宽度 / 对齐
node scripts/verify-vscode-webview.mjs # 模拟 VS Code webview 的桥接协议（含撤销/主题/设置）
node scripts/verify-extension.mjs     # mock vscode 加载扩展构建产物（含命令/配置/队列/保存）
node scripts/bench.mjs                # 性能基准（P95）
```

## 已知限制

- 块拖拽重排、思维导图、导出 HTML/PDF 等按需规划，见 `ROADMAP.md`。
- 内联 SVG 仅支持完整的 `<svg>...</svg>` 块或行内片段；任意其它 HTML 标签仍按源码显示。
- 首屏仍包含 `@codemirror/language-data` 全量语言解析器（约 644KB 动态 chunk），后续按需拆分。

## 许可

[MIT](./LICENSE)
