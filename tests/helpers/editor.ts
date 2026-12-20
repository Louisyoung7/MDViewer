import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { GFM, Subscript, Superscript } from "@lezer/markdown";

/** 使用与编辑器一致的 Markdown 解析配置创建 EditorState（单元测试用） */
export function createMarkdownState(doc: string, extensions: Extension[] = []): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({
        base: markdownLanguage,
        extensions: [GFM, Subscript, Superscript],
        addKeymap: false,
      }),
      ...extensions,
    ],
  });
  ensureSyntaxTree(state, state.doc.length, 500);
  return state;
}
