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
import { syntaxTree, ensureSyntaxTree } from "@codemirror/language";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { StateField, type EditorSelection, type EditorState, type Range } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

const hide = Decoration.replace({});
const mark = (cls: string) => Decoration.mark({ class: cls });
const lineDeco = (cls: string) => Decoration.line({ class: cls });

/** 代码块右下角的语言标签（Typora 风格），纯视图 widget，不写回文档 */
class LangBadge extends WidgetType {
  constructor(readonly lang: string) { super(); }
  eq(other: LangBadge) { return other.lang === this.lang; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-lang-badge";
    span.textContent = this.lang;
    return span;
  }
  ignoreEvent() { return true; }
}

/**
 * 表格 widget：把整个 markdown 表格块渲染成真正的 HTML <table>（只读态）。
 * 光标进入该块时由外层逻辑露出源码，因此不损失编辑能力。
 */
class TableWidget extends WidgetType {
  constructor(readonly rows: string[][], readonly aligns: ("left" | "center" | "right")[]) {
    super();
  }
  eq(other: TableWidget) {
    return JSON.stringify(other.rows) === JSON.stringify(this.rows) &&
      JSON.stringify(other.aligns) === JSON.stringify(this.aligns);
  }
  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap";
    const table = document.createElement("table");
    table.className = "cm-md-table";
    this.rows.forEach((cells, ri) => {
      const tr = document.createElement("tr");
      cells.forEach((cell, ci) => {
        const el = document.createElement(ri === 0 ? "th" : "td");
        el.textContent = cell.trim();
        const align = this.aligns[ci];
        if (align) el.style.textAlign = align;
        tr.appendChild(el);
      });
      table.appendChild(tr);
    });
    wrap.appendChild(table);
    return wrap;
  }
  ignoreEvent() { return true; }
}

/** 无序列表的 "-" 在非编辑态渲染成圆点（Obsidian / Typora 观感） */
class BulletWidget extends WidgetType {
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-bullet";
    span.textContent = "•";
    return span;
  }
  ignoreEvent() { return true; }
}

/** 任务列表复选框 widget，可点击切换 [ ] / [x] */
class TaskCheckbox extends WidgetType {
  constructor(readonly checked: boolean, readonly from: number, readonly to: number) { super(); }
  eq(other: TaskCheckbox) { return other.checked === this.checked && other.from === this.from; }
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
  ignoreEvent() { return false; }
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
  "URL",
]);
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

/** 解析表格语法树：返回行（首行为表头）与每列对齐方式 */
function parseTable(
  state: EditorState,
  node: SyntaxNode,
): { rows: string[][]; aligns: ("left" | "center" | "right")[] } {
  const rows: string[][] = [];
  let aligns: ("left" | "center" | "right")[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableHeader" || child.name === "TableRow") {
      const cells: string[] = [];
      for (let c = child.firstChild; c; c = c.nextSibling) {
        if (c.name === "TableCell") cells.push(state.sliceDoc(c.from, c.to));
      }
      rows.push(cells);
    } else if (child.name === "TableDelimiter" && rows.length === 1) {
      // 分隔行：解析 :--- / :---: / ---: 决定对齐
      const raw = state.sliceDoc(child.from, child.to);
      aligns = raw.split("|").filter((s) => s.trim()).map((s) => {
        const x = s.trim();
        if (x.startsWith(":") && x.endsWith(":")) return "center";
        if (x.endsWith(":")) return "right";
        return "left";
      });
    }
  }
  return { rows, aligns };
}

