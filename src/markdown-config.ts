import { markdownLanguage } from "@codemirror/lang-markdown";
import {
  GFM,
  type MarkdownExtension,
  type MarkdownParser,
  Subscript,
  Superscript,
} from "@lezer/markdown";

/**
 * 全仓库共用的 Markdown 语法配置。
 * 编辑器（Live Preview）、测试辅助与 DOM 行内渲染（表格单元格 / HTML 容器内嵌 Markdown）
 * 都从这里取解析器，避免三处各自维护配置导致行内语义漂移。
 */
export const markdownExtensions: MarkdownExtension[] = [GFM, Subscript, Superscript];

/** 与编辑器同配置的解析器，供非 CodeMirror 场景做行内解析 */
export const markdownParser = (markdownLanguage.parser as MarkdownParser).configure(
  markdownExtensions,
);
