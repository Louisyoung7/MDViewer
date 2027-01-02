/**
 * Live Preview 内核
 *
 * 设计原则（也是性能与手感的关键）：
 * 1. 文档真值永远是纯 Markdown 字符串，decoration 只是视图层，不写回 doc。
 *    因此不存在 ProseMirror 那种 AST↔文本 转换带来的格式漂移或回环延迟。
 * 2. 只遍历 view.visibleRanges（视口内的行）。10 万行文档也只处理屏幕上那几十行，
 *    这是「点击/输入不卡顿」的根本原因。
 * 3. 光标/选区所在的行（块标记）或所在节点（行内标记）视为 active，露出源码；
 *    离开即隐藏。一次 dispatch 内完成 decoration 重建，与光标移动同帧，无闪烁。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  type Range,
  StateField,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { headingAnchorsOf, parseAnchorHref, resolveAnchor } from "./anchors";
import { resolveAutolinkHref } from "./autolink";
import {
  playEnterMotion,
  playExitMotion,
  rememberActiveBlock,
  takeActiveHeight,
} from "./block-motion";
import {
  CodeBlockToolsWidget,
  codeBlockSettingsOf,
  codeContentRange,
  findCodeBlockAt,
  isMermaidLanguage,
  parseCodeBlock,
} from "./code-block";
import { copyTextToClipboard, type EditorHost, isSafeLink, openExternalLink } from "./host";
import {
  findInlineHtmlLinkAt,
  type HtmlImageDims,
  type InlineHtmlTag,
  pairInlineHtmlTags,
  parseHtmlImgAttrs,
  parseHtmlImgTag,
  parseHtmlTag,
  parseInlineHtmlTag,
} from "./html-inline";
import { ATOMIC_INLINE_TAGS, INLINE_HTML_RENDER_MAP, isAllowedSrc } from "./html-policy";
import {
  findInlineMathInLine,
  type InlineMathMatch,
  isMathBlockHeading,
  MathWidget,
  mathBlocksOf,
} from "./math";
import { isMermaidBlockActive, mermaidBlocksOf } from "./mermaid";
import { createPreviewButton } from "./preview-window";
import {
  cellRenderedText,
  deleteTable,
  mountTableHandles,
  parseTableBlock,
  refreshTablesEffect,
  renderTableInline,
  updateEditingTableDom,
} from "./table";

const hide = Decoration.replace({});
const mark = (cls: string) => Decoration.mark({ class: cls });
const lineDeco = (cls: string) => Decoration.line({ class: cls });

/** 标题右侧的锚点按钮：悬停标题时显示，点击复制 `#slug` 到剪贴板 */
class HeadingAnchorWidget extends WidgetType {
  constructor(
    readonly slug: string,
    readonly host: EditorHost,
  ) {
    super();
  }
  eq(other: HeadingAnchorWidget) {
    return other.slug === this.slug;
  }
  toDOM() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cm-md-anchor";
    btn.title = `复制链接 #${this.slug}`;
    btn.setAttribute("aria-label", `复制锚点链接 #${this.slug}`);
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>' +
      '<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ok = await copyTextToClipboard(`#${this.slug}`, this.host);
      this.host.notify?.(ok ? `已复制锚点链接 #${this.slug}` : "复制失败");
    });
    return btn;
  }
  ignoreEvent() {
    return true;
  }
}

