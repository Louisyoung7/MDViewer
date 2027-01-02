/**
 * 表格增强（M7）：单元格内联格式、Tab 单元格导航、行列 / 对齐命令与菜单。
 *
 * 文档真值始终是 Markdown 字符串：命令只做 view.dispatch，天然进入撤销历史，
 * 并由既有桥接链路把增量同步给宿主。表格渲染层（live-preview 的 tableField）
 * 只消费这里导出的内联渲染函数，不参与任何写回。
 */
import { isolateHistory, redo, undo, undoDepth } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, StateEffect, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { parseAnchorHref } from "./anchors";
import type { EditorHost } from "./host";
import {
  type HtmlImageAttrs,
  htmlInlineElementTag,
  type InlineHtmlTag,
  type ParsedHtmlTag,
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
import { findInlineMathInLine, renderMathInto } from "./math";

export type Align = "left" | "center" | "right";

/** 触发表格 widget 重新扫描（提交 / 取消编辑后强制刷新装饰，避免复用过期 DOM） */
export const refreshTablesEffect = StateEffect.define<null>();

/* ---------------- 单元格内联格式渲染 ---------------- */

/**
 * 单元格内联标记：行内代码优先；其次粗体 / 删除线 / 斜体 / 链接；
 * 最后匹配 HTML 注释与行内标签（HTML 标签放在后面，避免抢走 Markdown 语法）。
 * 带引号的属性值允许包含 `>`。
 */
const INLINE_TOKEN_SOURCE =
  "(`[^`\\n]+`)|(\\*\\*[^*\\n]+\\*\\*)|(~~[^~\\n]+~~)|(\\*[^*\\n]+\\*)|(_[^_\\n]+_)|(\\[[^\\]\\n]+\\]\\([^)\\s]+\\))|(<!--[\\s\\S]*?-->)|(<\\/?[a-zA-Z](?:[^>\"']|\"[^\"]*\"|'[^']*')*>)";

type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "math"; tex: string; source: string }
  | { kind: "markdown"; token: string }
  | { kind: "comment" }
  | { kind: "html"; from: number; to: number; tag: ParsedHtmlTag };

function tokenizeMarkup(chunk: string, base: number): InlineToken[] {
  const re = new RegExp(INLINE_TOKEN_SOURCE, "g");
  const tokens: InlineToken[] = [];
  let last = 0;
  let m = re.exec(chunk);
  while (m) {
    if (m.index > last) tokens.push({ kind: "text", text: chunk.slice(last, m.index) });
    const raw = m[0];
    if (raw.startsWith("<!--")) {
      tokens.push({ kind: "comment" });
    } else if (raw.startsWith("<")) {
      const tag = parseHtmlTag(raw);
      if (tag)
        tokens.push({ kind: "html", from: base + m.index, to: base + m.index + raw.length, tag });
      else tokens.push({ kind: "text", text: raw });
    } else {
      tokens.push({ kind: "markdown", token: raw });
    }
    last = m.index + raw.length;
    m = re.exec(chunk);
  }
  if (last < chunk.length) tokens.push({ kind: "text", text: chunk.slice(last) });
  return tokens;
}

/** 表格里的链接节点：外链交给宿主打开，文内锚点派发 md-anchor 事件 */
function createTableAnchor(url: string, host: EditorHost): HTMLAnchorElement | null {
  if (!isAllowedHref(url)) return null;
  const a = document.createElement("a");
  a.className = "cm-md-table-link";
  a.href = url;
  if (parseAnchorHref(url) === null) {
    a.rel = "noopener noreferrer";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (host.openLink) host.openLink(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    });
  } else {
    // 文档内锚点：交给页面顶层统一处理（与既有锚点导航一致）
    a.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      a.dispatchEvent(new CustomEvent("md-anchor", { detail: url, bubbles: true }));
    });
  }
  return a;
}

function createTableImage(attrs: HtmlImageAttrs, host: EditorHost): HTMLImageElement | null {
  let src = attrs.src;
  if (host.resolveImageSrc) src = host.resolveImageSrc(src);
  if (!isAllowedSrc(src)) return null;
  const img = document.createElement("img");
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

/**
 * 把一段单元格文本渲染为 DOM：先切出数学公式，再统一 tokenize Markdown 与 HTML，
 * 成对 HTML 标签按栈配对（未闭合 / 多余标签保持原文），原子标签渲染为真实元素。
 */
function appendInline(parent: Node, text: string, depth: number, host: EditorHost): void {
  const tokens: InlineToken[] = [];
  const matches = text.includes("$") ? findInlineMathInLine(text, 0, []) : [];
  let cursor = 0;
  for (const m of matches) {
    if (m.from > cursor) tokens.push(...tokenizeMarkup(text.slice(cursor, m.from), cursor));
    tokens.push({ kind: "math", tex: m.tex, source: text.slice(m.from, m.to) });
    cursor = m.to;
  }
  if (cursor < text.length) tokens.push(...tokenizeMarkup(text.slice(cursor), cursor));
  renderInlineTokens(parent, tokens, depth, host);
}

/** 把 token 流建成 DOM；HTML 元素栈与 Markdown 递归渲染共用同一个当前容器 */
function renderInlineTokens(
  parent: Node,
  tokens: InlineToken[],
  depth: number,
  host: EditorHost,
): void {
  const htmlTags: InlineHtmlTag[] = [];
  const tokenIndexByFrom = new Map<number, number>();
  tokens.forEach((token, index) => {
    if (token.kind !== "html") return;
    htmlTags.push({
      name: token.tag.name,
      from: token.from,
      to: token.to,
      closing: token.tag.closing,
      selfClosing: token.tag.selfClosing,
      attrs: token.tag.attrs,
      raw: token.tag.raw,
      parent: null,
    });
    tokenIndexByFrom.set(token.from, index);
  });
  const openPairs = new Map<number, { name: string }>();
  const closePairs = new Set<number>();
  for (const pair of pairInlineHtmlTags(htmlTags, INLINE_HTML_RENDER_MAP)) {
    const openIdx = tokenIndexByFrom.get(pair.open.from);
    const closeIdx = tokenIndexByFrom.get(pair.close.from);
    if (openIdx === undefined || closeIdx === undefined) continue;
    openPairs.set(openIdx, { name: pair.open.name });
    closePairs.add(closeIdx);
  }

  const stack: Array<{ name: string; el: HTMLElement }> = [];
  const current = (): Node => (stack.length > 0 ? stack[stack.length - 1].el : parent);

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.kind === "text") {
      current().appendChild(document.createTextNode(token.text));
      continue;
    }
    if (token.kind === "comment") continue;
    if (token.kind === "math") {
      const span = document.createElement("span");
      span.className = "cm-md-math cm-md-math-inline";
      renderMathInto(span, token.tex, false, token.source);
      current().appendChild(span);
      continue;
    }
    if (token.kind === "html") {
      const openPair = openPairs.get(index);
      if (openPair) {
        const el = document.createElement(htmlInlineElementTag(openPair.name));
        if (openPair.name === "code") el.className = "cm-md-table-code";
        if (openPair.name === "a") {
          const anchor = createTableAnchor(token.tag.attrs.href?.trim() ?? "", host);
          if (!anchor) {
            current().appendChild(document.createTextNode(token.tag.raw));
            continue;
          }
          current().appendChild(anchor);
          stack.push({ name: "a", el: anchor });
          continue;
        }
        current().appendChild(el);
        stack.push({ name: openPair.name, el });
        continue;
      }
      if (closePairs.has(index)) {
        let matched = false;
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name === token.tag.name) {
            stack.length = i;
            matched = true;
            break;
          }
        }
        if (!matched) current().appendChild(document.createTextNode(token.tag.raw));
        continue;
      }
      if (!token.tag.closing && ATOMIC_INLINE_TAGS.has(token.tag.name)) {
        if (token.tag.name === "img") {
          const attrs = parseHtmlImgAttrs(token.tag.attrs);
          const img = attrs ? createTableImage(attrs, host) : null;
          if (img) {
            current().appendChild(img);
            continue;
          }
        } else {
          current().appendChild(document.createElement(token.tag.name));
          continue;
        }
      }
      // 未配对 / 不支持的标签：按源码显示，避免内容消失
      current().appendChild(document.createTextNode(token.tag.raw));
      continue;
    }
    // ---- Markdown 内联标记 ----
    const raw = token.token;
    if (raw.startsWith("`")) {
      const code = document.createElement("code");
      code.className = "cm-md-table-code";
      code.textContent = raw.slice(1, -1);
      current().appendChild(code);
    } else if (raw.startsWith("**")) {
      const el = document.createElement("strong");
      appendInlineOrText(el, raw.slice(2, -2), depth, host);
      current().appendChild(el);
    } else if (raw.startsWith("~~")) {
      const el = document.createElement("del");
      appendInlineOrText(el, raw.slice(2, -2), depth, host);
      current().appendChild(el);
    } else if (raw.startsWith("*") || raw.startsWith("_")) {
      const el = document.createElement("em");
      appendInlineOrText(el, raw.slice(1, -1), depth, host);
      current().appendChild(el);
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(raw);
      const url = link?.[2] ?? "";
      const anchor = link ? createTableAnchor(url, host) : null;
      if (link && anchor) {
        anchor.textContent = link[1];
        current().appendChild(anchor);
      } else {
        // 不支持的协议（javascript: 等）退化为纯文本
        current().appendChild(document.createTextNode(raw));
      }
    }
  }
}

