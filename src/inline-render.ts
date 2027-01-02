/**
 * 统一的行内 Markdown DOM 渲染层。
 *
 * 过去表单元格（正则 tokenizer）与 HTML 容器内嵌 Markdown（手写扫描器）各自实现了
 * 一套行内解析，结果同一段 `<https://...>` / `[链接]()` / `<sub>` 在三处表现不一致，
 * 每新增一种行内语法都要改三遍。这里改为：
 * 1. 解析统一交给与编辑器同配置的 Lezer Markdown（`markdownParser.parseInline`）；
 * 2. 只维护一份「AST 节点 → DOM」映射，表单元格与 HTML 容器共用；
 * 3. 自动链接、HTML 标签配对、链接安全策略分别复用 autolink.ts / html-inline.ts / html-policy.ts。
 *
 * 数学公式仍然先于 Markdown 切出（Lezer 不识别 `$...$`），切分时跳过代码、HTML 标签与注释区间。
 */
import { resolveAutolinkHref } from "./autolink";
import type { EditorHost } from "./host";
import {
  decodeHtmlEntities,
  type HtmlImageAttrs,
  htmlInlineElementTag,
  type InlineHtmlTag,
  pairInlineHtmlTags,
  parseHtmlImgAttrs,
  parseHtmlTag,
} from "./html-inline";
import {
  ATOMIC_INLINE_TAGS,
  INLINE_HTML_RENDER_MAP,
  isAllowedHref,
  isAllowedSrc,
} from "./html-policy";
import { markdownParser } from "./markdown-config";
import { findInlineMathInLine, renderMathInto } from "./math";

interface InlineNode {
  type: number;
  from: number;
  to: number;
  children?: InlineNode[];
}

export interface InlineRenderOptions {
  host?: EditorHost;
  /** 行内代码的样式类（不传则不加类，由外层容器 CSS 决定） */
  codeClass?: string;
  /** 链接的样式类（默认链接工厂使用；自定义 createLink 可自行设置） */
  linkClass?: string;
  /** 图片的样式类（默认 `cm-md-html-img`） */
  imageClass?: string;
  /**
   * 自定义链接元素工厂：返回 null 表示该目标不允许渲染为链接，渲染器会回退为源码原文。
   * 表单元格用它接入宿主点击行为并执行严格协议白名单；HTML 容器用默认工厂。
   */
  createLink?: (url: string) => HTMLAnchorElement | null;
  /** 图片地址解析（表单元格直接解析；HTML 容器由块级装饰阶段统一解析，不传） */
  resolveImageSrc?: (src: string) => string;
  /**
   * 是否解析行内 HTML 标签。HTML 容器里的文本节点已经过 DOMParser，
   * 真实标签早已成为 DOM 元素，传 false 可避免把 `&lt;b&gt;` 这类转义文本误当标签。
   */
  allowInlineHtml?: boolean;
}

const NODE_NAMES: string[] = markdownParser.nodeSet.types.map((type) => type.name);

function nodeName(node: InlineNode): string {
  return NODE_NAMES[node.type] ?? "";
}

function nodeChildren(node: InlineNode): InlineNode[] {
  return node.children ?? [];
}

/** 定界符节点：只负责标记边界，不进入 DOM */
const DELIMITER_NODES = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "SubscriptMark",
  "SuperscriptMark",
  "CodeMark",
  "LinkMark",
  "LinkTitle",
]);

const INLINE_CONTAINER_TAGS: Record<string, string> = {
  Emphasis: "em",
  StrongEmphasis: "strong",
  Strikethrough: "del",
  Subscript: "sub",
  Superscript: "sup",
};

interface RenderContext {
  text: string;
  options: InlineRenderOptions;
}

type RenderItem =
  | { kind: "element"; el: InlineNode; name: string; from: number; to: number }
  | { kind: "math"; from: number; to: number; tex: string; source: string };

function appendText(parent: Node, value: string): void {
  if (value) parent.appendChild(document.createTextNode(value));
}

function elementItem(el: InlineNode): RenderItem {
  return {
    kind: "element",
    el,
    name: nodeName(el),
    from: el.from,
    to: el.to,
  };
}

