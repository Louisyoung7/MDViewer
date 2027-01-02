import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { tableField } from "../src/live-preview";
import {
  deleteTable,
  editTableCell,
  renderTableInline,
  runTableAction,
  tableAt,
  tablesOf,
} from "../src/table";
import { createMarkdownState } from "./helpers/editor";

const TABLE = ["| A | B |", "| :-- | --: |", "| 1\\|x | 2 |", "| 3 | 4 |"].join("\n");

describe("表格解析", () => {
  it("按 GFM 规则拆单元格并读取对齐", () => {
    const state = createMarkdownState(TABLE);
    const model = tableAt(state, 1);
    expect(model).not.toBeNull();
    expect(model?.columns).toBe(2);
    expect(model?.aligns).toEqual(["left", "right"]);
    expect(model?.rows).toHaveLength(3);
    expect(model?.rows[0]?.cells.map((c) => c.text)).toEqual(["A", "B"]);
    expect(model?.rows[1]?.cells.map((c) => c.text)).toEqual(["1\\|x", "2"]);
    expect(model?.rows[2]?.cells.map((c) => c.text)).toEqual(["3", "4"]);
  });

  it("兼容省略首尾管道符；紧跟表格且不含管道符的普通文本行不并入表格", () => {
    const doc = ["A | B", "--- | ---", "1 | 2", "next paragraph"].join("\n");
    const state = createMarkdownState(doc);
    const model = tableAt(state, 1);
    expect(model?.rows[0]?.cells.map((c) => c.text)).toEqual(["A", "B"]);
    expect(model?.rows[1]?.cells.map((c) => c.text)).toEqual(["1", "2"]);
    // 普通文本行不算表格行，也不被纳入表格区间
    expect(model?.rows).toHaveLength(2);
    expect(model?.to).toBe(state.doc.line(3).to);
    expect(tableAt(state, state.doc.line(4).from)).toBeNull();
    expect(tableAt(state, state.doc.length)).toBeNull();
  });

  it("无空行紧跟的普通文本行不渲染成表格数据行", () => {
    const doc = [
      "| 姓名 | 年龄 | 城市 | 职业 |",
      "| --- | --- | --- | --- |",
      "| 张伟 | 28 | 北京 | 工程师 |",
      "| 李娜 | 34 | 上海 | 设计师 |",
      "asdas",
    ].join("\n");
    const state = createMarkdownState(doc);
    const model = tablesOf(state)[0];
    expect(model?.rows).toHaveLength(3);
    expect(model?.rows.flatMap((r) => r.cells.map((c) => c.text))).not.toContain("asdas");
    expect(model?.to).toBe(state.doc.line(4).to);
    expect(tableAt(state, doc.indexOf("asdas"))).toBeNull();
  });

  it("普通文本行补上管道符后重新成为表格行", () => {
    const doc = ["| A | B |", "| --- | --- |", "| 1 | 2 |", "3 | 4"].join("\n");
    const state = createMarkdownState(doc);
    const model = tableAt(state, 1);
    expect(model?.rows).toHaveLength(3);
    expect(model?.rows[2]?.cells.map((c) => c.text)).toEqual(["3", "4"]);
  });

  it("行内公式中的管道符（绝对值）不作为列分隔符", () => {
    const doc = [
      "| 题号 | 核心公式 |",
      "| --- | --- |",
      "| 2025 计算 1 | $\\dfrac{|\\vec J_d|}{|\\vec J|}=\\dfrac{\\omega\\varepsilon_0}{\\sigma}$ |",
      "| 2025 计算 2 | $|x|$ |",
    ].join("\n");
    const state = createMarkdownState(doc);
    const model = tableAt(state, 1);
    expect(model).not.toBeNull();
    expect(model?.columns).toBe(2);
    expect(model?.rows).toHaveLength(3);
    expect(model?.rows[1]?.cells.map((c) => c.text)).toEqual([
      "2025 计算 1",
      "$\\dfrac{|\\vec J_d|}{|\\vec J|}=\\dfrac{\\omega\\varepsilon_0}{\\sigma}$",
    ]);
    expect(model?.rows[2]?.cells.map((c) => c.text)).toEqual(["2025 计算 2", "$|x|$"]);
  });

  it("tablesOf 返回文档中的全部表格，表格外返回 null", () => {
    const state = createMarkdownState(`前言\n\n${TABLE}\n\n正文\n\n${TABLE}\n`);
    expect(tablesOf(state)).toHaveLength(2);
    expect(tableAt(state, 0)).toBeNull();
  });
});