function appendInlineOrText(parent: Node, text: string, depth: number, host: EditorHost): void {
  if (depth >= 3) parent.appendChild(document.createTextNode(text));
  else appendInline(parent, text, depth + 1, host);
}

/** 把单元格 Markdown 源码渲染为受限的内联格式（只建 DOM 节点，绝不 innerHTML） */
export function renderTableInline(container: HTMLElement, text: string): void {
  // 空单元格需要占位（CSS 伪元素）撑起行高，否则新插入的行会明显比其它行矮
  container.classList.toggle("cm-md-table-cell-empty", text.length === 0);
  appendInline(container, text, 0, tableHost);
}

/* ---------------- 表格模型（命令与导航共用） ---------------- */

export interface TableCell {
  /** trim 后的内容区间，用于放光标 */
  from: number;
  to: number;
  /** 语法节点原始区间（含两侧空格），用于判断光标所在格 */
  rawFrom: number;
  rawTo: number;
  text: string;
}

export interface TableRow {
  line: number;
  cells: TableCell[];
}

export interface TableModel {
  /** 整表行首到末行行尾 */
  from: number;
  to: number;
  rows: TableRow[];
  aligns: Align[];
  delimiterLine: number;
  columns: number;
}

/** 判断 index 处的字符是否被反斜杠转义（偶数个 `\` 表示未转义） */
function isEscapedAt(text: string, index: number): boolean {
  let n = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) n++;
  return n % 2 === 1;
}

/** 行内公式所在的区间：表格拆分 / 转义 / 列定位时，公式内的 `|`（如绝对值）不是分隔符 */
function inlineMathRanges(text: string): Array<[number, number]> {
  if (!text.includes("$")) return [];
  return findInlineMathInLine(text, 0, []).map((m) => [m.from, m.to]);
}

function inRanges(ranges: Array<[number, number]>, index: number): boolean {
  return ranges.some(([from, to]) => index >= from && index < to);
}

/** 判断 index 处的 `|` 是否是表格列分隔符（未转义且不在行内公式内） */
function isCellSeparatorAt(text: string, index: number, math: Array<[number, number]>): boolean {
  return text[index] === "|" && !isEscapedAt(text, index) && !inRanges(math, index);
}

/**
 * 按 GFM 规则把一行表格拆成单元格：
 * - 首尾管道符可省略（`a | b` 与 `| a | b |` 等价）
 * - 转义的 `\|` 不作为分隔符
 * - 行内公式 `$...$` 内的 `|`（如 `$|x|$`）不作为分隔符
 * - 返回每个单元格的 trim 区间与含两侧空格的原始区间
 */
function splitTableRow(raw: string, base: number): TableCell[] {
  const math = inlineMathRanges(raw);
  const bars: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (isCellSeparatorAt(raw, i, math)) bars.push(i);
  }
  const lead = bars.length > 0 && raw.slice(0, bars[0]).trim() === "";
  const trail = bars.length > 0 && raw.slice(bars[bars.length - 1] + 1).trim() === "";
  const start = lead ? bars[0] + 1 : 0;
  const end = trail ? bars[bars.length - 1] : raw.length;
  const inner = bars.slice(lead ? 1 : 0, trail ? -1 : undefined);
  const ranges: Array<[number, number]> = [];
  let cursor = start;
  for (const b of inner) {
    if (b < start || b > end) continue;
    ranges.push([cursor, b]);
    cursor = b + 1;
  }
  ranges.push([cursor, end]);
  return ranges.map(([s, e]) => {
    const absFrom = base + s;
    const absTo = base + e;
    const text = raw.slice(s, e);
    const leadSpaces = text.length - text.trimStart().length;
    const trailSpaces = text.length - text.trimEnd().length;
    const from = Math.min(absTo, absFrom + leadSpaces);
    const to = Math.max(from, absTo - trailSpaces);
    return { from, to, rawFrom: absFrom, rawTo: absTo, text: text.trim() };
  });
}

/** 该行是否含有表格列分隔符 `|`（未转义、且不在行内公式内） */
function hasCellSeparator(raw: string): boolean {
  const math = inlineMathRanges(raw);
  for (let i = 0; i < raw.length; i++) {
    if (isCellSeparatorAt(raw, i, math)) return true;
  }
  return false;
}

function alignsOfRow(cells: TableCell[]): Align[] {
  return cells
    .map((c) => c.text)
    .filter(Boolean)
    .map((s) =>
      s.startsWith(":") && s.endsWith(":") ? "center" : s.endsWith(":") ? "right" : "left",
    );
}

function parseTableModel(state: EditorState, node: SyntaxNode): TableModel | null {
  const rows: TableRow[] = [];
  let aligns: Align[] = [];
  let delimiterLine = 0;
  let endLine = 0;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableHeader" || child.name === "TableRow") {
      const rawLine = state.sliceDoc(child.from, child.to).replace(/\r?\n$/, "");
      // Lezer 的 GFM 表格会把紧跟表格、没有空行分隔的普通文本行也并入 TableRow（单格）。
      // 这虽然符合 cmark-gfm 的宽松规则，但普通文本被吸进表格里很容易让人困惑：
      // 这里约定数据行必须至少含一个未转义（且不在公式内）的列分隔符 `|`，
      // 否则视为表格结束，后面的行按普通段落交给 Markdown 其余渲染链处理。
      if (child.name === "TableRow" && !hasCellSeparator(rawLine)) break;
      // 按未转义管道符切分：兼容省略首尾 `|` 的表格与全空单元格
      rows.push({
        line: state.doc.lineAt(child.from).number,
        cells: splitTableRow(rawLine, child.from),
      });
      endLine = rows[rows.length - 1].line;
    } else if (child.name === "TableDelimiter" && !delimiterLine) {
      delimiterLine = state.doc.lineAt(child.from).number;
      const raw = state.sliceDoc(child.from, child.to).replace(/\r?\n$/, "");
      aligns = alignsOfRow(splitTableRow(raw, child.from));
      endLine = delimiterLine;
    }
  }
  if (!rows.length || !delimiterLine) return null;
  return {
    from: state.doc.line(rows[0].line).from,
    to: state.doc.line(endLine).to,
    rows,
    aligns,
    delimiterLine,
    columns: Math.max(...rows.map((r) => r.cells.length)),
  };
}

/** 渲染层共享的表格解析结果（与行列命令使用同一套拆分规则，避免两边不一致） */
export function parseTableBlock(
  state: EditorState,
  node: SyntaxNode,
): { rows: string[][]; aligns: Align[]; from: number; to: number } {
  const model = parseTableModel(state, node);
  if (!model) return { rows: [], aligns: [], from: 0, to: 0 };
  return {
    rows: model.rows.map((r) => r.cells.map((c) => c.text)),
    aligns: model.aligns,
    from: model.from,
    to: model.to,
  };
}

/** 光标所在的表格（Source / Live 两种模式都可解析，语法树基于源码） */
export function tableAt(state: EditorState, pos: number): TableModel | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "Table") node = node.parent;
  if (!node) return null;
  const model = parseTableModel(state, node);
  // 语法树可能把紧跟表格的普通文本行也包在 Table 节点里，但模型已截断到实际表格末行
  if (!model || pos < model.from || pos > model.to) return null;
  return model;
}

/** 定位光标所在单元格；落在分隔行 / 管道符上时退化为同行最近的格 */
function locateCell(model: TableModel, state: EditorState, pos: number) {
  for (let ri = 0; ri < model.rows.length; ri++) {
    const cells = model.rows[ri].cells;
    for (let ci = 0; ci < cells.length; ci++) {
      if (pos >= cells[ci].rawFrom && pos <= cells[ci].rawTo) return { row: ri, col: ci };
    }
  }
  const line = state.doc.lineAt(Math.min(state.doc.length, Math.max(0, pos)));
  let row = 0;
  let best = Infinity;
  model.rows.forEach((r, ri) => {
    const d = Math.abs(r.line - line.number);
    if (d < best) {
      best = d;
      row = ri;
    }
  });
  let col = 0;
  best = Infinity;
  model.rows[row].cells.forEach((c, ci) => {
    const d = Math.min(Math.abs(c.from - pos), Math.abs(c.to - pos));
    if (d < best) {
      best = d;
      col = ci;
    }
  });
  return { row, col };
}