/** 引用图片是否指向 SVG（`.svg` 路径、带查询/锚点的 `.svg` 或 `data:image/svg+xml`） */
function isSvgImageSource(...sources: string[]): boolean {
  return sources.some((source) => {
    const v = source.trim().toLowerCase();
    if (v.startsWith("data:image/svg+xml")) return true;
    return v.replace(/[?#].*$/, "").endsWith(".svg");
  });
}

/**
 * 激活态下的引用图片：源码保持可见可编辑，同时继续显示图片。
 * 引用独占一行时给 widget 加下方块级样式（源码在上、图片在下）；
 * 混排在文字中时图片紧跟引用语法之后。
 * 注意：ViewPlugin 不允许 block widget，因此这里用 inline widget + CSS block 样式实现。
 */
function activeImageDecoration(
  doc: EditorState["doc"],
  from: number,
  to: number,
  alt: string,
  src: string,
  title: string,
  prevSelection: EditorSelection | null = null,
  dims: HtmlImageDims | null = null,
): Range<Decoration> {
  const line = doc.lineAt(from);
  const before = line.text.slice(0, from - line.from);
  const after = line.text.slice(Math.min(to, line.to) - line.from);
  const below = before.trim() === "" && after.trim() === "";
  // 只在刚进入编辑态、且图片独占一行（有下方块高度变化）时播放入场过渡
  const entering = below && prevSelection !== null && !touches(prevSelection, from, to);
  return Decoration.widget({
    widget: new ImageWidget(alt, src, title, below, entering, dims),
    side: 1,
  }).range(to);
}

/** 解析 `![alt](src "title")`，失败返回 null（保持源码展示） */
function parseImageSyntax(raw: string): { alt: string; src: string; title: string } | null {
  if (!raw.startsWith("![") || !raw.endsWith(")")) return null;
  const close = raw.indexOf("](");
  if (close === -1) return null;
  const alt = raw.slice(2, close).replace(/\\([\\[\]])/g, "$1");
  let rest = raw.slice(close + 2, -1).trim();
  let src = "";
  let title = "";
  if (rest.startsWith("<")) {
    const gt = rest.indexOf(">");
    if (gt === -1) return null;
    src = rest.slice(1, gt);
    rest = rest.slice(gt + 1).trim();
  } else {
    const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(rest);
    if (!m) return null;
    src = m[1];
    rest = (m[2] ?? "").trim();
  }
  if (!src) return null;
  if (rest) title = rest.replace(/^["']|["']$/g, "");
  return { alt, src, title };
}

/** 解析 HTML <img> 标签属性并保留宽高 / 对齐（单行独立标签与行内标签共用） */
function htmlImageDimsOf(attrs: HtmlImageDims): HtmlImageDims | null {
  if (!attrs.width && !attrs.height && !attrs.align) return null;
  return { width: attrs.width, height: attrs.height, align: attrs.align };
}

/** 行内图片 widget：懒加载、失败回退为替代文字 */
class ImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly src: string,
    readonly title: string,
    readonly below = false,
    /** 刚从渲染态进入编辑态：仅这一次播放入场过渡 */
    readonly enter = false,
    /** HTML <img> 的宽高与对齐（Markdown 图片为 null） */
    readonly dims: HtmlImageDims | null = null,
  ) {
    super();
  }
  private enterPlayed = false;
  private motionKey() {
    return `image:${this.src}\u0000${this.alt}\u0000${this.title}`;
  }
  private sameDims(other: HtmlImageDims | null): boolean {
    if (!other || !this.dims) return other === this.dims;
    return (
      other.width === this.dims.width &&
      other.height === this.dims.height &&
      other.align === this.dims.align
    );
  }
  eq(other: ImageWidget) {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.title === this.title &&
      other.below === this.below &&
      this.sameDims(other.dims)
    );
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = this.below ? "cm-md-image-wrap cm-md-image-below" : "cm-md-image-wrap";
    const img = document.createElement("img");
    // 引用的 SVG 走 <img> 加载，浏览器视为独立文档，父页面无法改写其内部颜色；
    // 打标记后由暗色主题 CSS 滤镜反转，解决黑线白底图在暗色背景不可见的问题。
    img.className = isSvgImageSource(this.src) ? "cm-md-image cm-md-image-svg" : "cm-md-image";
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";
    img.decoding = "async";
    if (this.title) img.title = this.title;
    if (this.dims) {
      const { width, height, align } = this.dims;
      if (width) img.style.width = width;
      if (height) img.style.height = height;
      else if (width) img.style.height = "auto";
      if (!this.below && align) {
        if (align === "left" || align === "right" || align === "center") {
          wrap.classList.add(`cm-md-image-align-${align}`);
        } else {
          wrap.style.verticalAlign = align;
        }
      }
    }
    const fallback = document.createElement("span");
    fallback.className = "cm-md-image-fallback";
    fallback.hidden = true;
    fallback.textContent = `[图片加载失败：${this.alt || this.src}]`;
    const previewBtn = isSvgImageSource(this.src)
      ? createPreviewButton(() => {
          const rect = img.getBoundingClientRect();
          const width = img.naturalWidth || Math.round(rect.width) || 600;
          const height = img.naturalHeight || Math.round(rect.height) || 400;
          const clone = document.createElement("img");
          clone.className = "cm-md-image-svg";
          clone.src = this.src;
          clone.alt = this.alt;
          return {
            kind: "image",
            title: "SVG 图片预览",
            subtitle: this.alt || undefined,
            graphic: clone,
            width,
            height,
          };
        })
      : null;
    img.addEventListener("error", () => {
      img.hidden = true;
      fallback.hidden = false;
      if (previewBtn) previewBtn.hidden = true;
    });
    wrap.append(img, fallback);
    if (previewBtn) wrap.appendChild(previewBtn);
    if (this.below) {
      // 进入编辑态：图片与源码源在同一行，卡片从源码行顶部滑回原位（高度平滑展开）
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
  /** 允许点击图片后把光标放进源码（露出 Markdown 语法） */
  ignoreEvent() {
    return false;
  }
}

/** 行内 `<br>`：渲染为真正的换行元素，并告知 CM 该 widget 引入一个换行 */
class HtmlBrWidget extends WidgetType {
  eq() {
    return true;
  }
  get lineBreaks() {
    return 1;
  }
  toDOM() {
    const br = document.createElement("br");
    br.className = "cm-md-html-br";
    return br;
  }
  ignoreEvent() {
    return false;
  }
}

/** 行内 `<wbr>`：可选断行点 */
class HtmlWbrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const wbr = document.createElement("wbr");
    wbr.className = "cm-md-html-wbr";
    return wbr;
  }
  ignoreEvent() {
    return false;
  }
}

/**
 * 表格 widget：把整个 markdown 表格块渲染成真正的 HTML <table>（只读态）。
 * 光标进入该块时由外层逻辑露出源码，因此不损失编辑能力。
 */
class TableWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly rows: string[][],
    readonly aligns: ("left" | "center" | "right")[],
  ) {
    super();
  }
  eq(other: TableWidget) {
    return (
      JSON.stringify(other.rows) === JSON.stringify(this.rows) &&
      JSON.stringify(other.aligns) === JSON.stringify(this.aligns)
    );
  }
  /**
   * 内容变化（单元格编辑逐次输入 / 撤销重做）时，若旧 DOM 正在被就地编辑则原地更新
   * 其它单元格并保留编辑框节点；否则返回 false 让 CodeMirror 重建 DOM。
   */
  updateDOM(dom: HTMLElement, view: EditorView) {
    return updateEditingTableDom(dom, view, this.from, this.rows, this.aligns);
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap";
    // 悬停出现的整表删除按钮：行列 / 对齐操作已由列握柄与行握柄菜单承担，这里只保留删除整表
    const tools = document.createElement("div");
    tools.className = "cm-md-table-tools";
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "cm-md-table-tools-btn cm-md-table-delete-btn";
    deleteBtn.title = "删除整个表格";
    deleteBtn.setAttribute("aria-label", deleteBtn.title);
    const trash = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    trash.setAttribute("viewBox", "0 0 16 16");
    trash.setAttribute("width", "14");
    trash.setAttribute("height", "14");
    trash.setAttribute("fill", "none");
    trash.setAttribute("stroke", "currentColor");
    trash.setAttribute("stroke-width", "1.5");
    trash.setAttribute("stroke-linecap", "round");
    trash.setAttribute("stroke-linejoin", "round");
    trash.setAttribute("aria-hidden", "true");
    for (const d of ["M3 5h10", "M6 5V3h4v2", "M5 5l.5 8h5L11 5", "M6.5 7.5v3", "M9.5 7.5v3"]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      trash.appendChild(path);
    }
    deleteBtn.appendChild(trash);
    deleteBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    deleteBtn.addEventListener("mousedown", (e) => e.preventDefault());
    deleteBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      deleteTable(view, table);
    });
    tools.appendChild(deleteBtn);
    wrap.appendChild(tools);

    const table = document.createElement("table");
    table.className = "cm-md-table";
    // 列数以全表最大值为准（与 parseTableModel.columns 一致）：
    // 缺格的行补空 <td>（GFM 规范），否则缺格行整行视觉错位
    const colCount = this.rows.reduce((n, r) => Math.max(n, r.length), 0);
    this.rows.forEach((cells, ri) => {
      const tr = document.createElement("tr");
      for (let ci = 0; ci < colCount; ci++) {
        const el = document.createElement(ri === 0 ? "th" : "td");
        // tableClickHandler 用行列索引把点击映射到源码单元格
        el.dataset.row = String(ri);
        el.dataset.col = String(ci);
        const cellText = (cells[ci] ?? "").trim();
        renderTableInline(el, cellText);
        // 记录初始渲染文本，updateDOM 逐格增量时据此跳过未变化的格
        cellRenderedText.set(el, cellText);
        // 悬停表头 / 行首出现的握柄：点击直接打开该列 / 该行的操作菜单
        mountTableHandles(el, view, table, ri, ci);
        const align = this.aligns[ci];
        if (align) el.style.textAlign = align;
        tr.appendChild(el);
      }
      table.appendChild(tr);
    });
    wrap.appendChild(table);
    return wrap;
  }
  /** 必须返回 false：返回 true 会让 CM 在 eventBelongsToEditor 里丢掉 mousedown，点击处理器收不到 */
  ignoreEvent() {
    return false;
  }
}

/** 无序列表的 "-" 在非编辑态渲染成圆点（Obsidian / Typora 观感） */
class BulletWidget extends WidgetType {
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-bullet";
    span.textContent = "•";
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

/** 任务列表复选框 widget，可点击切换 [ ] / [x] */
class TaskCheckbox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }
  eq(other: TaskCheckbox) {
    return other.checked === this.checked && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-checkbox";
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("change", () => {
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: box.checked ? "[x]" : "[ ]" },
      });
    });
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

