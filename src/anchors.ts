/**
 * 标题锚点：GitHub 风格 slug、全文标题索引与 `#anchor` 解析。
 *
 * - 文档真值不变：标题索引只是对当前 EditorState 的派生数据，按 doc 对象缓存。
 * - slug 保留中文等 Unicode 字母数字，去标点、转小写、空白转 `-`；
 *   重复标题由第二个起依次追加 `-1`、`-2`…。
 * - 解析 `#xxx` 时兼容 URL 编码（`#%E5%BF%AB...`）与直接手写中文。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { isMathBlockHeading, mathBlocksOf } from "./math";

export interface HeadingAnchor {
  level: number;
  /** 标题可读文本（去掉 # 和内联标记，仅用于展示 / 兜底匹配） */
  text: string;
  /** 去重后的 slug（不含 #） */
  slug: string;
  /** 标题第一行行首位置 */
  from: number;
  /** 标题第一行行号（1 起） */
  line: number;
}

/** 从标题原文里剥离常见内联 Markdown 语法，只保留可读文字 */
function stripInlineMarkdown(raw: string): string {
  let s = raw;
  // 行内代码：保留内容
  s = s.replace(/`+([^`]*)`+/g, "$1");
  // 图片 / 链接：保留可见文字
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1");
  // HTML 标签
  s = s.replace(/<[^>]+>/g, "");
  return s.trim();
}

/** 取标题节点的可读文本（兼容 ATX 与 Setext 写法） */
function headingTextOf(raw: string, atx: boolean): string {
  let body: string;
  if (atx) {
    body = raw
      .split("\n")[0]
      .replace(/^\s{0,3}#{1,6}\s*/, "")
      .replace(/\s+#+\s*$/, "")
      .trim();
  } else {
    // Setext：最后一行是 === / --- 下划线
    const lines = raw.split("\n");
    body = lines
      .slice(0, Math.max(1, lines.length - 1))
      .join(" ")
      .trim();
  }
  return stripInlineMarkdown(body).replace(/\s+/g, " ").trim();
}

/** GitHub 风格 slug：小写、去标点（保留 - _）、空白折叠为 `-`、保留中文 */
export function slugifyHeading(text: string): string {
  const base = text.trim().toLowerCase();
  if (!base) return "section";
  let s = base.replace(/[^\p{L}\p{N}\s_-]/gu, "");
  s = s.replace(/\s+/g, "-");
  s = s.replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "");
  return s || "section";
}

function scanHeadingAnchors(state: EditorState): { list: HeadingAnchor[]; complete: boolean } {
  const doc = state.doc;
  const full = ensureSyntaxTree(state, doc.length, 200);
  const tree = full ?? syntaxTree(state);
  const used = new Set<string>();
  const list: HeadingAnchor[] = [];
  const mathBlocks = mathBlocksOf(state);

  tree.iterate({
    enter(ref) {
      const m = /^(ATXHeading|SetextHeading)([1-6])$/.exec(ref.name);
      if (!m) return;
      // 公式块里的 "=" 行被当成 setext 下划线，产生的假标题不进锚点索引
      if (isMathBlockHeading(state, mathBlocks, ref.from, ref.to)) return;
      const raw = state.sliceDoc(ref.from, ref.to);
      const text = headingTextOf(raw, m[1].startsWith("ATX"));
      const base = slugifyHeading(text);
      let slug = base;
      let n = 1;
      while (used.has(slug)) slug = `${base}-${n++}`;
      used.add(slug);
      const line = doc.lineAt(ref.from);
      list.push({
        level: Number(m[2]),
        text: text || "(无标题)",
        slug,
        from: line.from,
        line: line.number,
      });
    },
  });

  return { list, complete: full !== null };
}

const anchorCache = new WeakMap<object, HeadingAnchor[]>();

/** 当前文档的标题锚点列表（按文档对象缓存，解析未完成时不缓存） */
export function headingAnchorsOf(state: EditorState): HeadingAnchor[] {
  const doc = state.doc;
  const cached = anchorCache.get(doc);
  if (cached) return cached;
  const { list, complete } = scanHeadingAnchors(state);
  if (complete) anchorCache.set(doc, list);
  return list;
}

/** 链接目标是否为文内锚点；是则返回解码后的锚点文本（不含 #），否则 null */
export function parseAnchorHref(href: string): string | null {
  const s = href.trim();
  if (!s.startsWith("#")) return null;
  let frag = s.slice(1);
  try {
    frag = decodeURIComponent(frag);
  } catch {
    // 非法百分号编码：保留原文匹配
  }
  return frag.trim();
}

/** 按 `#slug`（或直接写中文标题）解析到标题；找不到返回 null */
export function resolveAnchor(state: EditorState, href: string): HeadingAnchor | null {
  const frag = parseAnchorHref(href);
  if (frag === null || !frag) return null;
  const needle = frag.toLowerCase();
  const headings = headingAnchorsOf(state);
  const direct = headings.find((h) => h.slug.toLowerCase() === needle);
  if (direct) return direct;
  // 宽松匹配：手写标题里的标点 / 空格与 slug 规则不一致时再按 slug 归一化一次
  const normalized = slugifyHeading(frag);
  return (
    headings.find((h) => h.slug.toLowerCase() === normalized || h.text.toLowerCase() === needle) ??
    null
  );
}