/** 全文档表格（用于点击 widget 时按源码位置找到对应表格） */
export function tablesOf(state: EditorState): TableModel[] {
  const out: TableModel[] = [];
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  tree.iterate({
    enter(ref) {
      if (ref.name === "Table") {
        const model = parseTableModel(state, ref.node);
        if (model) out.push(model);
        return false;
      }
    },
  });
  return out;
}

/* ---------------- 单元格就地编辑（所见即所得） ---------------- */

interface CellCoord {
  from: number;
  row: number;
  col: number;
}

interface ActiveCellEdit extends CellCoord {
  td: HTMLElement;
  tableEl: HTMLElement;
  editor: HTMLElement;
  /** 进入编辑时单元格原始左右空白（提交时还原，保持表格对齐） */
  padBefore: string;
  padAfter: string;
  /** 进入编辑时的 CodeMirror 撤销深度（Esc 取消时只回退本次会话的历史） */
  startUndoDepth: number;
  /** 进入编辑时的表格行列数：撤销到结构变化时结束编辑态 */
  shapeRows: number;
  shapeCols: number;
  /** 下次输入是否以历史边界与之前的事件隔离 */
  isolateNext: boolean;
  cleanup: () => void;
}

/** 当前正在编辑的单元格；编辑期间逐次输入直接写入 CM 文档，历史统一由 CM history 管理 */
let activeCellEdit: ActiveCellEdit | null = null;
/** 本次更新是单元格输入自己派发的，更新监听不应反向重写编辑框 DOM（会打断光标 / IME） */
let applyingCellInput = false;
/** 最近编辑/点击的单元格，供命令定位目标表格（表格常驻渲染时光标不在源码里） */
let lastCell: CellCoord | null = null;

/** 是否正在就地编辑表格单元格（供快捷键 / 宿主命令判断焦点归属） */
export function isEditingTableCell(): boolean {
  return activeCellEdit !== null;
}

/** 单元格输入不允许换行（会破坏表结构），统一把换行折成空格 */
function normalizeCellInput(text: string): string {
  return text.replace(/\r\n?|\n/g, " ");
}

/** 文档里的转义管道符还原为编辑框里的裸文本（与 escapeCellText 互逆） */
function unescapeCellText(text: string): string {
  return text.replace(/\\\|/g, "|");
}

/**
 * 文档更新（撤销 / 重做 / 外部同步）后，把编辑框内容对齐到文档真值。
 * 仅当文档里的目标格内容真的变了才重写 DOM，并尽量把光标映射到等价位置。
 */
function syncActiveCellFromDoc(view: EditorView): void {
  const edit = activeCellEdit;
  if (!edit || applyingCellInput) return;
  const found = cellAt(view.state, { from: edit.from, row: edit.row, col: edit.col });
  if (!found?.model) {
    endActiveCellEditSilently(edit);
    return;
  }
  if (found.model.rows.length !== edit.shapeRows || found.model.columns !== edit.shapeCols) {
    endActiveCellEditSilently(edit);
    return;
  }
  if (!edit.editor.isConnected) {
    endActiveCellEditSilently(edit);
    return;
  }
  const newText = unescapeCellText(found.cell.text);
  const oldText = edit.editor.textContent ?? "";
  if (newText === oldText) return;
  const caret = getEditorCaret(edit.editor);
  edit.editor.textContent = newText;
  setEditorCaret(edit.editor, mapCaretOffset(oldText, newText, caret));
  // 撤销 / 外部改动后，下一次输入应与已有历史事件隔离
  edit.isolateNext = true;
}

/** 表格结构已被撤销 / 删除：静默拆除编辑框，不改文档 */
function endActiveCellEditSilently(edit: ActiveCellEdit): void {
  if (activeCellEdit !== edit) return;
  activeCellEdit = null;
  edit.cleanup();
  edit.td.classList.remove("cm-md-table-cell-editing");
}

/** 外部（含撤销/重做）改动文档后同步编辑框内容；注册到编辑器扩展里 */
export const tableCellEditSync = EditorView.updateListener.of((u) => {
  if (u.docChanged) syncActiveCellFromDoc(u.view);
});

/**
 * 表格 widget 就地更新（WidgetType.updateDOM）：
 * 单元格编辑期间逐次输入会改变文档 → 新 widget 内容与旧 DOM 不同，但必须保留
 * 正在输入的可编辑节点（不丢焦点与输入法合成）。这里只允许「当前正在编辑且确实
 * 包含活动编辑框」的旧 DOM 复用，更新其它单元格的渲染内容与对齐样式，
 * 活动编辑格保持原样；其余情况返回 false 让 CodeMirror 重建 DOM。
 *
 * 注意不能让 TableWidget.eq 对内容差异返回 true：CodeMirror 假定 eq 成立的 widget
 * 可互换，会复用缓存里旧的 DOM（曾导致撤销后表格仍显示旧文本，点击才刷新）。
 */
/** 单元格 DOM 上次渲染的文本：updateDOM 逐格增量，只重渲染文本变化的格 */
export const cellRenderedText = new WeakMap<HTMLElement, string>();

export function updateEditingTableDom(
  dom: HTMLElement,
  view: EditorView,
  from: number,
  rows: string[][],
  aligns: Align[],
): boolean {
  const edit = activeCellEdit;
  if (!edit || edit.from !== from || !dom.contains(edit.editor)) return false;
  const tableEl = dom.querySelector<HTMLTableElement>(".cm-md-table");
  if (!tableEl || edit.tableEl !== tableEl) return false;
  if (rows.length !== edit.shapeRows || tableEl.rows.length !== rows.length) return false;
  const cols = rows.reduce((n, r) => Math.max(n, r.length), 0);
  if (cols !== edit.shapeCols) return false;
  for (let r = 0; r < rows.length; r++) {
    const tr = tableEl.rows[r];
    // toDOM 按全表最大列数补齐空格，DOM 每行的 cells 数应恒等于 cols
    if (!tr || tr.cells.length !== cols) return false;
  }
  for (let r = 0; r < rows.length; r++) {
    const tr = tableEl.rows[r];
    for (let c = 0; c < cols; c++) {
      const cell = tr.cells[c] as HTMLElement;
      const align = aligns[c];
      if (align) cell.style.textAlign = align;
      else cell.style.removeProperty("text-align");
      // 活动编辑格保持原样：里面的 contenteditable 节点、焦点与输入法合成不能被打断
      if (r === edit.row && c === edit.col) continue;
      const text = (rows[r][c] ?? "").trim();
      // 逐格增量：上次渲染文本未变的格直接跳过，每次击键只重渲染正在输入的那一格
      if (cellRenderedText.get(cell) === text) continue;
      cell.replaceChildren();
      renderTableInline(cell, text);
      cellRenderedText.set(cell, text);
      mountTableHandles(cell, view, tableEl, r, c);
    }
  }
  return true;
}

function cellAt(state: EditorState, coord: CellCoord) {
  const model =
    tablesOf(state).find((t) => t.from === coord.from) ??
    tablesOf(state).find((t) => coord.from >= t.from && coord.from <= t.to);
  const cell = model?.rows[coord.row]?.cells[coord.col] ?? null;
  return cell ? { model, cell } : null;
}

/** 单元格文本里的裸管道符会破坏表格结构，写回时转义；公式内的 `|` 保持原样 */
function escapeCellText(text: string): string {
  const math = inlineMathRanges(text);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (isCellSeparatorAt(text, i, math)) out += "\\|";
    else out += text[i];
  }
  return out;
}

/**
 * 提交当前单元格编辑：把最终文本规范化写回源码，返回提交的坐标。
 * 编辑期间每次输入都已写入文档，这里通常只需恢复单元格原始左右空白并刷新渲染装饰，
 * 规范化不进入撤销历史（避免按一次 Ctrl+Z 只撤销空白整理）。
 */
export function commitActiveTableCell(view: EditorView): CellCoord | null {
  if (!activeCellEdit) return lastCell;
  const edit = activeCellEdit;
  activeCellEdit = null;
  edit.cleanup();
  const { td, tableEl, editor, from, row, col } = edit;
  td.classList.remove("cm-md-table-cell-editing");
  const text = normalizeCellInput(editor.textContent ?? "").trim();
  const found = cellAt(view.state, { from, row, col });
  if (!found) {
    td.replaceChildren();
    lastCell = { from, row, col };
    return lastCell;
  }
  // 还原进入编辑时的单元格左右空白：只替换原始内容区间，保持表格原有对齐空格
  const insert = `${edit.padBefore}${escapeCellText(text)}${edit.padAfter}`;
  const currentRaw = view.state.sliceDoc(found.cell.rawFrom, found.cell.rawTo);
  if (currentRaw !== insert) {
    view.dispatch({
      changes: { from: found.cell.rawFrom, to: found.cell.rawTo, insert },
      scrollIntoView: false,
      annotations: Transaction.addToHistory.of(false),
    });
  }
  // 强制表格装饰重扫，避免旧 widget 行数据与已改文本不一致带来的过期 DOM 复用
  view.dispatch({ effects: refreshTablesEffect.of(null) });
  // 若装饰被复用（文本与旧 widget 一致），手动把该格恢复为渲染态（含行/列握柄）
  if (td.isConnected) {
    const rendered = cellAt(view.state, { from, row, col })?.cell.text ?? text;
    td.replaceChildren();
    renderTableInline(td, rendered);
    mountTableHandles(td, view, tableEl, row, col);
  }
  lastCell = { from, row, col };
  return lastCell;
}

