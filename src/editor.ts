import { autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  keymap,
  rectangularSelection,
  type ViewUpdate,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { GFM, Subscript, Superscript } from "@lezer/markdown";
import {
  type CodeBlockSettings,
  codeBlockSettingsField,
  resolveCodeLanguage,
  setCodeBlockSettings as setCodeBlockSettingsEffect,
} from "./code-block";
import type { EditorHost } from "./host";
import { createHtmlField } from "./html-block";
import { markdownKeymap } from "./keymap";
import { createLivePreview, tableField } from "./live-preview";
import { mathClickHandler, mathField } from "./math";
import { mermaidClickHandler, mermaidField, mermaidThemePlugin } from "./mermaid";
import type { EditorTypography } from "./protocol";
import { svgField } from "./svg";
import { tableCellEditSync, tableClickHandler } from "./table";
import { editorTheme } from "./theme";

/** 围栏代码块内的语言高亮配色 */
const codeHighlight = HighlightStyle.define([
  { tag: t.keyword, color: "#c586c0" },
  { tag: [t.string, t.special(t.string)], color: "#ce9178" },
  { tag: t.number, color: "#b5cea8" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#6a9955" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#dcdcaa" },
  { tag: t.typeName, color: "#4ec9b0" },
  { tag: t.variableName, color: "#9cdcfe" },
  { tag: t.propertyName, color: "#9cdcfe" },
  { tag: [t.operator, t.punctuation], color: "#d4d4d4" },
]);

export type Mode = "live" | "source";

export interface CreateEditorOptions {
  parent: HTMLElement;
  doc: string;
  /** update 是本次变化对应的 ViewUpdate（VS Code 桥接用 changes 生成增量编辑） */
  onChange?: (doc: string, update: ViewUpdate) => void;
  onCursor?: (line: number) => void;
  /** 宿主能力注入（图片地址解析、外链打开、复制），默认使用浏览器实现 */
  host?: EditorHost;
}

export function createEditor(opts: CreateEditorOptions) {
  /** Live Preview 插件（含表格 StateField）放在独立 Compartment，切 Source 模式时整块卸载 */
  const previewCompartment = new Compartment();
  const liveExtensions = [
    createLivePreview(opts.host ?? {}),
    tableField,
    createHtmlField({ host: opts.host }),
    tableClickHandler,
    mathField,
    mathClickHandler,
    svgField,
    mermaidField,
    mermaidClickHandler,
    mermaidThemePlugin,
  ];
  /** 折行 / Tab 宽度来自宿主 editor.wordWrap / editor.tabSize，可热更新 */
  const wrapCompartment = new Compartment();
  const tabCompartment = new Compartment();

  const state = EditorState.create({
    doc: opts.doc,
    extensions: [
      // 基础编辑能力（允许多选区，格式命令按选区逐个处理）
      EditorState.allowMultipleSelections.of(true),
      history(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      highlightActiveLine(),
      // 长行按内容列宽换行：固定宽度/居中列下不会出现被右边界截断的横向溢出行
      wrapCompartment.of(EditorView.lineWrapping),
      tabCompartment.of(EditorState.tabSize.of(4)),
      indentOnInput(),
      bracketMatching(),

      // Markdown 解析：GFM + 上下标，代码块按语言动态加载高亮；
      // 语言解析走精确匹配（未知语言 / text 等纯文本返回 null，不高亮也不报错）
      markdown({
        base: markdownLanguage,
        extensions: [GFM, Subscript, Superscript],
        codeLanguages: resolveCodeLanguage,
        // 续行/退格/快捷键统一由 src/keymap.ts 接管，避免内置高优先级键位抢先
        addKeymap: false,
      }),
      syntaxHighlighting(codeHighlight),

      // 代码块全局配置（行号开关）：独立于 Live Preview 放置，切换源码/预览模式不丢
      codeBlockSettingsField,

      // Live Preview（可切换）
      previewCompartment.of(liveExtensions),
      editorTheme,

      // 搜索 / 补全 / 快捷键
      highlightSelectionMatches(),
      autocompletion(),
      keymap.of([
        ...markdownKeymap,
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...completionKeymap,
      ]),

      // 表格单元格输入与 CM 历史同步（撤销/重做时把文档真值写回编辑框）
      tableCellEditSync,

      // 更新监听
      EditorView.updateListener.of((u) => {
        if (u.docChanged) opts.onChange?.(u.state.doc.toString(), u);
        if (u.docChanged || u.selectionSet) {
          const line = u.state.doc.lineAt(u.state.selection.main.head).number;
          opts.onCursor?.(line);
        }
      }),
    ],
  });

  const view = new EditorView({ state, parent: opts.parent });

  /** 切换 Live / Source：Source 模式下移除 decoration，显示纯源码 */
  let mode: Mode = "live";
  function setMode(next: Mode) {
    if (next === mode) return;
    mode = next;
    view.dispatch({
      effects: previewCompartment.reconfigure(next === "live" ? liveExtensions : []),
    });
  }

  /**
   * 应用宿主排版（VS Code 的 editor.* 配置）：
   * 字体 / 字号 / 行高通过 CSS 变量作用到编辑区（不影响顶栏与大纲的 UI 字体），
   * 折行与 Tab 宽度走 Compartment 热重配置，无需重建编辑器。
   */
  const DEFAULT_FONT_STACK =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  function setTypography(t: EditorTypography) {
    const fontSize = Number.isFinite(t.fontSize) ? Math.min(40, Math.max(9, t.fontSize)) : 14.5;
    const tabSize = Number.isFinite(t.tabSize)
      ? Math.min(12, Math.max(1, Math.round(t.tabSize)))
      : 4;
    const family = t.fontFamily.trim() || DEFAULT_FONT_STACK;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--md-font-family", family);
    // VS Code 编辑器字体本身是等宽字体：代码 / 行内代码沿用同一字体；独立模式不设置，回落默认等宽栈
    if (t.fontFamily.trim()) rootStyle.setProperty("--md-code-font-family", t.fontFamily.trim());
    else rootStyle.removeProperty("--md-code-font-family");
    rootStyle.setProperty("--md-font-size", `${fontSize}px`);
    rootStyle.setProperty(
      "--md-line-height",
      t.lineHeight > 0 ? `${Math.round(t.lineHeight)}px` : "1.78",
    );
    rootStyle.setProperty("--md-tab-size", String(tabSize));
    view.dispatch({
      effects: [
        wrapCompartment.reconfigure(t.wordWrap ? EditorView.lineWrapping : []),
        tabCompartment.reconfigure(EditorState.tabSize.of(tabSize)),
      ],
    });
  }

  /** 更新代码块配置（如全局行号开关），通过 StateField 热更新并触发重新装饰 */
  function setCodeBlockSettings(patch: Partial<CodeBlockSettings>) {
    view.dispatch({ effects: setCodeBlockSettingsEffect.of(patch) });
  }

  return {
    view,
    setMode,
    setTypography,
    setCodeBlockSettings,
    get mode() {
      return mode;
    },
  };
}
