import { EditorView } from "@codemirror/view";

/**
 * 编辑器视觉主题：全部颜色走语义 CSS 变量（style.css 定义）。
 * - 独立 Web：默认 One Dark Pro 色板，亮色系统偏好时由 style.css 的媒体查询切换
 * - VS Code webview：由 style.css 把 --bg / --fg / --accent… 映射到宿主 --vscode-* 变量
 * 排版（字体/字号/行高/Tab）走 --md-* 变量，由 editor.ts 的 setTypography 从宿主配置写入。
 * 所有 markdown 语义样式挂在这里，与 live-preview.ts 的 class 一一对应。
 */
export const editorTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "var(--bg)",
      color: "var(--fg)",
      fontSize: "var(--md-font-size, 14.5px)",
    },
    ".cm-scroller": {
      fontFamily:
        'var(--md-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif)',
      lineHeight: "var(--md-line-height, 1.78)",
      overflow: "auto",
      scrollbarWidth: "thin",
      scrollbarColor: "var(--scrollbar) transparent",
    },
    ".cm-scroller::-webkit-scrollbar": { width: "10px", height: "10px" },
    ".cm-scroller::-webkit-scrollbar-thumb": {
      backgroundColor: "var(--scrollbar)",
      borderRadius: "5px",
      border: "2px solid var(--bg)",
    },
    ".cm-content": {
      padding: "20px 48px 45vh 56px",
      caretColor: "var(--accent)",
      tabSize: "var(--md-tab-size, 4)",
    },
    ".cm-line": { padding: "0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection":
      {
        backgroundColor: "var(--selection-bg)",
      },
    ".cm-gutters": {
      backgroundColor: "var(--bg)",
      color: "var(--fg-dim)",
      border: "none",
    },
    ".cm-activeLine": { backgroundColor: "transparent" },

    // 搜索面板
    ".cm-panels": {
      backgroundColor: "var(--panel)",
      color: "var(--fg)",
      borderColor: "var(--border)",
    },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
    ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
    ".cm-searchMatch": {
      backgroundColor: "var(--mark-bg)",
      outline: "1px solid var(--mark-border)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "var(--mark-selected-bg)",
    },
    ".cm-textfield": {
      backgroundColor: "var(--input-bg)",
      border: "1px solid var(--input-border)",
      borderRadius: "4px",
      color: "var(--input-fg)",
      padding: "2px 6px",
      outline: "none",
    },
    ".cm-textfield:focus": {
      borderColor: "var(--accent)",
      boxShadow: "0 0 0 1px var(--accent-soft)",
    },
    ".cm-textfield::placeholder": { color: "var(--fg-dim)" },
    ".cm-button": {
      backgroundImage: "none",
      backgroundColor: "var(--button-bg)",
      border: "1px solid var(--button-border)",
      borderRadius: "4px",
      color: "var(--button-fg)",
    },
    ".cm-button:hover": {
      backgroundColor: "var(--button-hover-bg)",
      borderColor: "var(--button-border)",
    },
    ".cm-button:active": { backgroundColor: "var(--button-active-bg)" },
    ".cm-button:focus-visible, .cm-textfield:focus-visible": {
      outline: "1px solid var(--accent)",
      outlineOffset: "1px",
    },
    ".cm-search": {
      display: "flex",
      alignItems: "center",
      flexWrap: "wrap",
      gap: "4px 6px",
      padding: "6px 8px",
      fontSize: "12px",
    },
    ".cm-search label": { color: "var(--fg)", fontSize: "12px" },
    ".cm-search button[name=close]": {
      color: "var(--fg-dim)",
      cursor: "pointer",
      fontSize: "16px",
      lineHeight: "1",
    },
    ".cm-search button[name=close]:hover": { color: "var(--fg-strong)" },

    // ---- 标题 ----
    ".cm-md-h": { fontWeight: "600", color: "var(--heading)" },
    ".cm-md-h1": {
      fontSize: "1.8em",
      lineHeight: "1.35",
      paddingTop: "8px",
      paddingBottom: "6px",
      color: "var(--fg-strong)",
    },
    ".cm-md-h2": {
      fontSize: "1.42em",
      lineHeight: "1.4",
      paddingTop: "16px",
      paddingBottom: "4px",
    },
    ".cm-md-h3": {
      fontSize: "1.2em",
      lineHeight: "1.45",
      paddingTop: "10px",
      paddingBottom: "2px",
    },
    ".cm-md-h4": { fontSize: "1.06em" },
    ".cm-md-h5, .cm-md-h6": { fontSize: "1em" },

    // ---- 标题锚点按钮：仅在悬停标题行（或键盘聚焦）时出现，不占布局 ----
    ".cm-md-anchor": {
      position: "absolute",
      right: "-30px",
      top: "50%",
      transform: "translateY(-50%)",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "22px",
      height: "22px",
      padding: "0",
      border: "0",
      borderRadius: "4px",
      background: "transparent",
      color: "var(--fg-dim)",
      cursor: "pointer",
      opacity: "0",
      transition: "opacity 120ms ease",
    },
    ".cm-md-h:hover .cm-md-anchor, .cm-md-anchor:focus-visible": { opacity: "1" },
    ".cm-md-anchor:hover": {
      color: "var(--accent)",
      backgroundColor: "var(--panel-hover)",
    },
    ".cm-md-anchor svg": {
      width: "13px",
      height: "13px",
      display: "block",
      pointerEvents: "none",
    },

    // ---- 行内语义 ----
    // 加粗 / 斜体用独立语义色与常规正文拉开差距；加粗字重提到 800 增强对比
    ".cm-md-strong": { fontWeight: "800", color: "var(--md-strong-fg)" },
    ".cm-md-em": { fontStyle: "italic", color: "var(--md-em-fg)" },
    // 渲染态露出的源码（语法标记、公式 / 图片 / Mermaid / SVG 源码）统一用源码色；
    // 覆盖内部语法高亮 token 的颜色，保证所有源码与正文颜色明显不同
    ".cm-md-source, .cm-md-source *": { color: "var(--md-source-fg)" },
    ".cm-md-strike": { textDecoration: "line-through", opacity: "0.62" },
    ".cm-md-inline-code": {
      backgroundColor: "var(--code-bg)",
      color: "var(--fg-strong)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.9em",
      borderRadius: "4px",
      padding: "1px 5px",
    },
    ".cm-md-link": { color: "var(--accent)", cursor: "pointer" },
    ".cm-md-link:hover": { textDecoration: "underline" },
    ".cm-md-sub": { fontSize: "0.75em" },
    ".cm-md-sup": { fontSize: "0.75em", verticalAlign: "super" },
    // 行内 HTML 标签语义（与既有 Markdown 语义样式保持同一视觉语言）
    ".cm-md-html-u": { textDecoration: "underline", textUnderlineOffset: "2px" },
    ".cm-md-html-mark": {
      backgroundColor: "var(--mark-bg)",
      color: "var(--fg-strong)",
      borderRadius: "3px",
      padding: "0 2px",
    },
    ".cm-md-html-kbd": {
      backgroundColor: "var(--code-bg)",
      color: "var(--fg-strong)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.88em",
      borderRadius: "4px",
      border: "1px solid var(--table-border)",
      padding: "1px 5px",
    },
    ".cm-md-html-small": { fontSize: "0.85em" },

    // ---- 图片 ----
    ".cm-md-image-wrap": {
      display: "inline-block",
      maxWidth: "100%",
      verticalAlign: "middle",
      padding: "2px 0",
    },
    // 激活态的引用 SVG：单独占行显示在源码下方（inline widget + block 样式）
    ".cm-md-image-below": {
      display: "block",
      width: "fit-content",
      padding: "8px 0",
    },
    ".cm-md-image": {
      display: "block",
      maxWidth: "100%",
      maxHeight: "420px",
      borderRadius: "6px",
    },
    ".cm-md-image-fallback": {
      color: "var(--fg-dim)",
      fontSize: "0.9em",
      fontStyle: "italic",
    },
    // HTML <img> 对齐：左右浮动 / 居中，其余值作为 vertical-align
    ".cm-md-image-wrap.cm-md-image-align-left": { float: "left", marginRight: "8px" },
    ".cm-md-image-wrap.cm-md-image-align-right": { float: "right", marginLeft: "8px" },
    ".cm-md-image-wrap.cm-md-image-align-center": {
      display: "block",
      width: "fit-content",
      marginLeft: "auto",
      marginRight: "auto",
    },

    // ---- HTML 区块（README 头部徽章 / 居中排版等）----
    ".cm-md-html-block": {
      display: "block",
      boxSizing: "border-box",
      width: "100%",
      // 块级 widget 不能用上下 margin 形成留白：CodeMirror 量高只取元素自身高度，
      // 不计 margin，会导致高度图与真实 DOM 累积偏移（点击定位错行）
      margin: "0",
      padding: "8px 0",
      color: "var(--fg)",
      lineHeight: "1.65",
      whiteSpace: "normal",
      overflowWrap: "break-word",
      cursor: "text",
    },
    ".cm-md-html-block:empty": { display: "none" },
    ".cm-md-html-below": { marginTop: "0", paddingTop: "4px" },
    ".cm-md-html-img": {
      maxWidth: "100%",
      height: "auto",
      verticalAlign: "middle",
      border: "0",
    },
    // HTML 块内 media（video / audio）：宽度自适应，audio 保持原生控件
    ".cm-md-html-media": {
      maxWidth: "100%",
      display: "block",
      margin: "4px 0",
    },
    // HTML 块内嵌 SVG：Shadow DOM 宿主，由 svg.ts 清洗并隔离样式
    ".cm-md-html-svg": { display: "inline-block", verticalAlign: "middle", maxWidth: "100%" },
    ".cm-md-html-link": { color: "var(--accent)", textDecoration: "none", cursor: "pointer" },
    ".cm-md-html-link:hover": { textDecoration: "underline" },
    ".cm-md-html-block h1, .cm-md-html-block h2, .cm-md-html-block h3, .cm-md-html-block h4, .cm-md-html-block h5, .cm-md-html-block h6":
      {
        margin: "0.55em 0 0.3em",
        lineHeight: "1.32",
        fontWeight: "600",
        color: "var(--fg-strong)",
      },
    ".cm-md-html-block h1": { fontSize: "1.9em" },
    ".cm-md-html-block h2": { fontSize: "1.55em" },
    ".cm-md-html-block h3": { fontSize: "1.3em" },
    ".cm-md-html-block h4": { fontSize: "1.12em" },
    ".cm-md-html-block h5": { fontSize: "1em" },
    ".cm-md-html-block h6": { fontSize: "0.92em", color: "var(--fg-dim)" },
    ".cm-md-html-block p": { margin: "0.5em 0" },
    ".cm-md-html-block img + img": { marginLeft: "4px" },
    ".cm-md-html-block [align='center']": { textAlign: "center" },
    ".cm-md-html-block [align='right']": { textAlign: "right" },
    ".cm-md-html-block blockquote": {
      margin: "0.55em 0",
      paddingLeft: "12px",
      borderLeft: "2px solid var(--quote-bar)",
      color: "var(--quote-fg)",
    },
    ".cm-md-html-block code, .cm-md-html-block kbd": {
      padding: "1px 5px",
      borderRadius: "4px",
      backgroundColor: "var(--code-bg)",
      color: "var(--fg-strong)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.9em",
    },
    ".cm-md-html-block pre": {
      margin: "0.55em 0",
      padding: "10px 12px",
      borderRadius: "6px",
      backgroundColor: "var(--code-bg)",
      overflowX: "auto",
    },
    ".cm-md-html-block pre code": { padding: "0", backgroundColor: "transparent" },
    ".cm-md-html-block ul, .cm-md-html-block ol": {
      margin: "0.5em 0",
      paddingLeft: "1.5em",
    },
    ".cm-md-html-block table": {
      borderCollapse: "collapse",
      maxWidth: "100%",
      fontSize: "0.95em",
    },
    ".cm-md-html-block th, .cm-md-html-block td": {
      border: "1px solid var(--table-border)",
      padding: "6px 10px",
    },
    ".cm-md-html-block th": {
      backgroundColor: "var(--panel-hover)",
      fontWeight: "600",
      color: "var(--fg-strong)",
    },
    ".cm-md-html-block hr": {
      margin: "12px 0",
      border: "0",
      borderTop: "1px solid var(--table-border)",
    },
    ".cm-md-html-block details": { margin: "0.5em 0" },
    ".cm-md-html-block summary": { cursor: "pointer", color: "var(--fg-strong)" },
    ".cm-md-html-fallback": {
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      color: "var(--md-source-fg)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.9em",
      lineHeight: "1.6",
    },

    // ---- 内联 SVG ----
    ".cm-md-svg": { cursor: "text", lineHeight: "1.3" },
    ".cm-md-svg-block": {
      display: "block",
      boxSizing: "border-box",
      width: "100%",
      margin: "0",
      padding: "10px 12px",
      borderRadius: "8px",
      backgroundColor: "var(--code-bg)",
      overflowX: "auto",
      overflowY: "hidden",
      color: "var(--fg)",
    },
    ".cm-md-svg-inline": {
      display: "inline-block",
      verticalAlign: "middle",
      maxWidth: "100%",
      padding: "2px 0",
    },
    // 解析失败 / 含危险内容时回退显示源码
    ".cm-md-svg-error": {
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      color: "var(--md-source-fg)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.88em",
      lineHeight: "1.55",
      textAlign: "left",
      cursor: "text",
      borderLeft: "2px solid #e06c75",
    },

    // ---- Mermaid 图表 ----
    ".cm-md-mermaid-block": {
      display: "block",
      boxSizing: "border-box",
      width: "100%",
      margin: "0",
      padding: "20px 12px",
      borderRadius: "8px",
      backgroundColor: "var(--code-bg)",
      color: "var(--fg)",
      cursor: "text",
      // 避免超宽 SVG 的固有宽度把 CodeMirror 内容区（flex 子项）撑宽，超宽图在 viewport 内横向滚动
      overflow: "hidden",
    },
    ".cm-md-mermaid-block [hidden]": { display: "none !important" },
    ".cm-md-mermaid-viewport": {
      display: "block",
      maxHeight: "720px",
      overflow: "auto",
      textAlign: "center",
      // 隔离固有宽度：超宽 SVG 只在本容器横向滚动，不把 CodeMirror 内容区撑宽
      contain: "inline-size",
    },
    // 编辑态：源码块下方继续渲染的图形
    ".cm-md-mermaid-below": { marginTop: "0", paddingTop: "16px" },
    ".cm-md-mermaid-canvas": { display: "block" },
    ".cm-md-mermaid-status": {
      color: "var(--fg-dim)",
      fontSize: "0.86em",
      textAlign: "center",
      padding: "14px 0",
      userSelect: "none",
    },
    // 渲染失败：回退为「mermaid 代码块 + 错误提示」，点击仍可进入源码编辑
    ".cm-md-mermaid-block.cm-md-mermaid-failed": {
      padding: "0",
      overflow: "hidden",
    },
    ".cm-md-mermaid-fallback": { display: "block" },
    ".cm-md-mermaid-error-head": {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      height: "28px",
      padding: "0 14px",
      color: "var(--fg-dim)",
      fontSize: "11px",
      lineHeight: "28px",
    },
    ".cm-md-mermaid-badge": { color: "var(--fg-dim)" },
    ".cm-md-mermaid-error-tag": { color: "#e06c75", fontWeight: "600" },
    ".cm-md-mermaid-error-msg": {
      margin: "0 0 8px",
      padding: "0 14px",
      color: "var(--fg-dim)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.84em",
      lineHeight: "1.55",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      maxHeight: "120px",
      overflowY: "auto",
    },
    ".cm-md-mermaid-error-code": {
      margin: "0",
      padding: "0 14px 10px",
      color: "var(--md-source-fg)",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.9em",
      lineHeight: "1.6",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      overflow: "visible",
      background: "transparent",
    },

    // ---- 数学公式（KaTeX）----
    ".cm-md-math": { cursor: "text" },
    ".cm-md-math-inline": {
      display: "inline-block",
      padding: "0 2px",
      verticalAlign: "baseline",
      borderRadius: "4px",
    },
    ".cm-md-math-block": {
      display: "block",
      boxSizing: "border-box",
      width: "100%",
      margin: "0",
      padding: "16px 16px 20px",
      overflowX: "auto",
      overflowY: "hidden",
      borderRadius: "6px",
      backgroundColor: "var(--code-bg)",
      textAlign: "center",
      lineHeight: "1.4",
    },
    ".cm-md-math-inline .katex": { fontSize: "1.04em" },
    ".cm-md-math-block .katex-display": { margin: "0" },
    ".cm-md-math-loading": {
      color: "var(--md-source-fg)",
      backgroundColor: "var(--accent-soft)",
      borderRadius: "4px",
      padding: "0 4px",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.9em",
    },
    ".cm-md-math-block.cm-md-math-loading": { display: "block", padding: "12px 16px" },
    ".cm-md-math-error": {
      color: "var(--md-source-fg)",
      backgroundColor: "var(--accent-soft)",
      borderRadius: "4px",
      padding: "0 4px",
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.9em",
      textDecoration: "underline wavy var(--fg-dim)",
      textUnderlineOffset: "3px",
      cursor: "help",
    },
    ".cm-md-math-error::after": {
      content: '"公式错误：" attr(data-math-error)',
      display: "inline-block",
      marginLeft: "6px",
      color: "var(--fg-dim)",
      fontSize: "0.85em",
      textDecoration: "none",
      whiteSpace: "normal",
    },
    ".cm-md-math-block.cm-md-math-error::after, .cm-md-math-block .cm-md-math-error::after": {
      display: "block",
      marginLeft: "0",
      marginTop: "6px",
    },
    ".cm-md-math-block .cm-md-math-content": {
      display: "inline-block",
      maxWidth: "100%",
    },
    ".cm-md-math-block .cm-md-math-content.cm-md-math-loading, .cm-md-math-block .cm-md-math-content.cm-md-math-error":
      {
        display: "block",
        padding: "12px 16px",
      },
    ".cm-md-math-suffix": {
      color: "var(--fg)",
      fontFamily: "var(--md-font-family, inherit)",
      fontSize: "1em",
      marginLeft: "6px",
      whiteSpace: "normal",
    },

    // ---- 列表标记：无序列表渲染成圆点，有序序号弱化 ----
    ".cm-content .cm-line": { position: "relative" },
    ".cm-md-bullet": {
      display: "inline-block",
      width: "0.72em",
      color: "var(--fg-dim)",
      fontWeight: "600",
    },
    ".cm-md-listmark": { color: "var(--fg-dim)" },

    // ---- 引用 / 分割线 ----
    ".cm-md-quote": {
      color: "var(--quote-fg)",
      boxShadow: "inset 2px 0 0 var(--quote-bar)",
      paddingLeft: "14px !important",
    },
    ".cm-md-hr": { borderTop: "1px solid var(--table-border)", paddingTop: "2px" },

    // ---- 代码块 ----
    // 头部（隐藏的起始围栏行）只承载语言徽章与复制按钮，正文行承载代码与行号
    ".cm-md-code-head": {
      borderRadius: "6px 6px 0 0",
      paddingLeft: "14px !important",
      paddingRight: "14px !important",
      height: "28px",
      lineHeight: "28px",
      overflow: "hidden",
    },
    ".cm-md-code-head > br": { display: "none" },
    ".cm-md-code-head.cm-md-code-only": { borderRadius: "6px" },
    ".cm-md-codeblock": {
      fontFamily:
        'var(--md-code-font-family, "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace)',
      fontSize: "0.92em",
      paddingLeft: "14px",
      paddingRight: "14px",
    },
    ".cm-md-codeblock.cm-md-code-last": { borderRadius: "0 0 6px 6px" },
    // 结束围栏行折叠为零高度
    ".cm-md-code-tail": { height: "0", lineHeight: "0", overflow: "hidden" },
    // 跨行 HTML 注释渲染态折叠为零高度，光标所在行恢复显示源码
    ".cm-md-comment-hidden": { height: "0", lineHeight: "0", overflow: "hidden" },
    // 代码块底色放在 ::before 且层级压到选区层（CM 选区层默认 z-index -2）之下：
    // 选区高亮仍在文字下方，但能盖住代码块底色，不会出现「高亮被压在渲染内容下面」
    ".cm-md-code-head::before, .cm-md-codeblock::before": {
      content: '""',
      position: "absolute",
      inset: "0",
      backgroundColor: "var(--code-bg)",
      borderRadius: "inherit",
      zIndex: "-3",
      pointerEvents: "none",
    },
    // 行号：由 data-ln 属性驱动，左侧留出等宽行号槽，折行也保持对齐
    ".cm-md-codeblock.cm-md-code-line": { paddingLeft: "3.8em" },
    ".cm-md-code-line::before": {
      content: "attr(data-ln)",
      position: "absolute",
      left: "14px",
      width: "2.1em",
      textAlign: "right",
      color: "var(--fg-dim)",
      opacity: "0.72",
      fontVariantNumeric: "tabular-nums",
      pointerEvents: "none",
      userSelect: "none",
    },
    ".cm-md-code-tools": {
      display: "inline-flex",
      verticalAlign: "top",
      width: "100%",
      alignItems: "center",
      justifyContent: "flex-end",
      gap: "8px",
      height: "28px",
      pointerEvents: "none",
    },
    ".cm-md-lang-badge": {
      pointerEvents: "auto",
      border: "0",
      padding: "1px 5px",
      borderRadius: "3px",
      background: "transparent",
      color: "var(--fg-dim)",
      fontSize: "11px",
      lineHeight: "1.4",
      fontFamily: "inherit",
      textTransform: "lowercase",
      cursor: "pointer",
    },
    ".cm-md-lang-badge:hover, .cm-md-lang-badge:focus-visible": {
      backgroundColor: "var(--panel-hover)",
      color: "var(--fg-strong)",
      outline: "none",
    },
    ".cm-md-lang-badge.cm-md-lang-unknown": {
      textDecoration: "underline dotted",
      textUnderlineOffset: "3px",
    },
    ".cm-md-copy-btn": {
      pointerEvents: "auto",
      border: "0",
      padding: "1px 5px",
      borderRadius: "3px",
      background: "transparent",
      color: "var(--fg-dim)",
      fontSize: "11px",
      lineHeight: "1.4",
      fontFamily: "inherit",
      cursor: "pointer",
    },
    ".cm-md-copy-btn:hover": {
      backgroundColor: "var(--panel-hover)",
      color: "var(--fg-strong)",
    },
    // ---- 任务复选框 ----
    ".cm-md-checkbox": {
      appearance: "none",
      WebkitAppearance: "none",
      width: "14px",
      height: "14px",
      margin: "0 6px 0 0",
      verticalAlign: "middle",
      border: "1.5px solid var(--checkbox-border)",
      borderRadius: "3px",
      backgroundColor: "var(--checkbox-bg)",
      cursor: "pointer",
      flexShrink: "0",
    },
    ".cm-md-checkbox:checked": {
      borderColor: "var(--accent)",
      backgroundColor: "var(--accent)",
      backgroundImage:
        "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M3.5 8.5l3 3 6-7' fill='none' stroke='%23fff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
      backgroundSize: "11px 11px",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
    },

    // ---- 表格 widget ----
    // 上 / 左留出内边距，容纳列上方的握柄与行左侧的握柄（溢出裁切时也在 wrap 盒内）
    ".cm-md-table-wrap": {
      position: "relative",
      padding: "20px 0 12px 24px",
      overflowX: "auto",
      width: "100%",
    },
    ".cm-md-table-tools": {
      position: "absolute",
      top: "2px",
      right: "4px",
      // 高于列握柄（z-index: 3），否则最后一列的透明触发区会挡住右上角按钮的点击
      zIndex: "4",
      opacity: "0",
      transition: "opacity .12s",
    },
    ".cm-md-table-wrap:hover .cm-md-table-tools, .cm-md-table-tools:focus-within": {
      opacity: "1",
    },
    ".cm-md-table-tools-btn": {
      border: "0",
      borderRadius: "4px",
      padding: "0 6px",
      background: "var(--panel-hover)",
      color: "var(--fg-dim)",
      fontSize: "14px",
      lineHeight: "18px",
      cursor: "pointer",
    },
    ".cm-md-table-tools-btn:hover": { color: "var(--fg-strong)" },
    ".cm-md-table-delete-btn": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "22px",
      height: "18px",
      padding: "0",
      color: "#e06c75",
      lineHeight: "1",
    },
    ".cm-md-table-delete-btn:hover": {
      color: "#ff7b86",
      background: "rgba(224, 108, 117, .16)",
    },
    ".cm-md-table-delete-btn svg": { display: "block" },
    // 行 / 列悬停握柄：整条触发区透明但可悬停，进入附近即显形
    ".cm-md-table-handle": {
      position: "absolute",
      zIndex: "3",
      display: "flex",
      padding: "0",
      border: "0",
      background: "transparent",
      cursor: "pointer",
      opacity: "0",
      transition: "opacity .12s",
      userSelect: "none",
      WebkitUserSelect: "none",
      touchAction: "none",
    },
    ".cm-md-table-col-handle": {
      top: "-18px",
      left: "0",
      right: "0",
      height: "18px",
      alignItems: "flex-end",
      justifyContent: "center",
    },
    ".cm-md-table-row-handle": {
      top: "0",
      bottom: "0",
      left: "-24px",
      width: "24px",
      alignItems: "center",
      justifyContent: "center",
    },
    ".cm-md-table-grip": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "18px",
      height: "14px",
      borderRadius: "4px",
      background: "var(--panel-hover)",
      color: "var(--fg-dim)",
    },
    ".cm-md-table-row-handle .cm-md-table-grip": { width: "16px", height: "20px" },
    ".cm-md-table-handle:hover .cm-md-table-grip": {
      background: "var(--hover-bg)",
      color: "var(--fg-strong)",
    },
    ".cm-md-table th:hover > .cm-md-table-handle, .cm-md-table tr:hover .cm-md-table-row-handle, .cm-md-table-handle:hover, .cm-md-table-handle:focus-visible":
      {
        opacity: "1",
      },
    // 拖拽排序：编辑器内部分——握柄抓取态与拖拽源高亮（指示线与 body 全局禁选在 style.css）
    ".cm-md-table-handle.is-dragging": {
      opacity: "1",
      cursor: "grabbing",
    },
    ".cm-md-table-handle.is-dragging .cm-md-table-grip": {
      background: "var(--hover-bg)",
      color: "var(--fg-strong)",
    },
    ".cm-md-table-dragging-src": {
      opacity: ".45",
    },
    ".cm-md-table code": {
      padding: "1px 4px",
      borderRadius: "3px",
      backgroundColor: "var(--code-bg)",
      color: "var(--fg-strong)",
      fontSize: "12px",
    },
    ".cm-md-table a": { color: "var(--accent)", textDecoration: "none" },
    ".cm-md-table a:hover": { textDecoration: "underline" },
    ".cm-md-table del": { color: "var(--fg-dim)" },
    ".cm-md-table kbd": {
      padding: "1px 4px",
      borderRadius: "3px",
      border: "1px solid var(--table-border)",
      backgroundColor: "var(--code-bg)",
      color: "var(--fg-strong)",
      fontSize: "12px",
    },
    ".cm-md-table mark": {
      backgroundColor: "var(--mark-bg)",
      color: "var(--fg-strong)",
      padding: "0 2px",
      borderRadius: "3px",
    },
    ".cm-md-table u": { textDecoration: "underline", textUnderlineOffset: "2px" },
    ".cm-md-table small": { fontSize: "0.85em" },
    ".cm-md-table img": { maxWidth: "100%", height: "auto", verticalAlign: "middle" },
    ".cm-md-table": {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: "13.5px",
      lineHeight: "1.55",
    },
    ".cm-md-table th, .cm-md-table td": {
      position: "relative",
      border: "1px solid var(--table-border)",
      padding: "9px 14px",
      minWidth: "72px",
      textAlign: "left",
    },
    ".cm-md-table th": {
      backgroundColor: "var(--panel-hover)",
      fontWeight: "600",
      color: "var(--fg-strong)",
    },
    ".cm-md-table td": { color: "var(--fg)" },
    // 空单元格用零宽占位撑起行高（新插入的空行不会比其它行矮一截）
    ".cm-md-table th.cm-md-table-cell-empty:not(.cm-md-table-cell-editing)::before, .cm-md-table td.cm-md-table-cell-empty:not(.cm-md-table-cell-editing)::before":
      {
        content: '"\\00a0"',
      },
    // 单元格就地编辑：平时是渲染态，点击后该格显示 Markdown 源码供直接输入
    ".cm-md-table-cell-editing": {
      backgroundColor: "var(--accent-soft)",
      boxShadow: "inset 0 0 0 1px var(--accent)",
    },
    ".cm-md-table-cell-editor": {
      outline: "none",
      width: "100%",
      minHeight: "1.55em",
      color: "var(--md-source-fg)",
      fontFamily: "var(--md-font-family, inherit)",
      fontSize: "inherit",
      lineHeight: "1.55",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      caretColor: "var(--fg-strong)",
    },
  },
  { dark: true },
);
