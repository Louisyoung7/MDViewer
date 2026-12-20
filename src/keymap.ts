import { deleteMarkupBackward } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView, KeyBinding } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { codeContentRange, findCodeBlockAt } from "./code-block";
import { insertLink, toggleInline } from "./format";
import { tableNavigateCell } from "./table";

/** 光标是否在围栏代码块内（MUST 返回当前节点） */
function inCodeBlock(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === "FencedCode") return true;
  }
  return false;
}

interface PrefixInfo {
  /** 传给下一行的完整前缀（不含内容） */
  prefix: string;
  /** 无内容时按 Enter 要清空整行 */
  empty: boolean;
}

/**
 * 解析行首可延续的 Markdown 前缀：引用 >、无序/任务/有序列表（可嵌套在引用内）。
 * 无法识别时返回 null，交由默认 Enter 处理。
 */
function parseContinuablePrefix(before: string, after: string): PrefixInfo | null {
  let rest = before;
  let quote = "";

  const qm = /^((?:>\s*)+)/.exec(rest);
  if (qm) {
    quote = qm[1];
    rest = rest.slice(quote.length);
  }

  // 任务列表：- [ ] / - [x]
  let m = /^(\s*)([-*+])(\s+)\[([ xX])\](\s+)(.*)$/.exec(rest);
  if (m) {
    const [, indent, bullet, sp1, , sp2, content] = m;
    const empty = content.trim() === "" && after.trim() === "";
    return { prefix: `${quote}${indent}${bullet}${sp1}[ ]${sp2}`, empty };
  }

  // 有序列表：1. / 1)
  m = /^(\s*)(\d+)([.)])(\s+)(.*)$/.exec(rest);
  if (m) {
    const [, indent, num, delim, sp, content] = m;
    const empty = content.trim() === "" && after.trim() === "";
    return { prefix: `${quote}${indent}${Number(num) + 1}${delim}${sp}`, empty };
  }

  // 无序列表：- / * / +
  m = /^(\s*)([-*+])(\s+)(.*)$/.exec(rest);
  if (m) {
    const [, indent, bullet, sp, content] = m;
    const empty = content.trim() === "" && after.trim() === "";
    return { prefix: `${quote}${indent}${bullet}${sp}`, empty };
  }

  // 只有引用
  if (quote) {
    const content = rest;
    const empty = content.trim() === "" && after.trim() === "";
    const prefix = /\s$/.test(quote) ? quote : `${quote} `;
    return { prefix, empty };
  }

  return null;
}

/** Enter：续写列表/任务/引用，空项时退出当前块 */
export function continueMarkdownBlock(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection;
  if (sel.ranges.length !== 1 || !sel.main.empty) return false;
  const head = sel.main.head;
  if (inCodeBlock(state, head)) return false;

  const line = state.doc.lineAt(head);
  const before = line.text.slice(0, head - line.from);
  const after = line.text.slice(head - line.from);
  const info = parseContinuablePrefix(before, after);
  if (!info) return false;

  if (info.empty) {
    // 空列表项/空引用：清空当前行，退出这一层
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: "" },
      selection: { anchor: line.from },
    });
    return true;
  }

  // 若光标后紧接一个空格，吃掉它避免新项多一个空格
  const eat = after.startsWith(" ") ? 1 : 0;
  const insert = "\n" + info.prefix;
  view.dispatch({
    changes: { from: head, to: head + eat, insert },
    selection: { anchor: head + insert.length },
  });
  return true;
}

const LIST_LINE_RE = /^(\s*)((?:>\s*)*)(?:[-*+]|\d+[.)])(\s+|$)/;

/** 把选区涉及的行按 dir 增加/减少两级缩进 */
function shiftListLines(view: EditorView, dir: 1 | -1): boolean {
  const { state } = view;
  const sel = state.selection;
  const first = state.doc.lineAt(sel.main.from).number;
  const last = state.doc.lineAt(sel.main.to).number;
  if (inCodeBlock(state, sel.main.from) || inCodeBlock(state, sel.main.to)) return false;

  const lines = [];
  for (let n = first; n <= last; n++) lines.push(state.doc.line(n));
  const targets = lines.filter((l) => LIST_LINE_RE.test(l.text));
  if (targets.length === 0) return false;
  // 多行选区里混有非列表行时不强改，交回默认缩进
  if (
    sel.main.from !== sel.main.to &&
    targets.length !== lines.filter((l) => l.text.trim() !== "").length
  ) {
    return false;
  }

  const changes = [];
  for (const l of targets) {
    if (dir === 1) {
      changes.push({ from: l.from, to: l.from, insert: "  " });
    } else {
      const m = /^([ \t]+)/.exec(l.text);
      if (!m) continue;
      const remove = m[1].startsWith("\t") ? 1 : Math.min(2, m[1].length);
      changes.push({ from: l.from, to: l.from + remove, insert: "" });
    }
  }
  if (changes.length === 0) return false;
  view.dispatch({ changes });
  return true;
}