/** 从 [from,to] 中挖掉公式等替换区间，返回剩余的普通文本段（避免 mark 与 replace 重叠） */
function subtractRanges(
  from: number,
  to: number,
  exclusions: Array<[number, number]>,
): Array<[number, number]> {
  let segments: Array<[number, number]> = [[from, to]];
  for (const [x, y] of exclusions) {
    const next: Array<[number, number]> = [];
    for (const [a, b] of segments) {
      if (y <= a || x >= b) {
        next.push([a, b]);
        continue;
      }
      if (x > a) next.push([a, Math.min(x, b)]);
      if (y < b) next.push([Math.max(y, a), b]);
    }
    segments = next;
  }
  return segments.filter(([a, b]) => b > a);
}

/** 选区是否与 [from,to] 相交（含空光标落在区间内） */
function touches(sel: EditorSelection, from: number, to: number): boolean {
  for (const r of sel.ranges) {
    if (r.from < to && r.to > from) return true;
    if (r.empty && r.from >= from && r.from <= to) return true;
  }
  return false;
}

/**
 * 需要「隐藏」的块级标记（光标在该行则显示）。
 * 注意：ListMark（- / 1.）刻意不在此列 —— 列表符号要始终可见，只做弱化样式，
 * 否则用户失去列表层级感。TaskMarker 同理保留，用 widget 渲染成复选框。
 */
const BLOCK_MARKS = new Set(["HeaderMark", "QuoteMark"]);
const INLINE_MARKS = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "SubscriptMark",
  "SuperscriptMark",
  "LinkMark",
]);
/**
 * 带定界标记的行内节点 -> 标记节点名。
 * 公式内容对 Markdown 解析器只是普通文本，其中的 "*" 可能被误配成强调标记：
 * $x^*$ 的两个 "*" 会配成一对，把两个公式之间整段套上斜体。
 */
const DELIMITED_NODES: Record<string, string> = {
  Emphasis: "EmphasisMark",
  StrongEmphasis: "EmphasisMark",
  Strikethrough: "StrikethroughMark",
  Subscript: "SubscriptMark",
  Superscript: "SuperscriptMark",
};

/** 行内容样式：节点名 -> CSS class */
const CONTENT_STYLE: Record<string, string> = {
  StrongEmphasis: "cm-md-strong",
  Emphasis: "cm-md-em",
  Strikethrough: "cm-md-strike",
  InlineCode: "cm-md-inline-code",
  Link: "cm-md-link",
  Subscript: "cm-md-sub",
  Superscript: "cm-md-sup",
};

/**
 * 行内 HTML 标签的解析与配对统一在 html-inline.ts（与表格单元格共用）。
 * 这里保留导出以兼容既有调用方与单测。
 */
export { type InlineHtmlTag, pairInlineHtmlTags, parseInlineHtmlTag };

/** 这些语法节点内部的 `$` 不解析为行内公式（代码、URL、HTML） */
const SKIP_INLINE_MATH = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "URL",
  "Autolink",
  "Comment",
]);

/** 跨过公式边界的容器节点：自身不产生与公式冲突的 mark，需要继续遍历其子节点 */
const MATH_CONTAINER_NODES = new Set([
  "Document",
  "Paragraph",
  "Blockquote",
  "BulletList",
  "OrderedList",
  "ListItem",
  "Table",
  "TableHeader",
  "TableRow",
  "TableCell",
  "Task",
]);

/** 解析表格语法树：返回行（首行为表头）、每列对齐方式与实际表格区间；拆分规则与行列命令共用（src/table.ts） */
function parseTable(
  state: EditorState,
  node: SyntaxNode,
): { rows: string[][]; aligns: ("left" | "center" | "right")[]; from: number; to: number } {
  return parseTableBlock(state, node);
}

/** 从语法树节点中取出链接目标 URL */
function linkUrlOf(state: EditorState, node: SyntaxNode): string | null {
  for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
    if (ch.name === "URL") {
      return state.sliceDoc(ch.from, ch.to).trim().replace(/^</, "").replace(/>$/, "");
    }
  }
  const raw = state.sliceDoc(node.from, node.to);
  const m = /\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(raw);
  return m ? m[1].trim() : null;
}

interface LinkTarget {
  url: string;
  from: number;
  to: number;
}

/** 光标位置的祖先链里是否有可打开的链接（含自动链接） */
export function findLinkAt(state: EditorState, pos: number): LinkTarget | null {
  const node = syntaxTree(state).resolveInner(pos, -1);
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === "Image") return null;
    if (n.name === "Link") {
      const url = linkUrlOf(state, n);
      return url ? { url, from: n.from, to: n.to } : null;
    }
    if (n.name === "Autolink") {
      let urlNode: SyntaxNode | null = null;
      for (let ch = n.firstChild; ch; ch = ch.nextSibling) {
        if (ch.name === "URL") {
          urlNode = ch;
          break;
        }
      }
      const visible = urlNode
        ? state.sliceDoc(urlNode.from, urlNode.to)
        : state.sliceDoc(n.from, n.to).replace(/^</, "").replace(/>$/, "");
      const url = resolveAutolinkHref(visible);
      if (url && isSafeLink(url)) {
        return { url, from: urlNode?.from ?? n.from, to: urlNode?.to ?? n.to };
      }
      return null;
    }
    if (n.name === "URL") {
      const parentName = n.parent?.name;
      // 链接 / 图片的目标地址不是可见文字，交给祖先 Link 处理或由 Image 返回 null
      if (parentName === "Link" || parentName === "Image") continue;
      const visible = state.sliceDoc(n.from, n.to).trim();
      const url = resolveAutolinkHref(visible);
      if (url && isSafeLink(url)) {
        return { url, from: n.from, to: n.to };
      }
      return null;
    }
  }
  return null;
}

/**
 * 点击坐标是否真的落在链接可见文字上。
 * posAtCoords 在行内空白处会把位置吸附到行首/行尾，整行只有链接时会误判为点中链接；
 * 这里取链接节点实际渲染文字的矩形（宽度随文字长度变化），空白区域不响应跳转。
 */
function isPointOnLinkText(
  view: EditorView,
  from: number,
  to: number,
  x: number,
  y: number,
): boolean {
  try {
    const start = view.domAtPos(from, 1);
    const end = view.domAtPos(to, -1);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return true;
      }
    }
  } catch {
    // 位置映射失败时保守处理：不触发跳转，保留正常光标定位
  }
  return false;
}

/** 跳转到文内锚点：定位光标到标题行并把标题滚动到视口上方；不存在时给出提示 */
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

