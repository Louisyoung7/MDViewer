/**
 * HTML 块区域扫描（块级渲染的唯一所有权来源）。
 *
 * 在原有「顶层连续 HTMLBlock 合并」基础上统一处理：
 * 1. 任意嵌套层级里的 HTMLBlock（引用块、列表项内）——按所在行边界收集，渲染前去掉引用前缀；
 * 2. 跨空行包裹 Markdown 的 `<details>` / `<div>` 容器——从开标签向后扫描到配对的闭标签；
 * 3. 纯 `<svg>` 块留给 svgField、单行独立 `<img>` 留给 live-preview；
 * 4. 含 `<svg>` 的普通 HTML 块由块级渲染接管，svgField 不会再重复认领其中的片段。
 *
 * 容器闭合判断基于标签扫描（忽略注释、属性引号内的标签字样与代码区间），不再用正则数标签。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import { parseHtmlImgTag, scanHtmlTags } from "./html-inline";
import { CONTAINER_TAGS, MARKDOWN_EMBED_CONTAINER_TAGS } from "./html-policy";

export interface HtmlRegion {
  /** 首行行首 */
  from: number;
  /** 末行行尾 */
  to: number;
  /** 去掉引用前缀后的渲染源码 */
  source: string;
  /** 原始文档切片（含引用前缀），用于点击定位映射 */
  rawSource: string;
  /** 是否跨空行包裹了 Markdown 正文（details / div 容器） */
  embedded: boolean;
}

const CONTAINER_SET = new Set(CONTAINER_TAGS);

/** 去掉每行块引用前缀（`> ` / `>> `），只用于渲染；文档真值不变 */
export function cleanHtmlSource(raw: string): string {
  return raw.replace(/^[ \t]*(?:>[ \t]?)+/gm, "");
}

function isPureSvgRegion(source: string): boolean {
  const trimmed = source.trim();
  if (!/^<svg\b/i.test(trimmed)) return false;
  const tags = scanHtmlTags(trimmed);
  if (tags.length === 0) return false;
  let depth = 0;
  let end = -1;
  for (const tag of tags) {
    if (tag.name !== "svg") continue;
    if (tag.closing) {
      depth--;
      if (depth <= 0) {
        end = tag.end;
        break;
      }
    } else if (tag.selfClosing) {
      if (depth === 0) {
        end = tag.end;
        break;
      }
    } else {
      depth++;
    }
  }
  return end === trimmed.length;
}

/**
 * 独立媒体段落：`<video src=...></video>` / `<audio ...></audio>` 整段只由一对完整的
 * 开闭标签构成。这类写法不符合 CommonMark type 6/7 的 HTML 块条件，Lezer 会解析成
 * `Paragraph > HTMLTag`，这里按独立区域认领（与多行独立 img 同路），交给块级渲染。
 */
function isStandaloneMediaParagraph(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^<(?:video|audio)\b/i.test(trimmed) || !trimmed.endsWith(">")) return false;
  const tags = scanHtmlTags(trimmed);
  const first = tags[0];
  const last = tags[tags.length - 1];
  if (!first || !last || first.closing || !last.closing) return false;
  if (first.name !== "video" && first.name !== "audio") return false;
  return last.name === first.name && last.end === trimmed.length;
}

interface HtmlBlockNodeRange {
  from: number;
  to: number;
  /** 独立段落成区（多行 img / 裸 video|audio），不与相邻 HTML 块合并 */
  standaloneImage?: boolean;
  /** 块内含 `<svg>`：不与相邻块合并（纯 SVG 块归 svgField，含容器的由块级渲染接管） */
  containsSvg?: boolean;
}

interface NonHtmlRange {
  from: number;
  to: number;
}

/** 代码区间里的标签字样不参与容器闭合配对 */
function collectExcludedRanges(tree: ReturnType<typeof syntaxTree>): NonHtmlRange[] {
  const excluded: NonHtmlRange[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "FencedCode" || ref.name === "CodeBlock" || ref.name === "InlineCode") {
        excluded.push({ from: ref.from, to: ref.to });
        return false;
      }
      return;
    },
  });
  return excluded;
}

function inExcluded(pos: number, excluded: NonHtmlRange[]): boolean {
  for (const r of excluded) {
    if (pos >= r.from && pos < r.to) return true;
    if (r.from > pos) break;
  }
  return false;
}

/**
 * 计算区域当前未闭合的容器栈。
 * 只跟踪 CONTAINER_TAGS；闭标签按「最近同名开标签」回退（容错错配嵌套）。
 */
function containerStackOf(
  source: string,
  initial: string[] = [],
): { stack: string[]; tags: ReturnType<typeof scanHtmlTags> } {
  const tags = scanHtmlTags(source);
  const stack = initial.slice();
  for (const tag of tags) {
    if (!CONTAINER_SET.has(tag.name)) continue;
    if (tag.closing) {
      let idx = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i] === tag.name) {
          idx = i;
          break;
        }
      }
      if (idx >= 0) stack.length = idx;
    } else if (!tag.selfClosing) {
      stack.push(tag.name);
    }
  }
  return { stack, tags };
}

