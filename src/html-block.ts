/**
 * HTML 区块渲染（README 头部常见的居中徽章 / `<details>` / `<div>` 包裹 Markdown 等）
 *
 * 设计：
 * 1. 区域来源统一由 html-regions.ts 提供：顶层连续 HTMLBlock 合并、嵌套在引用 / 列表里的
 *    HTMLBlock、以及跨空行包裹 Markdown 的 `<details>/<div>` 容器。纯 `<svg>` 块仍由
 *    svgField 负责，单行独立 `<img>` 仍由 live-preview 的 ImageWidget 负责。
 * 2. 安全：不使用 innerHTML。DOMParser 解析后按标签 / 属性白名单重建 DOM；脚本 / 样式 /
 *    表单控件整棵丢弃；内嵌 `<svg>` 转成占位宿主，交给 svg.ts 的清洗与 Shadow DOM 渲染；
 *    容器（details / div）里的文本节点按 Markdown 轻量渲染；事件属性、style/class/id 不复制。
 * 3. 交互：非编辑态整块替换为渲染后的 widget；光标严格进入区域内部后源码在上、渲染在下；
 *    点击渲染区域按 DOM 节点到源码的偏移映射定位光标。
 * 4. 编辑态原地更新：updateDOM 复用外层 DOM，按节点对齐 patch 内部节点，保留 `<details>`
 *    用户展开 / 收起状态与同 src 图片；源码变化只重跑本地清洗（带 LRU 模板缓存）。
 */
import { type EditorState, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { parseAnchorHref, resolveAnchor } from "./anchors";
import {
  playEnterMotion,
  playExitMotion,
  rememberActiveBlock,
  takeActiveHeight,
} from "./block-motion";
import { type EditorHost, openExternalLink } from "./host";
import { normalizeCssSize, scanHtmlTags } from "./html-inline";
import { maskMarkdownCode, renderMarkdownInto } from "./html-markdown";
import {
  ALLOWED_ATTR_SET,
  ALLOWED_TAG_SET,
  DROP_CONTENT_TAGS,
  hasDangerousUrlProtocol,
  isAllowedHref,
  isAllowedSrc,
  MARKDOWN_EMBED_CONTAINER_TAGS,
  safeHtmlId,
  sanitizeInlineStyle,
  VOID_TAGS,
} from "./html-policy";
import { cleanHtmlSource, type HtmlRegion, htmlRegionsOf } from "./html-regions";
import { renderSvgInto } from "./svg";

function copyAllowedAttributes(source: Element, target: Element): void {
  const targetTag = target.localName.toLowerCase();
  for (const attr of Array.from(source.attributes)) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    // 安全 style 子集：只保留布局 / 排版类声明，值内不允许 url() 等外部资源引用
    if (name === "style") {
      const sanitized = sanitizeInlineStyle(value);
      if (sanitized) target.setAttribute("style", sanitized);
      continue;
    }
    // id 只作为标题锚点目标保留（供 #id 链接跳转），其余元素不复制
    if (name === "id") {
      if (/^h[1-6]$/.test(targetTag)) {
        const id = safeHtmlId(value);
        if (id) target.setAttribute("id", id);
      }
      continue;
    }
    // target 只允许 _blank，并统一自动补 rel，防止 tab-nabbing
    if (name === "target") {
      if (value.trim() === "_blank") target.setAttribute("target", "_blank");
      continue;
    }
    if (name === "rel") continue;
    // cite / poster 是 URL 属性，按 src 的协议白名单校验
    if (name === "cite" || name === "poster") {
      if (isAllowedSrc(value)) target.setAttribute(name, value);
      continue;
    }
    // ol 的序号类型（1 / a / A / i / I）
    if (name === "type") {
      if (targetTag === "ol" && /^[1aAiI]$/.test(value.trim())) {
        target.setAttribute("type", value.trim());
      }
      continue;
    }
    if (!ALLOWED_ATTR_SET.has(name)) continue;
    if (name === "href" && !isAllowedHref(value)) continue;
    if (name === "src" && !isAllowedSrc(value)) continue;
    target.setAttribute(name, value);
  }
}