describe("表格行列命令", () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.replaceChildren();
  });

  function mount(doc = TABLE): EditorView {
    const parent = document.createElement("div");
    view = new EditorView({ state: createMarkdownState(doc), parent });
    return view;
  }

  it("插入列时保留所有单元格内容并按列补齐", () => {
    const v = mount();
    expect(runTableAction(v, "col-left", { tableIndex: 0, row: 1, col: 1 })).toBe(true);
    expect(v.state.doc.toString().split("\n")).toEqual([
      "| A |    | B |",
      "| --- | --- | ---: |",
      "| 1\\|x |    | 2 |",
      "| 3 |    | 4 |",
    ]);
  });

  it("删除列后其余内容不丢失", () => {
    const v = mount();
    expect(runTableAction(v, "col-delete", { tableIndex: 0, row: 0, col: 0 })).toBe(true);
    expect(v.state.doc.toString().split("\n")).toEqual(["| B |", "| ---: |", "| 2 |", "| 4 |"]);
  });

  it("在数据行插入与删除行", () => {
    const v = mount();
    expect(runTableAction(v, "row-below", { tableIndex: 0, row: 1, col: 0 })).toBe(true);
    expect(v.state.doc.toString().split("\n")).toHaveLength(5);
    expect(runTableAction(v, "row-delete", { tableIndex: 0, row: 2, col: 0 })).toBe(true);
    expect(v.state.doc.toString().split("\n")).toEqual([
      "| A | B |",
      "| :-- | --: |",
      "| 1\\|x | 2 |",
      "| 3 | 4 |",
    ]);
  });

  it("禁止删除表头", () => {
    const v = mount();
    expect(runTableAction(v, "row-delete", { tableIndex: 0, row: 0, col: 0 })).toBe(false);
    expect(v.state.doc.toString()).toBe(TABLE);
  });

  it("对齐命令只改写分隔行", () => {
    const v = mount();
    expect(runTableAction(v, "align-center", { tableIndex: 0, row: 0, col: 0 })).toBe(true);
    expect(runTableAction(v, "align-right", { tableIndex: 0, row: 0, col: 1 })).toBe(true);
    expect(v.state.doc.toString().split("\n")[1]).toBe("| :---: | ---: |");
  });
});

