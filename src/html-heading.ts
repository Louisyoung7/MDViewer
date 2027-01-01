/**
 * HTML 块内的标题（`<h1>`–`<h6>`）扫描，供大纲（outline.ts）与锚点索引（anchors.ts）共用。
 *
 * - 文档真值不变：结果是对 EditorState 的派生数据，按 doc 对象缓存。
 * - 文本取开闭标签之间的内容，剥离内部标签并解码实体，与 Markdown 标题的可读文本语义一致。
 * - 开标签上的合法 `id` 属性保留，作为锚点的显式目标（优先于按文本生成的 slug）。
 */
import type { EditorState, Text } from "@codemirror/state";
import { decodeHtmlEntities, scanHtmlTags } from "./html-inline";
import { safeHtmlId } from "./html-policy";
import { htmlRegionsOf } from "./html-regions";

export interface HtmlHeading {
  level: number;
  text: string;
  /** 开标签起点（文档绝对位置） */
  from: number;
  line: number;
  /** 合法的显式 id 属性（若有） */
  id: string | null;
}

const HEADING_RE = /^h([1-6])$/;

/** 取标题开闭标签之间内容的可读文本 */
function headingTextOf(raw: string): string {
  const text = raw.replace(/<[^>]*>/g, "");
  return decodeHtmlEntities(text).replace(/\s+/g, " ").trim();
}

function queryHtmlHeadings(state: EditorState): HtmlHeading[] {
  const doc = state.doc;
  const out: HtmlHeading[] = [];
  for (const region of htmlRegionsOf(state)) {
    const tags = scanHtmlTags(region.rawSource);
    const stack: Array<{ level: number; contentFrom: number; id: string | null; start: number }> =
      [];
    for (const tag of tags) {
      const m = HEADING_RE.exec(tag.name);
      if (!m) continue;
      const level = Number(m[1]);
      if (!tag.closing) {
        if (tag.selfClosing) {
          // `<h2 />` 自闭合：没有内容，直接按空标题登记
          const abs = region.from + tag.start;
          out.push({
            level,
            text: "",
            from: abs,
            line: doc.lineAt(Math.min(abs, doc.length)).number,
            id: safeHtmlId(tag.attrs.id ?? "") ?? null,
          });
          continue;
        }
        stack.push({
          level,
          contentFrom: tag.end,
          id: safeHtmlId(tag.attrs.id ?? "") ?? null,
          start: tag.start,
        });
        continue;
      }
      // 就近匹配同名级别开标签；中间错配的级别留在栈内等待自己的闭标签
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].level !== level) continue;
        const open = stack[i];
        stack.length = i;
        const abs = region.from + open.start;
        out.push({
          level,
          text: headingTextOf(region.rawSource.slice(open.contentFrom, tag.start)),
          from: abs,
          line: doc.lineAt(Math.min(abs, doc.length)).number,
          id: open.id,
        });
        break;
      }
    }
  }
  return out.sort((a, b) => a.from - b.from || a.level - b.level);
}

const headingCache = new WeakMap<Text, HtmlHeading[]>();

/** 当前文档 HTML 块内的全部标题（按 doc 对象缓存；区域列表来自 htmlRegionsOf 的缓存） */
export function htmlHeadingsOf(state: EditorState): HtmlHeading[] {
  const doc = state.doc;
  const cached = headingCache.get(doc);
  if (cached) return cached;
  const headings = queryHtmlHeadings(state);
  headingCache.set(doc, headings);
  return headings;
}