/**
 * 取消编辑（Esc）：用 CodeMirror 历史把本次会话的输入逐组撤销回进入编辑时的状态，
 * 再恢复渲染态。没有本次会话历史时不碰文档。
 */
export function cancelActiveTableCell(view: EditorView): void {
  if (!activeCellEdit) return;
  const edit = activeCellEdit;
  activeCellEdit = null;
  const { td, tableEl, from, row, col, cleanup } = edit;
  cleanup();
  td.classList.remove("cm-md-table-cell-editing");
  let guard = 0;
  while (undoDepth(view.state) > edit.startUndoDepth && guard++ < 200) {
    if (!undo(view)) break;
  }
  const found = cellAt(view.state, { from, row, col });
  if (td.isConnected) {
    td.replaceChildren();
    renderTableInline(td, found?.cell.text ?? "");
    mountTableHandles(td, view, tableEl, row, col);
  }
}

function editorTextLength(editor: HTMLElement): number {
  return (editor.textContent ?? "").length;
}

/** 读取编辑器内选区的字符偏移（用于撤销/重做后恢复光标） */
function getEditorCaret(editor: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return editorTextLength(editor);
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return editorTextLength(editor);
  const node = range.startContainer;
  if (node.nodeType === Node.TEXT_NODE) return range.startOffset;
  let offset = 0;
  for (let i = 0; i < range.startOffset && i < node.childNodes.length; i++) {
    offset += node.childNodes[i].textContent?.length ?? 0;
  }
  return offset;
}

/** 把光标偏移从旧文本映射到新文本（最小差异区间之外保持相对位置） */
function mapCaretOffset(oldText: string, newText: string, caret: number): number {
  if (oldText === newText) return caret;
  let start = 0;
  const maxStart = Math.min(oldText.length, newText.length);
  while (start < maxStart && oldText.charCodeAt(start) === newText.charCodeAt(start)) start++;
  let endOld = oldText.length;
  let endNew = newText.length;
  while (
    endOld > start &&
    endNew > start &&
    oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)
  ) {
    endOld--;
    endNew--;
  }
  if (caret <= start) return caret;
  if (caret >= endOld) return caret + (endNew - endOld);
  return endNew;
}

/** 把光标放到编辑器文本的指定偏移处（越界时自动夹到两端） */
function setEditorCaret(editor: HTMLElement, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const textNode = [...editor.childNodes].find((n) => n.nodeType === Node.TEXT_NODE) ?? null;
  const range = document.createRange();
  if (textNode) {
    const max = (textNode as Text).length;
    range.setStart(textNode, Math.max(0, Math.min(offset, max)));
  } else {
    range.setStart(editor, 0);
  }
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * 把编辑框当前文本以 CM transaction 写回单元格：编辑期间文档即真值，
 * 撤销 / 重做 / 提交全部走同一条 CodeMirror 历史，不再维护独立快照栈。
 */
function dispatchActiveCellInput(view: EditorView, edit: ActiveCellEdit): void {
  const raw = normalizeCellInput(edit.editor.textContent ?? "").trim();
  const found = cellAt(view.state, { from: edit.from, row: edit.row, col: edit.col });
  if (!found) return;
  const insert = escapeCellText(raw);
  if (insert === found.cell.text) return;
  applyingCellInput = true;
  try {
    view.dispatch({
      changes: { from: found.cell.from, to: found.cell.to, insert },
      scrollIntoView: false,
      annotations: [
        Transaction.userEvent.of("input.type"),
        ...(edit.isolateNext ? [isolateHistory.of("before")] : []),
      ],
    });
    edit.isolateNext = false;
  } finally {
    applyingCellInput = false;
  }
}

/** 按点击坐标计算光标在编辑器文本中的位置；拿不到坐标时返回 null（回退到末尾） */
function caretOffsetFromPoint(editor: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos && editor.contains(pos.offsetNode)) {
      node = pos.offsetNode;
      offset = pos.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    if (range && editor.contains(range.startContainer)) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node) return null;
  if (node.nodeType === Node.TEXT_NODE) return offset;
  if (node === editor) return offset >= editor.childNodes.length ? editorTextLength(editor) : 0;
  return null;
}

/**
 * 进入单元格就地编辑：显示 Markdown 源码，Enter/blur 提交，Esc 取消（撤销本次会话），Tab 换格。
 * 输入即时写回 CM 文档，撤销 / 重做统一由 CM 历史处理（单一历史栈）。
 */
export function editTableCell(
  view: EditorView,
  td: HTMLElement,
  tableEl: HTMLElement,
  from: number,
  row: number,
  col: number,
  point?: { x: number; y: number },
): void {
  if (activeCellEdit) commitActiveTableCell(view);
  const found = cellAt(view.state, { from, row, col });
  if (!found) return;
  lastCell = { from, row, col };

  // 记录原始左右空白：提交时还原，避免逐次输入产生的临时空格破坏对齐
  const rawCell = view.state.sliceDoc(found.cell.rawFrom, found.cell.rawTo);
  const trimmedRaw = rawCell.trim();
  const padBefore = trimmedRaw ? rawCell.slice(0, rawCell.indexOf(trimmedRaw)) : rawCell;
  const padAfter = trimmedRaw ? rawCell.slice(rawCell.indexOf(trimmedRaw) + trimmedRaw.length) : "";

  const editor = document.createElement("div");
  editor.className = "cm-md-table-cell-editor";
  editor.setAttribute("contenteditable", "plaintext-only");
  const initialText = unescapeCellText(found.cell.text);
  editor.textContent = initialText;
  td.classList.add("cm-md-table-cell-editing");
  td.replaceChildren(editor);

  let composing = false;
  const pushInput = () => {
    if (activeCellEdit) dispatchActiveCellInput(view, activeCellEdit);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // contenteditable 的按键不交给 CodeMirror，否则 Tab / Enter / Mod-b 会被 keymap 抢走
    e.stopPropagation();
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const key = e.key.toLowerCase();
      const isZ = e.code === "KeyZ" || key === "z";
      const isY = e.code === "KeyY" || key === "y";
      if (isZ || isY) {
        e.preventDefault();
        const isRedo = isY || e.shiftKey;
        // 单一历史栈：格内撤销 / 重做直接走 CM 历史；文档变化由 tableCellEditSync 同步回编辑框
        const changed = isRedo ? redo(view) : undo(view);
        if (changed && !activeCellEdit) view.focus();
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      commitActiveTableCell(view);
      view.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelActiveTableCell(view);
      view.focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
      commitActiveTableCell(view);
      navigateEditableCell(view, e.shiftKey ? -1 : 1);
    }
  };
  const onBlur = () => commitActiveTableCell(view);
  const onCompositionStart = () => {
    composing = true;
  };
  const onCompositionEnd = () => {
    composing = false;
    pushInput();
  };
  const onInput = (e: Event) => {
    if (composing || (e as InputEvent).isComposing) return;
    pushInput();
  };
  const onMouseDown = (e: MouseEvent) => {
    // 编辑框内的点击交给浏览器做原生光标定位 / 拖选：阻止事件冒泡到 CodeMirror。
    // 否则 tableClickHandler 对编辑框目标返回 true，CM 会替我们 preventDefault，
    // 浏览器无法移动 contenteditable 光标（只剩方向键可动）。
    e.stopPropagation();
  };
  editor.addEventListener("keydown", onKeyDown);
  editor.addEventListener("blur", onBlur);
  editor.addEventListener("compositionstart", onCompositionStart);
  editor.addEventListener("compositionend", onCompositionEnd);
  editor.addEventListener("input", onInput);
  editor.addEventListener("mousedown", onMouseDown);
  activeCellEdit = {
    from,
    row,
    col,
    td,
    tableEl,
    editor,
    padBefore,
    padAfter,
    startUndoDepth: undoDepth(view.state),
    shapeRows: found.model!.rows.length,
    shapeCols: found.model!.columns,
    isolateNext: true,
    cleanup() {
      editor.removeEventListener("keydown", onKeyDown);
      editor.removeEventListener("blur", onBlur);
      editor.removeEventListener("compositionstart", onCompositionStart);
      editor.removeEventListener("compositionend", onCompositionEnd);
      editor.removeEventListener("input", onInput);
      editor.removeEventListener("mousedown", onMouseDown);
    },
  };
  editor.focus();
  // 点击进入时把光标放到点击位置（不再全选，避免按一下退格/输入就清空整格）；
  // Tab 换格时落到文本末尾，继续输入即可追加。
  const caret = point ? caretOffsetFromPoint(editor, point.x, point.y) : null;
  setEditorCaret(editor, caret ?? initialText.length);
}

