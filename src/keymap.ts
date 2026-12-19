import type { EditorView, KeyBinding } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { deleteMarkupBackward } from "@codemirror/lang-markdown";
import { insertLink, toggleInline } from "./format";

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
  if (sel.main.from !== sel.main.to && targets.length !== lines.filter((l) => l.text.trim() !== "").length) {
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

/** 格式快捷键：只在编辑器有焦点时由 keymap 调用 */
export const markdownKeymap: readonly KeyBinding[] = [
  { key: "Backspace", run: deleteMarkupBackward },
  { key: "Enter", run: continueMarkdownBlock },
  { key: "Tab", run: indentListMore },
  { key: "Shift-Tab", run: indentListLess },
  { key: "Mod-b", run: (view) => (toggleInline(view, "**"), true) },
  { key: "Mod-i", run: (view) => (toggleInline(view, "*"), true) },
  { key: "Mod-k", run: (view) => (insertLink(view), true) },
];