function buildDecorations(
  view: EditorView,
  host: EditorHost,
  prevSelection: EditorSelection | null = null,
): DecorationSet {
  const { state } = view;
  const sel = state.selection;
  const doc = state.doc;

  // 当前光标覆盖的行 —— 块级标记在这些行保持可见
  const activeLines = new Set<number>();
  for (const r of sel.ranges) {
    activeLines.add(doc.lineAt(r.from).number);
    if (!r.empty) activeLines.add(doc.lineAt(r.to).number);
  }

  const out: Range<Decoration>[] = [];
  // 同一行可能触发多个 line decoration，去重避免 RangeSet 冲突
  const lineClasses = new Map<number, Set<string>>();
  const addLineClass = (lineNo: number, cls: string) => {
    let set = lineClasses.get(lineNo);
    if (!set) {
      set = new Set<string>();
      lineClasses.set(lineNo, set);
    }
    set.add(cls);
  };
  // 行属性（如代码块行号 data-ln）：与 class 分开收集，最后统一落成 line decoration
  const lineAttrs = new Map<number, Record<string, string>>();
  const addLineAttr = (lineNo: number, key: string, value: string) => {
    let attrs = lineAttrs.get(lineNo);
    if (!attrs) {
      attrs = {};
      lineAttrs.set(lineNo, attrs);
    }
    attrs[key] = value;
  };

  const tree = syntaxTree(state);
  const mathBlocks = mathBlocksOf(state);
  const headingAnchors = new Map(headingAnchorsOf(state).map((h) => [h.from, h]));

  for (const { from, to } of view.visibleRanges) {
    // ---- 数学公式：先收集禁止解析 `$` 的范围（代码/URL/块级公式），再扫描可见行的行内公式 ----
    const skipMath: Array<[number, number]> = [];
    tree.iterate({
      from,
      to,
      enter(ref) {
        if (SKIP_INLINE_MATH.has(ref.name)) {
          skipMath.push([ref.from, ref.to]);
          return false;
        }
      },
    });
    for (const b of mathBlocks) {
      if (b.from < to && b.to > from) skipMath.push([b.from, b.to]);
    }

    const mathRanges: Array<[number, number]> = [];
    const firstLine = doc.lineAt(from).number;
    const lastLine = doc.lineAt(Math.max(from, to - 1)).number;
    for (let ln = firstLine; ln <= lastLine; ln++) {
      const line = doc.line(ln);
      if (mathBlocks.some((b) => line.from >= b.from && line.from <= b.to)) continue;
      for (const m of findInlineMathInLine(line.text, line.from, skipMath)) {
        if (m.from < from || m.from >= to) continue;
        mathRanges.push([m.from, m.to]);
        if (!touches(sel, m.from, m.to)) {
          out.push(
            Decoration.replace({
              widget: new MathWidget(m.tex, false, state.sliceDoc(m.from, m.to)),
            }).range(m.from, m.to),
          );
        } else {
          // 行内公式编辑态：露出的 `$...$` 源码统一用源码色
          out.push(mark("cm-md-source").range(m.from, m.to));
        }
      }
    }

    const visibleMath: Array<[number, number]> = [
      ...mathRanges,
      ...mathBlocks
        .filter((b) => b.from < to && b.to > from)
        .map((b) => [b.from, b.to] as [number, number]),
    ];
    const overlapsMath = (a: number, b: number) => visibleMath.some(([x, y]) => a < y && b > x);
    const insideMath = (a: number, b: number) => visibleMath.some(([x, y]) => a >= x && b <= y);

    /** 行内公式区间缓存（按行号）：定界标记所在行可能不在可视区内，需要时补扫一次 */
    const mathRangeCache = new Map<number, InlineMathMatch[]>();
    /** 位置是否落在行内公式内 */
    const inInlineMath = (pos: number): boolean => {
      for (const [a, b] of mathRanges) if (pos >= a && pos < b) return true;
      const lineNo = doc.lineAt(pos).number;
      let ranges = mathRangeCache.get(lineNo);
      if (!ranges) {
        const line = doc.line(lineNo);
        // 块级公式所在行没有行内公式
        ranges = mathBlocks.some((b) => line.from >= b.from && line.from <= b.to)
          ? []
          : findInlineMathInLine(line.text, line.from, skipMath);
        mathRangeCache.set(lineNo, ranges);
      }
      return ranges.some((m) => pos >= m.from && pos < m.to);
    };
    /**
     * 强调类节点的定界标记落在公式内 → 该节点是解析器误配出来的假节点，整段作废。
     * 例如 $x^*=...$ 与 ...=x^*$ 里的两个 "*" 会被配成一对强调，
     * 把两个公式之间的正文错误地渲染成斜体。
     */
    const hasMarkInMath = (node: SyntaxNode): boolean => {
      const markName = DELIMITED_NODES[node.name];
      if (!markName) return false;
      for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
        if (ch.name === markName && inInlineMath(ch.from)) return true;
      }
      return false;
    };

    // 行内 HTML：收集本可见范围内的 HTMLTag 节点与注释区间（稍后统一配对 / 渲染）
    const inlineTags: InlineHtmlTag[] = [];
    const inlineOpaque: Array<[number, number]> = [];

    tree.iterate({
      from,
      to,
      enter(ref) {
        const name = ref.name;
        const nFrom = ref.from;
        const nTo = ref.to;
        if (nFrom === nTo) return;

        // 定界标记落在公式内的强调类节点是解析器误配的假节点：整段不渲染样式
        if (hasMarkInMath(ref.node)) return false;

        // 公式区间内不生成 markdown 修饰，避免与 replace widget 重叠；
        // 跨公式边界的强调 / 链接节点仍继续处理，内容样式按公式区间切段
        if (overlapsMath(nFrom, nTo)) {
          const isContainer =
            MATH_CONTAINER_NODES.has(name) || /^(ATXHeading|SetextHeading)[1-6]$/.test(name);
          if (insideMath(nFrom, nTo)) return false;
          if (!isContainer && !(name in CONTENT_STYLE)) return false;
        }

        // ---- HTML 注释：渲染态隐藏，光标进入所在段落 / 行时露出源码 ----
        if (name === "Comment") {
          inlineOpaque.push([nFrom, nTo]);
          const parent = ref.node.parent;
          const active = parent ? touches(sel, parent.from, parent.to) : touches(sel, nFrom, nTo);
          if (active) out.push(mark("cm-md-source").range(nFrom, nTo));
          else out.push(hide.range(nFrom, nTo));
          return;
        }
        if (name === "CommentBlock") {
          inlineOpaque.push([nFrom, nTo]);
          const first = doc.lineAt(nFrom).number;
          const last = doc.lineAt(Math.max(nFrom, nTo - 1)).number;
          if (first === last) {
            if (activeLines.has(first)) out.push(mark("cm-md-source").range(nFrom, nTo));
            else out.push(hide.range(nFrom, nTo));
          } else {
            // 跨行注释：按行折叠为零高度，避免多行 replace 触发「不能由插件替换换行」
            for (let ln = first; ln <= last; ln++) {
              const line = doc.line(ln);
              if (activeLines.has(ln)) {
                if (line.to > line.from) out.push(mark("cm-md-source").range(line.from, line.to));
              } else {
                addLineClass(ln, "cm-md-comment-hidden");
              }
            }
          }
          return false;
        }

        // ---- 行内 HTML 标签：收集后按父节点配对，统一处理成对 / 原子标签 ----
        if (name === "HTMLTag") {
          const parsed = parseHtmlTag(state.sliceDoc(nFrom, nTo));
          if (parsed) {
            inlineTags.push({ ...parsed, from: nFrom, to: nTo, parent: ref.node.parent });
            inlineOpaque.push([nFrom, nTo]);
          }
          return;
        }

        // ---- HTML 块：单行独立 <img> 渲染为图片（<svg> 块由 svgField 独立处理）----
        if (name === "HTMLBlock") {
          const firstLn = doc.lineAt(nFrom).number;
          const lastLn = doc.lineAt(Math.max(nFrom, nTo - 1)).number;
          if (firstLn === lastLn) {
            const tag = parseHtmlImgTag(state.sliceDoc(nFrom, nTo).trim());
            if (tag) {
              let src = tag.src;
              if (host.resolveImageSrc) src = host.resolveImageSrc(src);
              if (isAllowedSrc(src)) {
                const dims = htmlImageDimsOf(tag);
                if (!touches(sel, nFrom, nTo)) {
                  out.push(
                    Decoration.replace({
                      widget: new ImageWidget(tag.alt, src, tag.title, false, false, dims),
                    }).range(nFrom, nTo),
                  );
                } else {
                  out.push(mark("cm-md-source").range(nFrom, nTo));
                  out.push(
                    activeImageDecoration(
                      doc,
                      nFrom,
                      nTo,
                      tag.alt,
                      src,
                      tag.title,
                      prevSelection,
                      dims,
                    ),
                  );
                }
              }
            }
          }
          return false;
        }

        // ---- 图片：非编辑态整段替换为图片 widget（光标进入范围则露出源码）----
        if (name === "Image") {
          const info = parseImageSyntax(state.sliceDoc(nFrom, nTo));
          if (info) {
            let src = info.src;
            if (host.resolveImageSrc) src = host.resolveImageSrc(src);
            if (!/^\s*javascript:/i.test(src)) {
              if (!touches(sel, nFrom, nTo)) {
                out.push(
                  Decoration.replace({
                    widget: new ImageWidget(info.alt, src, info.title),
                  }).range(nFrom, nTo),
                );
                return false;
              }
              // 编辑态：源码保留并按源码色显示，图片继续显示在源码下方 / 后方
              out.push(mark("cm-md-source").range(nFrom, nTo));
              out.push(
                activeImageDecoration(doc, nFrom, nTo, info.alt, src, info.title, prevSelection),
              );
              return false;
            }
          }
          return;
        }

        // ---- 块级标题 ----
        const hMatch = /^(ATXHeading|SetextHeading)([1-6])$/.exec(name);
        if (hMatch) {
          // 公式块里的 "=" 行被当成 setext 下划线，产生的假标题不套标题样式
          if (isMathBlockHeading(state, mathBlocks, nFrom, nTo)) return;
          const line = doc.lineAt(nFrom);
          addLineClass(line.number, `cm-md-h cm-md-h${hMatch[2]}`);
          const anchor = headingAnchors.get(line.from);
          if (anchor) {
            out.push(
              Decoration.widget({
                widget: new HeadingAnchorWidget(anchor.slug, host),
                side: 1,
              }).range(line.to),
            );
          }
          return;
        }

        // ---- 引用：每行左边框 ----
        if (name === "Blockquote") {
          const first = doc.lineAt(nFrom).number;
          const last = doc.lineAt(Math.max(nFrom, nTo - 1)).number;
          for (let n = first; n <= last; n++) addLineClass(n, "cm-md-quote");
          return;
        }

        // ---- 水平分割线：隐藏 ---，用边框线替代 ----
        if (name === "HorizontalRule") {
          const ln = doc.lineAt(nFrom).number;
          addLineClass(ln, "cm-md-hr");
          if (!activeLines.has(ln)) out.push(hide.range(nFrom, nTo));
          return;
        }

        // ---- 围栏代码块：交给 code-block.ts 的块模型统一处理（语言 / meta / 行号） ----
        // 围栏与 info 全程隐藏（不随光标/选区露出）；起始围栏行改造成代码块头部，
        // 语言徽章与复制按钮放在头部右侧，结束围栏行折叠为零高度。
        if (name === "FencedCode") {
          const blockNode = ref.node;
          const block = parseCodeBlock(state, blockNode);
          // Mermaid 块：非编辑态已由 mermaidField 整块替换为图表 widget，这里不再叠加代码块装饰；
          // 光标进入（active）时显示代码块界面供编辑，图形由 mermaidField 继续渲染在源码下方。
          if (isMermaidLanguage(block.lang)) {
            const lineFrom = doc.line(block.firstLine).from;
            const mermaidBlock = mermaidBlocksOf(state).find((b) => b.from === lineFrom);
            if (mermaidBlock && !isMermaidBlockActive(mermaidBlock, state)) return false;
          }
          const firstLn = block.firstLine;
          const showLineNumbers = block.lineNumbers ?? codeBlockSettingsOf(state).lineNumbers;

          addLineClass(firstLn, "cm-md-code-head");
          // 起始围栏行（头部）右侧放语言徽章 + 复制按钮
          out.push(
            Decoration.widget({
              widget: new CodeBlockToolsWidget({ block, showLineNumbers, host }),
              side: 1,
            }).range(doc.line(firstLn).to),
          );

          // 隐藏两个围栏标记和语言标记
          for (let ch = blockNode.firstChild; ch; ch = ch.nextSibling) {
            if (ch.name === "CodeMark" || ch.name === "CodeInfo") {
              out.push(hide.range(ch.from, ch.to));
            }
          }

          // 代码正文行：底色 + 可选行号（编辑态也保留，行号用 data-ln + CSS ::before 渲染）
          let lastCodeLn = -1;
          for (let ch = blockNode.firstChild; ch; ch = ch.nextSibling) {
            if (ch.name !== "CodeText") continue;
            const cFirst = doc.lineAt(ch.from).number;
            const cLast = doc.lineAt(Math.max(ch.from, ch.to - 1)).number;
            for (let n = cFirst; n <= cLast; n++) {
              addLineClass(n, "cm-md-codeblock");
              if (showLineNumbers) {
                addLineClass(n, "cm-md-code-line");
                addLineAttr(n, "data-ln", String(n - cFirst + 1));
              }
              lastCodeLn = n;
            }
          }
          if (lastCodeLn > 0) addLineClass(lastCodeLn, "cm-md-code-last");
          else addLineClass(firstLn, "cm-md-code-only");

          // 结束围栏行折叠为零高度，避免代码块底部多出一个空行
          if (block.closeFenceLine !== null && block.closeFenceLine !== firstLn) {
            addLineClass(block.closeFenceLine, "cm-md-code-tail");
          }
          return false;
        }
        // 行内 code 的反引号（围栏的已由上面处理）
        if (name === "CodeMark") {
          const parent = ref.node.parent?.name;
          if (parent === "InlineCode") {
            const p = ref.node.parent!;
            if (!touches(sel, p.from, p.to)) out.push(hide.range(nFrom, nTo));
            else out.push(mark("cm-md-source").range(nFrom, nTo));
          }
          return;
        }

        // 表格由独立的 tableField（StateField）处理，block decoration 不能走 ViewPlugin

        // ---- 列表标记：非编辑态把 "-" 画成圆点，任务项交给复选框 ----
        if (name === "ListMark") {
          const ln = doc.lineAt(nFrom).number;
          const node = ref.node;
          const isTask = node.nextSibling?.name === "Task";
          const txt = state.sliceDoc(nFrom, nTo).trim();
          if (!activeLines.has(ln) && isTask) {
            // 任务列表只保留复选框，不额外显示圆点
            out.push(hide.range(nFrom, nTo));
          } else if (!activeLines.has(ln) && /^[-*+]$/.test(txt)) {
            out.push(Decoration.replace({ widget: new BulletWidget() }).range(nFrom, nTo));
          } else {
            out.push(mark("cm-md-listmark").range(nFrom, nTo));
          }
          return;
        }

        // ---- 任务列表复选框：光标不在该行时渲染成可点击 checkbox ----
        if (name === "TaskMarker") {
          const ln = doc.lineAt(nFrom).number;
          if (!activeLines.has(ln)) {
            const checked = state.sliceDoc(nFrom, nTo).includes("x");
            out.push(
              Decoration.replace({ widget: new TaskCheckbox(checked, nFrom, nTo) }).range(
                nFrom,
                nTo,
              ),
            );
          } else {
            out.push(mark("cm-md-source").range(nFrom, nTo));
          }
          return;
        }

        // ---- 块标记（# >）：光标在该行则显示并按源码色标示，否则隐藏 ----
        if (BLOCK_MARKS.has(name)) {
          const ln = doc.lineAt(nFrom).number;
          if (!activeLines.has(ln)) out.push(hide.range(nFrom, nTo));
          else out.push(mark("cm-md-source").range(nFrom, nTo));
          return;
        }

        // ---- URL 节点：只有链接 / 图片的目标地址需要隐藏；Autolink 与 GFM 裸链接的
        // URL 本身就是可见文字，必须保留并套用链接样式，否则整段链接会凭空消失 ----
        if (name === "URL") {
          const p = ref.node.parent;
          if (p && (p.name === "Link" || p.name === "Image")) {
            if (!touches(sel, p.from, p.to)) out.push(hide.range(nFrom, nTo));
            else out.push(mark("cm-md-source").range(nFrom, nTo));
            return;
          }
          const parentActive = p?.name === "Autolink" && touches(sel, p.from, p.to);
          if (parentActive || touches(sel, nFrom, nTo)) {
            out.push(mark("cm-md-source").range(nFrom, nTo));
          } else {
            out.push(mark("cm-md-link").range(nFrom, nTo));
          }
          return;
        }

        // ---- 行内标记（* ~~ ` [ ] ~ ^）：光标在该节点内则显示并按源码色标示 ----
        if (INLINE_MARKS.has(name)) {
          const p = ref.node.parent;
          if (!p || !touches(sel, p.from, p.to)) out.push(hide.range(nFrom, nTo));
          else out.push(mark("cm-md-source").range(nFrom, nTo));
          return;
        }

        // ---- 内容样式：只给「非标记」部分加 class，避免与 replace 重叠 ----
        const cls = CONTENT_STYLE[name];
        if (cls) {
          // Link 的 label 是 [ ] 两个 LinkMark 之间的文本（语法树里不是子节点）
          if (name === "Link") {
            let labelFrom = -1;
            let labelTo = -1;
            for (let ch = ref.node.firstChild; ch; ch = ch.nextSibling) {
              if (ch.name !== "LinkMark") continue;
              const t = state.sliceDoc(ch.from, ch.to);
              if (t === "[" && labelFrom < 0) labelFrom = ch.to;
              else if (t === "]" && labelFrom >= 0) {
                labelTo = ch.from;
                break;
              }
            }
            if (labelFrom >= 0 && labelTo > labelFrom) {
              for (const [a, b] of subtractRanges(labelFrom, labelTo, visibleMath)) {
                out.push(mark(cls).range(a, b));
              }
            }
          } else {
            // 其余：裁掉首尾标记子节点，只给正文加样式（公式区间挖空）
            let cFrom = nFrom;
            let cTo = nTo;
            const first = ref.node.firstChild;
            if (first && (INLINE_MARKS.has(first.name) || BLOCK_MARKS.has(first.name))) {
              cFrom = first.to;
            }
            const last = ref.node.lastChild;
            if (last && (INLINE_MARKS.has(last.name) || BLOCK_MARKS.has(last.name))) {
              cTo = last.from;
            }
            if (cTo > cFrom) {
              for (const [a, b] of subtractRanges(cFrom, cTo, visibleMath)) {
                out.push(mark(cls).range(a, b));
              }
            }
          }
        }
      },
    });

    // ---- 行内 HTML 标签配对：隐藏标签字面量 + 给内容加语义样式 ----
    const inlineExclusions: Array<[number, number]> = [...visibleMath, ...inlineOpaque];
    const activeParentCache = new Map<SyntaxNode | null, boolean>();
    const isParentActive = (parent: SyntaxNode | null): boolean => {
      if (!parent) return false;
      const cached = activeParentCache.get(parent);
      if (cached !== undefined) return cached;
      const active = touches(sel, parent.from, parent.to);
      activeParentCache.set(parent, active);
      return active;
    };
    const pairs = pairInlineHtmlTags(inlineTags, INLINE_HTML_RENDER_MAP);
    const pairedPositions = new Set<number>();
    for (const { open, close, cls } of pairs) {
      pairedPositions.add(open.from);
      pairedPositions.add(close.from);
      const active = isParentActive(open.parent);
      // 标签字面量：非编辑态隐藏，光标进入所在段落则露源码
      for (const tag of [open, close]) {
        if (active) out.push(mark("cm-md-source").range(tag.from, tag.to));
        else out.push(hide.range(tag.from, tag.to));
      }
      // 中间内容：裁掉公式、HTML 标签与注释区间后套用样式；覆盖已有内容样式时以本标签为准
      const contentFrom = open.to;
      const contentTo = close.from;
      if (contentTo > contentFrom) {
        for (const [a, b] of subtractRanges(contentFrom, contentTo, inlineExclusions)) {
          out.push(mark(cls).range(a, b));
        }
      }
    }

    // ---- 原子行内标签（<br> / <img> / <wbr>）：替换为无内容 widget ----
    for (const tag of inlineTags) {
      if (tag.closing || !ATOMIC_INLINE_TAGS.has(tag.name)) continue;
      if (pairedPositions.has(tag.from)) continue;
      // 跨行原子标签（如独立多行 <img>）由块级 html-block 接管，插件内不跨行 replace
      const firstLn = doc.lineAt(tag.from).number;
      const lastLn = doc.lineAt(Math.max(tag.from, tag.to - 1)).number;
      if (firstLn !== lastLn) continue;
      const active = isParentActive(tag.parent);
      if (tag.name === "img") {
        const attrs = tag.attrs ? parseHtmlImgAttrs(tag.attrs) : null;
        if (!attrs) continue;
        if (active) {
          out.push(mark("cm-md-source").range(tag.from, tag.to));
          continue;
        }
        let src = attrs.src;
        if (host.resolveImageSrc) src = host.resolveImageSrc(src);
        if (!isAllowedSrc(src)) continue;
        out.push(
          Decoration.replace({
            widget: new ImageWidget(
              attrs.alt,
              src,
              attrs.title,
              false,
              false,
              htmlImageDimsOf(attrs),
            ),
          }).range(tag.from, tag.to),
        );
        continue;
      }
      // <br> / <wbr>
      if (active) {
        out.push(mark("cm-md-source").range(tag.from, tag.to));
        continue;
      }
      const widget = tag.name === "br" ? new HtmlBrWidget() : new HtmlWbrWidget();
      out.push(Decoration.replace({ widget }).range(tag.from, tag.to));
    }
  }

  // 落地铁树生成的 line class（每类一行一个 decoration）
  for (const [lineNo, classes] of lineClasses) {
    for (const cls of classes) {
      out.push(lineDeco(cls).range(doc.line(lineNo).from));
    }
  }
  // 落地行属性（代码块行号 data-ln）
  for (const [lineNo, attributes] of lineAttrs) {
    out.push(Decoration.line({ attributes }).range(doc.line(lineNo).from));
  }

  return Decoration.set(out, true);
}