function itemsInRange(
  children: readonly InlineNode[] | undefined,
  from: number,
  to: number,
): RenderItem[] {
  const items: RenderItem[] = [];
  for (const child of children ?? []) {
    if (child.to <= from || child.from >= to) continue;
    if (child.from < from || child.to > to) continue;
    if (child.to <= child.from) continue;
    items.push(elementItem(child));
  }
  return items.sort((a, b) => a.from - b.from || a.to - b.to);
}

function collectSkipRanges(nodes: readonly InlineNode[], out: Array<[number, number]>): void {
  for (const node of nodes) {
    const name = nodeName(node);
    if (
      name === "InlineCode" ||
      name === "HTMLTag" ||
      name === "Comment" ||
      name === "Autolink" ||
      name === "URL"
    ) {
      out.push([node.from, node.to]);
    }
    for (const child of nodeChildren(node)) collectSkipRanges([child], out);
  }
}

/** 把整段文本切成「Markdown 行内元素流 + 公式节点」，位置均相对于整段文本 */
function collectItems(text: string): RenderItem[] {
  const mathMatches = text.includes("$")
    ? (() => {
        const preliminary = markdownParser.parseInline(text, 0) as InlineNode[];
        const skipMath: Array<[number, number]> = [];
        collectSkipRanges(preliminary, skipMath);
        return findInlineMathInLine(text, 0, skipMath);
      })()
    : [];

  const items: RenderItem[] = [];
  const pushChunk = (from: number, to: number) => {
    if (to <= from) return;
    const chunk = text.slice(from, to);
    const elements = markdownParser.parseInline(chunk, from) as InlineNode[];
    for (const el of elements) {
      if (el.to <= el.from) continue;
      items.push(elementItem(el));
    }
  };
  let cursor = 0;
  for (const match of mathMatches) {
    if (match.from > cursor) pushChunk(cursor, match.from);
    items.push({
      kind: "math",
      from: match.from,
      to: match.to,
      tex: match.tex,
      source: text.slice(match.from, match.to),
    });
    cursor = match.to;
  }
  if (cursor < text.length) pushChunk(cursor, text.length);
  return items.sort((a, b) => a.from - b.from || a.to - b.to);
}

function createDefaultLink(url: string, options: InlineRenderOptions): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.className = options.linkClass ?? "cm-md-html-link";
  if (isAllowedHref(url)) {
    anchor.setAttribute("href", url);
    anchor.title = url.startsWith("#") ? `跳转到 ${url}` : "Ctrl/Cmd + 点击打开链接";
  }
  return anchor;
}

function createAnchor(url: string, options: InlineRenderOptions): HTMLAnchorElement | null {
  const href = url.trim();
  if (!href) return null;
  return options.createLink ? options.createLink(href) : createDefaultLink(href, options);
}

function createImageElement(
  attrs: HtmlImageAttrs,
  options: InlineRenderOptions,
): HTMLImageElement | null {
  let src = attrs.src;
  if (options.resolveImageSrc) src = options.resolveImageSrc(src);
  if (!isAllowedSrc(src)) return null;
  const img = document.createElement("img");
  img.className = options.imageClass ?? "cm-md-html-img";
  img.src = src;
  img.alt = attrs.alt;
  img.loading = "lazy";
  img.decoding = "async";
  if (attrs.title) img.title = attrs.title;
  if (attrs.width) img.style.width = attrs.width;
  if (attrs.height) img.style.height = attrs.height;
  else if (attrs.width) img.style.height = "auto";
  if (attrs.align === "left") {
    img.style.float = "left";
    img.style.marginRight = "6px";
  } else if (attrs.align === "right") {
    img.style.float = "right";
    img.style.marginLeft = "6px";
  } else if (attrs.align === "center") {
    img.style.display = "block";
    img.style.marginLeft = "auto";
    img.style.marginRight = "auto";
  } else if (attrs.align) {
    img.style.verticalAlign = attrs.align;
  }
  return img;
}