/**
 * 按 doc 区间定位表格 widget 的 <table> DOM。
 * 不能用 view.dom.querySelector：多表文档里它永远返回第一张表，
 * Tab 换格会把编辑框挂到错误表格的单元格上（与 deleteTable 的反查方式一致）。
 */
function findTableElByRange(view: EditorView, from: number, to: number): HTMLElement | null {
  for (const el of view.dom.querySelectorAll<HTMLElement>(".cm-md-table")) {
    let pos: number;
    try {
      pos = view.posAtDOM(el);
    } catch {
      continue; // 元素已脱离视图，跳过
    }
    if (pos >= from && pos <= to) return el;
  }
  return null;
}

/** 编辑态下的 Tab / Shift-Tab：在同一张表的单元格间循环 */
function navigateEditableCell(view: EditorView, dir: 1 | -1): boolean {
  const coord = lastCell;
  if (!coord) return false;
  // commit 会清空 activeCellEdit，因此重新按 lastCell 定位当前表格的 DOM
  const found = cellAt(view.state, coord);
  if (!found?.model) return false;
  const model = found.model;
  const tableEl = findTableElByRange(view, model.from, model.to);
  if (!tableEl) return false;
  const flat: CellCoord[] = [];
  model.rows.forEach((r, ri) => {
    r.cells.forEach((_, ci) => {
      flat.push({ from: coord.from, row: ri, col: ci });
    });
  });
  if (!flat.length) return false;
  const idx = Math.max(
    0,
    flat.findIndex((c) => c.row === coord.row && c.col === coord.col),
  );
  const next = flat[(idx + dir + flat.length) % flat.length];
  const td = tableEl.querySelector<HTMLElement>(
    `td[data-row="${next.row}"][data-col="${next.col}"], th[data-row="${next.row}"][data-col="${next.col}"]`,
  );
  if (!td) return false;
  editTableCell(view, td, tableEl, next.from, next.row, next.col);
  return true;
}

/**
 * 点击渲染态表格的单元格：直接进入就地编辑（表格本身始终可见，扩展操作不中断）。
 */
export const tableClickHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const target = event.target as HTMLElement | null;
    const cell = target?.closest?.("th, td") as HTMLElement | null;
    const tableEl = target?.closest?.(".cm-md-table") as HTMLElement | null;
    if (!target || !cell || !tableEl) return false;
    // 工具按钮 / 链接 / 行列表柄 / 正在编辑的输入框各自处理事件
    // 注意：不能查 [contenteditable]——CodeMirror 的 .cm-content 本身就有该属性
    if (
      target.closest(".cm-md-table-tools-btn") ||
      target.closest(".cm-md-table-handle") ||
      target.closest("a") ||
      target.closest(".cm-md-table-cell-editor")
    )
      return true;

    let pos: number | null = null;
    try {
      const domPos = view.posAtDOM(tableEl);
      if (typeof domPos === "number") pos = domPos;
    } catch {
      // 回退到坐标映射
    }
    if (pos == null) pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos == null) return false;

    const model = tablesOf(view.state).find((t) => pos! >= t.from && pos! <= t.to);
    if (!model) return false;
    const ri = Number(cell.dataset.row);
    const ci = Number(cell.dataset.col);
    event.preventDefault();
    editTableCell(view, cell, tableEl, model.from, ri, ci, {
      x: event.clientX,
      y: event.clientY,
    });
    return true;
  },
});

/**
 * 删除整张表格：移除表格块及其后（或前）一个换行，整次删除只占一步撤销历史。
 */
