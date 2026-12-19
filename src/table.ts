/**
 * 表格增强（M7）：单元格内联格式、Tab 单元格导航、行列 / 对齐命令与菜单。
 *
 * 文档真值始终是 Markdown 字符串：命令只做 view.dispatch，天然进入撤销历史，
 * 并由既有桥接链路把增量同步给宿主。表格渲染层（live-preview 的 tableField）
 * 只消费这里导出的内联渲染函数，不参与任何写回。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { isSafeExternalUrl } from "./protocol";
import type { EditorHost } from "./host";
import { findInlineMathInLine, renderMathInto } from "./math";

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
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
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
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function appendInlineOrText(parent: Node, text: string, depth: number, host: EditorHost): void {
  if (depth >= 3) parent.appendChild(document.createTextNode(text));
  else appendInline(parent, text, depth + 1, host);
}

/** 把单元格 Markdown 源码渲染为受限的内联格式（只建 DOM 节点，绝不 innerHTML） */
export function renderTableInline(container: HTMLElement, text: string): void {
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

function parseTableModel(state: EditorState, node: SyntaxNode): TableModel | null {
  const rows: TableRow[] = [];
  let aligns: Align[] = [];
  let delimiterLine = 0;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableHeader" || child.name === "TableRow") {
      // 直接按未转义的管道符切分：Lezer 对全空单元格可能不产出 TableCell 节点，
      // 用它做整块重建会把「|  |  |」误判成一列并丢掉后续单元格。
      const rawLine = state.sliceDoc(child.from, child.to);
      const bars: number[] = [];
      for (let i = 0; i < rawLine.length; i++) {
        if (rawLine[i] === "|" && rawLine[i - 1] !== "\\") bars.push(i);
      }
      const cells: TableCell[] = [];
      for (let k = 0; k + 1 < bars.length; k++) {
        const s = child.from + bars[k] + 1;
        const e = child.from + bars[k + 1];
        const text = rawLine.slice(bars[k] + 1, bars[k + 1]);
        const lead = text.length - text.trimStart().length;
        const trail = text.length - text.trimEnd().length;
        const from = Math.min(e, s + lead);
        cells.push({
          from,
          to: Math.max(from, e - trail),
          rawFrom: s,
          rawTo: e,
          text: text.trim(),
        });
      }
      rows.push({ line: state.doc.lineAt(child.from).number, cells });
    } else if (child.name === "TableDelimiter" && !delimiterLine) {
      delimiterLine = state.doc.lineAt(child.from).number;
      const raw = state.sliceDoc(child.from, child.to);
      aligns = [...raw.matchAll(/\|([^|]*)/g)]
        .map((m) => m[1].trim())
        .filter(Boolean)
        .map((s) =>
          s.startsWith(":") && s.endsWith(":") ? "center" : s.endsWith(":") ? "right" : "left",
        );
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
    if (d < best) { best = d; row = ri; }
  });
  let col = 0;
  best = Infinity;
  model.rows[row].cells.forEach((c, ci) => {
    const d = Math.min(Math.abs(c.from - pos), Math.abs(c.to - pos));
    if (d < best) { best = d; col = ci; }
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

/** 单元格文本里的裸管道符会破坏表格结构，写回时转义 */
function escapeCellText(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** 提交当前单元格编辑：纯文本写回源码，返回提交的坐标 */
export function commitActiveTableCell(view: EditorView): CellCoord | null {
  if (!activeCellEdit) return lastCell;
  const { td, editor, from, row, col, cleanup } = activeCellEdit;
  activeCellEdit = null;
  cleanup();
  td.classList.remove("cm-md-table-cell-editing");
  const text = (editor.textContent ?? "").trim();
  const found = cellAt(view.state, { from, row, col });
  // 先把该格恢复为渲染态，避免 widget 重建前 DOM 里残留多个 editor
  td.replaceChildren();
  renderTableInline(td, found?.cell.text ?? text);
  if (!found) return (lastCell = { from, row, col });
  // 只替换 trim 后的内容区间，保留单元格原有的对齐空格
  const insert = escapeCellText(text);
  view.dispatch({
    changes: { from: found.cell.from, to: found.cell.to, insert },
    scrollIntoView: false,
  });
  return (lastCell = { from, row, col });
}

/** 取消编辑，恢复渲染态（不写回） */
export function cancelActiveTableCell(view: EditorView): void {
  if (!activeCellEdit) return;
  const { td, from, row, col, cleanup } = activeCellEdit;
  activeCellEdit = null;
  cleanup();
  td.classList.remove("cm-md-table-cell-editing");
  const found = cellAt(view.state, { from, row, col });
  td.replaceChildren();
  renderTableInline(td, found?.cell.text ?? "");
}

/** 让单元格进入就地编辑：显示 Markdown 源码，Enter/blur 提交，Esc 取消，Tab 换格 */
export function editTableCell(
  view: EditorView,
  td: HTMLElement,
  tableEl: HTMLElement,
  from: number,
  row: number,
  col: number,
): void {
  if (activeCellEdit) commitActiveTableCell(view);
  const found = cellAt(view.state, { from, row, col });
  if (!found) return;
  lastCell = { from, row, col };

  const editor = document.createElement("div");
  editor.className = "cm-md-table-cell-editor";
  editor.setAttribute("contenteditable", "plaintext-only");
  editor.textContent = found.cell.text;
  td.classList.add("cm-md-table-cell-editing");
  td.replaceChildren(editor);

  const onKeyDown = (e: KeyboardEvent) => {
    // contenteditable 的按键不交给 CodeMirror，否则 Tab / Enter / Mod-b 会被 keymap 抢走
    e.stopPropagation();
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
  editor.addEventListener("keydown", onKeyDown);
  editor.addEventListener("blur", onBlur);
  activeCellEdit = {
    from, row, col, td, tableEl, editor,
    cleanup() {
      editor.removeEventListener("keydown", onKeyDown);
      editor.removeEventListener("blur", onBlur);
    },
  };
  editor.focus();
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    sel.removeAllRanges();
    sel.addRange(range);
  }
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
  model.rows.forEach((r, ri) => r.cells.forEach((_, ci) => flat.push({ from: coord.from, row: ri, col: ci })));
  if (!flat.length) return false;
  const idx = Math.max(0, flat.findIndex((c) => c.row === coord.row && c.col === coord.col));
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
    // 工具按钮 / 链接 / 正在编辑的输入框各自处理事件
    // 注意：不能查 [contenteditable]——CodeMirror 的 .cm-content 本身就有该属性
    if (target.closest(".cm-md-table-tools-btn") || target.closest("a") || target.closest(".cm-md-table-cell-editor")) return true;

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
    editTableCell(view, cell, tableEl, model.from, ri, ci);
    return true;
  },
});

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
        if (k++ === next) { anchor = cell.from; break outer; }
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
  | "row-above" | "row-below"
  | "col-left" | "col-right"
  | "row-delete" | "col-delete"
  | "align-left" | "align-center" | "align-right";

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
  let bars = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== "|" || (i > 0 && line[i - 1] === "\\")) continue;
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
  const lines = [
    rowText(rows[0]),
    `| ${aligns.map((a) => alignToken(a ?? "left")).join(" | ")} |`,
    ...rows.slice(1).map(rowText),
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

/** 执行一条表格命令；目标优先取最近点击/编辑的单元格，回退到光标所在表格 */
export function runTableAction(view: EditorView, action: TableAction): boolean {
  // 编辑态下先提交，避免命令与未写回的文本互相覆盖
  commitActiveTableCell(view);
  const { state } = view;
  const sel = state.selection.main;
  let model: TableModel | null = null;
  let row = 0;
  let col = 0;
  if (lastCell) {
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
  const cells = model.rows.map((r) => r.cells.map((c) => c.text));
  const aligns = [...model.aligns];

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
  const target: Align = action === "align-left" ? "left"
    : action === "align-center" ? "center"
    : action === "align-right" ? "right"
    : aligns[col] === "left" ? "center" : aligns[col] === "center" ? "right" : "left";
  aligns[col] = target;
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

const MENU_ITEMS: Array<{ action: TableAction; label: string }> = [
  { action: "row-above", label: "在上方插入行" },
  { action: "row-below", label: "在下方插入行" },
  { action: "col-left", label: "在左侧插入列" },
  { action: "col-right", label: "在右侧插入列" },
  { action: "row-delete", label: "删除当前行" },
  { action: "col-delete", label: "删除当前列" },
  { action: "align-left", label: "列对齐：左对齐" },
  { action: "align-center", label: "列对齐：居中" },
  { action: "align-right", label: "列对齐：右对齐" },
];

/** 挂在当前视图上的表格菜单；顶栏按钮与表格 widget 工具按钮共用 */
export function openTableMenu(view: EditorView, anchorEl: HTMLElement): void {
  commitActiveTableCell(view);
  closeTableMenu();
  const el = document.createElement("div");
  el.className = "cm-md-table-menu";
  el.setAttribute("role", "menu");
  const title = document.createElement("div");
  title.className = "cm-md-table-menu-title";
  title.textContent = "表格操作（先点一个单元格）";
  el.appendChild(title);
  MENU_ITEMS.forEach((item, i) => {
    if (i === 2 || i === 6) el.appendChild(document.createElement("hr"));
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.tableAction = item.action;
    btn.textContent = item.label;
    el.appendChild(btn);
  });
  view.dom.appendChild(el);

  const rect = anchorEl.getBoundingClientRect();
  const size = el.getBoundingClientRect();
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - size.width - 8));
  const below = rect.bottom + 6;
  const top = below + size.height <= window.innerHeight - 8
    ? below : Math.max(8, rect.top - size.height - 6);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-table-action]");
    if (!btn) return;
    e.stopPropagation();
    if (runTableAction(view, btn.dataset.tableAction as TableAction)) closeTableMenu();
  });

  const onPointer = (e: PointerEvent) => {
    const t = e.target as HTMLElement;
    if (el.contains(t) || t.closest(".cm-md-table-tools-btn") || t.closest("#btn-table-menu")) return;
    closeTableMenu();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { closeTableMenu(); view.focus(); }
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
