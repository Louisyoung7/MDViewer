/**
 * 行内 HTML 标签解析与渲染策略（live-preview 与表格单元格共用）。
 *
 * 这里只做「标签源码解析 + 标签分类 + 属性清洗」：
 * - live-preview 把解析结果映射成 CodeMirror decoration（隐藏标签 / 语义 mark / 原子 widget）
 * - 表格单元格直接把解析结果建成 DOM 节点
 * 两边共用同一份标签配对与属性白名单，避免行为漂移。
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { matchAngleAutolinkAt, parseAngleAutolink } from "./autolink";
import { INLINE_HTML_RENDER_MAP, isAllowedHref, isAllowedSrc } from "./html-policy";

export interface ParsedHtmlTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Record<string, string>;
  /** 去掉首尾空白后的原始标签文本 */
  raw: string;
}

export interface HtmlImageDims {
  width?: string;
  height?: string;
  align?: string;
}

export interface HtmlImageAttrs extends HtmlImageDims {
  src: string;
  alt: string;
  title: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/** 解码常见 HTML 实体（属性值用） */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const WS = /\s/;
const ATTR_NAME_STOP = /[\s=/>]/;

/**
 * 解析单个 HTML 标签（开标签 / 闭标签 / 自闭合标签），支持跨行与属性内引号。
 * 任何无法完整解析为单个标签的输入都返回 null，由调用方保持源码显示。
 */
export function parseHtmlTag(raw: string): ParsedHtmlTag | null {
  const source = raw.trim();
  if (!source.startsWith("<") || !source.endsWith(">")) return null;
  // `<https://...>` / `<user@example.com>` 是 Markdown 自动链接，不是 HTML 标签
  if (parseAngleAutolink(source)) return null;
  const n = source.length;
  let i = 1;
  const skipWs = () => {
    while (i < n && WS.test(source[i])) i++;
  };
  skipWs();
  let closing = false;
  if (source[i] === "/") {
    closing = true;
    i++;
    skipWs();
  }
  if (i >= n || !/[a-zA-Z]/.test(source[i])) return null;
  const nameStart = i;
  i++;
  while (i < n && /[a-zA-Z0-9:-]/.test(source[i])) i++;
  const name = source.slice(nameStart, i).toLowerCase();
  const attrs: Record<string, string> = {};
  let selfClosing = false;
  if (i >= n) return null;

  while (i < n) {
    skipWs();
    if (i >= n) return null;
    if (source[i] === ">") {
      if (i !== n - 1) return null;
      return { name, closing, selfClosing, attrs, raw: source };
    }
    if (source[i] === "/" && source[i + 1] === ">") {
      if (i + 2 !== n) return null;
      selfClosing = true;
      return { name, closing, selfClosing, attrs, raw: source };
    }
    if (source[i] === "/") {
      // 容错 `<img / src="x">` 这类写法：斜杠单独出现时跳过
      i++;
      continue;
    }
    if (closing) return null;

    const attrStart = i;
    while (i < n && !ATTR_NAME_STOP.test(source[i])) {
      const ch = source[i];
      if (ch === '"' || ch === "'" || ch === "<" || ch === "`") return null;
      i++;
    }
    if (i === attrStart) return null;
    const attrName = source.slice(attrStart, i).toLowerCase();
    skipWs();
    let value = "";
    if (source[i] === "=") {
      i++;
      skipWs();
      if (i >= n) return null;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        i++;
        const valueStart = i;
        while (i < n && source[i] !== quote) i++;
        if (i >= n) return null;
        value = source.slice(valueStart, i);
        i++;
      } else {
        const valueStart = i;
        while (i < n && !/[\s>]/.test(source[i])) {
          const ch = source[i];
          if (ch === "<" || ch === "`" || ch === '"' || ch === "'") return null;
          i++;
        }
        value = source.slice(valueStart, i);
      }
    }
    // HTML 规范：重复属性以第一次出现为准
    if (!(attrName in attrs)) attrs[attrName] = decodeHtmlEntities(value);
  }
  return null;
}

const CSS_SIZE_RE = /^(\d+(?:\.\d+)?)(px|%)?$/i;

/** 把 HTML 宽高属性规整为可安全写入样式的 CSS 尺寸；非法值返回 undefined */
export function normalizeCssSize(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  const m = CSS_SIZE_RE.exec(value);
  if (!m) return undefined;
  return `${m[1]}${(m[2] ?? "px").toLowerCase()}`;
}

