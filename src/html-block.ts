/**
 * HTML 区块渲染（README 头部常见的居中徽章 / 链接 / 标题等）
 *
 * 背景：CommonMark 会把 `<div align="center">`、`<h1>`、`<p>` 等按空行拆成多个相邻
 * HTMLBlock；只按单行逐个处理时，跨空行的标签无法闭合，整块只能当源码显示。
 *
 * 设计：
 * 1. 将顶层连续的 HTMLBlock（中间只隔空行）合并为一个「HTML 区域」，整块渲染；
 *    含 `<svg>` 的块留给 svgField，单行独立 `<img>` 留给 live-preview 的 ImageWidget，
 *    避免多个 decoration 重叠。
 * 2. 安全：不使用 innerHTML，而是用 DOMParser 解析后按标签 / 属性白名单重新创建 DOM
 *    （脚本、样式、表单控件等危险标签整棵丢弃，未知包装标签只保留安全子节点；
 *    事件属性、style/class/id、srcset 一律不复制），只允许 http(s)/mailto 外链与
 *    `#anchor` 文内锚点，图片相对地址交给宿主 resolveImageSrc。
 * 3. 交互：非编辑态整块替换为渲染后的 HTML widget；光标严格进入区域内部或以选区
 *    覆盖区域时，上方保留源码可编辑、下方继续渲染；点击渲染区域也会把光标放进区域。
 *    文档边界处的初始光标（如打开文件时光标在 0）不会误激活区域，首屏保持渲染态。
 * 4. 文档真值不变：只读取源码生成 decoration，所有编辑仍写回 Markdown 字符串。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { parseAnchorHref, resolveAnchor } from "./anchors";
import {
  playEnterMotion,
  playExitMotion,
  rememberActiveBlock,
  takeActiveHeight,
} from "./block-motion";
import { type EditorHost, isSafeLink, openExternalLink } from "./host";

/** 允许渲染的 HTML 标签：覆盖 README 常见的排版 / 徽章 / 表格 / 折叠块 */
const ALLOWED_TAGS = [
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
];

/** 允许保留的属性：不包含 style / class / id / srcset / 事件属性 */
const ALLOWED_ATTR = [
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
];

const ALLOWED_TAG_SET = new Set(ALLOWED_TAGS);
const ALLOWED_ATTR_SET = new Set(ALLOWED_ATTR);
const VOID_TAGS = new Set(["br", "hr", "img"]);

/** 这些标签连同其内容一起丢弃（即便不在白名单里，也不能把脚本 / 样式文本当正文显示） */
const DROP_CONTENT_TAGS = new Set([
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
  "audio",
  "video",
  "source",
  "track",
  "canvas",
  "xmp",
  "plaintext",
  "listing",
  "noembed",
  "noframes",
]);

/** 去掉空白/控制字符后判断危险协议，防止用换行拆分 `java\nscript:` 绕过 */
function hasDangerousUrlProtocol(value: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 需要剔除控制字符检测拆分协议
  const compact = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  return (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("data:text/html")
  );
}

function isAllowedHref(raw: string): boolean {
  const href = raw.trim();
  if (!href) return false;
  if (parseAnchorHref(href) !== null) return href.length > 1;
  return isSafeLink(href) && !hasDangerousUrlProtocol(href);
}

function isAllowedSrc(raw: string): boolean {
  const src = raw.trim();
  if (!src) return false;
  return !hasDangerousUrlProtocol(src);
}

function copyAllowedAttributes(source: Element, target: Element): void {
  for (const attr of Array.from(source.attributes)) {
    const name = attr.name.toLowerCase();
    if (!ALLOWED_ATTR_SET.has(name)) continue;
    if (name === "href" && !isAllowedHref(attr.value)) continue;
    if (name === "src" && !isAllowedSrc(attr.value)) continue;
    target.setAttribute(name, attr.value);
  }
}