export function deleteTable(view: EditorView, tableEl?: HTMLElement): boolean {
  const all = tablesOf(view.state);
  let tableIndex = -1;
  if (tableEl) {
    let pos: number | null = null;
    try {
      const p = view.posAtDOM(tableEl);
      if (typeof p === "number") pos = p;
    } catch {
      // 回退到最近单元格
    }
    if (pos != null) tableIndex = all.findIndex((t) => pos! >= t.from && pos! <= t.to);
  }
  if (tableIndex < 0 && lastCell) {
    tableIndex = all.findIndex((t) => lastCell!.from >= t.from && lastCell!.from <= t.to);
  }
  if (tableIndex < 0) {
    const model = tableAt(view.state, view.state.selection.main.head);
    if (model) tableIndex = all.findIndex((t) => t.from === model.from);
  }
  if (tableIndex < 0) return false;

  closeTableMenu();
  if (activeCellEdit) {
    // 正在编辑同一张表：直接取消；编辑其它表：先提交，保证未写回文本不丢
    if (activeCellEdit.from === all[tableIndex].from) cancelActiveTableCell(view);
    else commitActiveTableCell(view);
  }
  const target = tablesOf(view.state)[tableIndex];
  if (!target) return false;
  const doc = view.state.doc;
  const firstLine = doc.lineAt(target.from);
  const lastLine = doc.lineAt(target.to);
  const nextLine = lastLine.number < doc.lines ? doc.line(lastLine.number + 1) : null;
  const prevLine = firstLine.number > 1 ? doc.line(firstLine.number - 1) : null;
  let from = firstLine.from;
  let to = lastLine.to;
  if (nextLine && nextLine.text.trim() === "") {
    // 表格后紧跟空行：连空行一起删，避免残留多余空行
    to = nextLine.number < doc.lines ? doc.line(nextLine.number + 1).from : nextLine.to;
  } else if (nextLine) {
    to = nextLine.from;
  } else if (prevLine && prevLine.text.trim() === "" && firstLine.number > 2) {
    from = doc.line(firstLine.number - 2).to;
  } else if (prevLine) {
    from = prevLine.to;
  }
  if (lastCell && lastCell.from >= target.from && lastCell.from <= target.to) lastCell = null;
  view.dispatch({
    changes: { from, to, insert: "" },
    selection: { anchor: from },
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

/* ---------------- Tab / Shift-Tab 导航 ---------------- */

/** 在相邻单元格间跳转并把光标放进源码；首/末格跳到表格外。返回 false 交回列表缩进。 */
export function tableNavigateCell(view: EditorView, dir: 1 | -1): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (state.selection.ranges.length !== 1 || !sel.empty) return false;
  const model = tableAt(state, sel.head);
  if (!model) return false;
  const here = locateCell(model, state, sel.head);
  let index = here.col;
  for (let i = 0; i < here.row; i++) index += model.rows[i].cells.length;
  const next = index + dir;
  let anchor = sel.head;

  if (next < 0) {
    const firstLn = state.doc.lineAt(model.from).number;
    anchor = firstLn > 1 ? state.doc.line(firstLn - 1).to : 0;
  } else if (next >= model.rows.reduce((n, r) => n + r.cells.length, 0)) {
    const lastLn = state.doc.lineAt(Math.max(model.from, model.to - 1)).number;
    anchor = lastLn < state.doc.lines ? state.doc.line(lastLn + 1).from : state.doc.length;
  } else {
    let k = 0;
    outer: for (const row of model.rows) {
      for (const cell of row.cells) {
        if (k++ === next) {
          anchor = cell.from;
          break outer;
        }
      }
    }
  }
  view.dispatch({ selection: { anchor }, scrollIntoView: true });
  view.focus();
  return true;
}

/* ---------------- 行列 / 对齐命令 ---------------- */

let tableHost: EditorHost = {};
/** 由 main.ts 注入宿主能力（失败提示、外链打开） */
export function configureTableCommands(host: EditorHost): void {
  tableHost = host;
}

export type TableAction =
  | "row-above"
  | "row-below"
  | "col-left"
  | "col-right"
  | "row-up"
  | "row-down"
  | "col-move-left"
  | "col-move-right"
  | "row-delete"
  | "col-delete"
  | "align-left"
  | "align-center"
  | "align-right";

function alignToken(a: Align): string {
  return a === "center" ? ":---:" : a === "right" ? "---:" : "---";
}

function rowText(cells: string[]): string {
  return `| ${cells.map((c) => (c.trim() ? c.trim() : "  ")).join(" | ")} |`;
}

/** 重建表格后计算 row（0 = 表头；数据行要 +1 跳过分隔行）第 col 列在整块文本中的偏移 */
function cellPosInText(text: string, row: number, col: number): number {
  const lines = text.split("\n");
  let base = 0;
  for (let r = 0; r < row && r < lines.length; r++) base += lines[r].length + 1;
  const line = lines[row] ?? "";
  const math = inlineMathRanges(line);
  let bars = 0;
  for (let i = 0; i < line.length; i++) {
    if (!isCellSeparatorAt(line, i, math)) continue;
    bars++;
    if (bars === col + 2) {
      let p = i + 1;
      while (p < line.length && line[p] === " ") p++;
      return base + p;
    }
  }
  return base;
}

function replaceWholeTable(
  view: EditorView,
  model: TableModel,
  rows: string[][],
  aligns: Align[],
  targetRow: number,
  targetCol: number,
): void {
  const columns = Math.max(1, ...rows.map((r) => r.length));
  const paddedRows = rows.map((r) => {
    const copy = r.slice();
    while (copy.length < columns) copy.push("");
    return copy.length > columns ? copy.slice(0, columns) : copy;
  });
  const paddedAligns: Align[] = Array.from({ length: columns }, (_, i) => aligns[i] ?? "left");
  const lines = [
    rowText(paddedRows[0]),
    `| ${paddedAligns.map((a) => alignToken(a ?? "left")).join(" | ")} |`,
    ...paddedRows.slice(1).map(rowText),
  ];
  const insert = lines.join("\n");
  const lineIdx = targetRow === 0 ? 0 : targetRow + 1;
  view.dispatch({
    changes: { from: model.from, to: model.to, insert },
    selection: { anchor: model.from + cellPosInText(insert, lineIdx, targetCol) },
    scrollIntoView: true,
  });
  lastCell = { from: model.from, row: targetRow, col: targetCol };
  view.focus();
}

/** 把数据行 from 移动到 to（0 = 表头，两者都必须是数据行索引）；单次 dispatch 进撤销历史 */
function moveTableRow(
  view: EditorView,
  model: TableModel,
  cells: string[][],
  aligns: Align[],
  from: number,
  to: number,
  keepCol: number,
): boolean {
  if (from === to || from < 1 || to < 1 || from >= cells.length || to >= cells.length) return false;
  const [moved] = cells.splice(from, 1);
  cells.splice(to, 0, moved ?? "");
  replaceWholeTable(view, model, cells, aligns, to, Math.min(keepCol, cells[0].length - 1));
  return true;
}

/** 把列 from 移动到 to，对齐信息（: 位置）跟随列一起移动；单次 dispatch 进撤销历史 */
function moveTableColumn(
  view: EditorView,
  model: TableModel,
  cells: string[][],
  aligns: Align[],
  row: number,
  from: number,
  to: number,
): boolean {
  if (from === to || from < 0 || to < 0) return false;
  const columns = cells[0]?.length ?? 0;
  if (from >= columns || to >= columns) return false;
  for (const r of cells) {
    const [moved] = r.splice(from, 1);
    r.splice(to, 0, moved ?? "");
  }
  const [movedAlign] = aligns.splice(from, 1);
  aligns.splice(to, 0, movedAlign ?? "left");
  replaceWholeTable(view, model, cells, aligns, row, to);
  return true;
}

/** 行/列握柄菜单指定的目标：按表格序号定位，避免编辑提交改变前面表格长度后偏移失效 */
export interface TableActionTarget {
  tableIndex: number;
  row: number;
  col: number;
}

/** 执行一条表格命令；优先使用菜单传入的明确目标，其次最近点击/编辑的单元格，最后回退到光标所在表格 */
export function runTableAction(
  view: EditorView,
  action: TableAction,
  target?: TableActionTarget,
): boolean {
  // 编辑态下先提交，避免命令与未写回的文本互相覆盖
  commitActiveTableCell(view);
  const { state } = view;
  const sel = state.selection.main;
  let model: TableModel | null = null;
  let row = 0;
  let col = 0;
  if (target) {
    const picked = tablesOf(state)[target.tableIndex] ?? null;
    if (picked) {
      model = picked;
      row = Math.min(Math.max(0, target.row), picked.rows.length - 1);
      col = Math.min(Math.max(0, target.col), Math.max(0, picked.columns - 1));
    }
  }
  if (!model && lastCell) {
    const found = cellAt(state, lastCell);
    if (found?.model) {
      model = found.model;
      row = lastCell.row;
      col = lastCell.col;
    }
  }
  if (!model) {
    model = tableAt(state, sel.head);
    if (model) ({ row, col } = locateCell(model, state, sel.head));
  }
  if (!model) {
    tableHost.notify?.("请先把光标放到表格单元格内");
    return false;
  }
  const columns = Math.max(1, model.columns);
  const cells = model.rows.map((r) => {
    const arr = r.cells.map((c) => c.text);
    while (arr.length < columns) arr.push("");
    return arr.length > columns ? arr.slice(0, columns) : arr;
  });
  const aligns: Align[] = Array.from({ length: columns }, (_, i) => model.aligns[i] ?? "left");

  if (action === "row-above" || action === "row-below") {
    const blank = Array.from({ length: model.columns }, () => "  ");
    const newRow = rowText(blank);
    const newRowIdx = row === 0 ? 1 : action === "row-above" ? row : row + 1;
    if (row === 0) {
      // 表头上下都必须插到分隔行之后，否则会破坏 markdown 表格结构
      const line = state.doc.line(model.delimiterLine);
      view.dispatch({
        changes: { from: line.to, insert: `\n${newRow}` },
        selection: { anchor: line.to + 3 },
        scrollIntoView: true,
      });
    } else {
      const line = state.doc.line(model.rows[row].line);
      const above = action === "row-above";
      view.dispatch({
        changes: above
          ? { from: line.from, insert: `${newRow}\n` }
          : { from: line.to, insert: `\n${newRow}` },
        selection: { anchor: above ? line.from + 2 : line.to + 3 },
        scrollIntoView: true,
      });
    }
    lastCell = { from: model.from, row: newRowIdx, col };
    view.focus();
    return true;
  }

  if (action === "col-left" || action === "col-right") {
    const at = action === "col-left" ? col : col + 1;
    for (const r of cells) r.splice(at, 0, "  ");
    aligns.splice(at, 0, "left");
    replaceWholeTable(view, model, cells, aligns, row, at);
    return true;
  }

  if (action === "row-delete") {
    // 删表头会让分隔行变成表头，破坏 markdown 表格结构
    if (row === 0) {
      tableHost.notify?.("表头不能删除，请选择数据行");
      return false;
    }
    if (model.rows.length <= 1) {
      tableHost.notify?.("表格至少要保留一行");
      return false;
    }
    const line = state.doc.line(model.rows[row].line);
    view.dispatch({
      changes: { from: line.from, to: Math.min(state.doc.length, line.to + 1), insert: "" },
      selection: { anchor: line.from },
      scrollIntoView: true,
    });
    lastCell = { from: model.from, row: Math.min(row - 1, model.rows.length - 2), col };
    view.focus();
    return true;
  }

  if (action === "col-delete") {
    if (model.columns <= 1) {
      tableHost.notify?.("表格至少要保留一列");
      return false;
    }
    for (const r of cells) r.splice(col, 1);
    if (col < aligns.length) aligns.splice(col, 1);
    replaceWholeTable(view, model, cells, aligns, row, Math.min(col, cells[0].length - 1));
    return true;
  }

  if (action === "row-up" || action === "row-down") {
    if (row === 0 || (action === "row-up" && row === 1)) {
      tableHost.notify?.("表头不能移动，请选择数据行");
      return false;
    }
    if (action === "row-down" && row >= cells.length - 1) {
      tableHost.notify?.("已经是最后一行");
      return false;
    }
    return moveTableRow(
      view,
      model,
      cells,
      aligns,
      row,
      action === "row-up" ? row - 1 : row + 1,
      col,
    );
  }

  if (action === "col-move-left" || action === "col-move-right") {
    const to = action === "col-move-left" ? col - 1 : col + 1;
    if (to < 0) {
      tableHost.notify?.("已经是第一列");
      return false;
    }
    if (to > columns - 1) {
      tableHost.notify?.("已经是最后一列");
      return false;
    }
    return moveTableColumn(view, model, cells, aligns, row, col, to);
  }

  // 对齐：循环切换或按指定值写入分隔行，单元格内容不变
  const nextAlign: Align =
    action === "align-left"
      ? "left"
      : action === "align-center"
        ? "center"
        : action === "align-right"
          ? "right"
          : aligns[col] === "left"
            ? "center"
            : aligns[col] === "center"
              ? "right"
              : "left";
  aligns[col] = nextAlign;
  const line = state.doc.line(model.delimiterLine);
  view.dispatch({
    changes: {
      from: line.from,
      to: line.to,
      insert: `| ${aligns.map((a) => alignToken(a ?? "left")).join(" | ")} |`,
    },
  });
  view.focus();
  return true;
}

/* ---------------- 行 / 列悬停握柄 ---------------- */

const SVG_NS = "http://www.w3.org/2000/svg";

function createGrip(): HTMLElement {
  const grip = document.createElement("span");
  grip.className = "cm-md-table-grip";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("width", "10");
  svg.setAttribute("height", "10");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  for (const [cx, cy] of [
    [3, 2],
    [7, 2],
    [3, 5],
    [7, 5],
    [3, 8],
    [7, 8],
  ]) {
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", String(cx));
    dot.setAttribute("cy", String(cy));
    dot.setAttribute("r", "1.1");
    svg.appendChild(dot);
  }
  grip.appendChild(svg);
  return grip;
}

/**
 * 在渲染态单元格里挂上操作握柄：
 * - 表头行每个单元格挂列握柄（位于列上方，点击打开列菜单，按住拖动整列排序）
 * - 数据行首列挂行握柄（位于行左侧，点击打开行菜单，按住拖动整行排序）
 * 单元格进入就地编辑时会被替换掉，提交 / 取消后由调用方重新挂载。
 */
export function mountTableHandles(
  cellEl: HTMLElement,
  view: EditorView,
  tableEl: HTMLElement,
  row: number,
  col: number,
): void {
  const kind: "row" | "col" | null = row === 0 ? "col" : col === 0 ? "row" : null;
  if (!kind) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `cm-md-table-handle cm-md-table-${kind}-handle`;
  btn.dataset.row = String(row);
  btn.dataset.col = String(col);
  btn.title = kind === "col" ? "列：点击菜单，按住拖动排序" : "行：点击菜单，按住拖动排序";
  btn.setAttribute("aria-label", btn.title);
  btn.appendChild(createGrip());
  // 拖拽消耗了本次手势时抑制紧随的 click，避免松手后又弹出菜单
  let gestureConsumed = false;
  btn.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    startHandleGesture(view, tableEl, btn, kind, row, col, e, () => {
      gestureConsumed = true;
    });
  });
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (gestureConsumed) {
      gestureConsumed = false;
      return;
    }
    openTableHandleMenu(view, tableEl, btn, kind, row, col);
  });
  cellEl.appendChild(btn);
}

