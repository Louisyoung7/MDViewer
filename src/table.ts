/**
 * 表格增强（M7）：单元格内联格式、Tab 单元格导航、行列 / 对齐命令与菜单。
 *
 * 文档真值始终是 Markdown 字符串：命令只做 view.dispatch，天然进入撤销历史，
 * 并由既有桥接链路把增量同步给宿主。表格渲染层（live-preview 的 tableField）
 * 只消费这里导出的内联渲染函数，不参与任何写回。
 */
import { redo, undo } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type { EditorHost } from "./host";
import { findInlineMathInLine, renderMathInto } from "./math";
import { isSafeExternalUrl } from "./protocol";

export type Align = "left" | "center" | "right";

/* ---------------- 单元格内联格式渲染 ---------------- */

/** 只识别表格单元格里最常用的一组内联标记；行内代码优先，不嵌套解析 */
const INLINE_TOKEN =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\*[^*\n]+\*)|(_[^_\n]+_)|(\[[^\]\n]+\]\([^)\s]+\))/g;

/**
 * 先切出行内公式，再对非公式片段解析其它内联标记。
 * 若反过来，`$T_s=1/R_B$` 里的成对下划线会先被 `_..._` 斜体规则吃掉，公式被拆散。
 */
function appendInline(parent: Node, text: string, depth: number, host: EditorHost): void {
  const matches = text.includes("$") ? findInlineMathInLine(text, 0, []) : [];
  let cursor = 0;
  for (const m of matches) {
    if (m.from > cursor) appendMarkup(parent, text.slice(cursor, m.from), depth, host);
    const span = document.createElement("span");
    span.className = "cm-md-math cm-md-math-inline";
    renderMathInto(span, m.tex, false, text.slice(m.from, m.to));
    parent.appendChild(span);
    cursor = m.to;
  }
  if (cursor < text.length) appendMarkup(parent, text.slice(cursor), depth, host);
}

/** 非公式片段：粗体 / 斜体 / 行内代码 / 删除线 / 链接 */
function appendMarkup(parent: Node, text: string, depth: number, host: EditorHost): void {
  const re = new RegExp(INLINE_TOKEN.source, "g");
  let last = 0;
  let m = re.exec(text);
  while (m) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const token = m[0];
    if (token.startsWith("`")) {
      const code = document.createElement("code");
      code.className = "cm-md-table-code";
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith("**")) {
      const el = document.createElement("strong");
      appendInlineOrText(el, token.slice(2, -2), depth, host);
      parent.appendChild(el);
    } else if (token.startsWith("~~")) {
      const el = document.createElement("del");
      appendInlineOrText(el, token.slice(2, -2), depth, host);
      parent.appendChild(el);
    } else if (token.startsWith("*") || token.startsWith("_")) {
      const el = document.createElement("em");
      appendInlineOrText(el, token.slice(1, -1), depth, host);
      parent.appendChild(el);
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const url = link?.[2] ?? "";
      if (link && (isSafeExternalUrl(url) || url.startsWith("#"))) {
        const a = document.createElement("a");
        a.className = "cm-md-table-link";
        a.textContent = link[1];
        a.href = url;
        if (isSafeExternalUrl(url)) {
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
        parent.appendChild(a);
      } else {
        // 不支持的协议（javascript: 等）退化为纯文本
        parent.appendChild(document.createTextNode(token));
      }
    }
    last = m.index + token.length;
    m = re.exec(text);
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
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
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableHeader" || child.name === "TableRow") {
      const rawLine = state.sliceDoc(child.from, child.to).replace(/\r?\n$/, "");
      // 按未转义管道符切分：兼容省略首尾 `|` 的表格与全空单元格；
      // Lezer 的 TableRow 也可能覆盖紧跟表格、没有空行分隔的普通文本行，这里保留其文本为单单元格。
      rows.push({
        line: state.doc.lineAt(child.from).number,
        cells: splitTableRow(rawLine, child.from),
      });
    } else if (child.name === "TableDelimiter" && !delimiterLine) {
      delimiterLine = state.doc.lineAt(child.from).number;
      const raw = state.sliceDoc(child.from, child.to).replace(/\r?\n$/, "");
      aligns = alignsOfRow(splitTableRow(raw, child.from));
    }
  }
  if (!rows.length || !delimiterLine) return null;
  const firstLn = state.doc.lineAt(node.from).number;
  const lastLn = state.doc.lineAt(Math.max(node.from, node.to - 1)).number;
  return {
    from: state.doc.line(firstLn).from,
    to: state.doc.line(lastLn).to,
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
): { rows: string[][]; aligns: Align[] } {
  const model = parseTableModel(state, node);
  if (!model) return { rows: [], aligns: [] };
  return {
    rows: model.rows.map((r) => r.cells.map((c) => c.text)),
    aligns: model.aligns,
  };
}

