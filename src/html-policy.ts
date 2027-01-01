/**
 * HTML 渲染统一策略层。
 *
 * 块级重建（html-block.ts）、行内 HTML 渲染与表格单元格共用同一份标签分类、
 * 属性白名单与 URL 安全校验，避免各模块各自维护一套标签表导致行为漂移。
 * 这里只放纯策略（常量与纯函数），不触碰 DOM / EditorState。
 */
import { isSafeLink } from "./host";

/** 允许渲染的 HTML 标签：覆盖 README 常见的排版 / 徽章 / 表格 / 折叠块 */
export const ALLOWED_TAGS: readonly string[] = [
  "div",
  "p",
  "span",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "img",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "del",
  "ins",
  "sub",
  "sup",
  "small",
  "mark",
  "code",
  "pre",
  "kbd",
  "blockquote",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "center",
  "figure",
  "figcaption",
  "details",
  "summary",
  "time",
  "video",
  "audio",
  "source",
  "picture",
];

/** 允许保留的属性：style / id / target / type / cite / poster 走专用清洗逻辑（见 copyAllowedAttributes） */
export const ALLOWED_ATTR: readonly string[] = [
  "align",
  "valign",
  "src",
  "alt",
  "title",
  "width",
  "height",
  "href",
  "colspan",
  "rowspan",
  "span",
  "start",
  "open",
  "border",
  "cellpadding",
  "cellspacing",
  "reversed",
  "scope",
  "datetime",
  "controls",
  "loop",
  "muted",
  "preload",
];

export const ALLOWED_TAG_SET: ReadonlySet<string> = new Set(ALLOWED_TAGS);
export const ALLOWED_ATTR_SET: ReadonlySet<string> = new Set(ALLOWED_ATTR);

/** 空元素：没有闭合标签，重建时不递归子节点 */
export const VOID_TAGS: ReadonlySet<string> = new Set(["br", "hr", "img"]);

/** 这些标签连同其内容一起丢弃（即便不在白名单里，也不能把脚本 / 样式文本当正文显示） */
export const DROP_CONTENT_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "textarea",
  "title",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "form",
  "input",
  "button",
  "select",
  "option",
  "optgroup",
  "fieldset",
  "legend",
  "datalist",
  "output",
  "link",
  "meta",
  "base",
  "canvas",
  "xmp",
  "plaintext",
  "listing",
  "noembed",
  "noframes",
]);

/** 需要在整块渲染前检查成对闭合的容器标签 */
export const CONTAINER_TAGS: readonly string[] = [
  "div",
  "details",
  "table",
  "ul",
  "ol",
  "blockquote",
];

/** 允许跨空行包裹 Markdown 正文的容器标签（供后续块模型识别使用） */
export const MARKDOWN_EMBED_CONTAINER_TAGS: ReadonlySet<string> = new Set(["details", "div"]);

/**
 * 行内成对样式标签 -> 语义 class（复用既有 Markdown 语义样式）。
 * 渲染态隐藏标签字面量，只对内容套用对应 class；光标进入所在段落时露出源码。
 */
export const INLINE_HTML_TAG_STYLE: Readonly<Record<string, string>> = {
  b: "cm-md-strong",
  strong: "cm-md-strong",
  i: "cm-md-em",
  em: "cm-md-em",
  u: "cm-md-html-u",
  ins: "cm-md-html-u",
  s: "cm-md-strike",
  strike: "cm-md-strike",
  del: "cm-md-strike",
  mark: "cm-md-html-mark",
  kbd: "cm-md-html-kbd",
  code: "cm-md-inline-code",
  small: "cm-md-html-small",
  sub: "cm-md-sub",
  sup: "cm-md-sup",
};

/** 行内渲染可识别的成对标签（样式标签 + 链接标签） */
export const INLINE_HTML_RENDER_MAP: Readonly<Record<string, string>> = {
  ...INLINE_HTML_TAG_STYLE,
  a: "cm-md-link",
};

/** 原子行内标签：无内部内容，渲染为单一节点（换行 / 图片 / 可选断行点） */
export const ATOMIC_INLINE_TAGS: ReadonlySet<string> = new Set(["br", "img", "wbr"]);

/** 可安全透传的 CSS 属性：只放布局 / 排版类，不含定位、内容、动画与外部资源引用 */
export const SAFE_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  "text-align",
  "vertical-align",
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "display",
  "float",
  "clear",
  "flex",
  "flex-direction",
  "flex-wrap",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "justify-content",
  "align-items",
  "align-content",
  "align-self",
  "order",
  "gap",
  "row-gap",
  "column-gap",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "color",
  "background-color",
  "font-weight",
  "font-style",
  "font-size",
  "line-height",
  "letter-spacing",
  "white-space",
  "word-break",
  "overflow-wrap",
  "overflow",
  "overflow-x",
  "overflow-y",
  "object-fit",
  "opacity",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
  "border-collapse",
  "border-spacing",
  "list-style-type",
  "list-style-position",
]);

/** 去掉空白/控制字符后判断危险协议，防止用换行拆分 `java\nscript:` 绕过 */
export function hasDangerousUrlProtocol(value: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 需要剔除控制字符检测拆分协议
  const compact = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  return (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("data:text/html")
  );
}

export function isAllowedHref(raw: string): boolean {
  const href = raw.trim();
  if (!href) return false;
  if (parseAnchorHref(href) !== null) return href.length > 1;
  return isSafeLink(href) && !hasDangerousUrlProtocol(href);
}

export function isAllowedSrc(raw: string): boolean {
  const src = raw.trim();
  if (!src) return false;
  return !hasDangerousUrlProtocol(src);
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

const SAFE_ID_RE = /^[A-Za-z][A-Za-z0-9_.:-]*$/;

/** 校验显式 id（仅作标题锚点目标使用）；非法返回 null */
export function safeHtmlId(raw: string): string | null {
  const id = raw.trim();
  if (!id || id.length > 64) return null;
  return SAFE_ID_RE.test(id) ? id : null;
}

/**
 * 过滤内联 style：只保留 SAFE_STYLE_PROPERTIES 中的声明，拒绝 `url()` / `expression()` 等
 * 可能引入外部资源或脚本执行的值。当前块级重建默认仍整体丢弃 style，本函数供后续按需
 * 开放安全子集时复用。
 */
export function sanitizeInlineStyle(raw: string): string {
  const out: string[] = [];
  for (const decl of raw.split(";")) {
    const idx = decl.indexOf(":");
    if (idx <= 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    if (!prop || !value || value.length > 200) continue;
    if (!SAFE_STYLE_PROPERTIES.has(prop)) continue;
    if (/[<>\\"'`{}]/.test(value)) continue;
    if (Array.from(value).some((ch) => ch.charCodeAt(0) < 0x20)) continue;
    if (/url\s*\(|expression\s*\(|javascript\s*:|@import|behavior\s*:|-moz-binding/i.test(value)) {
      continue;
    }
    out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}
