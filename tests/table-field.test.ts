import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { tableField } from "../src/live-preview";
import { editTableCell, tableAt } from "../src/table";
import { createMarkdownState } from "./helpers/editor";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
});

function mount(doc: string): EditorView {
  const parent = document.createElement("div");
  view = new EditorView({ state: createMarkdownState(doc, [tableField]), parent });
  return view;
}

/**
 * 回归：tableField 的重扫门控。
 * 旧实现用「插入文本含 |...| 的正则」判断结构变化，逐字输入新表格、
 * 表格前一行补表头、粘贴省略首管道的表格三种情况都漏判，表格不会渲染成 widget。
 */
describe("tableField 重扫门控", () => {
  it("逐字输入一张新表格后应渲染成表格 widget", () => {
    const v = mount("正文\n\n");
    let pos = v.state.doc.length;
    for (const ch of "| A | B |\n| --- | --- |\n| 1 | 2 |") {
      v.dispatch({ changes: { from: pos, insert: ch } });
      pos += 1;
    }
    expect(v.state.field(tableField).tables).toHaveLength(1);
    expect(v.dom.querySelector(".cm-md-table")).not.toBeNull();
  });

  it("表格前一行补出表头（无整段粘贴）后应渲染成表格 widget", () => {
    const doc = "A B\n| --- | --- |\n| 1 | 2 |";
    const v = mount(doc);
    expect(v.state.field(tableField).tables).toHaveLength(0);
    const idx = doc.indexOf("A B") + 2;
    v.dispatch({ changes: { from: idx, insert: "|" } });
    expect(v.state.field(tableField).tables).toHaveLength(1);
    expect(v.dom.querySelector(".cm-md-table")).not.toBeNull();
  });

  it("粘贴省略首尾管道的表格也应渲染", () => {
    const v = mount("正文\n\n");
    const pos = v.state.doc.length;
    v.dispatch({ changes: { from: pos, insert: "A | B\n--- | ---\n1 | 2\n" } });
    expect(v.state.field(tableField).tables).toHaveLength(1);
    expect(v.dom.querySelector(".cm-md-table")).not.toBeNull();
  });

  it("纯文本编辑不产生表格缓存", () => {
    const v = mount("正文\n\n普通段落");
    const pos = v.state.doc.toString().indexOf("普通段落") + 2;
    v.dispatch({ changes: { from: pos, insert: "更多正文" } });
    expect(v.state.field(tableField).tables).toHaveLength(0);
    expect(v.dom.querySelector(".cm-md-table")).toBeNull();
  });
});

/**
 * 回归：行列数不齐的表格渲染。
 * 旧 toDOM 按每行实际格数渲染，缺格行 <td> 不足导致整行视觉错位；
 * 现按全表最大列数补空 <td>（与 parseTableModel.columns 语义一致）。
 */
describe("行列不齐的表格渲染", () => {
  it("缺格的行按全表最大列数补空 td", () => {
    const doc = ["| A | B | C |", "| --- | --- | --- |", "| 1 | 2 |", "| 3 |"].join("\n");
    const v = mount(doc);
    const tableEl = v.dom.querySelector<HTMLTableElement>(".cm-md-table")!;
    expect(tableEl).not.toBeNull();
    const rows = [...tableEl.rows];
    // model.rows = 表头 + 数据行（分隔行不算），4 行源码对应 3 个 tr
    expect(rows).toHaveLength(3);
    for (const tr of rows) {
      expect(tr.cells.length).toBe(3);
      expect(tr.cells[0]!.dataset.col).toBe("0");
      expect(tr.cells[2]!.dataset.col).toBe("2");
    }
    // 缺格补空
    expect(rows[1]!.cells[1]!.textContent).toBe("2");
    expect(rows[1]!.cells[2]!.textContent).toBe("");
    expect(rows[2]!.cells[1]!.textContent).toBe("");
    expect(rows[2]!.cells[2]!.textContent).toBe("");
    // 表头 th，数据行 td
    expect(rows[0]!.cells[0]!.tagName).toBe("TH");
    expect(rows[1]!.cells[0]!.tagName).toBe("TD");
    expect(rows[2]!.cells[2]!.tagName).toBe("TD");
  });

  it("编辑中其它格就地更新，编辑框不被重建（缺格表同样成立）", () => {
    const doc = ["| A | B |", "| --- | --- |", "| 1 | 2 |", "| 3 |"].join("\n");
    const parent = document.createElement("div");
    // 就地更新与同步按 isConnected 判断，视图必须挂进 document.body
    document.body.appendChild(parent);
    const v = new EditorView({ state: createMarkdownState(doc, [tableField]), parent });
    view = v;
    const model = tableAt(v.state, 1)!;
    const tableEl = v.dom.querySelector<HTMLElement>(".cm-md-table")!;
    const td = tableEl.querySelector<HTMLElement>('td[data-row="2"][data-col="0"]')!;
    editTableCell(v, td, tableEl, model.from, 2, 0);
    const editor = td.querySelector<HTMLElement>(".cm-md-table-cell-editor")!;
    expect(editor).not.toBeNull();

    // 外部修改另一格（row 1 的 "1" → "9"），updateDOM 应走就地更新
    const from = doc.indexOf("1");
    v.dispatch({ changes: { from, to: from + 1, insert: "9" } });

    expect(editor.isConnected).toBe(true);
    expect(td.querySelector(".cm-md-table-cell-editor")).toBe(editor);
    // 被改的格（row 1）反映新内容；缺格补位（row 2 第 2 格）保持为空
    const rows = [...tableEl.rows];
    expect(rows[1]!.cells[0]!.textContent).toBe("9");
    expect(rows[2]!.cells[1]!.textContent).toBe("");
  });
});

