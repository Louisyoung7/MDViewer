import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { runTableAction, tableAt, tablesOf } from "../src/table";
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

  it("兼容省略首尾管道符与紧跟的普通文本行", () => {
    const doc = ["A | B", "--- | ---", "1 | 2", "next paragraph"].join("\n");
    const state = createMarkdownState(doc);
    const model = tableAt(state, 1);
    expect(model?.rows[0]?.cells.map((c) => c.text)).toEqual(["A", "B"]);
    expect(model?.rows[1]?.cells.map((c) => c.text)).toEqual(["1", "2"]);
    expect(model?.rows[2]?.cells[0]?.text).toBe("next paragraph");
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
