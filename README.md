<div align="center">
  <img src="extension/media/icon.png" width="96" alt="MDViewer 图标" />

  <h1>MDViewer</h1>

  <p><b>Obsidian 风格的 Markdown Live Preview 编辑器</b> —— 渲染态阅读，点哪改哪，文档始终是纯 Markdown。</p>

  <p>
    <a href="https://github.com/Louisyoung7/MDViewer/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/Louisyoung7/MDViewer?style=flat-square&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC" /></a>
    <a href="https://github.com/Louisyoung7/MDViewer/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Louisyoung7/MDViewer/actions/workflows/ci.yml/badge.svg" /></a>
    <a href="https://github.com/Louisyoung7/MDViewer/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/Louisyoung7/MDViewer?style=flat-square&label=MIT" /></a>
    <img alt="VS Code" src="https://img.shields.io/badge/VS%20Code-%5E1.90.0-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white" />
    <img alt="语言" src="https://img.shields.io/badge/language-TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white" />
    <img alt="编辑器内核" src="https://img.shields.io/badge/editor-CodeMirror%206-8a2be2?style=flat-square" />
  </p>

  <p>
    <a href="#关于">关于</a> ·
    <a href="#特性">特性</a> ·
    <a href="#安装">安装</a> ·
    <a href="#aoci-认知层多平台与多-agent-接入">AOCI 认知层</a> ·
  <a href="#快速开始">快速开始</a> ·
    <a href="#功能详解">功能详解</a> ·
    <a href="#开发与验证">开发与验证</a> ·
    <a href="#ci-与发布">CI 与发布</a> ·
    <a href="#贡献指南">贡献</a> ·
    <a href="#常见问题">FAQ</a>
  </p>
</div>

---

## 关于

**MDViewer** 是一个基于 **CodeMirror 6 + Lezer Markdown** 的 Live Preview Markdown 编辑器，提供两种运行形态：

- **VS Code 扩展**（`extension/`）：通过 `CustomTextEditorProvider` 接管 `.md` / `.markdown` 编辑器，界面与排版跟随 VS Code 主题和 `editor.*` 配置；
- **独立 Web 应用**：在浏览器里直接打开 / 保存 / 拖拽 Markdown 文件，亮色 / 暗色跟随系统外观。

它不追求 Typora 式整块所见即所得，而是把 Markdown 源码当作唯一真值：渲染只是叠加在编辑器上的 decoration，光标进入某个节点时露出源码，其余保持渲染态。这样既能获得接近阅读器的观感，又保留纯文本编辑器的可控性与大文件性能。

设计上只坚持三件事：

1. **文档是真值** —— 任何渲染、交互和命令最终都写回标准 Markdown，不引入私有格式；
2. **所见即所改** —— 表格、代码块、公式、图表、图形都可以就地编辑；
3. **编辑要顺手** —— 键盘优先、低干扰，快捷键与 VS Code 习惯一致。

---

## 特性

### 📝 Live Preview 与源码模式

- 标题、粗体 / 斜体 / 删除线、行内代码、链接、图片、引用、分割线、列表与任务列表（可点击勾选）
- 自动链接：尖括号 `<https://...>`、`<邮箱>` 与 GFM 裸链接（`https://...`、`www....`、裸邮箱）在正文、表格单元格与 HTML 容器内嵌 Markdown 中统一渲染为可点击链接
- 光标进入节点显示源码，移出恢复渲染；支持一键切换 Live / Source 模式；VS Code 编辑器标题栏铅笔按钮可在新标签页查看并编辑文档源码
- 文档始终是纯 Markdown，无专有格式或锁定

### 📊 可编辑表格

- 渲染态表格 widget 支持单元格点击就地编辑：点击位置直接落光标（进入后再次点击也能定位 / 拖选），支持粗体 / 斜体 / 行内代码 / 删除线 / 链接 / 行内公式 / 行内 HTML；输入逐次写入文档，撤销 / 重做统一走 CodeMirror 单一历史栈（`Ctrl/Cmd+Z` / `Shift+Z`，连续输入按编辑器同样的时间规则分组）
- 空单元格自动占位撑起行高，插入新行 / 新列后与原有行列等高；行列数不齐时按全表最大列数补空单元格，不会整行错位
- 单元格内 `Tab` / `Shift+Tab` 换格，命令与导航不丢内容；逐字敲出表格、在表格前一行补表头或粘贴无首管道表格都会即时渲染
- 悬停表头 / 行左侧出现握柄：点击打开列 / 行插入、删除、对齐与移动菜单；按住拖动可排序整行 / 整列（4px 阈值分流、间隙指示线、Esc 取消、边缘自动滚屏，列对齐随列移动），松手一次写入、一步撤销；表格右上角红色垃圾箱按钮一键删除整张表格（可撤销）

### 💻 代码块

- 按语言高亮，隐藏围栏，顶部显示语言徽章与复制按钮
- 点击语言徽章打开选择菜单：常用语言、搜索、自由输入与键盘选择
- 支持按块及全局行号开关（围栏 `linenos` / `nolinenos`）
- 块内 `Ctrl/Cmd+A` 只选中当前代码块正文，首尾删除不破坏隐藏围栏

### 🧮 数学公式