/**
 * 空选区（单光标）的廉价签名：行号 + 光标所在语法节点祖先链。
 * 光标只在同一节点内移动（例如在普通正文中左右移动）时签名不变，可跳过重建。
 */
function emptyCursorKey(state: EditorState): string | null {
  const sel = state.selection;
  if (sel.ranges.length !== 1 || !sel.main.empty) return null;
  const head = sel.main.head;
  const line = state.doc.lineAt(head).number;
  const parts: string[] = [];
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(head, -1); n; n = n.parent) {
    parts.push(`${n.name}:${n.from}-${n.to}`);
    if (n.name === "Document") break;
  }
  return `${line}|${parts.join(",")}${state.doc.lineAt(head).text.includes("$") ? `|h${head}` : ""}`;
}

/**
 * 把落在隐藏围栏行上的选区端点弹回可见正文：
 * - 起始围栏行（代码块头部）：跳到代码块前一行行尾；代码块在文档开头时落到首行代码
 * - 结束围栏行（零高度折叠）：跳到代码块后一行行首；在文档末尾时落到末行代码
 * 只在非文档变更的选区事务里生效，避免干扰正常输入。
 */
function clampFenceSelection(state: EditorState, sel: EditorSelection): EditorSelection | null {
  const doc = state.doc;
  let changed = false;
  const clampPos = (pos: number): number => {
    const line = doc.lineAt(pos);
    const lineNo = line.number;
    let block = findCodeBlockAt(state, pos)?.block ?? null;
    // 行首正好落在语法树边界（例如文档以代码块开头，pos = 0）时 resolveInner(-1) 可能拿不到
    // FencedCode，往行内探一个字符再判断这一行是不是围栏行
    if (
      (!block || (lineNo !== block.firstLine && lineNo !== block.closeFenceLine)) &&
      line.length > 0
    ) {
      const near = findCodeBlockAt(state, line.from + 1)?.block ?? null;
      if (near && (near.firstLine === lineNo || near.closeFenceLine === lineNo)) block = near;
    }
    if (!block) return pos;
    if (lineNo === block.firstLine) {
      changed = true;
      if (block.from > 0) return block.from - 1;
      return block.hasCode ? codeContentRange(block).from : block.to;
    }
    if (block.closeFenceLine !== null && lineNo === block.closeFenceLine) {
      changed = true;
      if (block.closeFenceLine < doc.lines) return doc.line(block.closeFenceLine + 1).from;
      return block.hasCode ? codeContentRange(block).to : block.from;
    }
    return pos;
  };
  const ranges = sel.ranges.map((r) => EditorSelection.range(clampPos(r.from), clampPos(r.to)));
  if (!changed) return null;
  return EditorSelection.create(ranges, sel.mainIndex);
}