function buildDecorations(view: EditorView): DecorationSet {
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
    if (!set) lineClasses.set(lineNo, (set = new Set()));
    set.add(cls);
  };

  const tree = syntaxTree(state);

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(ref) {
        const name = ref.name;
        const nFrom = ref.from;
        const nTo = ref.to;
        if (nFrom === nTo) return;

        // ---- 块级标题 ----
        const hMatch = /^(ATXHeading|SetextHeading)([1-6])$/.exec(name);
        if (hMatch) {
          addLineClass(doc.lineAt(nFrom).number, `cm-md-h cm-md-h${hMatch[2]}`);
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

        // ---- 围栏代码块：整块统一处理 ----
        if (name === "FencedCode") {
          const block = ref.node;
          const firstLn = doc.lineAt(nFrom).number;
          const lastLn = doc.lineAt(Math.max(nFrom, nTo - 1)).number;
          // 光标是否落在代码块任意一行：是则露出围栏源码
          let blockActive = false;
          for (let n = firstLn; n <= lastLn; n++) {
            if (activeLines.has(n)) { blockActive = true; break; }
          }

          // 收集子节点：CodeMark(开)、CodeInfo(语言)、CodeText、CodeMark(闭)
          let lang = "";
          for (let ch = block.firstChild; ch; ch = ch.nextSibling) {
            if (ch.name === "CodeInfo") lang = state.sliceDoc(ch.from, ch.to).trim();
          }

          if (!blockActive) {
            // 隐藏两个围栏标记和语言标记；代码内容区加底色
            for (let ch = block.firstChild; ch; ch = ch.nextSibling) {
              if (ch.name === "CodeMark" || ch.name === "CodeInfo") {
                out.push(hide.range(ch.from, ch.to));
              } else if (ch.name === "CodeText") {
                const cFirst = doc.lineAt(ch.from).number;
                const cLast = doc.lineAt(Math.max(ch.from, ch.to - 1)).number;
                for (let n = cFirst; n <= cLast; n++) addLineClass(n, "cm-md-codeblock");
              }
            }
            // 折叠开始围栏行（```lang），结束围栏行保留用于放语言标签
            addLineClass(firstLn, "cm-md-fence-line");
            const endFence = doc.line(lastLn);
            if (lang) {
              out.push(Decoration.widget({ widget: new LangBadge(lang), side: 1 }).range(endFence.from));
            }
          } else {
            // 光标在块内：显示源码，但仍给代码内容加底色
            for (let ch = block.firstChild; ch; ch = ch.nextSibling) {
              if (ch.name === "CodeText") {
                const cFirst = doc.lineAt(ch.from).number;
                const cLast = doc.lineAt(Math.max(ch.from, ch.to - 1)).number;
                for (let n = cFirst; n <= cLast; n++) addLineClass(n, "cm-md-codeblock");
              }
            }
          }
          return;
        }
        // 行内 code 的反引号（围栏的已由上面处理）
        if (name === "CodeMark") {
          const parent = ref.node.parent?.name;
          if (parent === "InlineCode") {
            const p = ref.node.parent!;
            if (!touches(sel, p.from, p.to)) out.push(hide.range(nFrom, nTo));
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
              Decoration.replace({ widget: new TaskCheckbox(checked, nFrom, nTo) }).range(nFrom, nTo),
            );
          }
          return;
        }

        // ---- 块标记（# >）：光标在该行则显示，否则隐藏 ----
        if (BLOCK_MARKS.has(name)) {
          const ln = doc.lineAt(nFrom).number;
          if (!activeLines.has(ln)) out.push(hide.range(nFrom, nTo));
          return;
        }

        // ---- 行内标记（* ~~ ` [ ] ~ ^）：光标在该节点内则显示 ----
        if (INLINE_MARKS.has(name)) {
          const p = ref.node.parent;
          if (!p || !touches(sel, p.from, p.to)) out.push(hide.range(nFrom, nTo));
          return;
        }

        // ---- 内容样式：只给「非标记」部分加 class，避免与 replace 重叠 ----
        const cls = CONTENT_STYLE[name];
        if (cls) {
          // Link/Image：给所有非标记、非 URL 的子节点加样式（即 label）
          if (name === "Link" || name === "Image") {
            for (let ch = ref.node.firstChild; ch; ch = ch.nextSibling) {
              if (ch.name !== "LinkMark" && ch.name !== "URL" && ch.to > ch.from) {
                out.push(mark(cls).range(ch.from, ch.to));
              }
            }
          } else {
            // 其余：裁掉首尾标记子节点，只给正文加样式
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
            if (cTo > cFrom) out.push(mark(cls).range(cFrom, cTo));
          }
        }
      },
    });
  }

  // 落地铁树生成的 line class（每类一行一个 decoration）
  for (const [lineNo, classes] of lineClasses) {
    for (const cls of classes) {
      out.push(lineDeco(cls).range(doc.line(lineNo).from));
    }
  }

  return Decoration.set(out, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/**
 * 表格必须用 StateField 提供 block decoration —— CM6 硬性规定
 * "Block decorations may not be specified via plugins"。
 * 逻辑与 ViewPlugin 一致：只处理可见范围，光标进入表格则露出源码。
 */
function buildTableDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const sel = state.selection;
  const out: Range<Decoration>[] = [];
  // 强制解析到文档末尾（上限 20ms），确保视口外的表格也能被解析到
  const tree = ensureSyntaxTree(state, doc.length, 20) ?? syntaxTree(state);

  // 表格块数量通常很少，全文档遍历开销可忽略；避免依赖 view（StateField 拿不到）
  tree.iterate({
    enter(ref) {
      if (ref.name !== "Table") return;
      const firstLn = doc.lineAt(ref.from).number;
      const lastLn = doc.lineAt(Math.max(ref.from, ref.to - 1)).number;
      // 光标是否落在表格任意一行
      let active = false;
      for (const r of sel.ranges) {
        const ln = doc.lineAt(r.head).number;
        if (ln >= firstLn && ln <= lastLn) { active = true; break; }
      }
      if (active) return;
      const from = doc.line(firstLn).from;
      const to = doc.line(lastLn).to;
      const { rows, aligns } = parseTable(state, ref.node);
      out.push(
        Decoration.replace({ block: true, widget: new TableWidget(rows, aligns) }).range(from, to),
      );
    },
  });
  return Decoration.set(out, true);
}

export const tableField = StateField.define<DecorationSet>({
  create: (state) => buildTableDecorations(state),
  update(value, tr) {
    const selectionChanged = !tr.startState.selection.eq(tr.state.selection);
    if (tr.docChanged || selectionChanged) {
      return buildTableDecorations(tr.state);
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