- KaTeX 渲染行内 `$...$` 与块级 `$$...$$`，按需懒加载
- 点击或光标进入显示公式源码，公式保留渲染；解析失败回退原始源码
- 支持引用块内公式、`\tag`、含空行与 `$$` 收尾等边界写法
- 货币 `$5`、转义 `\$`、行内代码与代码块中的 `$` 不误判
- 公式内的 `*` 与公式块内的 `=` 行不再被误判为强调 / 标题

### 📈 Mermaid 图表

- 围栏语言为 `mermaid` 的代码块在非编辑态渲染为图形（Shadow DOM 隔离）
- 首次出现时懒加载 mermaid 与 DOMPurify，纯文本文档不加载
- 串行渲染队列与缓存、主题跟随与切换重绘
- 源码可继续编辑，语法错误回退为代码块外观并提示原因

### 🖼️ 图片、SVG 图形与放大预览

- 内联 `<svg>`（块级 / 块内片段 / 行内片段）与所有 Markdown 引用图片 / 独立 HTML `<img>`（含普通位图与 SVG）渲染
- 点击或光标进入后，独占一行的图片 / 图形源码显示在上方可编辑，渲染结果继续保留在下方（混排或行内片段紧跟源码），移出恢复纯渲染
- Shadow DOM 样式隔离，`id` 与 `url(#id)` 按实例加前缀隔离
- 拦截脚本、事件属性、外部引用等不安全内容并回退源码
- SVG 内联图形、引用 SVG 图片与 Mermaid 共用独立预览窗口（普通位图不提供放大按钮）：缩放、滚轮缩放、拖拽平移、适应窗口 / 100%、双击切换与 `Esc` / 遮罩关闭

### 🔗 锚点与大纲

- 标题自动生成 GitHub 风格 slug（中文保留、标点过滤、重复标题追加 `-1` / `-2`）
- 点击 `[文字](#标题)` 或 `Ctrl/Cmd+点击` 跳转，支持 URL 编码锚点，失效锚点 toast 提示
- 悬停标题显示锚点按钮，一键复制 `#slug`
- 左侧大纲支持搜索过滤、单按钮全部折叠 / 展开切换、当前章节高亮、点击跳转（标题定位到视口约 30% 高度处）与拖拽调宽（160–640px，双击复位，支持键盘）
- 大纲标题中的 `$...$` 行内公式直接渲染（KaTeX）
- 公式块内的 `=` 行不产生假标题

### 📐 页面宽度与布局

- 自适应铺满或固定宽度（360–2000px）并支持左 / 中 / 右对齐
- 窄窗口或超宽时自动收缩，不被右侧区域遮挡；布局与宽度持久化

### 🎨 主题与排版

- VS Code 扩展实时跟随亮色 / 暗色 / 高对比主题变量
- 字体、字号、行高、Tab 宽度、折行读取 `editor.*`（含 `[markdown]` 覆盖）并热更新
- 独立 Web 应用跟随系统 `prefers-color-scheme`

### ⌨️ 输入手感与文件

- 列表 / 任务 / 引用回车自动续写、空项退出、`Tab` / `Shift+Tab` 缩进
- `Ctrl/Cmd+B / I / K`、`Ctrl+S`、`Ctrl+F`、顶部格式化工具条
- 粘贴 / 拖入图片自动落盘到可配置目录并插入 Markdown 图片引用
- 独立 Web 支持打开 / 保存 / 拖拽文件与草稿恢复

### 🔄 同步与安全

- webview 增量编辑经 `WorkspaceEdit` 串行回写
- 外部修改（文件重载、其他编辑器、磁盘外部改写）以最小差异回放，不污染本地撤销历史；VS Code 菜单 / 命令面板触发的原生撤销 / 重做在扩展侧被拦截：先恢复被宿主栈回退的文本，再转发 `history` 消息交给 webview 内 CodeMirror 历史执行并增量回写，宿主 `WorkspaceEdit` 撤销栈不再与 CM 历史分叉；外部程序（如 AI 助手）直接写盘且未触发文档重载时，由文件监听读盘比对兜底对齐
- 同一文档多编辑器并排，过期增量自动丢弃并回退宿主真值
- 外链仅允许 `http(s)` / `mailto`

### 🪵 工程质量

- Biome 格式化与 lint、Vitest 单元测试、Playwright 端到端验证脚本
- 所有验证脚本带断言与退出码，自动复用 / 启动开发服务器
- GitHub Actions CI 仅校验、构建并上传 `.vsix` artifact，发布由维护者手动完成

---

## 安装

### VS Code 扩展（推荐）