/** 握柄点击入口：先按 DOM 位置定位当前表格，再交给菜单（菜单内部会先提交未写回的单元格） */
export function openTableHandleMenu(
  view: EditorView,
  tableEl: HTMLElement,
  anchorEl: HTMLElement,
  kind: "row" | "col",
  row: number,
  col: number,
): void {
  let pos: number | null = null;
  try {
    const p = view.posAtDOM(tableEl);
    if (typeof p === "number") pos = p;
  } catch {
    // 回退到光标所在表格
  }
  const all = tablesOf(view.state);
  let tableIndex = pos != null ? all.findIndex((t) => pos! >= t.from && pos! <= t.to) : -1;
  if (tableIndex < 0) {
    const head = view.state.selection.main.head;
    tableIndex = all.findIndex((t) => head >= t.from && head <= t.to);
  }
  if (tableIndex < 0) return;
  openTableMenu(view, anchorEl, { kind, tableIndex, row, col });
}

/* ---------------- 握柄拖拽排序（按住拖动行/列，单击仍打开菜单） ---------------- */

interface DragSession {
  update: (x: number, y: number) => void;
  finish: () => void;
  cancel: () => void;
}

/** 移动超过该距离才算拖拽（否则视为点击打开菜单），Notion/Obsidian 的体感标准 */
const DRAG_THRESHOLD = 4;
/** 指针距可视区上下边缘小于该距离时自动滚屏 */
const EDGE_SCROLL_MARGIN = 40;
const EDGE_SCROLL_SPEED = 12;

/**
 * 握柄 pointerdown 后的手势状态机：
 * 移动 < DRAG_THRESHOLD → 松手走 click 打开菜单；超过阈值 → 进入拖拽，Esc / pointercancel 取消。
 */
function startHandleGesture(
  view: EditorView,
  tableEl: HTMLElement,
  btn: HTMLElement,
  kind: "row" | "col",
  row: number,
  col: number,
  start: { clientX: number; clientY: number },
  onConsumed: () => void,
): void {
  const startX = start.clientX;
  const startY = start.clientY;
  let dragging = false;
  let session: DragSession | null = null;

  const endDrag = () => {
    session?.cancel();
    session = null;
    dragging = false;
    btn.classList.remove("is-dragging");
    cleanup();
  };
  const cleanup = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    view.focus();
  };
  const onMove = (e: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
      dragging = true;
      onConsumed();
      btn.classList.add("is-dragging");
      const s = beginTableDrag(view, tableEl, kind, row, col);
      session = s;
      if (!s) {
        endDrag();
        return;
      }
    }
    session?.update(e.clientX, e.clientY);
  };
  const onUp = () => {
    const cur = session;
    const wasDragging = dragging;
    session = null;
    dragging = false;
    btn.classList.remove("is-dragging");
    cleanup();
    if (wasDragging && cur) cur.finish();
    // 未拖动：不在这里处理，click 事件随后照常打开菜单
  };
  const onCancel = () => endDrag();
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  document.addEventListener("keydown", onKey, true);
}

/**
 * 开始一次行/列拖拽：先提交未写回的单元格编辑（可能重建 widget DOM，需重新定位表格），
 * 然后进入纯视图层反馈——间隙指示线 + 拖拽源高亮，落点只在 finish 时经单次 dispatch 写入文档。
 */
function beginTableDrag(
  view: EditorView,
  tableEl: HTMLElement,
  kind: "row" | "col",
  row: number,
  col: number,
): DragSession | null {
  closeTableMenu();
  // 提交编辑可能重建 widget DOM：先按当前 DOM 定位表格序号，提交后再重新定位
  const before = tablesOf(view.state);
  let pos: number | null = null;
  try {
    const p = view.posAtDOM(tableEl);
    if (typeof p === "number") pos = p;
  } catch {
    pos = null;
  }
  const tableIndex = pos != null ? before.findIndex((t) => pos! >= t.from && pos! <= t.to) : -1;
  if (tableIndex < 0) return null;
  commitActiveTableCell(view);
  const model = tablesOf(view.state)[tableIndex];
  const el = model
    ? (findTableElByRange(view, model.from, model.to) as HTMLTableElement | null)
    : null;
  if (!model || !el) return null;

  // 间隙指示线挂 body（缩放容器之外）+ fixed 视口坐标，与表格菜单同一套定位方案
  const indicator = document.createElement("div");
  indicator.className = `cm-md-table-drag-indicator cm-md-table-drag-${kind}`;
  document.body.appendChild(indicator);

  // 拖拽源整体高亮（整行 / 整列）
  const srcCells: HTMLElement[] = [];
  if (kind === "row") {
    const tr = el.rows[row];
    if (tr) {
      tr.classList.add("cm-md-table-dragging-src");
      srcCells.push(tr);
    }
  } else {
    for (const tr of el.rows) {
      const td = tr.cells[col];
      if (td) {
        td.classList.add("cm-md-table-dragging-src");
        srcCells.push(td);
      }
    }
  }
  document.body.classList.add("cm-md-table-dragging");

  const removeFeedback = () => {
    indicator.remove();
    for (const c of srcCells) c.classList.remove("cm-md-table-dragging-src");
    document.body.classList.remove("cm-md-table-dragging");
  };

  let lastX = -1;
  let lastY = -1;
  // 插入间隙索引（以未移除被拖项的当前 DOM 计）；<0 表示尚无有效落点
  let insertIndex = -1;
  let rafId = 0;

  const update = (x: number, y: number) => {
    lastX = x;
    lastY = y;
    const rect = el.getBoundingClientRect();
    if (kind === "row") {
      const n = el.rows.length;
      if (!n) return;
      let i = 0;
      for (let j = 0; j < n; j++) {
        const r = el.rows[j].getBoundingClientRect();
        if (y > r.top + r.height / 2) i = j + 1;
      }
      insertIndex = Math.min(Math.max(1, i), n);
      const lineY =
        insertIndex < n
          ? el.rows[insertIndex].getBoundingClientRect().top
          : el.rows[n - 1].getBoundingClientRect().bottom;
      indicator.style.left = `${Math.round(rect.left)}px`;
      indicator.style.width = `${Math.round(rect.width)}px`;
      indicator.style.top = `${Math.round(lineY)}px`;
    } else {
      const headerRow = el.rows[0];
      const n = headerRow?.cells.length ?? 0;
      if (!n) return;
      let i = 0;
      for (let j = 0; j < n; j++) {
        const c = headerRow.cells[j].getBoundingClientRect();
        if (x > c.left + c.width / 2) i = j + 1;
      }
      insertIndex = Math.min(Math.max(0, i), n);
      const lineX =
        insertIndex < n
          ? headerRow.cells[insertIndex].getBoundingClientRect().left
          : headerRow.cells[n - 1].getBoundingClientRect().right;
      indicator.style.top = `${Math.round(rect.top)}px`;
      indicator.style.height = `${Math.round(rect.height)}px`;
      indicator.style.left = `${Math.round(lineX)}px`;
    }
  };

  // 指针停在可视区边缘时持续滚屏；滚动后表格 rect 变化，需重算指示线
  const edgeScroll = () => {
    if (lastY >= 0) {
      const viewRect = view.scrollDOM.getBoundingClientRect();
      let dy = 0;
      if (lastY < viewRect.top + EDGE_SCROLL_MARGIN) dy = -EDGE_SCROLL_SPEED;
      else if (lastY > viewRect.bottom - EDGE_SCROLL_MARGIN) dy = EDGE_SCROLL_SPEED;
      if (dy) {
        view.scrollDOM.scrollTop += dy;
        update(lastX, lastY);
      }
    }
    rafId = requestAnimationFrame(edgeScroll);
  };
  if (typeof requestAnimationFrame === "function") rafId = requestAnimationFrame(edgeScroll);
  const stopEdgeScroll = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  };

  return {
    update,
    finish: () => {
      stopEdgeScroll();
      removeFeedback();
      const i = insertIndex;
      if (i < 0) return;
      const m = tablesOf(view.state)[tableIndex];
      if (!m) return;
      const columns = Math.max(1, m.columns);
      const cells = m.rows.map((r) => {
        const arr = r.cells.map((c) => c.text);
        while (arr.length < columns) arr.push("");
        return arr.length > columns ? arr.slice(0, columns) : arr;
      });
      const aligns: Align[] = Array.from({ length: columns }, (_, k) => m.aligns[k] ?? "left");
      if (kind === "row") {
        const k = Math.min(Math.max(1, i > row ? i - 1 : i), cells.length - 1);
        if (k === row) return; // 拖回原位：不写文档、不进撤销历史
        moveTableRow(view, m, cells, aligns, row, k, col);
      } else {
        const k = Math.min(Math.max(0, i > col ? i - 1 : i), columns - 1);
        if (k === col) return;
        moveTableColumn(view, m, cells, aligns, row, col, k);
      }
    },
    cancel: () => {
      stopEdgeScroll();
      removeFeedback();
    },
  };
}

