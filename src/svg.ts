/**
 * 内联 SVG 渲染（Markdown HTMLBlock 中的 `<svg>...</svg>`）
 *
 * 安全模型（不可绕过）：
 * 1. 用 DOMParser 以 `image/svg+xml` 解析，不直接 innerHTML；
 * 2. 拒绝 DOCTYPE / ENTITY 声明、<script>、<foreignObject>、SMIL 动画、on* 属性、
 *    javascript:/vbscript: 链接、外部 href/src、CSS @import / 表达式 / 非本地 url()；
 * 3. 一旦发现危险内容或解析失败，不渲染图形，而是回退显示原始源码；
 * 4. 样式放进 Shadow DOM，作者 <style> 不会污染编辑器 UI；同时给每个实例的
 *    id 及 url(#id) / href="#id" / aria-labelledby 引用加上唯一前缀，
 *    保证同文档多张内联 SVG 的渐变、clipPath 互不串用；
 * 5. 颜色：作者用 currentColor / CSS 变量时自然继承；硬编码的近黑墨水色（如 #1c1c1c）
 *    会改写为 currentColor 并继承 --fg，避免暗色主题下黑线画在深色背景上不可见；
 *    彩色、白色、none、url(#id) 等一律保持原样。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import {
  playEnterMotion,
  playExitMotion,
  rememberActiveBlock,
  takeActiveHeight,
} from "./block-motion";
import { htmlRegionsOf } from "./html-regions";
import { createPreviewButton, svgIntrinsicSize } from "./preview-window";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 出现任意一个都视为危险内容，整块回退（不渲染清洗后的结果） */
const FORBIDDEN_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "handler",
  "listener",
  "animate",
  "animatemotion",
  "animatetransform",
  "set",
  "discard",
]);

export type SvgSanitizeResult = { ok: true; element: SVGSVGElement } | { ok: false; error: string };

const sanitizeCache = new Map<string, SvgSanitizeResult>();
const MAX_CACHE_ENTRIES = 120;

function fail(error: string): SvgSanitizeResult {
  return { ok: false, error };
}

/** 抽取值里所有 url(...) 的目标（去掉引号），用于判断是否只引用本地 #id */
function extractUrlTargets(value: string): string[] {
  const out: string[] = [];
  const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let m = re.exec(value);
  while (m) {
    out.push(m[2].trim());
    m = re.exec(value);
  }
  return out;
}

/** 压缩空白后检测脚本协议与危险 CSS 表达式（防止 `java\nscript:` 之类绕过） */
function hasDangerousToken(value: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 需要一并剔除控制字符，防止用换行/制表符拆分危险协议
  const compact = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  return (
    compact.includes("javascript:") ||
    compact.includes("vbscript:") ||
    compact.includes("data:text/html") ||
    compact.includes("@import") ||
    value.toLowerCase().includes("expression(") ||
    value.toLowerCase().includes("-moz-binding") ||
    value.toLowerCase().includes("behavior:")
  );
}

function isRasterDataImage(value: string): boolean {
  return /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);/i.test(value.trim());
}

function checkSvg(doc: Document): SvgSanitizeResult {
  const root = doc.documentElement;
  if (!root || root.namespaceURI !== SVG_NS || root.localName.toLowerCase() !== "svg") {
    return fail("根节点不是 <svg>");
  }
  const violations: string[] = [];
  const elements: Element[] = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of elements) {
    const tag = el.localName.toLowerCase();
    if (FORBIDDEN_TAGS.has(tag)) {
      violations.push(`<${tag}>`);
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (/^on[a-z]/i.test(name) || name === "on") {
        violations.push(`事件属性 ${attr.name}`);
        el.removeAttributeNode(attr);
        continue;
      }
      if (hasDangerousToken(value)) {
        violations.push(`危险属性 ${attr.name}`);
        el.removeAttributeNode(attr);
        continue;
      }
      if (name === "href" || name === "xlink:href" || name === "src") {
        const v = value.trim();
        if (v.startsWith("#") || isRasterDataImage(v)) continue;
        violations.push(`外部引用 ${attr.name}`);
        el.removeAttributeNode(attr);
        continue;
      }
      const urls = extractUrlTargets(value);
      if (urls.some((u) => !u.startsWith("#"))) {
        violations.push(`外部资源 ${attr.name}`);
        el.removeAttributeNode(attr);
      }
    }
    if (tag === "style") {
      const css = el.textContent ?? "";
      const urls = extractUrlTargets(css);
      if (hasDangerousToken(css) || urls.some((u) => !u.startsWith("#"))) {
        violations.push("<style> 外部或脚本样式");
      }
    }
  }
  if (violations.length > 0) {
    return fail(`包含不安全内容：${Array.from(new Set(violations)).join("、")}`);
  }
  return { ok: true, element: root as unknown as SVGSVGElement };
}

