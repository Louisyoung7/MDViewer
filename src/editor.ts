import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView,
  keymap,
  highlightActiveLine,
  drawSelection,
  dropCursor,
  rectangularSelection,
  type ViewUpdate,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
} from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { GFM, Subscript, Superscript } from "@lezer/markdown";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap } from "@codemirror/autocomplete";

import { createLivePreview, tableField } from "./live-preview";
import { markdownKeymap } from "./keymap";
import type { EditorHost } from "./host";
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
  const liveExtensions = [createLivePreview(opts.host ?? {}), tableField];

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
      EditorView.lineWrapping,
      indentOnInput(),
      bracketMatching(),

      // Markdown 解析：GFM + 上下标，代码块按语言动态加载高亮
      markdown({
        base: markdownLanguage,
        extensions: [GFM, Subscript, Superscript],
        codeLanguages: languages,
        // 续行/退格/快捷键统一由 src/keymap.ts 接管，避免内置高优先级键位抢先
        addKeymap: false,
      }),
      syntaxHighlighting(codeHighlight),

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

  return { view, setMode, get mode() { return mode; } };
}
