# MDViewer

基于 **CodeMirror 6 + Lezer Markdown** 的 Live Preview Markdown 编辑器，两种运行形态：

- **VS Code 扩展**（`extension/`）：通过 `CustomTextEditorProvider` 接管 `.md` / `.markdown` 编辑器，界面与排版跟随 VS Code 主题和 `editor.*` 配置。
- **独立 Web 应用**：`npm run dev` 启动，在浏览器里直接打开 / 保存 / 拖拽 Markdown 文件；亮色 / 暗色跟随系统外观。

文档真值始终是纯 Markdown 字符串，渲染只是叠加在编辑器上的 decoration：光标进入某个节点时露出源码，其余保持渲染态，兼顾可读性与大文件编辑性能。

## 开发

环境：Node.js 20+（开发时使用 22.x；CI 使用 22）。依赖安装后常用脚本：

```bash
npm install             # 安装运行依赖与开发工具（Biome、Vitest、Playwright、@vscode/vsce）
npm run dev             # 独立 Web 开发服务器 (http://127.0.0.1:5173)
npm run typecheck       # Web + 扩展两侧 TypeScript 类型检查
npm run lint            # Biome 代码检查与格式校验
npm run format          # Biome 自动格式化
npm run test:unit       # Vitest 单元测试
npm run test:e2e        # 构建两侧产物并运行全部 verify-* 端到端验证
npm test                # lint + typecheck + 单测 + E2E 全量验证
npm run build:all       # 构建 webview 产物 (extension/media/webview) 与扩展脚本 (extension/dist)
npm run package:extension # 版本检查 + 类型检查 + lint + 构建并打包 extension/mdviewer-<version>.vsix
```

首次运行 E2E 验证前需安装 Playwright 浏览器：

```bash
npx playwright install chromium
```

在 VS Code 中打开仓库根目录，按 **F5** 运行「运行 MDViewer 扩展」即可用 Extension Development Host 调试（`preLaunchTask` 会先执行 `npm run build:all`）。

安装到日常 VS Code（`.vsix` 是构建产物，不提交到仓库；版本号取自 `extension/package.json`）：

```bash
npm run package:extension
code --install-extension extension/mdviewer-*.vsix
```

也可以直接从 GitHub Releases 下载 `.vsix` 安装。发布流程见下文「CI 与发布」。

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
extension/             VS Code 扩展包（CustomTextEditorProvider、命令、配置、图标与 CHANGELOG）
scripts/               验证脚本（verify-*.mjs / bench.mjs）、版本号脚本与共享断言/服务工具（lib/harness.mjs）
tests/                 前端核心模块 Vitest 单元测试
extension/tests/       扩展侧模块 Vitest 单元测试
biome.json / vitest.config.ts  代码风格与测试配置
ROADMAP.md             后续功能与改进清单
```

## 验证

所有验证脚本共用 `scripts/lib/harness.mjs` 的断言框架：逐项输出检查结果，任一项失败都会以非零退出码结束。Web 侧脚本会复用 `http://127.0.0.1:5173` 上已运行的开发服务器，未运行时会自动启动并在结束后关闭；扩展侧脚本直接加载 `extension/dist/extension.js`，运行前需先构建（`npm run build:all` 或直接 `npm run test:e2e`）。

```bash
npm run test:unit                      # Vitest 单测（协议 / 锚点 / 大纲 / 代码块 / 公式 / 表格 / 懒渲染 / SVG / 扩展辅助模块）
npm run verify                         # 依次运行下列 E2E 脚本（需先 build:all）
node scripts/verify-ui.mjs             # 核心 UI 与 Live Preview 渲染
node scripts/verify-resize.mjs         # 大纲拖拽宽度
node scripts/verify-layout.mjs         # 页面宽度 / 对齐
node scripts/verify-vscode-webview.mjs # 模拟 VS Code webview 的桥接协议（含撤销 / 主题 / 设置）
node scripts/verify-extension.mjs      # mock vscode 加载扩展构建产物（含命令 / 配置 / 队列 / 保存）
node scripts/bench.mjs                 # 性能基准（P95，输出到 /tmp/mdviewer-bench-<label>.json）
```

## CI 与发布

`.vsix` 是构建产物，不提交仓库；文档只说明生成/获取方式，不硬编码版本文件名。

- `.github/workflows/ci.yml`：在 `main` 分支 push、Pull Request 与手动触发时运行。安装依赖与 Playwright Chromium 后依次执行版本一致性检查、Biome lint / 格式校验、两侧类型检查、Vitest 单测、`test:e2e`（构建并运行全部 verify-* 脚本），最后打包扩展并上传 `mdviewer-vsix` artifact（包含 `extension/mdviewer-*.vsix`）。
- **CI 只负责校验与构建，不创建 tag，也不发布 Release**；每次发布由维护者手动完成并撰写发布说明。

发版步骤（以 `0.1.0` 为例）：

1. 同步版本号并更新 `extension/CHANGELOG.md`：

   ```bash
   npm run version:set -- 0.1.0   # 同步 package.json、extension/package.json 与 package-lock.json
   npm run check:versions         # 校验两处版本一致
   ```

2. 本地完成全量验证并打包 `.vsix`：

   ```bash
   npm test
   npm run package:extension
   ```

3. 提交版本、打 tag 并推送（CI 会构建并上传对应的 `.vsix` artifact）：

   ```bash
   git commit -am "chore: release 0.1.0"
   git tag v0.1.0
   git push origin main --tags
   ```

4. 等待 CI 通过后，在 GitHub Releases 页面基于 `v0.1.0` tag 手动创建 Release，按 `extension/CHANGELOG.md` 撰写发布说明，并上传 `extension/mdviewer-0.1.0.vsix`（或下载 CI 的 `mdviewer-vsix` artifact 中的 `.vsix`）。也可用命令行手动创建：

   ```bash
   gh release create v0.1.0 extension/mdviewer-0.1.0.vsix --title "v0.1.0" --notes-file extension/CHANGELOG.md
   ```

   版本一致性脚本在 `GITHUB_REF_NAME` 为 `v*` 时会同时校验 tag 与版本号一致。

## 已知限制

- 块拖拽重排、思维导图、导出 HTML/PDF 等按需规划，见 `ROADMAP.md`。
- 内联 SVG 仅支持完整的 `<svg>...</svg>` 块或行内片段；任意其它 HTML 标签仍按源码显示。
- 首屏仍包含 `@codemirror/language-data` 全量语言解析器（约 644KB 动态 chunk），后续按需拆分。

## 许可

[MIT](./LICENSE)