/* ---------------- 表格操作浮动菜单 ---------------- */

interface ActiveMenu {
  el: HTMLElement;
  cleanup: () => void;
}

let activeMenu: ActiveMenu | null = null;

export function closeTableMenu(): void {
  activeMenu?.cleanup();
  activeMenu = null;
}

export interface TableMenuTarget extends TableActionTarget {
  kind: "row" | "col";
}

type MenuEntry =
  | { divider: true }
  | {
      divider?: false;
      action: TableAction;
      label: string;
      icon?: string;
      active?: boolean;
      disabled?: boolean;
    };

const ICON_PATHS: Record<string, string[]> = {
  "col-left": ["M13 8H3", "M7 4 3 8l4 4"],
  "col-right": ["M3 8h10", "M9 4l4 4-4 4"],
  "row-above": ["M8 13V3", "M4 7l4-4 4 4"],
  "row-below": ["M8 3v10", "M4 9l4 4 4-4"],
  trash: ["M3 5h10", "M6 5V3h4v2", "M5 5l.5 8h5L11 5"],
  "align-left": ["M2 4h12", "M2 8h8", "M2 12h10"],
  "align-center": ["M2 4h12", "M4 8h8", "M3 12h10"],
  "align-right": ["M2 4h12", "M6 8h8", "M4 12h10"],
};

function createMenuIcon(key: string): HTMLElement {
  const icon = document.createElement("span");
  icon.className = "cm-md-table-menu-icon";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICON_PATHS[key] ?? []) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  icon.appendChild(svg);
  return icon;
}

const GENERIC_MENU: MenuEntry[] = [
  { action: "row-above", label: "在上方插入行" },
  { action: "row-below", label: "在下方插入行" },
  { divider: true },
  { action: "col-left", label: "在左侧插入列" },
  { action: "col-right", label: "在右侧插入列" },
  { action: "row-delete", label: "删除当前行" },
  { action: "col-delete", label: "删除当前列" },
  { divider: true },
  { action: "align-left", label: "列对齐：左对齐" },
  { action: "align-center", label: "列对齐：居中" },
  { action: "align-right", label: "列对齐：右对齐" },
];

function menuEntriesFor(
  target: TableMenuTarget | undefined,
  activeAlign: Align | null,
  table: TableModel | null,
): MenuEntry[] {
  if (!target) return GENERIC_MENU;
  if (target.kind === "col") {
    const columns = Math.max(1, table?.columns ?? 1);
    return [
      { action: "col-left", label: "在左边插入一列", icon: "col-left" },
      { action: "col-right", label: "在右边插入一列", icon: "col-right" },
      { divider: true },
      // 移动项与握柄拖拽共用同一套 move 命令，边界处置灰
      { action: "col-move-left", label: "左移一列", icon: "col-left", disabled: target.col <= 0 },
      {
        action: "col-move-right",
        label: "右移一列",
        icon: "col-right",
        disabled: target.col >= columns - 1,
      },
      { action: "col-delete", label: "删除列", icon: "trash" },
      { divider: true },
      { action: "align-left", label: "居左", icon: "align-left", active: activeAlign === "left" },
      {
        action: "align-center",
        label: "居中",
        icon: "align-center",
        active: activeAlign === "center",
      },
      {
        action: "align-right",
        label: "居右",
        icon: "align-right",
        active: activeAlign === "right",
      },
    ];
  }
  const rows = table?.rows.length ?? 0;
  return [
    { action: "row-above", label: "在上方插入一行", icon: "row-above" },
    { action: "row-below", label: "在下方插入一行", icon: "row-below" },
    { divider: true },
    // 表头（row 0）不可移动，第一个数据行（row 1）不能再上移
    { action: "row-up", label: "上移一行", icon: "row-above", disabled: target.row <= 1 },
    {
      action: "row-down",
      label: "下移一行",
      icon: "row-below",
      disabled: target.row >= rows - 1,
    },
    { action: "row-delete", label: "删除行", icon: "trash" },
  ];
}

/**
 * 挂在当前视图上的表格菜单：
 * - 传入 target 时为行/列专属菜单（由握柄打开，对齐项高亮当前列对齐）
 * - 未传 target 时保留通用的整表菜单（顶栏按钮与表格「⋯」共用，按最近单元格/光标定位）
 */
export function openTableMenu(
  view: EditorView,
  anchorEl: HTMLElement,
  target?: TableMenuTarget,
): void {
  // 先取锚点位置：提交单元格编辑可能重建 widget DOM，导致锚点元素脱离文档
  const anchor = anchorEl.querySelector<HTMLElement>(".cm-md-table-grip") ?? anchorEl;
  const rect = anchor.getBoundingClientRect();
  closeTableMenu();
  commitActiveTableCell(view);

  let activeAlign: Align | null = null;
  let table: TableModel | null = null;
  if (target) {
    table = tablesOf(view.state)[target.tableIndex] ?? null;
    if (!table) return;
    if (target.kind === "col") activeAlign = table.aligns[target.col] ?? "left";
  }

  const el = document.createElement("div");
  el.className = target ? "cm-md-table-menu cm-md-table-menu-compact" : "cm-md-table-menu";
  el.dataset.tableMenuKind = target?.kind ?? "table";
  el.setAttribute("role", "menu");
  if (!target) {
    const title = document.createElement("div");
    title.className = "cm-md-table-menu-title";
    title.textContent = "表格操作（先点一个单元格）";
    el.appendChild(title);
  }
  for (const entry of menuEntriesFor(target, activeAlign, table)) {
    if (entry.divider) {
      el.appendChild(document.createElement("hr"));
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.tableAction = entry.action;
    if (entry.active) {
      btn.classList.add("is-active");
      btn.dataset.active = "true";
    }
    if (entry.disabled) {
      btn.disabled = true;
      btn.classList.add("is-disabled");
    }
    if (entry.icon) btn.appendChild(createMenuIcon(entry.icon));
    btn.appendChild(document.createTextNode(entry.label));
    el.appendChild(btn);
  }
  // 挂到 body（不在缩放变换容器内），固定定位按视口坐标计算，缩放时也不会偏移或缩小
  document.body.appendChild(el);

  const size = el.getBoundingClientRect();
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - size.width - 8));
  const below = rect.bottom + 6;
  const top =
    below + size.height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - size.height - 6);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-table-action]");
    if (!btn) return;
    e.stopPropagation();
    if (runTableAction(view, btn.dataset.tableAction as TableAction, target)) closeTableMenu();
  });

  const onPointer = (e: PointerEvent) => {
    const t = e.target as HTMLElement;
    if (
      el.contains(t) ||
      t.closest(".cm-md-table-tools-btn") ||
      t.closest(".cm-md-table-handle") ||
      t.closest("#btn-table-menu")
    )
      return;
    closeTableMenu();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      closeTableMenu();
      view.focus();
    }
  };
  const onScroll = () => closeTableMenu();
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", onScroll);
  view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });

  activeMenu = {
    el,
    cleanup() {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScroll);
      view.scrollDOM.removeEventListener("scroll", onScroll);
      el.remove();
    },
  };
}