/** 把 HTML 解析出来的 <svg> 元素序列化为独立 SVG 源码（补齐 xmlns 供 XML 解析） */
function serializeInlineSvg(el: Element): string {
  let raw: string;
  try {
    raw = new XMLSerializer().serializeToString(el);
  } catch {
    raw = el.outerHTML;
  }
  if (!/^<svg\b[^>]*\bxmlns\s*=/i.test(raw)) {
    raw = raw.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return raw;
}

export interface SanitizeHtmlOptions {
  host?: EditorHost;
  /** 是否把 details / div 容器里的文本节点按 Markdown 渲染（块级区域默认开启） */
  markdown?: boolean;
}

function markMarkdownGenerated(container: HTMLElement): void {
  for (const el of Array.from(container.querySelectorAll("*"))) {
    el.setAttribute("data-md-md", "");
  }
}

/**
 * 把 details / div 内嵌的文本节点按 Markdown 渲染后追加到 target。
 * 生成的节点打上 data-md-md 标记，供点击定位时优先走文本匹配（而不是按标签序号错配到源码标签）。
 */
function appendMarkdownText(
  target: Element,
  text: string,
  options: SanitizeHtmlOptions,
  depth: number,
): void {
  if (depth > 12) {
    target.appendChild(document.createTextNode(text));
    return;
  }
  const scratch = document.createElement("div");
  renderMarkdownInto(scratch, text, { host: options.host });
  markMarkdownGenerated(scratch);
  target.append(...Array.from(scratch.childNodes));
}

function appendSanitizedChildren(
  source: Element,
  target: Element,
  options: SanitizeHtmlOptions,
  markdownActive: boolean,
  depth: number,
): void {
  for (const node of Array.from(source.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue ?? "";
      if (markdownActive && options.markdown && text.trim() !== "") {
        appendMarkdownText(target, text, options, depth + 1);
      } else {
        target.appendChild(document.createTextNode(text));
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    // SVG 由 svg.ts 统一清洗 + Shadow DOM 隔离渲染；这里只放占位宿主
    if (tag === "svg") {
      const host = document.createElement("span");
      host.className = "cm-md-html-svg";
      host.setAttribute("data-md-svg-source", serializeInlineSvg(el));
      target.appendChild(host);
      continue;
    }
    if (DROP_CONTENT_TAGS.has(tag)) continue;
    // 带 src 的媒体（video / audio）src 非法时整体丢弃，避免残留无法播放的空元素
    if (
      (tag === "video" || tag === "audio") &&
      el.hasAttribute("src") &&
      !isAllowedSrc(el.getAttribute("src") ?? "")
    ) {
      continue;
    }
    // 未在白名单里的普通包装标签（section / article 等）保留安全子节点
    if (!ALLOWED_TAG_SET.has(tag)) {
      appendSanitizedChildren(el, target, options, markdownActive, depth);
      continue;
    }
    const out = document.createElement(tag);
    copyAllowedAttributes(el, out);
    if (!VOID_TAGS.has(tag)) {
      const childMarkdown = options.markdown === true && MARKDOWN_EMBED_CONTAINER_TAGS.has(tag);
      appendSanitizedChildren(el, out, options, childMarkdown, depth);
    }
    target.appendChild(out);
  }
}

/**
 * 用 DOMParser 惰性解析并按白名单重建 DOM；返回一个容器元素，
 * 内容为空时表示源码没有可安全渲染的 HTML。
 */
export function sanitizeHtmlDom(source: string, options: SanitizeHtmlOptions = {}): HTMLElement {
  const container = document.createElement("div");
  let parsed: Document;
  try {
    const input = options.markdown ? maskMarkdownCode(source) : source;
    parsed = new DOMParser().parseFromString(input, "text/html");
  } catch {
    return container;
  }
  if (parsed.body) appendSanitizedChildren(parsed.body, container, options, false, 0);
  return container;
}

/** 清洗模板缓存（按源码去重；含公式的模板不缓存，避免克隆到异步渲染中的占位节点） */
const templateCache = new Map<string, HTMLElement>();
const TEMPLATE_CACHE_LIMIT = 64;

function templateOf(source: string): HTMLElement {
  const cached = templateCache.get(source);
  if (cached) {
    templateCache.delete(source);
    templateCache.set(source, cached);
    return cached;
  }
  const template = sanitizeHtmlDom(source, { markdown: true });
  // 公式是异步填充目标节点的，缓存会克隆到尚未渲染完成的副本，因此跳过缓存
  if (!template.querySelector(".cm-md-math")) {
    if (templateCache.size >= TEMPLATE_CACHE_LIMIT) {
      const oldest = templateCache.keys().next().value;
      if (oldest !== undefined) templateCache.delete(oldest);
    }
    templateCache.set(source, template);
  }
  return template;
}

export interface HtmlBlockInfo {
  /** 首行行首 */
  from: number;
  /** 末行行尾 */
  to: number;
  /** 渲染源码（已去掉引用前缀） */
  source: string;
}

/** 兼容旧接口：返回当前文档的 HTML 区域 */
export function collectHtmlGroups(state: EditorState): HtmlBlockInfo[] {
  return htmlRegionsOf(state).map((r) => ({ from: r.from, to: r.to, source: r.source }));
}

function jumpToAnchor(view: EditorView, href: string, host: EditorHost): void {
  const heading = resolveAnchor(view.state, href);
  if (!heading) {
    const frag = parseAnchorHref(href) ?? href.replace(/^#/, "");
    host.notify?.(`未找到锚点：#${frag}`);
    return;
  }
  view.dispatch({
    selection: { anchor: heading.from },
    effects: EditorView.scrollIntoView(heading.from, { y: "start", yMargin: 24 }),
  });
  view.focus();
}

function elementFromEvent(event: Event): Element | null {
  const target = event.target;
  if (target instanceof Element) return target;
  if (target && typeof target === "object" && "parentElement" in target) {
    return (target as Node).parentElement;
  }
  return null;
}

/** 对白名单重建后的 DOM 做宿主相关处理：内嵌 SVG 渲染、图片资源解析、链接提示与标注 */
function decorateHtmlContent(root: HTMLElement, host: EditorHost): void {
  for (const hostEl of Array.from(root.querySelectorAll<HTMLElement>(".cm-md-html-svg"))) {
    const svgSource = hostEl.getAttribute("data-md-svg-source") ?? "";
    if (!svgSource) {
      hostEl.remove();
      continue;
    }
    renderSvgInto(hostEl, svgSource, true);
  }
  for (const img of Array.from(root.querySelectorAll("img"))) {
    const raw = (img.getAttribute("src") ?? "").trim();
    const resolved = raw && host.resolveImageSrc ? host.resolveImageSrc(raw) : raw;
    if (!resolved || hasDangerousUrlProtocol(resolved)) {
      img.remove();
      continue;
    }
    img.setAttribute("src", resolved);
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
    img.classList.add("cm-md-html-img");
    // 保留显式宽高（只给宽度时保持纵横比）
    const width = normalizeCssSize(img.getAttribute("width") ?? undefined);
    const height = normalizeCssSize(img.getAttribute("height") ?? undefined);
    if (width) img.style.width = width;
    if (height) img.style.height = height;
    else if (width) img.style.height = "auto";
    // 与 Markdown 引用图片一致：SVG 图片在暗色主题下由 CSS 滤镜反转
    if (/\.svg(?:[?#]|$)/i.test(resolved) || /^data:image\/svg\+xml/i.test(resolved)) {
      img.classList.add("cm-md-image-svg");
    }
  }
  for (const media of Array.from(root.querySelectorAll("video, audio"))) {
    const src = (media.getAttribute("src") ?? "").trim();
    if (!src) {
      // <video><source src="..."></video>：把第一个合法 source 的 src 提升到媒体元素上
      const sourceEl = media.querySelector("source");
      const sourceSrc = (sourceEl?.getAttribute("src") ?? "").trim();
      if (sourceSrc && isAllowedSrc(sourceSrc)) media.setAttribute("src", sourceSrc);
    }
    const raw = (media.getAttribute("src") ?? "").trim();
    // 危险协议无论是否经宿主解析都移除；无 src 的媒体保留元素（仅无法播放）
    if (raw && hasDangerousUrlProtocol(raw)) {
      media.remove();
      continue;
    }
    const resolved = raw && host.resolveImageSrc ? host.resolveImageSrc(raw) : raw;
    if (resolved && hasDangerousUrlProtocol(resolved)) {
      media.remove();
      continue;
    }
    if (resolved) media.setAttribute("src", resolved);
    media.setAttribute("preload", media.getAttribute("preload") || "metadata");
    media.classList.add("cm-md-html-media");
    // poster 在 copyAllowedAttributes 已按 URL 白名单过滤，这里补宿主路径解析
    const poster = (media.getAttribute("poster") ?? "").trim();
    if (poster && host.resolveImageSrc) media.setAttribute("poster", host.resolveImageSrc(poster));
  }
  for (const a of Array.from(root.querySelectorAll("a"))) {
    const href = (a.getAttribute("href") ?? "").trim();
    if (!href) {
      a.removeAttribute("href");
      a.classList.add("cm-md-html-link");
      continue;
    }
    if (a.getAttribute("target") === "_blank") a.setAttribute("rel", "noopener noreferrer");
    if (parseAnchorHref(href) !== null) {
      a.classList.add("cm-md-html-link");
      a.setAttribute("title", `跳转到 ${href}`);
    } else if (isAllowedHref(href)) {
      a.classList.add("cm-md-html-link");
      a.setAttribute("title", "Ctrl/Cmd + 点击打开链接");
    } else {
      a.removeAttribute("href");
      a.classList.add("cm-md-html-link");
    }
  }
}

/** DOM 节点 -> 源码相对偏移（相对 rawSource） */
export type HtmlSourceMap = Map<Node, number>;

/**
 * 按文档顺序把渲染后的元素匹配回源码里的开标签位置。
 * 跳过 Markdown 生成的节点（标记为 data-md-md）与被白名单丢弃的标签，只保留能对上的节点。
 */
export function buildSourceOffsetMap(root: HTMLElement, rawSource: string): HtmlSourceMap {
  const map: HtmlSourceMap = new Map();
  const tags = scanHtmlTags(rawSource).filter((t) => !t.closing);
  const elements = Array.from(root.querySelectorAll("*"));
  let cursor = 0;
  for (const el of elements) {
    if (el.hasAttribute("data-md-md")) continue;
    // 内嵌 SVG 的占位宿主是 span，源码里对应的是 <svg> 标签
    const name = el.classList.contains("cm-md-html-svg") ? "svg" : el.localName.toLowerCase();
    let matched = -1;
    for (let j = cursor; j < tags.length; j++) {
      if (tags[j].name === name) {
        matched = j;
        break;
      }
    }
    if (matched === -1) continue;
    map.set(el, tags[matched].start);
    cursor = matched + 1;
  }
  return map;
}

/** 在源码里按可见文字寻找大致位置（用于 Markdown 生成节点 / 无标签映射节点） */
function findTextOffset(rawSource: string, target: Element): number | null {
  const text = (target.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const candidates = [text.slice(0, 24), text.slice(0, 12), text.slice(0, 6)].map((s) => s.trim());
  for (const cand of candidates) {
    if (cand.length < 2) continue;
    const idx = rawSource.indexOf(cand);
    if (idx !== -1) return idx;
  }
  const firstWord = text.split(/\s+/)[0];
  if (firstWord && firstWord.length >= 2) {
    const idx = rawSource.indexOf(firstWord);
    if (idx !== -1) return idx;
  }
  return null;
}

/**
 * 根据点击目标计算它在源码中的相对偏移：
 * 1. Markdown 生成节点 / 未映射节点优先按可见文字匹配；
 * 2. 其余沿祖先链取最近的标签映射偏移。
 */
export function resolveClickOffset(
  root: HTMLElement,
  target: Element | null,
  rawSource: string,
  map: HtmlSourceMap,
): number | null {
  if (!target) return null;
  let el: Element | null = target;
  while (el && el !== root && !root.contains(el)) el = el.parentElement;
  if (!el || el === root) return null;
  const markdownEl = target.closest("[data-md-md]");
  if (markdownEl && root.contains(markdownEl)) {
    const textOffset = findTextOffset(rawSource, markdownEl);
    if (textOffset !== null) return textOffset;
  }
  let node: Element | null = el;
  while (node && node !== root) {
    const mapped = map.get(node);
    if (mapped !== undefined) return mapped;
    node = node.parentElement;
  }
  return findTextOffset(rawSource, el);
}

interface WrapState {
  source: string;
  rawSource: string;
  map: HtmlSourceMap;
  /** 上一次源码中各 <details> 的 open 属性，用于区分「源码改了 open」与「用户手动展开/收起」 */
  detailsAttrs: boolean[];
}

interface BuiltContent {
  container: HTMLElement;
  fallback: boolean;
}

function buildHtmlContent(source: string, host: EditorHost): BuiltContent {
  const template = templateOf(source);
  const sanitized = template.cloneNode(true) as HTMLElement;
  const hasContent =
    sanitized.children.length > 0 || (sanitized.textContent?.trim().length ?? 0) > 0;
  if (!hasContent) {
    const container = document.createElement("div");
    container.textContent = source;
    return { container, fallback: true };
  }
  decorateHtmlContent(sanitized, host);
  return { container: sanitized, fallback: false };
}

/** 判断两个节点是否属于同一类可原地 patch 的元素 */
function canPatchNode(oldNode: Node, newNode: Node): boolean {
  if (oldNode.nodeType !== newNode.nodeType) return false;
  if (oldNode.nodeType === Node.TEXT_NODE) return true;
  if (oldNode.nodeType !== Node.ELEMENT_NODE) return false;
  const a = oldNode as Element;
  const b = newNode as Element;
  if (a.tagName !== b.tagName) return false;
  // 内嵌 SVG 用 Shadow DOM 渲染，源码变化时直接换新宿主（相同源码保留旧宿主与展开状态）
  if (a.classList.contains("cm-md-html-svg") || b.classList.contains("cm-md-html-svg")) {
    return (
      a.classList.contains("cm-md-html-svg") &&
      b.classList.contains("cm-md-html-svg") &&
      a.getAttribute("data-md-svg-source") === b.getAttribute("data-md-svg-source")
    );
  }
  return true;
}

function patchNode(oldNode: Node, newNode: Node): boolean {
  if (!canPatchNode(oldNode, newNode)) return false;
  if (oldNode.nodeType === Node.TEXT_NODE) {
    if (oldNode.nodeValue !== newNode.nodeValue) oldNode.nodeValue = newNode.nodeValue;
    return true;
  }
  if (oldNode.nodeType !== Node.ELEMENT_NODE) return true;
  const a = oldNode as Element;
  const b = newNode as Element;
  if (a.classList.contains("cm-md-html-svg")) return true; // 同源 SVG：保留已渲染的 Shadow DOM
  for (const attr of Array.from(b.attributes)) {
    if (a.getAttribute(attr.name) !== attr.value) a.setAttribute(attr.name, attr.value);
  }
  for (const attr of Array.from(a.attributes)) {
    if (!b.hasAttribute(attr.name)) a.removeAttribute(attr.name);
  }
  patchChildren(a, b);
  return true;
}

function patchChildren(oldParent: Node, newParent: Node): void {
  const oldNodes = Array.from(oldParent.childNodes);
  const newNodes = Array.from(newParent.childNodes);
  for (let i = 0; i < newNodes.length; i++) {
    const oldNode = oldNodes[i];
    const newNode = newNodes[i];
    if (!oldNode) {
      oldParent.appendChild(newNode);
      continue;
    }
    if (!patchNode(oldNode, newNode)) oldParent.replaceChild(newNode, oldNode);
  }
  for (let i = newNodes.length; i < oldNodes.length; i++) {
    oldParent.removeChild(oldNodes[i]);
  }
}

function applyHtmlContent(
  wrap: HTMLElement,
  source: string,
  host: EditorHost,
  prevDetailsAttrs: boolean[] = [],
): boolean[] {
  const { container, fallback } = buildHtmlContent(source, host);
  const newDetailsAttrs = Array.from(container.querySelectorAll("details")).map((el) =>
    el.hasAttribute("open"),
  );
  // 保留用户手动展开 / 收起过的 <details> 状态：只有源码里的 open 属性本身变化时才覆盖
  const oldDetails = Array.from(wrap.querySelectorAll("details")).map((el) => el.open);
  patchChildren(wrap, container);
  const newDetails = Array.from(wrap.querySelectorAll("details"));
  for (let i = 0; i < newDetails.length; i++) {
    const prevAttr = prevDetailsAttrs[i];
    if (prevAttr !== undefined && prevAttr === newDetailsAttrs[i] && oldDetails[i] !== undefined) {
      newDetails[i].open = oldDetails[i];
    } else {
      newDetails[i].open = newDetailsAttrs[i];
    }
  }
  wrap.classList.toggle("cm-md-html-fallback", fallback);
  if (fallback) {
    wrap.title = "HTML 内容为空或已被安全策略过滤";
  } else {
    wrap.removeAttribute("title");
  }
  return newDetailsAttrs;
}

export interface CreateHtmlFieldOptions {
  host?: EditorHost;
}

export function createHtmlField(options: CreateHtmlFieldOptions = {}) {
  const host: EditorHost = options.host ?? {};
  const wrapStates = new WeakMap<HTMLElement, WrapState>();

  interface HtmlState {
    blocks: HtmlRegion[];
    deco: DecorationSet;
    active: boolean[];
  }

  let htmlField: StateField<HtmlState>;

  const updateWrap = (wrap: HTMLElement, source: string, rawSource: string) => {
    const prev = wrapStates.get(wrap);
    const detailsAttrs = applyHtmlContent(wrap, source, host, prev?.detailsAttrs ?? []);
    wrapStates.set(wrap, {
      source,
      rawSource,
      map: buildSourceOffsetMap(wrap, rawSource),
      detailsAttrs,
    });
  };

  const attachWidgetEvents = (wrap: HTMLElement, view: EditorView) => {
    const currentState = (): HtmlState | null => {
      try {
        return view.state.field(htmlField, false) ?? null;
      } catch {
        return null;
      }
    };

    const insideBlock = (block: HtmlRegion) =>
      view.state.selection.ranges.some((r) =>
        r.empty ? r.from > block.from && r.from < block.to : r.from < block.to && r.to > block.from,
      );

    wrap.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      const target = elementFromEvent(event);
      const link = target?.closest("a");
      if (link) {
        // 阻止编辑器把光标落进源码；链接动作统一在 click 里处理
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // 折叠块标题保留原生展开 / 收起能力，不触发编辑器接管
      if (target?.closest("summary")) {
        event.stopPropagation();
        return;
      }
      const state = currentState();
      const info = wrapStates.get(wrap);
      const source = info?.source ?? "";
      const blocks = state?.blocks.filter((b) => b.source === source) ?? [];
      if (blocks.length === 0) return;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      let best = blocks[0];
      if (pos != null) {
        let bestDist = Number.POSITIVE_INFINITY;
        for (const b of blocks) {
          const dist = pos < b.from ? b.from - pos : pos > b.to ? pos - b.to : 0;
          if (dist < bestDist) {
            bestDist = dist;
            best = b;
          }
        }
      }
      event.preventDefault();
      event.stopPropagation();
      // 点击渲染区域：按 DOM 节点到源码的偏移映射定位，激活态下也允许重新定位光标
      const mapped =
        info && target ? resolveClickOffset(wrap, target, info.rawSource, info.map) : null;
      const rawTarget = mapped != null ? best.from + mapped : best.from + 1;
      const targetPos =
        best.to - best.from > 1
          ? Math.max(best.from + 1, Math.min(rawTarget, best.to - 1))
          : best.from;
      if (insideBlock(best) && (mapped == null || targetPos === view.state.selection.main.head)) {
        return;
      }
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    });

    wrap.addEventListener("click", (event) => {
      const target = elementFromEvent(event);
      const link = target?.closest("a");
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      const href = (link.getAttribute("href") ?? "").trim();
      if (!href) return;
      if (parseAnchorHref(href) !== null) {
        jumpToAnchor(view, href, host);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && openExternalLink(href, host)) return;
    });
  };

  class HtmlBlockWidget extends WidgetType {
    constructor(
      readonly source: string,
      readonly below = false,
      /** 刚从渲染态进入编辑态：仅这一次播放入场过渡，后续输入重建不重播 */
      readonly enter = false,
      readonly rawSource = source,
    ) {
      super();
    }
    private enterPlayed = false;
    private motionKey() {
      return `html:${this.source}`;
    }
    eq(other: HtmlBlockWidget) {
      return (
        other.source === this.source &&
        other.below === this.below &&
        other.rawSource === this.rawSource
      );
    }
    updateDOM(dom: HTMLElement, _view: EditorView, _from: unknown) {
      if (dom.dataset.htmlBelow !== String(this.below)) return false;
      updateWrap(dom, this.source, this.rawSource);
      return true;
    }
    toDOM(view: EditorView) {
      const wrap = document.createElement("div");
      wrap.className = this.below ? "cm-md-html-block cm-md-html-below" : "cm-md-html-block";
      wrap.dataset.htmlBelow = String(this.below);
      attachWidgetEvents(wrap, view);
      updateWrap(wrap, this.source, this.rawSource);
      if (this.below) {
        // 进入编辑态：等源码行挂好后，让下方卡片从源码区顶部滑回原位（高度平滑展开）
        if (this.enter && !this.enterPlayed) {
          this.enterPlayed = true;
          queueMicrotask(() => {
            if (wrap.isConnected) playEnterMotion(wrap, view);
          });
        }
      } else {
        // 退出编辑态：旧编辑态卡片在本次更新的 destroy() 里记录高度，微任务里取出后平滑收起
        const key = this.motionKey();
        queueMicrotask(() => {
          if (!wrap.isConnected) return;
          const from = takeActiveHeight(key);
          if (from == null) return;
          playExitMotion(wrap, view, from);
        });
      }
      return wrap;
    }
    destroy(dom: HTMLElement) {
      if (this.below) rememberActiveBlock(this.motionKey(), dom);
    }
    /** 允许点击渲染区域把光标放进源码（非编辑态点击后进入编辑态） */
    ignoreEvent() {
      return false;
    }
  }

  function computeActive(blocks: HtmlRegion[], state: EditorState): boolean[] {
    return blocks.map((block) =>
      state.selection.ranges.some((r) =>
        r.empty ? r.from > block.from && r.from < block.to : r.from < block.to && r.to > block.from,
      ),
    );
  }

  function sameActive(a: boolean[], b: boolean[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function computeEntering(active: boolean[], previous: boolean[]): boolean[] {
    return active.map((a, i) => a && !previous[i]);
  }

  function buildDeco(
    blocks: HtmlRegion[],
    active: boolean[],
    entering: boolean[] = [],
  ): DecorationSet {
    const out: Range<Decoration>[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (active[i]) {
        // 编辑态：源码保留在上方可编辑，渲染结果继续显示在下方
        out.push(Decoration.mark({ class: "cm-md-source" }).range(b.from, b.to));
        out.push(
          Decoration.widget({
            widget: new HtmlBlockWidget(b.source, true, entering[i] === true, b.rawSource),
            block: true,
            side: 1,
          }).range(b.to),
        );
      } else {
        out.push(
          Decoration.replace({
            block: true,
            widget: new HtmlBlockWidget(b.source, false, false, b.rawSource),
          }).range(b.from, b.to),
        );
      }
    }
    return Decoration.set(out, true);
  }

  function rebuild(
    blocks: HtmlRegion[],
    state: EditorState,
    active = computeActive(blocks, state),
    entering: boolean[] = [],
  ): HtmlState {
    return { blocks, deco: buildDeco(blocks, active, entering), active };
  }

  function scan(state: EditorState): HtmlState {
    const blocks = htmlRegionsOf(state);
    return rebuild(blocks, state);
  }

  htmlField = StateField.define<HtmlState>({
    create: (state) => scan(state),
    update(value, tr) {
      if (tr.docChanged) {
        const changes: Array<{ fromA: number; toA: number; structural: boolean }> = [];
        tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
          const inserted = tr.newDoc.sliceString(fromB, toB);
          const removed = tr.startState.sliceDoc(fromA, toA);
          changes.push({
            fromA,
            toA,
            structural: /[<>]/.test(inserted) || /[<>]/.test(removed),
          });
        });

        // 纯文本编辑完全落在已有区域内部：不重扫全文，只按映射后的范围重取源码并原地更新 widget
        const pureInside =
          changes.length > 0 &&
          changes.every((c) => !c.structural) &&
          changes.every((c) =>
            value.blocks.some((b) =>
              c.fromA === c.toA
                ? c.fromA > b.from && c.fromA < b.to
                : c.fromA >= b.from && c.toA <= b.to && !(c.fromA === b.from && c.toA === b.to),
            ),
          );
        if (pureInside) {
          const blocks: HtmlRegion[] = [];
          for (const b of value.blocks) {
            const from = tr.changes.mapPos(b.from, 1);
            const to = tr.changes.mapPos(b.to, -1);
            if (to <= from) continue;
            const rawSource = tr.newDoc.sliceString(from, to);
            blocks.push({
              ...b,
              from,
              to,
              rawSource,
              source: cleanHtmlSource(rawSource),
            });
          }
          const active = computeActive(blocks, tr.state);
          return rebuild(blocks, tr.state, active, computeEntering(active, value.active));
        }

        let touched = false;
        let mayAdd = false;
        const lineStartsHtmlTag = (text: string) => /^\s*<\/?[a-zA-Z!]/.test(cleanHtmlSource(text));
        tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
          if (value.blocks.some((b) => fromA <= b.to + 2 && toA >= b.from - 2)) touched = true;
          if (toB > fromB) {
            const text = tr.newDoc.sliceString(fromB, toB);
            if (text.split("\n").some((line) => lineStartsHtmlTag(line))) mayAdd = true;
          }
          const line = tr.newDoc.lineAt(Math.min(fromB, tr.newDoc.length));
          if (lineStartsHtmlTag(line.text)) mayAdd = true;
        });
        if (touched || mayAdd) return scan(tr.state);
        const blocks = value.blocks
          .map((b) => {
            const from = tr.changes.mapPos(b.from, 1);
            const to = tr.changes.mapPos(b.to, -1);
            if (to <= from) return null;
            const rawSource = tr.newDoc.sliceString(from, to);
            return { ...b, from, to, rawSource, source: cleanHtmlSource(rawSource) };
          })
          .filter((b): b is HtmlRegion => b !== null);
        const active = computeActive(blocks, tr.state);
        if (sameActive(active, value.active)) {
          return { blocks, deco: value.deco.map(tr.changes), active };
        }
        return rebuild(blocks, tr.state, active, computeEntering(active, value.active));
      }

      const active = computeActive(value.blocks, tr.state);
      if (sameActive(active, value.active)) return value;
      return {
        blocks: value.blocks,
        deco: buildDeco(value.blocks, active, computeEntering(active, value.active)),
        active,
      };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });

  return htmlField;
}