const IMAGE_ALIGN_MAP: Record<string, string> = {
  left: "left",
  right: "right",
  center: "center",
  top: "top",
  middle: "middle",
  absmiddle: "middle",
  bottom: "bottom",
  absbottom: "bottom",
  baseline: "baseline",
  "text-top": "text-top",
  "text-bottom": "text-bottom",
};

function normalizeImageAlign(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return IMAGE_ALIGN_MAP[raw.trim().toLowerCase()];
}

/** 从已解析的属性表构造图片渲染参数；缺少合法 src 返回 null */
export function parseHtmlImgAttrs(attrs: Record<string, string>): HtmlImageAttrs | null {
  const src = (attrs.src ?? "").trim();
  if (!src || !isAllowedSrc(src)) return null;
  const img: HtmlImageAttrs = {
    src,
    alt: attrs.alt ?? "",
    title: attrs.title ?? "",
  };
  const width = normalizeCssSize(attrs.width);
  const height = normalizeCssSize(attrs.height);
  if (width) img.width = width;
  if (height) img.height = height;
  const align = normalizeImageAlign(attrs.align);
  if (align) img.align = align;
  return img;
}

/** 解析单个 `<img ...>` 标签（允许属性跨行）；失败返回 null */
export function parseHtmlImgTag(raw: string): HtmlImageAttrs | null {
  const tag = parseHtmlTag(raw);
  if (!tag || tag.closing || tag.name !== "img") return null;
  return parseHtmlImgAttrs(tag.attrs);
}

/** 这些标签的内容是原始文本，内部 `<` 不应被当成标签扫描 */
const RAW_TEXT_TAGS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "plaintext",
]);

export interface ScannedHtmlTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  /** 标签在源文本中的起止位置（含 `<` 与 `>`） */
  start: number;
  end: number;
  attrs: Record<string, string>;
}