export function createLivePreview(host: EditorHost): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      cursorKey: string | null;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, host);
        this.cursorKey = emptyCursorKey(view.state);
      }

      update(update: ViewUpdate) {
        const lineNumbersChanged =
          codeBlockSettingsOf(update.startState).lineNumbers !==
          codeBlockSettingsOf(update.state).lineNumbers;
        if (update.docChanged || update.viewportChanged || lineNumbersChanged) {
          this.decorations = buildDecorations(update.view, host, update.startState.selection);
          this.cursorKey = emptyCursorKey(update.state);
          return;
        }
        if (update.selectionSet) {
          const key = emptyCursorKey(update.state);
          if (key !== null && key === this.cursorKey) return;
          this.decorations = buildDecorations(update.view, host, update.startState.selection);
          this.cursorKey = key;
        }
      }
    },
    { decorations: (v) => v.decorations },
  );

  // 链接点击：
  // - 文内锚点 `[xx](#标题)`：渲染态直接点击即跳转；任何状态 Ctrl/Cmd+点击都跳转
  // - 外部链接：Ctrl/Cmd + 点击，交给 host.openLink（默认 window.open，协议白名单校验）
  const linkClickHandler = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      const link = findLinkAt(view.state, pos) ?? findInlineHtmlLinkAt(view.state, pos);
      if (!link) return false;
      // 只有真正点到链接文字才触发；点击同一行空白处保持普通光标 / 选区行为
      if (!isPointOnLinkText(view, link.from, link.to, event.clientX, event.clientY)) {
        return false;
      }
      const modifier = event.metaKey || event.ctrlKey;
      const isAnchor = parseAnchorHref(link.url) !== null;

      if (isAnchor) {
        const rendered = !touches(view.state.selection, link.from, link.to);
        if (!modifier && !rendered) return false;
        event.preventDefault();
        jumpToAnchor(view, link.url, host);
        return true;
      }

      if (!modifier) return false;
      if (!openExternalLink(link.url, host)) return false;
      event.preventDefault();
      return true;
    },
  });

  // 点击代码块头部（不含语言徽章 / 复制按钮）：光标落到首行代码，不进入隐藏的围栏行
  const codeHeaderClickHandler = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0) return false;
      const target = event.target as HTMLElement | null;
      if (!target || target.closest(".cm-md-code-tools")) return false;
      const head = target.closest(".cm-md-code-head");
      if (!head) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      const found = findCodeBlockAt(view.state, pos);
      if (!found) return false;
      const { block } = found;
      event.preventDefault();
      if (block.hasCode) {
        view.dispatch({ selection: { anchor: codeContentRange(block).from } });
      } else {
        // 空代码块：点击头部时补一行空行，让光标落在可见代码行内
        const openLine = view.state.doc.line(block.firstLine);
        const end = Math.min(openLine.to, view.state.doc.length);
        if (view.state.sliceDoc(end, end + 1) === "\n") {
          view.dispatch({
            changes: { from: end, insert: "\n" },
            selection: { anchor: end + 1 },
            userEvent: "input",
          });
        }
      }
      view.focus();
      return true;
    },
  });

  // 键盘 / 拖动选区把光标送进隐藏围栏行时自动弹回
  const fenceNavGuard = EditorState.transactionFilter.of((tr) => {
    if (tr.docChanged || !tr.selection) return tr;
    const fixed = clampFenceSelection(tr.startState, tr.selection);
    if (!fixed) return tr;
    return {
      selection: fixed,
      scrollIntoView: tr.scrollIntoView,
      effects: tr.effects,
    };
  });

  return [plugin, linkClickHandler, codeHeaderClickHandler, fenceNavGuard];
}

