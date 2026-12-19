import type { EditorView } from "@codemirror/view";

/** 用成对标记包裹 / 取消包裹当前选区（多选区只处理主选区） */
export function toggleInline(view: EditorView, marker: string) {
  const { state } = view;
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  const before = state.sliceDoc(Math.max(0, r.from - marker.length), r.from);
  const after = state.sliceDoc(r.to, Math.min(state.doc.length, r.to + marker.length));

  if (before === marker && after === marker) {
    view.dispatch({
      changes: { from: r.from - marker.length, to: r.to + marker.length, insert: text },
      selection: { anchor: r.from - marker.length, head: r.to - marker.length },
    });
  } else {
    view.dispatch({
      changes: { from: r.from, to: r.to, insert: marker + text + marker },
      selection: { anchor: r.from + marker.length, head: r.from + marker.length + text.length },
    });
  }
  view.focus();
}

/** 行首前缀开关（引用 / 列表 / 任务列表），支持多行选区 */
export function toggleLinePrefix(view: EditorView, prefix: string) {
  const { state } = view;
  const r = state.selection.main;
  const first = state.doc.lineAt(r.from).number;
  const last = state.doc.lineAt(r.to).number;
  const lines = [];
  for (let n = first; n <= last; n++) lines.push(state.doc.line(n));

  const allHave = lines.every((l) => l.text.startsWith(prefix));
  const changes = allHave
    ? lines.map((l) => ({ from: l.from, to: l.from + prefix.length, insert: "" }))
    : lines
        .filter((l) => !l.text.startsWith(prefix) && (lines.length === 1 || l.text.length > 0))
        .map((l) => ({ from: l.from, to: l.from, insert: prefix }));

  if (changes.length) view.dispatch({ changes });
  view.focus();
}

/** 当前行标题级别循环：正文 → H2 → H3 → 正文 */
export function cycleHeading(view: EditorView) {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const m = /^(#{1,6})\s+/.exec(line.text);
  const next = !m ? "## " : m[1].length >= 3 ? "" : "#".repeat(m[1].length + 1) + " ";
  if (m) {
    view.dispatch({ changes: { from: line.from, to: line.from + m[0].length, insert: next } });
  } else {
    view.dispatch({ changes: { from: line.from, to: line.from, insert: next } });
  }
  view.focus();
}

/** 插入 [文字](链接)，自动选中 URL 方便直接粘贴 */
export function insertLink(view: EditorView) {
  const { state } = view;
  const r = state.selection.main;
  const label = state.sliceDoc(r.from, r.to) || "链接文字";
  const url = "https://";
  const insert = `[${label}](${url})`;
  const urlStart = r.from + 1 + label.length + 2;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: { anchor: urlStart, head: urlStart + url.length },
  });
  view.focus();
}

/** 在光标处插入一段块内容 */
export function insertBlock(view: EditorView, text: string) {
  const r = view.state.selection.main;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: text },
    selection: { anchor: r.from + text.length },
  });
  view.focus();
}

/** 插入一个 3 列表格模板，光标落在表头第一格 */
export function insertTable(view: EditorView) {
  const r = view.state.selection.main;
  const insert = "\n| 列 1 | 列 2 | 列 3 |\n| :--- | :--- | ---: |\n| 内容 | 内容 | 内容 |\n";
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: { anchor: r.from + 3 },
  });
  view.focus();
}

/** 把当前文档导出为 .md 文件 */
export function exportMarkdown(source: string) {
  const blob = new Blob([source], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "document.md";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