export const indentListMore = (view: EditorView) => shiftListLines(view, 1);
export const indentListLess = (view: EditorView) => shiftListLines(view, -1);

/** 探测某一行是否是围栏起始行：返回该代码块模型（位置落在行内第一个字符附近） */
function codeBlockStartingAtLine(state: EditorState, lineNo: number) {
  if (lineNo < 1 || lineNo > state.doc.lines) return null;
  const line = state.doc.line(lineNo);
  if (line.length === 0) return null;
  const probe = Math.min(line.to, line.from + 1);
  const found = findCodeBlockAt(state, Math.max(line.from, probe));
  return found && found.block.firstLine === lineNo ? found.block : null;
}

/** 探测某一行是否是围栏结束行 */
function codeBlockEndingAtLine(state: EditorState, lineNo: number) {
  if (lineNo < 1 || lineNo > state.doc.lines) return null;
  const line = state.doc.line(lineNo);
  if (line.length === 0) return null;
  const probe = Math.min(line.to, line.from + 1);
  const found = findCodeBlockAt(state, Math.max(line.from, probe));
  return found && found.block.closeFenceLine === lineNo ? found.block : null;
}

/**
 * 围栏永远隐藏后，Backspace 不能在代码块边界把正文与隐藏围栏并成一行：
 * - 首行代码行首（会并入起始围栏）
 * - 结束围栏下一行行首（会把结束围栏并入下一段）
 */
function guardCodeBackspace(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection;
  if (sel.ranges.length !== 1 || !sel.main.empty) return false;
  const pos = sel.main.head;
  const line = state.doc.lineAt(pos);
  if (pos !== line.from) return false;
  // 首行代码行首
  const probe = Math.min(state.doc.length, pos + 1);
  const found = findCodeBlockAt(state, probe);
  if (found?.block.hasCode && codeContentRange(found.block).from === pos) return true;
  // 上一行是结束围栏
  if (line.number > 1 && codeBlockEndingAtLine(state, line.number - 1)) return true;
  return false;
}

/**
 * Delete 不能在代码块边界把隐藏围栏并进正文：
 * - 末行代码行尾（会并入结束围栏）
 * - 下一行是起始围栏（会把起始围栏并入上一段）
 */
function guardCodeDelete(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection;
  if (sel.ranges.length !== 1 || !sel.main.empty) return false;
  const pos = sel.main.head;
  const line = state.doc.lineAt(pos);
  if (pos !== line.to) return false;
  // 末行代码行尾
  const before = Math.max(0, pos - 1);
  const found = findCodeBlockAt(state, before);
  if (found?.block.hasCode && codeContentRange(found.block).to === pos) return true;
  // 下一行是起始围栏
  if (line.number < state.doc.lines && codeBlockStartingAtLine(state, line.number + 1)) return true;
  return false;
}

function codeAwareBackspace(view: EditorView): boolean {
  if (guardCodeBackspace(view)) return true;
  return deleteMarkupBackward(view);
}

/**
 * Ctrl/Cmd+A：光标或选区在围栏代码块内时，只选中当前代码块正文（不含隐藏围栏）；
 * 已经完整选中该代码块时再按一次交给默认全选，作为全选整篇文档的出口。
 */
export function selectCodeBlockOrAll(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection;
  if (sel.ranges.length !== 1) return false;
  const r = sel.main;
  const fromBlock = findCodeBlockAt(state, r.from);
  const headBlock = findCodeBlockAt(state, r.head);
  const found = headBlock ?? fromBlock;
  if (!found) return false;
  // 非空选区必须完整落在同一个代码块内；跨块选区（如全选整篇）交给默认行为
  if (!r.empty) {
    if (!fromBlock || !headBlock) return false;
    if (fromBlock.block.from !== headBlock.block.from) return false;
  }
  const range = codeContentRange(found.block);
  if (range.to <= range.from) return false;
  if (!r.empty && r.from === range.from && r.to === range.to) return false;
  view.dispatch({ selection: { anchor: range.from, head: range.to } });
  return true;
}

/** 格式快捷键：只在编辑器有焦点时由 keymap 调用 */
export const markdownKeymap: readonly KeyBinding[] = [
  { key: "Mod-a", run: selectCodeBlockOrAll },
  { key: "Backspace", run: codeAwareBackspace },
  { key: "Delete", run: guardCodeDelete },
  { key: "Enter", run: continueMarkdownBlock },
  // 表格内 Tab / Shift-Tab 先在单元格间跳转（并露出源码），否则回退列表缩进
  { key: "Tab", run: (view) => tableNavigateCell(view, 1) || indentListMore(view) },
  { key: "Shift-Tab", run: (view) => tableNavigateCell(view, -1) || indentListLess(view) },
  {
    key: "Mod-b",
    run: (view) => {
      toggleInline(view, "**");
      return true;
    },
  },
  {
    key: "Mod-i",
    run: (view) => {
      toggleInline(view, "*");
      return true;
    },
  },
  {
    key: "Mod-k",
    run: (view) => {
      insertLink(view);
      return true;
    },
  },
];