/** 引号感知地寻找声明标签（`<!...>` / `<?...>`）的结束 `>` */
function findDeclarationEnd(source: string, start: number): number {
  let quote = "";
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

/**
 * 顺序扫描一段 HTML / 混合源码里的所有标签（跳过注释、CDATA、声明与原始文本元素内容）。
 * 返回的 offset 均相对于传入的 source，供块级区域扫描与源码定位使用。
 */
export function scanHtmlTags(source: string): ScannedHtmlTag[] {
  const tags: ScannedHtmlTag[] = [];
  const n = source.length;
  let i = 0;
  while (i < n) {
    const lt = source.indexOf("<", i);
    if (lt === -1) break;
    i = lt;
    // Markdown 自动链接不是 HTML 标签，整段跳过（含 `<https://...>` 与 `<user@example.com>`）
    const autolink = matchAngleAutolinkAt(source, i);
    if (autolink) {
      i = autolink.end;
      continue;
    }
    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", i)) {
      const end = source.indexOf("]]>", i + 9);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const next = source[i + 1];
    if (next === "!" || next === "?") {
      const end = findDeclarationEnd(source, i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (next !== "/" && !/[a-zA-Z]/.test(next ?? "")) {
      i += 1;
      continue;
    }
    const start = i;
    let j = i + 1;
    let closing = false;
    if (source[j] === "/") {
      closing = true;
      j++;
    }
    while (j < n && /\s/.test(source[j])) j++;
    if (!/[a-zA-Z]/.test(source[j] ?? "")) {
      i = start + 1;
      continue;
    }
    const nameStart = j;
    j++;
    while (j < n && /[a-zA-Z0-9:-]/.test(source[j])) j++;
    const name = source.slice(nameStart, j).toLowerCase();

    // 属性区允许跨行与引号内的 `>`；遇到未加引号的 `<` 视为当前不是合法标签
    let quote = "";
    let end = -1;
    while (j < n) {
      const ch = source[j];
      if (quote) {
        if (ch === quote) quote = "";
        j++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        j++;
        continue;
      }
      if (ch === ">") {
        end = j;
        break;
      }
      if (ch === "<") break;
      j++;
    }
    if (end === -1) {
      i = start + 1;
      continue;
    }
    let k = end - 1;
    while (k > start && /\s/.test(source[k])) k--;
    const raw = source.slice(start, end + 1);
    const parsed = parseHtmlTag(raw);
    tags.push({
      name: parsed?.name ?? name,
      closing: parsed?.closing ?? closing,
      selfClosing: parsed ? parsed.selfClosing : source[k] === "/",
      start,
      end: end + 1,
      attrs: parsed?.attrs ?? {},
    });
    i = end + 1;
    if (!closing && !parsed?.selfClosing && RAW_TEXT_TAGS.has(name)) {
      const lower = source.toLowerCase();
      const closeIdx = lower.indexOf(`</${name}`, i);
      i = closeIdx === -1 ? n : closeIdx;
    }
  }
  return tags;
}

export interface InlineHtmlTag {
  name: string;
  from: number;
  to: number;
  closing: boolean;
  parent: SyntaxNode | null;
  selfClosing?: boolean;
  attrs?: Record<string, string>;
  raw?: string;
}

/** 解析 HTMLTag 节点的源码文本 -> 标签信息；非标签文本返回 null */
export function parseInlineHtmlTag(raw: string): { name: string; closing: boolean } | null {
  const parsed = parseHtmlTag(raw);
  return parsed ? { name: parsed.name, closing: parsed.closing } : null;
}

function parentKeyOf(parent: SyntaxNode | null): string {
  if (!parent) return "root";
  return `${parent.name}:${parent.from}:${parent.to}`;
}

/**
 * 把同一父节点内的行内 HTMLTag 按栈配对（支持嵌套，忽略未闭合 / 多余闭标签）。
 * - 只在同一父节点内配对，避免跨段落误配
 * - 非白名单标签、自闭合的开标签、缺少合法 href 的 `<a>` 不参与配对
 * - 配对的标签保持严格嵌套；中间未闭合的标签保持源码显示
 */
export function pairInlineHtmlTags(
  tags: InlineHtmlTag[],
  allowed: Readonly<Record<string, string>> = INLINE_HTML_RENDER_MAP,
): Array<{ open: InlineHtmlTag; close: InlineHtmlTag; cls: string }> {
  const stacks = new Map<string, InlineHtmlTag[]>();
  const pairs: Array<{ open: InlineHtmlTag; close: InlineHtmlTag; cls: string }> = [];
  const ordered = tags.slice().sort((a, b) => a.from - b.from || a.to - b.to);
  for (const tag of ordered) {
    const cls = allowed[tag.name];
    if (!cls) continue;
    if (!tag.closing) {
      if (tag.selfClosing) continue;
      if (tag.name === "a" && !isAllowedHref(tag.attrs?.href ?? "")) continue;
      const key = parentKeyOf(tag.parent);
      const stack = stacks.get(key) ?? [];
      stack.push(tag);
      stacks.set(key, stack);
      continue;
    }
    const stack = stacks.get(parentKeyOf(tag.parent));
    if (!stack) continue;
    let idx = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === tag.name) {
        idx = i;
        break;
      }
    }
    if (idx < 0) continue;
    const open = stack[idx];
    // 匹配位置之上的未闭合标签不再参与配对（保持源码显示）
    stack.length = idx;
    pairs.push({ open, close: tag, cls });
  }
  return pairs.sort((a, b) => a.open.from - b.open.from);
}

/** 行内标签在表格单元格里对应的语义 HTML 元素 */
export function htmlInlineElementTag(name: string): string {
  switch (name) {
    case "b":
    case "strong":
      return "strong";
    case "i":
    case "em":
      return "em";
    case "u":
    case "ins":
      return "u";
    case "s":
    case "strike":
    case "del":
      return "del";
    case "code":
      return "code";
    case "a":
      return "a";
    default:
      return name;
  }
}

export interface HtmlInlineLink {
  url: string;
  /** 链接文字区间（用于命中判定） */
  from: number;
  to: number;
}

/**
 * 在指定位置查找包裹它的行内 HTML `<a href>` 链接。
 * live-preview 的点击处理器用它把点击映射到链接目标（与 Markdown 链接共用跳转逻辑）。
 */
export function findInlineHtmlLinkAt(state: EditorState, pos: number): HtmlInlineLink | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  for (; node; node = node.parent) {
    const tags: InlineHtmlTag[] = [];
    for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
      if (ch.name !== "HTMLTag") continue;
      const parsed = parseHtmlTag(state.sliceDoc(ch.from, ch.to));
      if (!parsed) continue;
      tags.push({ ...parsed, from: ch.from, to: ch.to, parent: node });
    }
    if (tags.length === 0) continue;
    for (const pair of pairInlineHtmlTags(tags, INLINE_HTML_RENDER_MAP)) {
      if (pair.open.name !== "a") continue;
      const href = (pair.open.attrs?.href ?? "").trim();
      if (!href || !isAllowedHref(href)) continue;
      if (pos >= pair.open.to && pos <= pair.close.from) {
        return { url: href, from: pair.open.to, to: pair.close.from };
      }
    }
  }
  return null;
}