function queryHtmlRegions(state: EditorState): HtmlRegion[] {
  const doc = state.doc;
  const full = ensureSyntaxTree(state, doc.length, 250);
  const tree = full ?? syntaxTree(state);
  const excluded = collectExcludedRanges(tree);

  const blockNodes: HtmlBlockNodeRange[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "HTMLBlock") {
        const startLine = doc.lineAt(ref.from);
        const endLine = doc.lineAt(Math.max(ref.from, ref.to - 1));
        blockNodes.push({
          from: startLine.from,
          to: endLine.to,
          containsSvg: /<svg\b/i.test(doc.sliceString(ref.from, ref.to)),
        });
        return false;
      }
      // 跨行独立 <img> / 独立 <video>|<audio> 被解析成 Paragraph，按块级区域接管
      if (ref.name === "Paragraph") {
        const raw = doc.sliceString(ref.from, ref.to);
        const isMedia = !raw.includes("\n") && isStandaloneMediaParagraph(raw);
        if ((raw.includes("\n") && parseHtmlImgTag(raw) !== null) || isMedia) {
          const startLine = doc.lineAt(ref.from);
          const endLine = doc.lineAt(Math.max(ref.from, ref.to - 1));
          blockNodes.push({ from: startLine.from, to: endLine.to, standaloneImage: true });
          return false;
        }
      }
      return;
    },
  });
  blockNodes.sort((a, b) => a.from - b.from || a.to - b.to);
  // 去重（相同范围只保留一个）
  const uniqueNodes: HtmlBlockNodeRange[] = [];
  for (const node of blockNodes) {
    const prev = uniqueNodes[uniqueNodes.length - 1];
    if (prev && prev.from === node.from && prev.to === node.to) continue;
    uniqueNodes.push(node);
  }

  const gapIsBlank = (from: number, to: number): boolean => {
    if (to <= from) return true;
    return cleanHtmlSource(doc.sliceString(from, to)).trim() === "";
  };

  const regions: HtmlRegion[] = [];
  let coveredUntil = -1;
  let index = 0;
  while (index < uniqueNodes.length) {
    const first = uniqueNodes[index];
    if (first.from < coveredUntil) {
      index++;
      continue;
    }
    const group = [first];
    let groupEnd = first.to;
    index++;
    if (!first.standaloneImage) {
      while (index < uniqueNodes.length) {
        const next = uniqueNodes[index];
        if (next.standaloneImage) break;
        // 含 SVG 的块不参与合并：纯 SVG 块（归 svgField）不被吸进相邻区域，
        // 含容器的块也保持独立，避免改变 svgField 与块级渲染的既有归属
        if (next.containsSvg || first.containsSvg) break;
        if (!gapIsBlank(groupEnd, next.from)) break;
        group.push(next);
        groupEnd = Math.max(groupEnd, next.to);
        index++;
      }
    }

    const groupFrom = group[0].from;
    let regionTo = groupEnd;
    const rawGroup = doc.sliceString(groupFrom, regionTo);
    const cleanGroup = cleanHtmlSource(rawGroup);
    const initial = containerStackOf(cleanGroup);
    const stack = initial.stack;
    let embedded = false;
    let valid = true;

    if (stack.length > 0) {
      // 未闭合容器只有 details / div 允许跨 Markdown 继续找闭标签；其余视为不合法区域
      if (stack.every((name) => MARKDOWN_EMBED_CONTAINER_TAGS.has(name))) {
        const tailStart = regionTo;
        const tail = doc.sliceString(tailStart, doc.length);
        const tailTags = scanHtmlTags(tail);
        let closed = false;
        for (const tag of tailTags) {
          const absStart = tailStart + tag.start;
          if (inExcluded(absStart, excluded)) continue;
          if (!CONTAINER_SET.has(tag.name)) continue;
          if (tag.closing) {
            let idx = -1;
            for (let i = stack.length - 1; i >= 0; i--) {
              if (stack[i] === tag.name) {
                idx = i;
                break;
              }
            }
            if (idx >= 0) stack.length = idx;
            if (stack.length === 0) {
              const absEnd = tailStart + tag.end;
              regionTo = doc.lineAt(Math.max(tailStart, absEnd - 1)).to;
              closed = true;
              break;
            }
          } else if (!tag.selfClosing) {
            stack.push(tag.name);
          }
        }
        if (closed) {
          embedded = true;
        } else {
          valid = false;
        }
      } else {
        valid = false;
      }
    }

    if (!valid) continue;
    if (regionTo <= groupFrom) continue;

    const rawSource = doc.sliceString(groupFrom, regionTo);
    const source = cleanHtmlSource(rawSource);
    if (isPureSvgRegion(source)) continue; // 纯 SVG 块归 svgField（含预览按钮）
    if (!first.standaloneImage && group.length === 1) {
      const singleLine =
        doc.lineAt(groupFrom).number === doc.lineAt(Math.max(groupFrom, regionTo - 1)).number;
      if (singleLine && parseHtmlImgTag(source.trim()) !== null) continue; // 单行独立 img 归 ImageWidget
    }

    regions.push({ from: groupFrom, to: regionTo, source, rawSource, embedded });
    coveredUntil = regionTo;
  }
  return regions;
}

const regionCache = new WeakMap<Text, HtmlRegion[]>();

/** 当前文档的 HTML 块区域（按 doc 对象缓存；语法树未完整时暂不缓存） */
export function htmlRegionsOf(state: EditorState): HtmlRegion[] {
  const doc = state.doc;
  const cached = regionCache.get(doc);
  if (cached) return cached;
  const regions = queryHtmlRegions(state);
  const complete = ensureSyntaxTree(state, doc.length, 250) !== null;
  if (complete) regionCache.set(doc, regions);
  return regions;
}