/** 行内 `<img>` 的尺寸 / 对齐复用 parseHtmlImgAttrs，其它原子标签生成空元素 */
function createAtomicHtmlElement(
  parsed: ReturnType<typeof parseHtmlTag> & object,
  options: InlineRenderOptions,
): Node | null {
  if (parsed.name === "img") {
    const attrs = parseHtmlImgAttrs(parsed.attrs);
    return attrs ? createImageElement(attrs, options) : null;
  }
  return document.createElement(parsed.name);
}

function normalizeCodeSpan(raw: string): string {
  const text = raw.replace(/\r?\n/g, " ");
  if (text.length >= 2 && text.startsWith(" ") && text.endsWith(" ") && text.trim() !== "") {
    return text.slice(1, -1);
  }
  return text;
}

function decodeLinkTitle(raw: string): string {
  const title = raw.trim();
  if (title.length < 2) return decodeHtmlEntities(title);
  const first = title[0];
  const last = title[title.length - 1];
  const wrapped =
    (first === '"' && last === '"') ||
    (first === "'" && last === "'") ||
    (first === "(" && last === ")");
  return decodeHtmlEntities(wrapped ? title.slice(1, -1) : title);
}

interface HtmlTagMaps {
  pairs: Map<number, { role: "open" | "close"; name: string; cls: string }>;
  tags: Map<number, ReturnType<typeof parseHtmlTag> & object>;
}

function collectHtmlTagMaps(items: readonly RenderItem[], text: string): HtmlTagMaps {
  const pairs = new Map<number, { role: "open" | "close"; name: string; cls: string }>();
  const tags = new Map<number, ReturnType<typeof parseHtmlTag> & object>();
  const inlineTags: InlineHtmlTag[] = [];
  for (const item of items) {
    if (item.kind !== "element" || item.name !== "HTMLTag") continue;
    const parsed = parseHtmlTag(text.slice(item.from, item.to));
    if (!parsed) continue;
    tags.set(item.from, parsed);
    inlineTags.push({ ...parsed, from: item.from, to: item.to, parent: null });
  }
  for (const pair of pairInlineHtmlTags(inlineTags, INLINE_HTML_RENDER_MAP)) {
    pairs.set(pair.open.from, { role: "open", name: pair.open.name, cls: pair.cls });
    pairs.set(pair.close.from, { role: "close", name: pair.close.name, cls: pair.cls });
  }
  return { pairs, tags };
}

function renderItems(
  parent: Node,
  ctx: RenderContext,
  items: readonly RenderItem[],
  from: number,
  to: number,
  depth: number,
): void {
  if (depth > 24) {
    appendText(parent, ctx.text.slice(from, to));
    return;
  }
  const htmlEnabled = ctx.options.allowInlineHtml !== false;
  const { pairs, tags } = htmlEnabled
    ? collectHtmlTagMaps(items, ctx.text)
    : { pairs: new Map(), tags: new Map() };
  const stack: Array<{ name: string; el: HTMLElement }> = [];
  const current = (): Node => (stack.length > 0 ? stack[stack.length - 1].el : parent);
  let cursor = from;

  for (const item of items) {
    if (item.to <= from || item.from >= to) continue;
    if (item.from > cursor) appendText(current(), ctx.text.slice(cursor, item.from));
    cursor = Math.max(cursor, item.to);

    if (item.kind === "math") {
      const span = document.createElement("span");
      span.className = "cm-md-math cm-md-math-inline";
      renderMathInto(span, item.tex, false, item.source);
      current().appendChild(span);
      continue;
    }

    const { name } = item;
    if (name === "Comment") continue;
    if (name === "HTMLTag") {
      if (!htmlEnabled) {
        appendText(current(), ctx.text.slice(item.from, item.to));
        continue;
      }
      const parsed = tags.get(item.from);
      if (!parsed) {
        appendText(current(), ctx.text.slice(item.from, item.to));
        continue;
      }
      const pair = pairs.get(item.from);
      if (pair?.role === "open") {
        if (parsed.name === "a") {
          const anchor = createAnchor(parsed.attrs.href ?? "", ctx.options);
          if (!anchor) {
            appendText(current(), ctx.text.slice(item.from, item.to));
            continue;
          }
          anchor.classList.add(pair.cls);
          current().appendChild(anchor);
          stack.push({ name: "a", el: anchor });
          continue;
        }
        const child = document.createElement(htmlInlineElementTag(parsed.name));
        child.classList.add(pair.cls);
        if (parsed.name === "code" && ctx.options.codeClass) {
          child.classList.add(ctx.options.codeClass);
        }
        current().appendChild(child);
        if (!parsed.selfClosing) stack.push({ name: parsed.name, el: child });
        continue;
      }
      if (pair?.role === "close") {
        let matched = -1;
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name === parsed.name) {
            matched = i;
            break;
          }
        }
        if (matched >= 0) stack.length = matched;
        else appendText(current(), ctx.text.slice(item.from, item.to));
        continue;
      }
      if (!parsed.closing && ATOMIC_INLINE_TAGS.has(parsed.name)) {
        const atomic = createAtomicHtmlElement(parsed, ctx.options);
        if (atomic) {
          current().appendChild(atomic);
          continue;
        }
      }
      appendText(current(), ctx.text.slice(item.from, item.to));
      continue;
    }
    if (DELIMITER_NODES.has(name)) continue;
    renderElement(current(), ctx, item, depth);
  }
  if (cursor < to) appendText(current(), ctx.text.slice(cursor, to));
}

