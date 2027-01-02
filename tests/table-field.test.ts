import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { tableField } from "../src/live-preview";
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