/**
 * 解析并校验一段 SVG 源码。结果带缓存；返回的 element 属于内部文档，
 * 调用方必须 cloneNode / importNode 后再插入自己的 DOM，不能直接改动它。
 */
export function sanitizeSvg(source: string): SvgSanitizeResult {
  const cached = sanitizeCache.get(source);
  if (cached) return cached;
  const trimmed = source.trim();
  const result = ((): SvgSanitizeResult => {
    if (!trimmed) return fail("空的 SVG");
    if (/<!(?:DOCTYPE|ENTITY)\b/i.test(trimmed)) return fail("包含 DOCTYPE / ENTITY 声明");
    let doc: Document;
    try {
      doc = new DOMParser().parseFromString(trimmed, "image/svg+xml");
    } catch (err) {
      return fail(`SVG 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (doc.getElementsByTagName("parsererror").length > 0) {
      return fail("SVG 语法解析失败");
    }
    return checkSvg(doc);
  })();
  if (sanitizeCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = sanitizeCache.keys().next().value;
    if (oldest !== undefined) sanitizeCache.delete(oldest);
  }
  sanitizeCache.set(source, result);
  return result;
}

let instanceSeq = 0;

/** 每个渲染实例一个唯一前缀，避免多个内联 SVG 的 defs id 冲突 */
export function nextSvgPrefix(): string {
  instanceSeq += 1;
  return `md-svg-${instanceSeq}-`;
}

/**
 * 重写 SVG 内部的 id 与所有引用：
 * `url(#id)`（属性与 <style>）、`href="#id"` / `xlink:href="#id"`、
 * `aria-labelledby` / `aria-describedby`、CSS 选择器 `#id`；
 * 同时把作者样式里的 `:root` 映射到 Shadow DOM 的 `:host`。
 */
export function rewriteSvgIds(root: Element, prefix: string): void {
  const map = new Map<string, string>();
  for (const el of Array.from(root.querySelectorAll("[id]"))) {
    const old = el.getAttribute("id");
    if (old) {
      const next = `${prefix}${old}`;
      map.set(old, next);
      el.setAttribute("id", next);
    }
  }
  const remapUrls = (value: string): string =>
    value.replace(/url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g, (whole, quote: string, id: string) =>
      map.has(id) ? `url(${quote}#${map.get(id)}${quote})` : whole,
    );
  const remapRefList = (value: string): string =>
    value
      .split(/\s+/)
      .map((token) => map.get(token) ?? token)
      .join(" ");

  const visit = (el: Element) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const oldValue = attr.value;
      let value = oldValue;
      if ((name === "href" || name === "xlink:href") && value.trim().startsWith("#")) {
        const id = value.trim().slice(1);
        if (map.has(id)) value = `#${map.get(id)}`;
      } else if (name === "aria-labelledby" || name === "aria-describedby") {
        value = remapRefList(value);
      } else if (value.includes("url(")) {
        value = remapUrls(value);
      }
      if (value !== oldValue) attr.value = value;
    }
    if (el.localName.toLowerCase() === "style") {
      const css = el.textContent ?? "";
      let next = remapUrls(css).replace(/:root\b/g, ":host");
      if (map.size > 0) {
        next = next.replace(/#([A-Za-z_][\w-]*)/g, (whole, id: string) =>
          map.has(id) ? `#${map.get(id)}` : whole,
        );
      }
      if (next !== css) el.textContent = next;
    }
    for (const child of Array.from(el.children)) visit(child);
  };
  visit(root);
}

/** 近黑墨水色判定：亮度低于 0.3，覆盖 #000 / #1c1c1c / #333 / rgb(...) 等常见导出配色 */
function isDarkInk(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (v === "black") return true;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const h = hex[1];
    const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
    return isDarkGray(
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    );
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(v);
  if (rgb) return isDarkGray(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]));
  return false;
}

/** 近黑且接近中性灰才算墨水色：纯红等暗彩色虽然亮度低，但不是可被前景色替代的墨水 */
function isDarkGray(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min <= 24 && (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.3;
}

/** 可能被硬编码成深色的绘制属性 */
const INK_ATTRS = new Set([
  "fill",
  "stroke",
  "color",
  "stop-color",
  "flood-color",
  "lighting-color",
]);

/** 把 SVG 里硬编码的近黑墨水色改写为 currentColor，使其跟随主题前景色 */
export function adaptSvgInk(root: Element): void {
  const visit = (el: Element) => {
    for (const attr of Array.from(el.attributes)) {
      if (INK_ATTRS.has(attr.name.toLowerCase()) && isDarkInk(attr.value)) {
        attr.value = "currentColor";
      }
    }
    if (el.localName.toLowerCase() === "style") {
      const css = el.textContent ?? "";
      const next = css.replace(
        /\b(fill|stroke|color|stop-color|flood-color|lighting-color)\s*:\s*([^;}'"]+)/gi,
        (whole, prop: string, val: string) => (isDarkInk(val) ? `${prop}: currentColor` : whole),
      );
      if (next !== css) el.textContent = next;
    }
    for (const child of Array.from(el.children)) visit(child);
  };
  visit(root);
}

/** Shadow DOM 基础布局：尺寸自适应编辑区宽度；:host 前景色供改写后的 currentColor 继承 */
const BASE_SHADOW_CSS = `
:host { display: block; contain: paint; color: var(--fg); }
svg { display: block; max-width: 100%; height: auto; }
`;

const BASE_INLINE_SHADOW_CSS = `
:host { display: inline-block; vertical-align: middle; max-width: 100%; contain: paint; color: var(--fg); }
svg { display: block; max-width: 100%; height: auto; }
`;

/** 把 SVG 源码渲染进宿主元素（Shadow DOM 隔离样式，失败时回退显示源码） */
export function renderSvgInto(wrap: HTMLElement, source: string, inline = false): void {
  const result = sanitizeSvg(source);
  if (!result.ok) {
    wrap.classList.add("cm-md-svg-error");
    wrap.textContent = source;
    wrap.title = `SVG 渲染失败：${result.error}`;
    wrap.dataset.svgError = result.error;
    return;
  }
  const svg = document.importNode(result.element, true) as unknown as SVGSVGElement;
  rewriteSvgIds(svg, nextSvgPrefix());
  adaptSvgInk(svg);
  const shadow = wrap.shadowRoot ?? wrap.attachShadow({ mode: "open" });
  const base = document.createElement("style");
  base.textContent = inline ? BASE_INLINE_SHADOW_CSS : BASE_SHADOW_CSS;
  shadow.appendChild(base);
  shadow.appendChild(svg);
  wrap.classList.add("cm-md-svg-rendered");
  wrap.dataset.svgRendered = "true";
}

/**
 * SVG widget。懒渲染直接依赖 CodeMirror 的视口虚拟化：
 * 只有进入渲染视口的块才会调用 toDOM 构建 Shadow DOM，远处块不会解析/渲染。
 */
export class SvgWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly kind: "block" | "inline" = "block",
    /** 编辑态：挂在源码块末尾、渲染在源码下方（仅块级图形） */
    readonly below = false,
    /** 刚从渲染态进入编辑态：仅这一次播放入场过渡，后续输入重建不重播 */
    readonly enter = false,
  ) {
    super();
  }
  private enterPlayed = false;
  private motionKey() {
    return `svg:block:${this.source}`;
  }
  eq(other: SvgWidget) {
    return other.source === this.source && other.kind === this.kind && other.below === this.below;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement(this.kind === "block" ? "div" : "span");
    wrap.className =
      this.kind === "block" ? "cm-md-svg cm-md-svg-block" : "cm-md-svg cm-md-svg-inline";
    renderSvgInto(wrap, this.source, this.kind === "inline");
    if (this.kind !== "block") return wrap;
    // 块级图形外层再包一层：wrap 是 Shadow DOM 宿主，其 light DOM 子节点不会被渲染，
    // 所以「放大」按钮挂在宿主外层（右上角悬浮）。失败/危险内容回退时不显示按钮。
    const outer = document.createElement("div");
    outer.className = this.below ? "cm-md-svg-outer cm-md-svg-below" : "cm-md-svg-outer";
    outer.appendChild(wrap);
    if (wrap.dataset.svgRendered === "true") {
      outer.appendChild(
        createPreviewButton(() => {
          const svg = wrap.shadowRoot?.querySelector("svg");
          if (!svg) return null;
          const size = svgIntrinsicSize(svg);
          return {
            kind: "svg",
            title: "SVG 预览",
            graphic: svg.cloneNode(true) as SVGSVGElement,
            width: size.width,
            height: size.height,
          };
        }),
      );
    }
    if (this.below) {
      // 进入编辑态：等源码行挂好后，让下方图形卡片从源码区顶部滑回原位（高度平滑展开）
      if (this.enter && !this.enterPlayed) {
        this.enterPlayed = true;
        queueMicrotask(() => {
          if (outer.isConnected) playEnterMotion(outer, view);
        });
      }
    } else {
      // 退出编辑态：旧编辑态卡片在本次更新的 destroy() 里记录高度，微任务里取出后平滑收起
      const key = this.motionKey();
      queueMicrotask(() => {
        if (!outer.isConnected) return;
        const from = takeActiveHeight(key);
        if (from == null) return;
        playExitMotion(outer, view, from);
      });
    }
    return outer;
  }
  destroy(dom: HTMLElement) {
    if (this.kind === "block" && this.below) rememberActiveBlock(this.motionKey(), dom);
  }
  /** 允许点击图形后把光标放进该块，露出可编辑源码（图形继续保留在源码下方） */
  ignoreEvent() {
    return false;
  }
}

/* ======================= 块级扫描（StateField） ======================= */

export interface SvgBlockInfo {
  from: number;
  to: number;
  source: string;
  kind: "block" | "inline";
}

function findTagEnd(text: string, start: number): number {
  let quote = "";
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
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

function isTagSelfClosing(text: string, end: number): boolean {
  let i = end - 1;
  while (i >= 0 && /\s/.test(text[i])) i--;
  return text[i] === "/";
}

function isNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || /[\s/>]/.test(ch);
}

/** 在文本里找出完整的 <svg ...>...</svg>（含自闭合与嵌套 svg）片段 */
export function findSvgFragments(text: string): Array<{ start: number; end: number }> {
  const lower = text.toLowerCase();
  const out: Array<{ start: number; end: number }> = [];
  const findOpen = (from: number): number => {
    let pos = from;
    while (pos < lower.length) {
      const idx = lower.indexOf("<svg", pos);
      if (idx === -1) return -1;
      if (isNameBoundary(lower[idx + 4])) return idx;
      pos = idx + 4;
    }
    return -1;
  };
  const findClose = (from: number): number => {
    let pos = from;
    while (pos < lower.length) {
      const idx = lower.indexOf("</svg", pos);
      if (idx === -1) return -1;
      if (isNameBoundary(lower[idx + 5]) || lower[idx + 5] === ">") return idx;
      pos = idx + 5;
    }
    return -1;
  };

  let i = 0;
  while (i < text.length) {
    const open = findOpen(i);
    if (open === -1) break;
    const openEnd = findTagEnd(text, open);
    if (openEnd === -1) break;
    if (isTagSelfClosing(text, openEnd)) {
      out.push({ start: open, end: openEnd + 1 });
      i = openEnd + 1;
      continue;
    }
    let depth = 1;
    let cursor = openEnd + 1;
    let closeEnd = -1;
    while (cursor < text.length) {
      const nextOpen = findOpen(cursor);
      const nextClose = findClose(cursor);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose) {
        const oe = findTagEnd(text, nextOpen);
        if (oe === -1) break;
        if (!isTagSelfClosing(text, oe)) depth++;
        cursor = oe + 1;
      } else {
        const ce = findTagEnd(text, nextClose);
        if (ce === -1) break;
        depth--;
        if (depth === 0) {
          closeEnd = ce + 1;
          break;
        }
        cursor = ce + 1;
      }
    }
    if (closeEnd === -1) break;
    out.push({ start: open, end: closeEnd });
    i = closeEnd;
  }
  return out;
}

/** 扫描所有 HTMLBlock，提取独立的 <svg> 块或块内整行的 <svg> 片段 */
function collectSvgBlocks(state: EditorState): SvgBlockInfo[] {
  const doc = state.doc;
  const blocks: SvgBlockInfo[] = [];
  const seen = new Set<string>();
  const push = (info: SvgBlockInfo) => {
    if (info.to <= info.from) return;
    const key = `${info.from}:${info.to}`;
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push(info);
  };
  const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state);
  tree.iterate({
    enter(ref) {
      const isHtmlBlock = ref.name === "HTMLBlock";
      const isParagraph = ref.name === "Paragraph";
      if (!isHtmlBlock && !isParagraph) return;
      const nodeFrom = ref.from;
      const nodeTo = ref.to;
      const raw = doc.sliceString(nodeFrom, nodeTo);
      if (!/<svg\b/i.test(raw)) return false;
      let frags = findSvgFragments(raw);
      if (isParagraph) {
        // 单行 `<svg>...</svg>` 在 CommonMark 里常被解析成 Paragraph + 多个 HTMLTag；
        // 只接受起点落在某个 HTMLTag 起点、终点落在某个 HTMLTag 终点的片段，
        // 避免把行内代码 / 普通文本里的 `<svg` 当成图形
        const tagStarts = new Set<number>();
        const tagEnds = new Set<number>();
        for (let ch = ref.node.firstChild; ch; ch = ch.nextSibling) {
          if (ch.name === "HTMLTag") {
            tagStarts.add(ch.from);
            tagEnds.add(ch.to);
          }
        }
        frags = frags.filter(
          (f) => tagStarts.has(nodeFrom + f.start) && tagEnds.has(nodeFrom + f.end),
        );
      }
      if (frags.length === 0) return false;
      const trimmed = raw.trim();
      const first = frags[0];
      if (frags.length === 1 && raw.slice(first.start, first.end) === trimmed) {
        const firstLine = doc.lineAt(nodeFrom).number;
        const lastLine = doc.lineAt(Math.max(nodeFrom, nodeTo - 1)).number;
        push({
          from: doc.line(firstLine).from,
          to: doc.line(lastLine).to,
          source: raw.slice(first.start, first.end),
          kind: "block",
        });
        return false;
      }
      for (const frag of frags) {
        const fFrom = nodeFrom + frag.start;
        const fTo = nodeFrom + frag.end;
        const startLine = doc.lineAt(fFrom);
        const endLine = doc.lineAt(Math.max(fFrom, fTo - 1));
        const before = doc.sliceString(startLine.from, fFrom);
        const after = doc.sliceString(fTo, endLine.to);
        const standalone = before.trim() === "" && after.trim() === "";
        const source = raw.slice(frag.start, frag.end);
        if (standalone) {
          push({
            from: startLine.from,
            to: endLine.to,
            source,
            kind: "block",
          });
        } else if (startLine.number === endLine.number) {
          push({ from: fFrom, to: fTo, source, kind: "inline" });
        }
      }
      return false;
    },
  });
  blocks.sort((a, b) => a.from - b.from || a.to - b.to);
  // 已被块级 HTML 区域认领的 <svg>（如 <div><svg>…</svg></div>、<details> 内嵌 svg）
  // 由 html-block 清洗并与外层 HTML 一起渲染，这里不再重复生成图形 decoration
  const regions = htmlRegionsOf(state);
  if (regions.length === 0) return blocks;
  return blocks.filter((b) => !regions.some((r) => b.from < r.to && b.to > r.from));
}