/** 光标所在的表格（Source / Live 两种模式都可解析，语法树基于源码） */
export function tableAt(state: EditorState, pos: number): TableModel | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "Table") node = node.parent;
  return node ? parseTableModel(state, node) : null;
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
  cleanup: () => void;
}

/** 当前正在编辑的单元格；编辑期间不 dispatch，只在提交时写回源码，避免 widget 重建打断输入 */
let activeCellEdit: ActiveCellEdit | null = null;
/** 最近编辑/点击的单元格，供命令定位目标表格（表格常驻渲染时光标不在源码里） */
let lastCell: CellCoord | null = null;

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

/** 提交当前单元格编辑：纯文本写回源码，返回提交的坐标 */
export function commitActiveTableCell(view: EditorView): CellCoord | null {
  if (!activeCellEdit) return lastCell;
  const { td, tableEl, editor, from, row, col, cleanup } = activeCellEdit;
  activeCellEdit = null;
  cleanup();
  td.classList.remove("cm-md-table-cell-editing");
  const text = (editor.textContent ?? "").trim();
  const found = cellAt(view.state, { from, row, col });
  // 先把该格恢复为渲染态（含行/列握柄），避免 widget 重建前 DOM 里残留多个 editor
  td.replaceChildren();
  renderTableInline(td, found?.cell.text ?? text);
  mountTableHandles(td, view, tableEl, row, col);
  if (!found) {
    lastCell = { from, row, col };
    return lastCell;
  }
  // 只替换 trim 后的内容区间，保留单元格原有的对齐空格
  const insert = escapeCellText(text);
  view.dispatch({
    changes: { from: found.cell.from, to: found.cell.to, insert },
    scrollIntoView: false,
  });
  lastCell = { from, row, col };
  return lastCell;
}

/** 取消编辑，恢复渲染态（不写回） */
export function cancelActiveTableCell(view: EditorView): void {
  if (!activeCellEdit) return;
  const { td, tableEl, from, row, col, cleanup } = activeCellEdit;
  activeCellEdit = null;
  cleanup();
  td.classList.remove("cm-md-table-cell-editing");
  const found = cellAt(view.state, { from, row, col });
  td.replaceChildren();
  renderTableInline(td, found?.cell.text ?? "");
  mountTableHandles(td, view, tableEl, row, col);
}

function editorTextLength(editor: HTMLElement): number {
  return (editor.textContent ?? "").length;
}

/** 读取编辑器内选区的字符偏移（仅纯文本编辑框，用于本地撤销栈恢复光标） */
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