/**
 * 表格必须用 StateField 提供 block decoration —— CM6 硬性规定
 * "Block decorations may not be specified via plugins"。
 *
 * 性能要点：
 * - 首次（create / 重建）做一次全文扫描，缓存表格区间、数据与当前是否激活。
 * - 普通编辑（不在表格内）只通过 changes 映射区间与 DecorationSet，不做全文解析。
 * - 在表格内编辑时标记 dirty，光标仍在该表内则跳过 widget；离开时再统一重建。
 * - 选区只在「是否落在某张表内」发生变化时才重建 decoration，否则直接复用。
 */
type Align = "left" | "center" | "right";

interface TableData {
  /** block decoration 需要整行范围：首行行首到末行行尾 */
  from: number;
  to: number;
  rows: string[][];
  aligns: Align[];
}

interface TableState {
  tables: TableData[];
  deco: DecorationSet;
}

function tableFromNode(state: EditorState, node: SyntaxNode): TableData | null {
  const { rows, aligns, from, to } = parseTable(state, node);
  // 实际表格区间以解析模型为准：紧跟表格、无空行分隔且不含管道符的普通文本行不并入表格
  if (!rows.length || to <= from) return null;
  return { from, to, rows, aligns };
}

/** 全文档扫描表格（初始化、表格语法真正变化时调用） */
function collectTables(state: EditorState): TableData[] {
  const tables: TableData[] = [];
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  tree.iterate({
    enter(ref) {
      if (ref.name === "Table") {
        const table = tableFromNode(state, ref.node);
        if (table) tables.push(table);
        return false;
      }
    },
  });
  return tables;
}