function appendSanitizedChildren(source: Element, target: Element): void {
  for (const node of Array.from(source.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      target.appendChild(document.createTextNode(node.nodeValue ?? ""));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    if (DROP_CONTENT_TAGS.has(tag)) continue;
    // 未在白名单里的普通包装标签（section / article 等）保留安全子节点
    if (!ALLOWED_TAG_SET.has(tag)) {
      appendSanitizedChildren(el, target);
      continue;
    }
    const out = document.createElement(tag);
    copyAllowedAttributes(el, out);
    if (!VOID_TAGS.has(tag)) appendSanitizedChildren(el, out);
    target.appendChild(out);
  }
}

/**
 * 用 DOMParser 惰性解析并按白名单重建 DOM；返回一个容器元素，
 * 内容为空时表示源码没有可安全渲染的 HTML。
 */
export function sanitizeHtmlDom(source: string): HTMLElement {
  const container = document.createElement("div");
  let parsed: Document;
  try {
    parsed = new DOMParser().parseFromString(source, "text/html");
  } catch {
    return container;
  }
  if (parsed.body) appendSanitizedChildren(parsed.body, container);
  return container;
}

export interface HtmlBlockInfo {
  /** 首行行首 */
  from: number;
  /** 末行行尾 */
  to: number;
  /** 区域完整源码（含空行） */
  source: string;
}

/** 单行独立 `<img>` 由 live-preview.ts 的 ImageWidget 处理 */
function isStandaloneImage(raw: string): boolean {
  const trimmed = raw.trim();
  return /^<\s*img\b/i.test(trimmed) && />$/.test(trimmed);
}

/** 跨空行的容器标签（如 `<details>` 内含 Markdown 正文）在当前区域里不闭合时保持源码显示 */
const CONTAINER_TAGS = ["div", "details", "table", "ul", "ol", "blockquote"];

function hasBalancedContainers(source: string): boolean {
  for (const tag of CONTAINER_TAGS) {
    const opens = (source.match(new RegExp(`<${tag}\\b[^>]*>`, "gi")) ?? []).filter(
      (open) => !/\/>\s*$/.test(open),
    ).length;
    const closes = (source.match(new RegExp(`</${tag}\\s*>`, "gi")) ?? []).length;
    if (opens !== closes) return false;
  }
  return true;
}

/** 扫描顶层连续 HTMLBlock（空行分隔也算同一区域）；含内联 SVG 的块交给 svgField */
export function collectHtmlGroups(state: EditorState): HtmlBlockInfo[] {
  const doc = state.doc;
  const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state);
  const blocks: HtmlBlockInfo[] = [];

  interface Piece {
    from: number;
    to: number;
    raw: string;
  }
  let run: Piece[] = [];

  const flush = () => {
    if (run.length === 0) return;
    const first = run[0];
    const last = run[run.length - 1];
    const from = doc.lineAt(first.from).from;
    const to = doc.lineAt(Math.max(last.from, last.to - 1)).to;
    const singleLine =
      doc.lineAt(first.from).number === doc.lineAt(Math.max(first.from, first.to - 1)).number;
    if (run.length === 1 && singleLine && isStandaloneImage(first.raw)) {
      run = [];
      return;
    }
    const source = doc.sliceString(from, to);
    if (to > from && hasBalancedContainers(source)) blocks.push({ from, to, source });
    run = [];
  };

  const root = tree.topNode;
  for (let ch = root.firstChild; ch; ch = ch.nextSibling) {
    if (ch.type.name !== "HTMLBlock") {
      flush();
      continue;
    }
    const raw = state.sliceDoc(ch.from, ch.to);
    // 含 `<svg>` 的块（以及混合区域中的该块）由 svgField 单独渲染，避免 block decoration 重叠
    if (/<svg\b/i.test(raw)) {
      flush();
      continue;
    }
    if (run.length > 0) {
      const prev = run[run.length - 1];
      if (state.sliceDoc(prev.to, ch.from).trim() !== "") flush();
    }
    run.push({ from: ch.from, to: ch.to, raw });
  }
  flush();
  blocks.sort((a, b) => a.from - b.from || a.to - b.to);
  return blocks;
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

/** 对白名单重建后的 DOM 做宿主相关处理：图片资源解析、链接提示与标注 */
function decorateHtmlContent(root: HTMLElement, host: EditorHost): void {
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
    // 与 Markdown 引用图片一致：SVG 图片在暗色主题下由 CSS 滤镜反转
    if (/\.svg(?:[?#]|$)/i.test(resolved) || /^data:image\/svg\+xml/i.test(resolved)) {
      img.classList.add("cm-md-image-svg");
    }
  }
  for (const a of Array.from(root.querySelectorAll("a"))) {
    const href = (a.getAttribute("href") ?? "").trim();
    if (!href) {
      a.removeAttribute("href");
      continue;
    }
    if (parseAnchorHref(href) !== null) {
      a.classList.add("cm-md-html-link");
      a.setAttribute("title", `跳转到 ${href}`);
    } else if (isSafeLink(href)) {
      a.classList.add("cm-md-html-link");
      a.setAttribute("title", "Ctrl/Cmd + 点击打开链接");
    } else {
      a.removeAttribute("href");
    }
  }
}

export interface CreateHtmlFieldOptions {
  host?: EditorHost;
}

export function createHtmlField(options: CreateHtmlFieldOptions = {}) {
  const host: EditorHost = options.host ?? {};

  const renderInto = (wrap: HTMLElement, source: string) => {
    const sanitized = sanitizeHtmlDom(source);
    const hasContent =
      sanitized.children.length > 0 || (sanitized.textContent?.trim().length ?? 0) > 0;
    if (!hasContent) {
      wrap.textContent = source;
      wrap.classList.add("cm-md-html-fallback");
      wrap.title = "HTML 内容为空或已被安全策略过滤";
      return;
    }
    decorateHtmlContent(sanitized, host);
    wrap.replaceChildren(...Array.from(sanitized.childNodes));
  };

  interface HtmlState {
    blocks: HtmlBlockInfo[];
    deco: DecorationSet;
    active: boolean[];
  }

  let htmlField: StateField<HtmlState>;

  const attachWidgetEvents = (wrap: HTMLElement, view: EditorView, widget: HtmlBlockWidget) => {
    const currentState = (): HtmlState | null => {
      try {
        return view.state.field(htmlField, false) ?? null;
      } catch {
        return null;
      }
    };

    const insideBlock = (block: HtmlBlockInfo) =>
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
      // 渲染态：点击任意位置把光标放进 HTML 区域内部，进入「源码在上、渲染在下」的编辑态
      const state = currentState();
      const blocks = state?.blocks.filter((b) => b.source === widget.source) ?? [];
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
      if (insideBlock(best)) return;
      // 严格落在区域内部（文档首尾边界不误激活）
      const targetPos = best.to - best.from > 1 ? Math.min(best.from + 1, best.to - 1) : best.from;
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
    ) {
      super();
    }
    private enterPlayed = false;
    private motionKey() {
      return `html:${this.source}`;
    }
    eq(other: HtmlBlockWidget) {
      return other.source === this.source && other.below === this.below;
    }
    toDOM(view: EditorView) {
      const wrap = document.createElement("div");
      wrap.className = this.below ? "cm-md-html-block cm-md-html-below" : "cm-md-html-block";
      attachWidgetEvents(wrap, view, this);
      renderInto(wrap, this.source);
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

  function computeActive(blocks: HtmlBlockInfo[], state: EditorState): boolean[] {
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
    blocks: HtmlBlockInfo[],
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
            widget: new HtmlBlockWidget(b.source, true, entering[i] === true),
            block: true,
            side: 1,
          }).range(b.to),
        );
      } else {
        out.push(
          Decoration.replace({
            block: true,
            widget: new HtmlBlockWidget(b.source),
          }).range(b.from, b.to),
        );
      }
    }
    return Decoration.set(out, true);
  }

  function rebuild(
    blocks: HtmlBlockInfo[],
    state: EditorState,
    active = computeActive(blocks, state),
    entering: boolean[] = [],
  ): HtmlState {
    return { blocks, deco: buildDeco(blocks, active, entering), active };
  }

  function scan(state: EditorState): HtmlState {
    const blocks = collectHtmlGroups(state);
    return rebuild(blocks, state);
  }

  htmlField = StateField.define<HtmlState>({
    create: (state) => scan(state),
    update(value, tr) {
      if (tr.docChanged) {
        let touched = false;
        let mayAdd = false;
        tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
          if (value.blocks.some((b) => fromA <= b.to + 2 && toA >= b.from - 2)) touched = true;
          if (toB > fromB) {
            const text = tr.newDoc.sliceString(fromB, toB);
            if (/<[a-zA-Z/!]/.test(text)) mayAdd = true;
          }
          const line = tr.newDoc.lineAt(Math.min(fromB, tr.newDoc.length));
          if (/<[a-zA-Z/!]/.test(line.text)) mayAdd = true;
        });
        if (touched || mayAdd) return scan(tr.state);
        const blocks = value.blocks
          .map((b) => ({
            ...b,
            from: tr.changes.mapPos(b.from, 1),
            to: tr.changes.mapPos(b.to, -1),
          }))
          .filter((b) => b.to > b.from);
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