从 [Releases](https://github.com/Louisyoung7/MDViewer/releases/latest) 下载最新的 `mdviewer-<version>.vsix`，然后安装：

```bash
code --install-extension mdviewer-<version>.vsix
```

也可以在 VS Code 扩展侧边栏的「…」菜单选择 **Install from VSIX…**。

安装后打开 `.md` / `.markdown` 文件：

- 编辑器右上角 **Open With…** 选择 **MDViewer Markdown Editor**
- 资源管理器右键 `.md` / `.markdown` → **Open with MDViewer**
- 命令面板运行 `MDViewer: Open with MDViewer`
- 设为默认编辑器：`MDViewer: Set as Default Editor for Markdown`
- 恢复 VS Code 默认：`MDViewer: Restore VS Code Default Editor for Markdown`
- 也可直接在 `settings.json` 中指定默认关联（支持工作区级配置）：

```json
"workbench.editorAssociations": {
  "*.md": "mdviewer.markdownEditor",
  "*.markdown": "mdviewer.markdownEditor"
}
```

  删除对应条目即可恢复 VS Code 默认文本编辑器。
- 编辑器标题栏的铅笔按钮 **Open Source in New Tab**（命令面板同名命令）会在新标签页用默认文本编辑器打开当前文档源码，并与 MDViewer 实时同步。

<details>
<summary><b>从源码构建扩展</b></summary>

需要 Node.js 20+（开发与 CI 使用 22.x）：

```bash
git clone https://github.com/Louisyoung7/MDViewer.git
cd MDViewer
npm install
npm run build:all
npm run package:extension   # 生成 extension/mdviewer-<version>.vsix
code --install-extension extension/mdviewer-*.vsix
```

在 VS Code 中打开仓库根目录按 **F5** 即可用 Extension Development Host 调试扩展（`preLaunchTask` 会先执行 `npm run build:all`）。

`.vscode/` 属于本地调试配置，已在 `.gitignore` 中忽略、不随仓库分发（不同系统下的任务与终端不同），需要调试时自建两个文件：

- `.vscode/launch.json`：调试类型选 `Extension Development Host`，用 `preLaunchTask` 关联下面的构建任务；
- `.vscode/tasks.json`：用 `type: "process"` 执行 `npm run build:all`（Windows 下经 `cmd.exe /d /c` 调用，避开 PowerShell 参数解析差异）。

</details>

### 独立 Web 应用

```bash
git clone https://github.com/Louisyoung7/MDViewer.git
cd MDViewer
npm install
npm run dev                 # http://127.0.0.1:5173
```

支持打开 / 保存 / 拖拽 `.md`、`.markdown` 与文本文件；支持 File System Access API 的浏览器（Chrome / Edge）可直接复用文件句柄保存，其他浏览器回退为下载 `.md`。未保存内容会作为草稿写入 `localStorage`。

---

## AOCI 认知层：多平台与多 Agent 接入

本仓库用 [AOCI](https://github.com/aoci-spec/aoci-code) 维护一层机器可读的仓库认知：每个受管文件一条 Entry，记录职责、关系、对外契约与不可推断的约束。认知资产全部在仓库内、跟着 Git 走：

| 资产 | 作用 |
| --- | --- |
| `aoci.txt` | Root 清单：项目概述、全局不变量、卷声明 |
| `aoci.meta.txt` | Meta 卷：Tag 字典（A/B/C/E 取值表） |
| `aoci.code.txt` | Code 卷：Entry 本体 |
| `.aoci/config.json` | 治理配置：Locale、排除规则、Managed Scope 策略 |
| `.aoci/baseline.json` | 受管文件的指纹基线 |
| `AGENTS.md` | Agent 侧工作流契约（`aoci:begin` 区块） |

这些资产里没有绝对路径，基线对行尾差异做了归一化，`.gitattributes` 用 `* text=auto eol=lf` 让各平台检出逐字节一致。

### 换机器 / 换操作系统：不需要重建索引

```bash
git clone <repo> && cd <repo>
aoci check      # 只读核对：结构、漂移、预算、Entry 覆盖
```

唯一需要做的是把 AOCI 二进制放进 PATH：

- Windows：装到 `%LOCALAPPDATA%\aoci\bin`，把该目录加入用户 PATH
- Linux / macOS：装到 `~/.local/bin`（或任意在 PATH 上的目录）

### 接入不同的 Agent 宿主

仓库内的宿主配置用**命令名**而不是绝对路径引用二进制，并省略 `--repo`（aoci 从当前工作目录向上自动定位仓库根），因此换机器、换系统都不需要改写：

| 宿主 | 配置文件 | 说明 |
| --- | --- | --- |
| Claude Code / Qoder CLI | `.mcp.json` | 读项目级 MCP 声明 |
| Codex | `.codex/config.toml` | 项目级配置，首次运行需信任本项目 |
| Claude Code 写前守卫 | `.claude/settings.json` + `.aoci/hooks/claude-pretool.sh` | Edit / Write 前校验是否绕过 `aoci_update_entry` |

MCode 走自己的全局配置 `~/.minimax/mcp.json`（不读项目级 `.mcp.json`），每台机器单独注册一次：

```json
{
  "mcpServers": {
    "aoci": {
      "command": "aoci",
      "args": ["mcp"]
    }
  }
}
```

> `aoci doctor` 会对「宿主二进制绑定」给出警告：配置里写的是命令名 `aoci` 而不是绝对路径，宿主按自己的 PATH 解析，可能解析到别的版本。这是为跨机器 / 跨系统共享刻意付出的代价——仓库里不写死任何机器路径。若某台机器装了多个版本、担心解析到别的版本，在该机器的**用户级**宿主配置里覆盖成绝对路径即可，不必改动仓库。

### 维护节奏：只增量，不重建

源码变化后由 `aoci_maintain` 领取待写批次、`aoci_update_entry` 写回；每条 Entry 的 F/R/A/S 都必须来自真实源码阅读。命令行侧用 `aoci verify` / `aoci check` 只读核对漂移。

## 快速开始

| 快捷键            | 功能                                           |
| ----------------- | ---------------------------------------------- |
| `Ctrl/Cmd+B`      | 加粗                                           |
| `Ctrl/Cmd+I`      | 斜体                                           |
| `Ctrl/Cmd+K`      | 插入链接                                       |
| `Ctrl/Cmd+S`      | 保存（扩展写回文件，Web 保存 / 下载）          |
| `Ctrl/Cmd+Z`      | 撤销（表格单元格编辑框内同样生效）             |
| `Ctrl/Cmd+F`      | 搜索                                           |
| `Ctrl/Cmd+A`      | 代码块内先选中当前块正文，再按一次全选整篇     |
| `Ctrl/Cmd+点击`   | 打开链接 / 跳转锚点                            |
| `Enter`           | 列表 / 任务 / 引用自动续写，空项退出           |
| `Tab` / `Shift+Tab` | 列表缩进；表格单元格切换                     |
| `Esc`             | 关闭预览窗口 / 布局面板                        |

---

## 功能详解

### Live Preview 与表格

- 渲染只是 decoration：标题、强调、行内代码、删除线、链接、图片、引用、分割线、列表与任务列表在非编辑态渲染，光标进入时露出源码；行内 HTML 标签（`<b>`、`<mark>`、`<kbd>`、`<sub>` 等）同样按语义样式渲染并隐藏标签字面量；引用图片、独立 HTML `<img>`、块级公式、内联 SVG 与 Mermaid 在编辑态保留渲染（独占一行时源码在上、渲染在下，混排或行内片段紧跟源码）。
- HTML 区块（如 README 头部的 `<div align="center">`、`<h1>`、`<p>`、徽章 `<img>` 与导航 `<a>`）：HTML 块统一按标签 / 属性白名单重建 DOM 后整块渲染——支持跨空行的 `<details>` / `<div>` 包裹 Markdown 正文、引用块与列表项内的 HTML 块、块内嵌套 `<svg>`（Shadow DOM 隔离）与 `video` / `audio` 媒体；点击区域后源码显示在上方可编辑、渲染继续显示在下方，编辑时渲染结果就地更新（`<details>` 展开状态与已加载图片保留），点击渲染区域按位置定位源码；文内锚点直接跳转（标题 `id` 可作为锚点目标），外链 `Ctrl/Cmd+点击` 走宿主打开，相对图片地址复用宿主资源解析；`style` 只放行白名单内的布局类声明，脚本、事件属性、表单控件与未知协议会被过滤。
- 表格以可编辑 widget 呈现：单元格点击就地编辑，光标落在点击位置而非全选，支持**粗体 / 斜体 / 行内代码 / 删除线 / 链接 / 行内公式 / 行内 HTML 标签（`<b>`、`<br>`、`<a>`、`<img>` 等）**；输入即时写回文档并进入 CodeMirror 历史（不再有独立本地快照栈），格内撤销 / 重做与正文完全一致：连续输入按 500ms 分组一次撤销、跨格与跨块共享同一条历史，兼容中文输入法合成；编辑期间表格 widget 就地更新 DOM 不重建编辑框（不丢焦点），提交 / 撤销 / 重做后表格内容立即重渲染；Enter / 失焦提交并还原单元格原始左右空白、Esc 用撤销回退本次会话、`Tab` / `Shift+Tab` 换格。
- 悬停表头左侧或行左侧出现握柄：列菜单支持在左 / 右插入列、删除列、左移 / 右移一列、居左 / 居中 / 居右；行菜单支持在上 / 下方插入行、删除行、上移 / 下移一行（移动项在边界处置灰）。按住握柄拖动可直接排序整行 / 整列：4px 阈值与点击菜单分流，拖拽期间仅以间隙指示线预览落点、拖拽源高亮，松手时单次写入文档（一次撤销回退全过程，拖回原位不进历史），`Esc` 随时取消，指针靠近视口边缘自动滚屏，列对齐信息随列一起移动。表格右上角悬停出现红色垃圾箱按钮，点击删除整张表格（连同相邻多余空行，`Ctrl/Cmd+Z` 可恢复）；表格外的 `|` 外扩管道会被保留，编辑命令与渲染状态切换不会丢失单元格内容。
- 表格渲染按全表最大列数补齐缺格行的空 `<td>`；`tableField` 仅增量重解析受变更影响的表，单元格编辑时只重渲染文本变化的格，大文档多表格输入依然流畅。
- 空单元格渲染时以零宽占位撑起行高，新插入的空行 / 空列与普通行列等高，不会明显偏矮。
- 单元格行内公式里的 `|`（如绝对值 `$|\vec J|$`）不会被当作列分隔符，编辑写回与行列操作时原样保留。
- 紧跟表格、没有空行分隔且不含未转义 `|` 的普通文本行（如表格后直接写 `asdas`）按普通段落渲染，不再并入表格数据行；在该行补上 `|` 后会自动重新识别为表格行，删除整表 / Tab 跳转也不会带走这行文本。

### 代码块

- 围栏与语言标记默认隐藏：起始行呈现为代码块顶部条（语言徽章 + 复制按钮），结束围栏折叠。
- 点击语言徽章打开选择菜单：常用语言列表 + 搜索 / 自由输入，支持方向键与 `Enter`，也可直接输入自定义语言名；切换只改围栏 info，高亮立即更新。
- 未识别语言与 `text` / `plaintext` 回退为纯文本，不高亮也不报错。
- 语言徽章菜单里的「显示行号」按块切换，写入围栏 meta 的 `linenos` / `nolinenos`；`mdviewer.codeLineNumbers` 控制默认值。
- 代码块内 `Ctrl/Cmd+A` 先选中当前块正文，再按一次全选整篇；首行 Backspace / 末行 Delete 不会破坏隐藏围栏；选区高亮绘制在代码块底色之上、文字之下。

### 数学公式

- 行内 `$...$` 与块级 `$$...$$` 由 KaTeX 渲染，KaTeX 按需懒加载（纯文本文档首屏不加载）。
- 行内公式点击或光标进入露出源码；块级公式点击或光标进入时源码显示在上方可编辑，公式继续渲染在下方，移出恢复纯渲染。
- 解析失败回退显示原始源码；货币 `$5`、转义 `\$`、行内代码、代码块与 URL 中的 `$` 不误判。
- 块级公式容忍少量空行与引用前缀，闭合 `$$` 可在行首 / 行尾，后续标题与代码围栏不会被未闭合公式吞掉。
- 公式块内独占一行的 `=`（如 `$$x = 1$$`）不会被当作 setext 标题下划线，不产生假标题。
- 公式内的 `*`（如 `$x^*$`）不会被配成一对强调标记，公式与正文不再误变斜体。

### Mermaid 图表

- `mermaid` 围栏在非编辑态渲染为图形（Shadow DOM 中，超宽横向滚动、最高 720px 滚动）。
- 点击图形或光标进入后源码显示在上方可编辑（代码块界面），图形继续渲染在源码下方；离开后按新源码重新渲染。
- mermaid 与 DOMPurify 仅在文档首次出现 Mermaid 块时动态加载（独立 chunk）；渲染串行排队并按「源码 + 主题 + 容器宽度」缓存。
- 主题跟随 VS Code 亮 / 暗 / 高对比与独立 Web 的 `prefers-color-scheme`，切换时失效缓存并重绘；`securityLevel` 为 `strict`，SVG 再经 DOMPurify 与内联 SVG 同款清洗管线。
- 语法错误或渲染失败时回退为代码块外观 + 错误提示，仍可点击继续编辑。

### SVG 图形

- 所有 Markdown 引用图片（`![](x.png)` / `![](x.svg)` 等）与独立 HTML `<img>` 复用图片 widget 与资源解析；点击或光标进入后，单独占行的引用源码显示在图片上方并可编辑，图片继续渲染在下方（混排在文字中时紧跟源码之后），移出恢复纯渲染。
- 内联 `<svg>...</svg>`（HTML block、块内独立片段或行内完整片段）在非编辑态只显示图形，点击或光标进入后源码显示在图形上方（行内片段紧跟源码），图形继续渲染。
- 经 `DOMParser` 解析并拒绝 `<script>` / `<foreignObject>` / `on*` / `javascript:` / 外部引用 / `@import`，危险或解析失败回退显示源码。
- 作者 `<style>` 置于 Shadow DOM 内，`id` 与 `url(#id)` / `href="#id"` 按实例加前缀隔离；`currentColor` 与 `:root` CSS 变量可自然继承，不强制改作者配色。

### 图形放大预览

- SVG 内联图形、引用 SVG 图片与 Mermaid 图表右上角悬停出现「放大」按钮，点击弹出独立预览窗口（不依赖 `window.open`，VS Code webview 内可用；普通位图不显示该按钮）。
- 窗口内可等比缩放（`−` / `+` / 适应窗口 / 100%，滚轮或 `Ctrl+滚轮` 以指针位置为锚点缩放，双击切换适应窗口与实际大小）、拖拽平移，`Esc`、关闭按钮或点击遮罩关闭。
- 预览直接克隆已渲染好的 SVG / 图片，不重新解析、不触发重渲染；配色跟随当前主题；渲染失败或加载中的图形不显示按钮。

### 锚点与大纲

- 标题自动生成 GitHub 风格 slug（保留中文、标点过滤、重复标题追加 `-1` / `-2`）；渲染态点击 `[文字](#标题)` 或任意状态 `Ctrl/Cmd+点击` 滚动到对应标题并定位光标，支持 URL 编码锚点；失效锚点以 toast 提示。
- HTML 块内的 `<h1>`–`<h6>` 同样进大纲与锚点索引，与 Markdown 标题统一去重；开标签上的合法 `id` 优先作为锚点目标，`#id` 链接可直接跳转。
- 悬停标题右侧出现锚点按钮，点击复制 `#slug`。
- 左侧大纲按标题层级生成，支持搜索过滤、单按钮全部折叠 / 展开切换、当前章节高亮跟随、点击跳转与拖拽右边缘调整宽度：160–640px，双击恢复 288px，支持键盘 `←` / `→` / `Home`；按钮图标与提示文字随折叠状态变化。
- 点击大纲跳转时标题停在视口约 30% 高度处（上方约 30%、下方约 70% 显示正文）；标题内的 `$...$` 行内公式按 KaTeX 渲染。
- 公式块内独占一行的 `=` 不生成假标题：大纲里不会出现 `$$` 这样的条目，也不会成为可跳转的锚点或套用标题样式。

### 页面宽度与布局

- 自适应铺满 / 固定宽度（360–2000px）与左 / 中 / 右对齐，作用于整块编辑面。
- 固定宽度超出可用区域时自动收缩，不会被右侧侧边栏遮挡；切换面板可通过 `Esc` 或点击外部关闭。

### 粘贴 / 拖入图片

- 剪贴板截图（`Ctrl+V`）或拖入图片文件自动写入当前 Markdown 同级目录下的 `assets/`（可用 `mdviewer.imageSaveDir` 改名，留空则保存到同目录）。
- 自动生成时间戳 + 哈希不冲突文件名，并插入 Markdown 图片引用（`![]` + 相对路径）。
- 独立 Web 模式退化为 Blob 地址并提示仅本次会话有效。

### 文件与同步

- 扩展侧：webview 增量编辑 → `WorkspaceEdit` 串行应用，快速输入 / 粘贴不会乱序；保存按钮与 `Ctrl+S` 排在队列之后。
- 换行符：宿主文档按 VS Code 的 EOL（CRLF / LF）保存，webview 侧统一按 LF 计算偏移；协议边界做归一化与偏移换算，CRLF 文档同样能正常增量编辑（退格删除不再被回灌撤销、光标不再跳到文件首行），文件换行符保持原样。
- 外部修改（文件重载、其他编辑器）以最小差异回放且不进入撤销历史；宿主菜单 / 命令的撤销重做由扩展拦截并转发给活动 webview 的 CodeMirror 历史（单一历史栈）；同一文档多编辑器并排时互相同步，过期基线增量被丢弃并回退宿主真值。
- 磁盘文件被外部程序（如 AI 助手）改写时，除文档变更事件外还有文件监听兜底：直接读盘与文档文本比对，文档未修改则同步对齐并清除脏标记，文档有未保存修改时不覆盖。
- 独立 Web 侧：打开 / 保存 / 拖拽 / 草稿恢复 / 未保存提示，草稿存于 `localStorage`；保存成功复用文件句柄。

### 设置

| 设置项                     | 默认     | 说明                                                                 |
| -------------------------- | -------- | -------------------------------------------------------------------- |
| `mdviewer.defaultMode`     | `live`   | 新文档初始视图模式：`live` / `source`（已有记忆状态时以记忆状态为准） |
| `mdviewer.defaultWidthMode`| `auto`   | 新文档默认宽度模式：`auto` / `fixed`                                 |
| `mdviewer.editorWidth`     | `860`    | 固定宽度模式下的编辑面宽度（360–2000px）                             |
| `mdviewer.editorAlign`     | `center` | 固定宽度模式下编辑面的对齐：`left` / `center` / `right`              |
| `mdviewer.imageSaveDir`    | `assets` | 粘贴 / 拖入图片保存目录（相对当前文档）；留空同目录，支持多级目录    |
| `mdviewer.codeLineNumbers` | `false`  | 代码块是否默认显示行号，可被围栏 `linenos` / `nolinenos` 覆盖        |

排版相关沿用 VS Code 配置：`editor.fontFamily`、`editor.fontSize`、`editor.lineHeight`、`editor.tabSize`、`editor.wordWrap`（可在 `[markdown]` 作用域覆盖）。`editor.wordWrap` 为 `off` 时长行不折行、横向滚动；设为 `on` / `bounded` / `wordWrapColumn` 时启用折行。`editor.lineHeight` 遵循 VS Code 语义：`0` 自动，小于 `8` 视为字号倍数，大于等于 `8` 视为像素值（下限 `8px`）。

---

## 开发与验证

### 技术栈

- **编辑器内核**：CodeMirror 6、Lezer Markdown（GFM、Subscript、Superscript）
- **渲染扩展**：KaTeX、Mermaid、DOMPurify、自研 SVG 清洗与 Shadow DOM 隔离、自研 HTML 白名单 DOM 重建
- **构建与运行**：TypeScript、Vite、esbuild；VS Code `CustomTextEditorProvider` + webview 消息协议
- **工具链**：Biome、Vitest、Playwright、`@vscode/vsce`

### 目录结构

```text
MDViewer/
├── src/                     # 编辑器 webview 前端
│   ├── editor.ts            # CodeMirror 状态、排版 Compartment、Live/Source 切换
│   ├── live-preview.ts      # Live Preview ViewPlugin、表格 StateField、图片/任务列表 widget
│   ├── code-block.ts        # 代码块模型：语言注册表、徽章菜单、行号配置
│   ├── math.ts              # KaTeX：行内公式扫描、块级公式 StateField、失败回退
│   ├── mermaid.ts           # Mermaid：懒加载、串行队列与缓存、主题映射、错误回退
│   ├── svg.ts               # 内联 SVG：解析、清洗、ID 前缀隔离、Shadow DOM 样式隔离
│   ├── html-policy.ts       # HTML 统一策略：标签 / 属性白名单、URL 安全校验、安全 style 子集
│   ├── html-inline.ts       # 行内 HTML：标签解析、按父节点配对、img 属性、链接识别
│   ├── html-regions.ts      # HTML 区域扫描：任意层级块、跨 Markdown 容器、独立媒体段落
│   ├── html-markdown.ts     # details / div 内嵌 Markdown 的轻量 DOM 渲染
│   ├── html-heading.ts      # HTML 块内 h1–h6 扫描（供大纲与锚点共用）
│   ├── html-block.ts        # HTML 区块：区域接管、白名单清洗、整块渲染与就地更新
│   ├── preview-window.ts    # 图形独立预览窗口：缩放、拖拽、适应 / 100%
│   ├── anchors.ts           # 标题锚点：GitHub 风格 slug 与 #anchor 解析
│   ├── lazy-render.ts       # 重型渲染基础设施（懒加载 / 缓存 / 过期丢弃 / 失败回退）
│   ├── outline.ts           # 左侧大纲树
│   ├── theme.ts             # 编辑器语义样式（CSS 变量）
│   ├── keymap.ts            # 列表续写 / 缩进 / 快捷键
│   ├── format.ts            # 行内格式、标题、引用、表格等命令
│   ├── file.ts              # 独立 Web 文件闭环（File System Access API + 草稿）
│   ├── host.ts / protocol.ts / vscode-bridge.ts # 宿主抽象与 VS Code webview 桥接
│   ├── image-paste.ts       # 粘贴 / 拖入图片
│   └── main.ts / style.css / sample.ts # 界面编排、语义色板、示例文档
├── extension/               # VS Code 扩展包
│   ├── src/                 # CustomTextEditorProvider、webview HTML、设置读取、图片落盘
│   ├── tests/               # 扩展侧 Vitest 单测
│   ├── media/               # 图标与 webview 构建产物
│   ├── package.json         # 扩展 manifest（命令、配置、自定义编辑器）
│   ├── README.md / CHANGELOG.md
├── tests/                   # 前端核心模块 Vitest 单测
├── scripts/                 # verify-*.mjs / bench.mjs / 版本号脚本 / lib/harness.mjs
├── biome.json / vitest.config.ts
├── .github/workflows/ci.yml # CI 校验、构建与 VSIX artifact
├── ROADMAP.md               # 后续功能与改进清单
└── README.md
```

### 常用命令

```bash
npm install                 # 安装依赖与开发工具
npm run dev                 # 独立 Web 开发服务器 (http://127.0.0.1:5173)

npm run typecheck           # Web + 扩展两侧 TypeScript 类型检查
npm run lint                # Biome 代码检查与格式校验
npm run format              # Biome 自动格式化
npm run format:check        # 仅校验格式

npm run test:unit           # Vitest 单元测试（180 条）
npm run test:e2e            # 构建并运行全部 verify-* 端到端验证
npm test                    # lint + typecheck + 单测 + E2E 全量验证
npm run verify              # 仅运行 E2E 验证脚本（需先 build:all）

npm run build:all           # 构建 webview 与扩展脚本
npm run package:extension   # 版本检查 + 类型检查 + lint + 构建 + 打包 VSIX
npm run check:versions      # 校验 package.json 与 extension/package.json 版本一致
npm run version:set -- x.y.z # 同步两处版本号与 package-lock.json
npm run bench               # 性能基准（P95，输出到 /tmp/mdviewer-bench-<label>.json）
```

首次运行 E2E 验证前需安装 Playwright 浏览器：

```bash
npx playwright install chromium
```

### 验证脚本

所有验证脚本共用 `scripts/lib/harness.mjs` 的断言框架：逐项输出检查结果，任一项失败都会以非零退出码结束。Web 侧脚本会复用 `http://127.0.0.1:5173` 上已运行的开发服务器，未运行时会自动启动并在结束后关闭；扩展侧脚本直接加载 `extension/dist/extension.js`，运行前需先构建（`npm run build:all` 或直接 `npm run test:e2e`）。

```bash
node scripts/verify-ui.mjs             # 核心 UI 与 Live Preview 渲染
node scripts/verify-resize.mjs         # 大纲拖拽宽度
node scripts/verify-outline.mjs        # 大纲搜索 / 折叠展开 / 公式 / 跳转定位 / >300 标题性能
node scripts/verify-layout.mjs         # 页面宽度 / 对齐
node scripts/verify-vscode-webview.mjs # 模拟 VS Code webview 的桥接协议（含撤销 / 主题 / 设置）
node scripts/verify-extension.mjs      # mock vscode 加载扩展构建产物（含命令 / 配置 / 队列 / 保存）
node scripts/bench.mjs                 # 性能基准（P95）
```

---

## CI 与发布

`.vsix` 是构建产物，不提交仓库；文档只说明生成 / 获取方式，不硬编码版本文件名。

- `.github/workflows/ci.yml`：在 `main` 分支 push、Pull Request 与手动触发时运行。安装依赖与 Playwright Chromium 后依次执行版本一致性检查、Biome lint / 格式校验、两侧类型检查、Vitest 单测、`test:e2e`（构建并运行全部 verify-* 脚本），最后打包扩展并上传 `mdviewer-vsix` artifact（包含 `extension/mdviewer-*.vsix`）。
- **CI 只负责校验与构建，不创建 tag，也不发布 Release**；每次发布由维护者手动完成并撰写发布说明。

发版步骤（以 `<version>` 表示新版本号，如 `0.2.0`）：

1. 同步版本号并更新 `extension/CHANGELOG.md`：

   ```bash
   npm run version:set -- <version>
   npm run check:versions
   ```

2. 本地完成全量验证并打包 `.vsix`：

   ```bash
   npm test
   npm run package:extension
   ```

3. 提交版本、打 tag 并推送：

   ```bash
   git commit -am "chore: release <version>"
   git tag v<version>
   git push origin main --tags
   ```

4. 等待 CI 通过后，在 GitHub Releases 页面基于 `v<version>` tag 手动创建 Release，按 `extension/CHANGELOG.md` 中**当前版本**的段落撰写发布说明，并上传 `extension/mdviewer-<version>.vsix`（或下载 CI 的 `mdviewer-vsix` artifact 中的 `.vsix`）。也可使用命令行，先用脚本提取当前版本的 `## <version>` 段落（不要直接把整份 CHANGELOG 传给 `--notes-file`，否则历史版本会一起写进发布说明）：

   ```bash
   node scripts/release-notes.mjs --out .workbuddy/release-notes.md
   gh release create v<version> extension/mdviewer-<version>.vsix --title "v<version>" --notes-file .workbuddy/release-notes.md
   ```

   已发布的 Release 若需要修正说明：`node scripts/release-notes.mjs <version> --out .workbuddy/release-notes.md && gh release edit v<version> --notes-file .workbuddy/release-notes.md`。

   版本一致性脚本在 `GITHUB_REF_NAME` 为 `v*` 时会同时校验 tag 与版本号一致。

---

## 贡献指南

欢迎一切形式的贡献 —— 报告问题、提想法、改文档、补测试都算。

1. **Fork** 本仓库并创建分支：`git checkout -b feature/your-topic`
2. **开发**：`npm install && npm run dev`（或直接用 VS Code Extension Development Host 调试扩展）
3. **自检**（提交前请全部通过）：

   ```bash
   npm run lint
   npm run format:check
   npm test
   ```

4. **提交信息**沿用 Conventional Commits：`feat:` / `fix:` / `docs:` / `refactor:` / `chore:`
5. **推送并发起 Pull Request**，CI 通过后即可合入 `main`

功能类改动请同步更新 README 与 `extension/CHANGELOG.md`；涉及渲染、协议或交互的改动，请一并补充对应模块的 Vitest 单测或 `verify-*` 断言。

---

## 常见问题

**Q：VS Code 扩展和独立 Web 应用有什么区别？**

VS Code 扩展通过 `CustomTextEditorProvider` 接管本地文件，保存、宿主撤销、多编辑器同步与图片落盘由扩展侧处理；独立 Web 应用是同一套前端在浏览器中运行，提供文件打开 / 保存 / 拖拽与草稿恢复，适合快速预览或脱离 VS Code 使用。

**Q：为什么点击文本后 Markdown 源码会露出来？**

这是 Live Preview 的刻意行为：当前光标所在的节点显示源码供编辑，其余区域保持渲染态；光标移开后恢复渲染。

**Q：独立 Web 保存的文件在哪里？**

支持 File System Access API 的浏览器会直接写回你选择的本地文件并复用文件句柄；不支持时回退为下载 `.md`。未保存内容会作为草稿保存在当前浏览器的 `localStorage` 中。

**Q：粘贴的图片保存到哪里？**

VS Code 扩展默认保存到当前 Markdown 所在目录的 `assets/`，可用 `mdviewer.imageSaveDir` 修改（留空保存到同目录）；独立 Web 模式使用 Blob 地址，仅在本次会话有效。

**Q：为什么仓库里没有 `.vsix`？**

`.vsix` 是构建产物，不提交到仓库；可以从 GitHub Releases 下载，或使用 CI 上传的 `mdviewer-vsix` artifact，也可以在本地运行 `npm run package:extension` 生成。

**Q：支持哪些文件？**

VS Code 扩展接管 `.md` 与 `.markdown`；独立 Web 还支持打开普通文本文件，保存时生成 `.md`。

**Q：Mermaid / 公式首次渲染为什么稍慢？**

Mermaid 与 KaTeX 都按需懒加载：文档中首次出现对应内容时才加载解析器与资源，纯文本文档首屏不会加载它们；渲染结果会按内容、主题与宽度缓存。

---

## 已知限制

- 块拖拽重排、思维导图、导出 HTML / PDF 等按需规划，见 `ROADMAP.md`。
- 内联 SVG 仅支持完整的 `<svg>...</svg>` 块或行内片段；HTML 区块按白名单标签与属性渲染（脚本 / 表单等危险标签会被丢弃，`style` 仅放行布局类白名单声明，`id` 仅在标题上保留作为锚点目标）；MathML、`srcset` 与表单控件不支持，`<picture>` 内的 `<source>` 被忽略、按 `<img>` 回退渲染。
- 首屏仍包含 `@codemirror/language-data` 全量语言解析器（约 644KB 动态 chunk），后续按需拆分。

---

## 致谢

- [CodeMirror 6](https://codemirror.net/) —— 可靠且高度可定制的编辑器内核
- [Lezer Markdown](https://github.com/lezer-parser/markdown) —— 增量 Markdown 语法解析
- [KaTeX](https://katex.org/) —— 快速数学公式渲染
- [Mermaid](https://mermaid.js.org/) —— 图表与流程图渲染
- [DOMPurify](https://github.com/cure53/DOMPurify) —— Mermaid SVG 安全清洗
- [Vite](https://vite.dev/) / [Vitest](https://vitest.dev/) / [Playwright](https://playwright.dev/) / [Biome](https://biomejs.dev/) —— 构建、测试与代码质量工具

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

```text
Copyright (c) 2026 Louisyoung7
```

如果你觉得这个工具还不错，欢迎给个 ⭐️ Star，或把它推荐给同样需要写 Markdown 的朋友。
