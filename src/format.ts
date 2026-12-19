import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/**
 * 用成对标记包裹 / 取消包裹选区（支持多选区）。
 * 处理三种情况：选区本身含标记、标记紧贴选区外侧、空选区插入标记对。
 */
export function toggleInline(view: EditorView, marker: string) {
  const { state } = view;
  const spec = state.changeByRange((r) => {
    const text = state.sliceDoc(r.from, r.to);
    const before = state.sliceDoc(Math.max(0, r.from - marker.length), r.from);
    const after = state.sliceDoc(r.to, Math.min(state.doc.length, r.to + marker.length));

    // 1) 选区本身包含了成对标记：剥掉首尾标记
    if (
      text.length >= marker.length * 2 &&
      text.startsWith(marker) &&
      text.endsWith(marker)
    ) {
      const inner = text.slice(marker.length, text.length - marker.length);
      return {
        changes: { from: r.from, to: r.to, insert: inner },
        range: EditorSelection.range(r.from, r.from + inner.length),
      };
    }

    // 2) 标记紧贴选区外侧：连同标记一起删掉
    if (before === marker && after === marker) {
      return {
        changes: [
          { from: r.from - marker.length, to: r.from, insert: "" },
          { from: r.to, to: r.to + marker.length, insert: "" },
        ],
        range: EditorSelection.range(r.from - marker.length, r.to - marker.length),
      };
    }

    // 3) 空选区：插入一对标记，光标停留在中间
    if (r.empty) {
      return {
        changes: { from: r.from, to: r.from, insert: marker + marker },
        range: EditorSelection.cursor(r.from + marker.length),
      };
    }

    // 4) 普通包裹
    return {
      changes: { from: r.from, to: r.to, insert: marker + text + marker },
      range: EditorSelection.range(
        r.from + marker.length,
        r.from + marker.length + text.length,
      ),
    };
  });

  view.dispatch(spec);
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
export function exportMarkdown(source: string, fileName = "document.md") {
  const name = /\.(md|markdown)$/i.test(fileName) ? fileName : `${fileName || "document"}.md`;
  const blob = new Blob([source], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