/**
 * 回归：增量重扫（tableField.update 不再全文重扫，只解析受影响的表）。
 * 三个纯增量路径：跨表编辑复用、删行缩短、插段落拆表。
 */
describe("tableField 增量重扫", () => {
  const SMALL = "| A |\n| --- |\n| 1 |\n| 2 |";

  function mountBody(doc: string): EditorView {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const v = new EditorView({ state: createMarkdownState(doc, [tableField]), parent });
    view = v;
    return v;
  }

  it("编辑第一张表时第二张表的 widget DOM 节点被复用（eq 命中不重建）", () => {
    const doc = `${SMALL}\n\n${SMALL}`;
    const v = mountBody(doc);
    expect(v.state.field(tableField).tables).toHaveLength(2);
    const els = () => v.dom.querySelectorAll(".cm-md-table");
    const second = els()[1]!;

    // 修改第一张表的单元格内容
    const pos = doc.indexOf("1");
    v.dispatch({ changes: { from: pos, to: pos + 1, insert: "9" } });

    expect(els()[0]!.textContent).toContain("9");
    // 第二张表内容未变：widget eq 复用，DOM 节点身份不变
    expect(els()[1]).toBe(second);
    expect(v.state.field(tableField).tables[1]!.rows[1]![0]).toBe("1");
  });

  it("删除表格中间一行后表格缩短，后续表区间正确平移", () => {
    const doc = `${SMALL}\n\n${SMALL}`;
    const v = mountBody(doc);
    const secondFromBefore = v.state.field(tableField).tables[1]!.from;

    // 删除第一张表的最后一行 "| 2 |\n"
    const from = doc.indexOf("| 2 |");
    v.dispatch({ changes: { from, to: from + "| 2 |\n".length, insert: "" } });

    const tables = v.state.field(tableField).tables;
    expect(tables).toHaveLength(2);
    expect(tables[0]!.rows).toHaveLength(2);
    expect(tables[0]!.rows[1]![0]).toBe("1");
    expect(tables[1]!.from).toBe(secondFromBefore - "| 2 |\n".length);
    // DOM 同步缩短
    expect(v.dom.querySelectorAll(".cm-md-table")[0]!.rows.length).toBe(2);
  });

  it("表格中间插入段落行拆表：上半保留为表，下半退回普通文本", () => {
    const doc = SMALL;
    const v = mountBody(doc);

    // 在 "| 2 |" 前插入段落行
    const pos = doc.indexOf("| 2 |");
    v.dispatch({ changes: { from: pos, insert: "段落\n" } });

    const tables = v.state.field(tableField).tables;
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toHaveLength(2);
    expect(tables[0]!.rows[1]![0]).toBe("1");
    // 剩下的 "| 2 |" 行不再渲染成表格（孤行无分隔行不成表）
    expect(v.dom.querySelectorAll(".cm-md-table")).toHaveLength(1);
    expect(v.dom.querySelectorAll(".cm-md-table")[0]!.rows.length).toBe(2);
  });
});