/** 表格始终渲染为 HTML widget：单元格就地编辑由 src/table.ts 管理，不再因光标进入而露出源码 */
function buildTableDeco(state: EditorState, tables: TableData[]): DecorationSet {
  const doc = state.doc;
  const out: Range<Decoration>[] = [];
  for (const t of tables) {
    const from = Math.min(t.from, doc.length);
    const to = Math.min(t.to, doc.length);
    if (to <= from) continue;
    out.push(
      Decoration.replace({ block: true, widget: new TableWidget(t.from, t.rows, t.aligns) }).range(
        from,
        to,
      ),
    );
  }
  return Decoration.set(out, true);
}

function rebuildTables(state: EditorState, tables: TableData[]): TableState {
  return { tables, deco: buildTableDeco(state, tables) };
}

function scanTables(state: EditorState): TableState {
  return rebuildTables(state, collectTables(state));
}

function isTouched(
  table: TableData,
  ranges: Array<[number, number]>,
  oldState: EditorState,
): boolean {
  for (const [a, b] of ranges) {
    if (a <= table.to && b >= table.from) return true;
    // 表格后紧跟的下一行：补上管道符后可能立刻成为表格数据行，需要重扫让表格扩展
    if (a > table.to) {
      const tableEndLine = oldState.doc.lineAt(Math.min(table.to, oldState.doc.length));
      if (oldState.doc.lineAt(Math.min(a, oldState.doc.length)).number === tableEndLine.number + 1)
        return true;
    }
  }
  return false;
}

/**
 * 在语法树里找覆盖 pos 的 Table 节点。
 * 两种 bias 都试：表格起止边界上单侧 resolveInner 会偏向相邻块导致漏找。
 */
function tableNodeAround(tree: Tree, pos: number): SyntaxNode | null {
  for (const bias of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, bias);
    while (node) {
      if (node.name === "Table") return node;
      node = node.parent;
    }
  }
  return null;
}

/**
 * 增量重扫：只解析受变更影响的表，其余表 mapPos 复用。
 * - 被变更触碰的旧表（含紧邻下一行规则，同 isTouched）在新语法树里重解析：
 *   表可能缩短、消失或扩展，旧区间映射后按边界找回 Table 节点；
 * - 变更行直接命中 Table 节点：新表诞生 / 表格扩展 / 表格内单元格编辑提交。
 * 取代旧的「命中即全文重扫」：大文档多表格时每次击键全文迭代解析所有表是打字卡顿的主因。
 */
function updateTablesIncremental(value: TableState, tr: Transaction): TableState {
  const { changes, startState, state } = tr;
  const ranges: Array<[number, number]> = [];
  const newRanges: Array<[number, number]> = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    ranges.push([fromA, toA]);
    newRanges.push([fromB, toB]);
  });

  const doc = state.doc;
  const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state);
  const reparsed = new Map<string, TableData>();
  const parseNode = (node: SyntaxNode) => {
    const data = tableFromNode(state, node);
    if (data) reparsed.set(`${data.from}:${data.to}`, data);
  };

  // 被触碰的旧表：映射到新文档后按两端边界重解析（找不到 Table 节点即表格已消失）
  const touched = new Set<number>();
  value.tables.forEach((t, i) => {
    if (!isTouched(t, ranges, startState)) return;
    touched.add(i);
    for (const pos of [changes.mapPos(t.from, 1), changes.mapPos(t.to, -1)]) {
      const node = tableNodeAround(tree, pos);
      if (node) parseNode(node);
    }
  });

  // 变更行命中 Table 节点：解析覆盖该行的表
  for (const [b0, b1] of newRanges) {
    const fromLine = doc.lineAt(Math.min(b0, doc.length)).number;
    const toLine = doc.lineAt(Math.min(b1, doc.length)).number;
    for (let n = fromLine; n <= toLine; n++) {
      const line = doc.line(n);
      // 空行不可能属于表格（GFM 表格行不能为空）
      if (!line.length) continue;
      const node = tableNodeAround(tree, line.from);
      if (node) parseNode(node);
    }
  }

  const tables: TableData[] = [];
  value.tables.forEach((t, i) => {
    if (touched.has(i)) return;
    const from = changes.mapPos(t.from, 1);
    const to = changes.mapPos(t.to, -1);
    if (to <= from) return;
    // 兜底：保留的旧表与重解析出的新表重叠时丢弃，以新表语义为准
    for (const p of reparsed.values()) {
      if (from <= p.to && to >= p.from) return;
    }
    tables.push({ ...t, from, to });
  });
  tables.push(...reparsed.values());
  tables.sort((a, b) => a.from - b.from);
  return rebuildTables(state, tables);
}

export const tableField = StateField.define<TableState>({
  create: (state) => scanTables(state),
  update(value, tr) {
    // 提交 / 取消单元格编辑后强制重扫，避免复用旧 widget 的过期 DOM
    if (tr.effects.some((e) => e.is(refreshTablesEffect))) return scanTables(tr.state);
    if (!tr.docChanged) return value;
    // 增量重扫：只解析受影响的表，其余 mapPos 复用（语义与全文重扫等价）
    return updateTablesIncremental(value, tr);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