interface SvgState {
  blocks: SvgBlockInfo[];
  deco: DecorationSet;
  active: boolean[];
}

function isSvgActive(block: SvgBlockInfo, state: EditorState): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= block.to && r.to >= block.from) return true;
  }
  return false;
}

function computeSvgActive(blocks: SvgBlockInfo[], state: EditorState): boolean[] {
  return blocks.map((b) => isSvgActive(b, state));
}

function computeSvgEntering(active: boolean[], previous: boolean[]): boolean[] {
  return active.map((a, i) => a && !previous[i]);
}

function buildSvgDeco(
  blocks: SvgBlockInfo[],
  active: boolean[],
  entering: boolean[] = [],
): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (active[i]) {
      // 激活态（光标/选区进入或点击图形）：源码保留可见可编辑，并按源码色显示，同时继续渲染图形。
      // 块级图形挂在源码块末尾下方，形成「原始 md 代码在上、渲染结果在下」。
      out.push(Decoration.mark({ class: "cm-md-source" }).range(b.from, b.to));
      if (b.kind === "block") {
        out.push(
          Decoration.widget({
            widget: new SvgWidget(b.source, "block", true, entering[i] === true),
            block: true,
            side: 1,
          }).range(b.to),
        );
      } else {
        out.push(
          Decoration.widget({
            widget: new SvgWidget(b.source, "inline"),
            side: 1,
          }).range(b.to),
        );
      }
      continue;
    }
    if (b.kind === "block") {
      out.push(
        Decoration.replace({
          block: true,
          widget: new SvgWidget(b.source, "block"),
        }).range(b.from, b.to),
      );
    } else {
      out.push(
        Decoration.replace({
          widget: new SvgWidget(b.source, "inline"),
        }).range(b.from, b.to),
      );
    }
  }
  return Decoration.set(out, true);
}