describe("删除整张表格", () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.replaceChildren();
  });

  function mount(doc: string): EditorView {
    const parent = document.createElement("div");
    view = new EditorView({ state: createMarkdownState(doc), parent });
    return view;
  }

  it("删除表格并吃掉两侧多余空行", () => {
    const doc = ["前文", "", TABLE, "", "后文"].join("\n");
    const v = mount(doc);
    v.dispatch({ selection: { anchor: doc.indexOf("| A |") + 1 } });
    expect(deleteTable(v)).toBe(true);
    expect(v.state.doc.toString()).toBe("前文\n\n后文");
  });

  it("删除表格不会连带删掉紧跟的无管道符普通文本行", () => {
    const doc = ["| A | B |", "| --- | --- |", "| 1 | 2 |", "asdas"].join("\n");
    const v = mount(doc);
    v.dispatch({ selection: { anchor: 1 } });
    expect(deleteTable(v)).toBe(true);
    expect(v.state.doc.toString()).toBe("asdas");
  });

  it("表格位于文首 / 文末 / 全文时也能干净删除", () => {
    const head = `${TABLE}\n\n后文`;
    const v1 = mount(head);
    v1.dispatch({ selection: { anchor: 2 } });
    expect(deleteTable(v1)).toBe(true);
    expect(v1.state.doc.toString()).toBe("后文");
    v1.destroy();

    const tail = `前文\n\n${TABLE}`;
    view = new EditorView({
      state: createMarkdownState(tail),
      parent: document.createElement("div"),
    });
    view.dispatch({ selection: { anchor: tail.indexOf("| A |") + 1 } });
    expect(deleteTable(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("前文");
    view.destroy();

    view = new EditorView({
      state: createMarkdownState(TABLE),
      parent: document.createElement("div"),
    });
    view.dispatch({ selection: { anchor: 1 } });
    expect(deleteTable(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("");
  });
});

describe("空单元格渲染", () => {
  it("空内容打上占位标记，非空内容移除标记", () => {
    const el = document.createElement("td");
    renderTableInline(el, "");
    expect(el.classList.contains("cm-md-table-cell-empty")).toBe(true);
    renderTableInline(el, "x");
    expect(el.classList.contains("cm-md-table-cell-empty")).toBe(false);
  });

  it("只把安全协议与文内锚点渲染为链接", () => {
    const el = document.createElement("div");
    renderTableInline(el, "[外链](https://example.com) [坏链](javascript:alert(1)) [锚点](#标题)");
    const links = [...el.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual(["外链", "锚点"]);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com");
    expect(links[1]?.getAttribute("href")).toBe("#标题");
    expect(el.textContent).toContain("[坏链](javascript:alert(1))");
  });
});

describe("多表格 Tab 换格", () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.replaceChildren();
  });

  it("在第二张表里按 Tab 应停留在第二张表内换格", () => {
    const doc = `${TABLE}\n\n${TABLE}`;
    const parent = document.createElement("div");
    // 编辑提交会按 td.isConnected 决定是否清理旧编辑框，必须挂进文档
    document.body.appendChild(parent);
    view = new EditorView({ state: createMarkdownState(doc, [tableField]), parent });
    const secondEl = view.dom.querySelectorAll<HTMLElement>(".cm-md-table")[1];
    expect(secondEl).toBeDefined();
    const secondFrom = doc.indexOf(TABLE, 1);
    // 用第二张表内部的坐标定位（表格头起始边界上 resolveInner 会偏向上一节点）
    const model = tableAt(view.state, secondFrom + 2);
    expect(model?.from).toBe(secondFrom);

    const td = secondEl!.querySelector<HTMLElement>('td[data-row="1"][data-col="0"]')!;
    editTableCell(view, td, secondEl!, model!.from, 1, 0);
    // jsdom 里 contenteditable 的 focus() 不保证移动 activeElement，直接在编辑框元素上派发 Tab
    const editor = secondEl!.querySelector<HTMLElement>(".cm-md-table-cell-editor")!;
    expect(editor).toBeDefined();
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));

    // 换格后的唯一编辑框必须落在第二张表里（回归：querySelector 只拿第一张表的错位问题）
    const editors = view.dom.querySelectorAll(".cm-md-table-cell-editor");
    expect(editors).toHaveLength(1);
    expect(editors[0]!.closest(".cm-md-table")).toBe(secondEl);
    expect(editors[0]!.closest("td")?.dataset.col).toBe("1");
  });
});

describe("格子编辑框的鼠标交互", () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.replaceChildren();
  });

  it("编辑框内的 mousedown 不被 preventDefault（保证原生光标定位与拖选）", () => {
    const parent = document.createElement("div");
    // 事件冒泡路径与提交清理都依赖真实文档树，必须挂进 document.body
    document.body.appendChild(parent);
    view = new EditorView({ state: createMarkdownState(TABLE, [tableField]), parent });
    const tableEl = view.dom.querySelector<HTMLElement>(".cm-md-table")!;
    const td = tableEl.querySelector<HTMLElement>('td[data-row="1"][data-col="0"]')!;
    editTableCell(view, td, tableEl, TABLE.indexOf("|"), 1, 0);
    const editor = tableEl.querySelector<HTMLElement>(".cm-md-table-cell-editor")!;
    expect(editor).toBeDefined();

    // 回归：tableClickHandler 对编辑框目标返回 true 会让 CM preventDefault，
    // 导致光标无法用鼠标移动（只剩方向键）。修复后编辑框在内部 stopPropagation，
    // 事件不会冒泡到 CM 的处理器，浏览器保留默认的光标定位行为。
    const event = new MouseEvent("mousedown", { button: 0, bubbles: true });
    editor.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