/** 让单元格进入就地编辑：显示 Markdown 源码，Enter/blur 提交，Esc 取消，Tab 换格 */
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

  const editor = document.createElement("div");
  editor.className = "cm-md-table-cell-editor";
  editor.setAttribute("contenteditable", "plaintext-only");
  const initialText = found.cell.text;
  editor.textContent = initialText;
  td.classList.add("cm-md-table-cell-editing");
  td.replaceChildren(editor);

  // 就地编辑自带的撤销栈：输入期间不提交源码，CodeMirror 的撤销历史覆盖不到未提交文本
  type Snapshot = { text: string; caret: number };
  let composing = false;
  const undoStack: Snapshot[] = [];
  const redoStack: Snapshot[] = [];
  let current: Snapshot = { text: initialText, caret: initialText.length };
  const restore = (snap: Snapshot) => {
    editor.textContent = snap.text;
    setEditorCaret(editor, snap.caret);
  };
  const record = () => {
    const text = editor.textContent ?? "";
    if (text === current.text) return;
    undoStack.push(current);
    current = { text, caret: getEditorCaret(editor) };
    redoStack.length = 0;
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
        if (isY || e.shiftKey) {
          if (redoStack.length) {
            undoStack.push(current);
            current = redoStack.pop() as Snapshot;
            restore(current);
          } else {
            // 编辑框内没有可重做的内容：退回 CodeMirror 历史
            cancelActiveTableCell(view);
            view.focus();
            redo(view);
          }
        } else if (undoStack.length) {
          redoStack.push(current);
          current = undoStack.pop() as Snapshot;
          restore(current);
        } else {
          // 编辑框内没有可撤销的内容：取消编辑并把撤销交还 CodeMirror
          cancelActiveTableCell(view);
          view.focus();
          undo(view);
        }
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
    record();
  };
  const onInput = (e: Event) => {
    if (composing || (e as InputEvent).isComposing) return;
    record();
  };
  editor.addEventListener("keydown", onKeyDown);
  editor.addEventListener("blur", onBlur);
  editor.addEventListener("compositionstart", onCompositionStart);
  editor.addEventListener("compositionend", onCompositionEnd);
  editor.addEventListener("input", onInput);
  activeCellEdit = {
    from,
    row,
    col,
    td,
    tableEl,
    editor,
    cleanup() {
      editor.removeEventListener("keydown", onKeyDown);
      editor.removeEventListener("blur", onBlur);
      editor.removeEventListener("compositionstart", onCompositionStart);
      editor.removeEventListener("compositionend", onCompositionEnd);
      editor.removeEventListener("input", onInput);
    },
  };
  editor.focus();
  // 点击进入时把光标放到点击位置（不再全选，避免按一下退格/输入就清空整格）；
  // Tab 换格时落到文本末尾，继续输入即可追加。
  const caret = point ? caretOffsetFromPoint(editor, point.x, point.y) : null;
  setEditorCaret(editor, caret ?? initialText.length);
  current = { text: initialText, caret: getEditorCaret(editor) };
}

/** 编辑态下的 Tab / Shift-Tab：在同一张表的单元格间循环 */
function navigateEditableCell(view: EditorView, dir: 1 | -1): boolean {
  const coord = lastCell;
  if (!coord) return false;
  // commit 会清空 activeCellEdit，因此重新按 lastCell 定位当前表格的 DOM
  const found = cellAt(view.state, coord);
  if (!found?.model) return false;
  const model = found.model;
  const tableEl = view.dom.querySelector<HTMLElement>(".cm-md-table");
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
 * - 表头行每个单元格挂列握柄（位于列上方，点击打开列菜单）
 * - 数据行首列挂行握柄（位于行左侧，点击打开行菜单）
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
  btn.title = kind === "col" ? "列操作" : "行操作";
  btn.setAttribute("aria-label", btn.title);
  btn.appendChild(createGrip());
  btn.addEventListener("pointerdown", (e) => e.stopPropagation());
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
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
  | { divider?: false; action: TableAction; label: string; icon?: string; active?: boolean };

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
): MenuEntry[] {
  if (!target) return GENERIC_MENU;
  if (target.kind === "col") {
    return [
      { action: "col-left", label: "在左边插入一列", icon: "col-left" },
      { action: "col-right", label: "在右边插入一列", icon: "col-right" },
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
  return [
    { action: "row-above", label: "在上方插入一行", icon: "row-above" },
    { action: "row-below", label: "在下方插入一行", icon: "row-below" },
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
  if (target) {
    const table = tablesOf(view.state)[target.tableIndex];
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
  for (const entry of menuEntriesFor(target, activeAlign)) {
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