function renderContainer(
  parent: Node,
  ctx: RenderContext,
  item: Extract<RenderItem, { kind: "element" }>,
  tagName: string,
  depth: number,
): void {
  const el = item.el;
  const children = nodeChildren(el);
  const marks = children.filter((child) => nodeName(child) === `${trimMarkName(item.name)}`);
  const contentFrom = marks.length > 0 ? marks[0].to : el.from;
  const contentTo = marks.length > 0 ? marks[marks.length - 1].from : el.to;
  const node = document.createElement(tagName);
  parent.appendChild(node);
  if (contentTo > contentFrom) {
    renderItems(
      node,
      ctx,
      itemsInRange(children, contentFrom, contentTo),
      contentFrom,
      contentTo,
      depth + 1,
    );
  }
}

/** 容器节点对应的定界符节点名（如 StrongEmphasis -> EmphasisMark） */
function trimMarkName(containerName: string): string {
  switch (containerName) {
    case "Emphasis":
    case "StrongEmphasis":
      return "EmphasisMark";
    case "Strikethrough":
      return "StrikethroughMark";
    case "Subscript":
      return "SubscriptMark";
    case "Superscript":
      return "SuperscriptMark";
    default:
      return "";
  }
}

function renderInlineCode(
  parent: Node,
  item: Extract<RenderItem, { kind: "element" }>,
  ctx: RenderContext,
): void {
  const el = item.el;
  const children = nodeChildren(el);
  const marks = children.filter((child) => nodeName(child) === "CodeMark");
  const raw =
    marks.length >= 2
      ? ctx.text.slice(marks[0].to, marks[marks.length - 1].from)
      : ctx.text.slice(el.from, el.to).replace(/^`+|`+$/g, "");
  const code = document.createElement("code");
  if (ctx.options.codeClass) code.className = ctx.options.codeClass;
  code.textContent = normalizeCodeSpan(raw);
  parent.appendChild(code);
}

function findLinkLabelRange(
  el: InlineNode,
  text: string,
): { from: number; to: number; url: string; title: string } | null {
  const children = nodeChildren(el);
  const urlNode = children.find((child) => nodeName(child) === "URL");
  if (!urlNode) return null;
  const url = text.slice(urlNode.from, urlNode.to).trim().replace(/^</, "").replace(/>$/, "");
  if (!url) return null;
  const marks = children.filter((child) => nodeName(child) === "LinkMark");
  const open = marks.find((child) => {
    const raw = text.slice(child.from, child.to);
    return raw === "[" || raw === "![";
  });
  const close = open
    ? marks.find((child) => child.from > open.to && text.slice(child.from, child.to) === "]")
    : undefined;
  const titleNode = children.find((child) => nodeName(child) === "LinkTitle");
  return {
    from: open && close ? open.to : el.from,
    to: open && close ? close.from : el.to,
    url,
    title: titleNode ? decodeLinkTitle(text.slice(titleNode.from, titleNode.to)) : "",
  };
}

