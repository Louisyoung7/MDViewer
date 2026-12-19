import { EditorView } from "@codemirror/view";

/**
 * 编辑器视觉主题：One Dark Pro 配色（与侧栏 / 顶栏一致）。
 * 所有 markdown 语义样式挂在这里，与 live-preview.ts 的 class 一一对应。
 */
export const editorTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "var(--bg)",
      color: "var(--fg)",
      fontSize: "14.5px",
    },
    ".cm-scroller": {
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
      lineHeight: "1.78",
      overflow: "auto",
      scrollbarWidth: "thin",
      scrollbarColor: "#3e4452 transparent",
    },
    ".cm-scroller::-webkit-scrollbar": { width: "10px", height: "10px" },
    ".cm-scroller::-webkit-scrollbar-thumb": {
      backgroundColor: "#3e4452",
      borderRadius: "5px",
      border: "2px solid var(--bg)",
    },
    ".cm-content": {
      padding: "20px 48px 45vh 56px",
      caretColor: "var(--accent)",
    },
    ".cm-line": { padding: "0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "#3e4451",
    },
    ".cm-gutters": {
      backgroundColor: "var(--bg)",
      color: "#5c6370",
      border: "none",
    },
    ".cm-activeLine": { backgroundColor: "transparent" },

    // 搜索面板（暗色适配）
    ".cm-panels": {
      backgroundColor: "var(--panel)",
      color: "var(--fg)",
    },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
    ".cm-searchMatch": {
      backgroundColor: "rgba(97, 175, 239, 0.22)",
      outline: "1px solid rgba(97, 175, 239, 0.6)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(97, 175, 239, 0.45)",
    },
    ".cm-textfield": {
      backgroundColor: "var(--bg)",
      border: "1px solid var(--table-border)",
      borderRadius: "4px",
      color: "var(--fg)",
      padding: "2px 6px",
      outline: "none",
    },
    ".cm-textfield:focus": {
      borderColor: "var(--accent)",
      boxShadow: "0 0 0 1px var(--accent-soft)",
    },
    ".cm-button": {
      backgroundImage: "none",
      backgroundColor: "#363b46",
      border: "1px solid #4b5263",
      borderRadius: "4px",
      color: "var(--fg-strong)",
    },
    ".cm-button:hover": {
      backgroundColor: "#3e4451",
      borderColor: "#5b6372",
    },
    ".cm-button:active": { backgroundColor: "#4b5263" },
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
    ".cm-md-h": { fontWeight: "600", color: "#c8ccd4" },
    ".cm-md-h1": {
      fontSize: "1.8em",
      lineHeight: "1.35",
      paddingTop: "8px",
      paddingBottom: "6px",
      color: "#d7dae0",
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

    // ---- 行内语义 ----
    ".cm-md-strong": { fontWeight: "700", color: "#d7dae0" },
    ".cm-md-em": { fontStyle: "italic" },
    ".cm-md-strike": { textDecoration: "line-through", opacity: "0.62" },
    ".cm-md-inline-code": {
      backgroundColor: "var(--code-bg)",
      color: "#d7dae0",
      fontFamily: '"JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
      fontSize: "0.9em",
      borderRadius: "4px",
      padding: "1px 5px",
    },
    ".cm-md-link": { color: "var(--accent)", cursor: "pointer" },
    ".cm-md-link:hover": { textDecoration: "underline" },
    ".cm-md-sub": { fontSize: "0.75em" },
    ".cm-md-sup": { fontSize: "0.75em", verticalAlign: "super" },

    // ---- 图片 ----
    ".cm-md-image-wrap": {
      display: "inline-block",
      maxWidth: "100%",
      verticalAlign: "middle",
      padding: "2px 0",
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

    // ---- 列表标记：无序列表渲染成圆点，有序序号弱化 ----
    ".cm-content .cm-line": { position: "relative" },
    ".cm-md-bullet": {
      display: "inline-block",
      width: "0.72em",
      color: "#7f848e",
      fontWeight: "600",
    },
    ".cm-md-listmark": { color: "#7f848e" },

    // ---- 引用 / 分割线 ----
    ".cm-md-quote": {
      color: "#8a919e",
      boxShadow: "inset 2px 0 0 #4b5263",
      paddingLeft: "14px !important",
    },
    ".cm-md-hr": { borderTop: "1px solid var(--table-border)", paddingTop: "2px" },

    // ---- 代码块 ----
    ".cm-md-codeblock": {
      backgroundColor: "var(--code-bg)",
      fontFamily: '"JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
      fontSize: "0.92em",
      paddingLeft: "14px",
      paddingRight: "14px",
    },
    ".cm-md-fence-line": { height: "0", lineHeight: "0", overflow: "hidden" },
    ".cm-md-code-tools": {
      position: "absolute",
      right: "14px",
      bottom: "2px",
      display: "inline-flex",
      alignItems: "center",
      gap: "8px",
      zIndex: "1",
      pointerEvents: "none",
    },
    ".cm-md-lang-badge": {
      color: "var(--fg-dim)",
      fontSize: "11px",
      fontFamily: "inherit",
      pointerEvents: "none",
      textTransform: "lowercase",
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
      border: "1.5px solid #6b7280",
      borderRadius: "3px",
      backgroundColor: "transparent",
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
    ".cm-md-table-wrap": {
      padding: "6px 0 12px",
      overflowX: "auto",
      width: "100%",
    },
    ".cm-md-table": {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: "13.5px",
      lineHeight: "1.55",
    },
    ".cm-md-table th, .cm-md-table td": {
      border: "1px solid var(--table-border)",
      padding: "9px 14px",
      minWidth: "72px",
      textAlign: "left",
    },
    ".cm-md-table th": {
      backgroundColor: "var(--panel-hover)",
      fontWeight: "600",
      color: "#d7dae0",
    },
    ".cm-md-table td": { color: "var(--fg)" },
  },
  { dark: true },
);