function rebuildSvg(
  blocks: SvgBlockInfo[],
  state: EditorState,
  active = computeSvgActive(blocks, state),
  entering: boolean[] = [],
): SvgState {
  return { blocks, deco: buildSvgDeco(blocks, active, entering), active };
}

function sameSvgActive(a: boolean[], b: boolean[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function scanSvg(state: EditorState): SvgState {
  return rebuildSvg(collectSvgBlocks(state), state);
}

export const svgField = StateField.define<SvgState>({
  create: (state) => scanSvg(state),
  update(value, tr) {
    if (tr.docChanged) {
      let touched = false;
      let mayAdd = false;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        if (value.blocks.some((b) => fromA <= b.to + 2 && toA >= b.from - 2)) touched = true;
        // 扫描完整插入区间，避免长文档整篇插入时遗漏 4000 字符之后的 SVG
        if (toB > fromB) {
          const text = tr.newDoc.sliceString(fromB, toB);
          if (/<svg\b/i.test(text) || /<\/svg/i.test(text)) mayAdd = true;
        }
        const line = tr.newDoc.lineAt(Math.min(fromB, tr.newDoc.length));
        if (/<\/?svg\b/i.test(line.text)) mayAdd = true;
      });
      if (touched || mayAdd) return scanSvg(tr.state);

      const blocks = value.blocks
        .map((b) => ({
          ...b,
          from: tr.changes.mapPos(b.from, 1),
          to: tr.changes.mapPos(b.to, -1),
        }))
        .filter((b) => b.to > b.from);
      const active = computeSvgActive(blocks, tr.state);
      if (sameSvgActive(active, value.active)) {
        return { blocks, deco: value.deco.map(tr.changes), active };
      }
      return rebuildSvg(blocks, tr.state, active, computeSvgEntering(active, value.active));
    }

    const active = computeSvgActive(value.blocks, tr.state);
    if (sameSvgActive(active, value.active)) return value;
    return {
      blocks: value.blocks,
      deco: buildSvgDeco(value.blocks, active, computeSvgEntering(active, value.active)),
      active,
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/** 供 Live Preview 读取 SVG 块范围（避免行内修饰 / 公式与块 widget 重叠） */
export function svgBlocksOf(state: EditorState): SvgBlockInfo[] {
  return state.field(svgField, false)?.blocks ?? [];
}