function renderLink(
  parent: Node,
  ctx: RenderContext,
  item: Extract<RenderItem, { kind: "element" }>,
  depth: number,
): void {
  const el = item.el;
  const info = findLinkLabelRange(el, ctx.text);
  if (!info) {
    appendText(parent, ctx.text.slice(el.from, el.to));
    return;
  }
  const anchor = createAnchor(info.url, ctx.options);
  if (!anchor) {
    appendText(parent, ctx.text.slice(el.from, el.to));
    return;
  }
  if (info.title) anchor.title = info.title;
  parent.appendChild(anchor);
  if (info.to > info.from) {
    renderItems(
      anchor,
      ctx,
      itemsInRange(nodeChildren(el), info.from, info.to),
      info.from,
      info.to,
      depth + 1,
    );
  }
}

function renderImage(
  parent: Node,
  ctx: RenderContext,
  item: Extract<RenderItem, { kind: "element" }>,
): void {
  const el = item.el;
  const info = findLinkLabelRange(el, ctx.text);
  if (!info) {
    appendText(parent, ctx.text.slice(el.from, el.to));
    return;
  }
  const img = createImageElement(
    {
      src: info.url,
      alt: decodeHtmlEntities(ctx.text.slice(info.from, info.to)),
      title: info.title,
    },
    ctx.options,
  );
  if (!img) {
    appendText(parent, ctx.text.slice(el.from, el.to));
    return;
  }
  parent.appendChild(img);
}

function renderAutolink(
  parent: Node,
  ctx: RenderContext,
  item: Extract<RenderItem, { kind: "element" }>,
  angle: boolean,
): void {
  const el = item.el;
  let visible = "";
  let href: string | null = null;
  if (angle) {
    visible = ctx.text.slice(el.from, el.to).replace(/^</, "").replace(/>$/, "");
    const urlChild = nodeChildren(el).find((child) => nodeName(child) === "URL");
    if (urlChild) visible = ctx.text.slice(urlChild.from, urlChild.to);
    href = resolveAutolinkHref(visible);
  } else {
    visible = ctx.text.slice(el.from, el.to).trim();
    href = resolveAutolinkHref(visible);
  }
  if (!visible || !href) {
    appendText(parent, ctx.text.slice(el.from, el.to));
    return;
  }
  const anchor = createAnchor(href, ctx.options);
  if (!anchor) {
    appendText(parent, ctx.text.slice(el.from, el.to));
    return;
  }
  anchor.textContent = visible;
  parent.appendChild(anchor);
}

function renderElement(
  parent: Node,
  ctx: RenderContext,
  item: Extract<RenderItem, { kind: "element" }>,
  depth: number,
): void {
  const { el, name } = item;
  const containerTag = INLINE_CONTAINER_TAGS[name];
  if (containerTag) {
    renderContainer(parent, ctx, item, containerTag, depth);
    return;
  }
  switch (name) {
    case "InlineCode":
      renderInlineCode(parent, item, ctx);
      return;
    case "Link":
      renderLink(parent, ctx, item, depth);
      return;
    case "Image":
      renderImage(parent, ctx, item);
      return;
    case "Autolink":
      renderAutolink(parent, ctx, item, true);
      return;
    case "URL":
      renderAutolink(parent, ctx, item, false);
      return;
    case "Entity":
      appendText(parent, decodeHtmlEntities(ctx.text.slice(el.from, el.to)));
      return;
    case "Escape":
      appendText(parent, ctx.text.slice(el.from + 1, el.to));
      return;
    default:
      break;
  }
  const children = nodeChildren(el);
  if (children.length > 0) {
    renderItems(parent, ctx, itemsInRange(children, el.from, el.to), el.from, el.to, depth + 1);
    return;
  }
  appendText(parent, ctx.text.slice(el.from, el.to));
}

/** 把一段行内 Markdown 渲染为 DOM 节点并追加到 parent（不写 innerHTML） */
export function renderInlineMarkdown(
  parent: Node,
  text: string,
  options: InlineRenderOptions = {},
): void {
  if (!text) return;
  const items = collectItems(text);
  renderItems(parent, { text, options }, items, 0, text.length, 0);
}
