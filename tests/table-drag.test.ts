import { history, undoDepth } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { tableField } from "../src/live-preview";
import { closeTableMenu, openTableHandleMenu, runTableAction } from "../src/table";
import { createMarkdownState } from "./helpers/editor";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
});

/** 必须挂进 document.body：拖拽定位依赖 view.posAtDOM 与元素 isConnected */
function mount(doc: string): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({ state: createMarkdownState(doc, [tableField, history()]), parent });
  return view;
}

// replaceWholeTable 会把分隔行规范化为 alignToken 的标准形式（居中 = :---:）
const delim = "| --- | :---: | ---: |";

function tableDocCanonical(): string {
  return ["| A | B | C |", delim, "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"].join("\n");
}

function tableDoc(): string {
  return ["| A | B | C |", "| --- | :--: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"].join("\n");
}

/** jsdom 没有 PointerEvent，用 MouseEvent 模拟（处理器只读坐标与 button） */
function pointer(el: EventTarget, type: string, x: number, y: number): void {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("行列移动命令（拖拽与菜单共用的底层动作）", () => {
  it("row-down / row-up 交换数据行", () => {
    const v = mount(tableDoc());
    expect(runTableAction(v, "row-down", { tableIndex: 0, row: 1, col: 0 })).toBe(true);
    expect(v.state.doc.toString()).toBe(
      ["| A | B | C |", delim, "| 4 | 5 | 6 |", "| 1 | 2 | 3 |"].join("\n"),
    );
    expect(runTableAction(v, "row-up", { tableIndex: 0, row: 2, col: 0 })).toBe(true);
    expect(v.state.doc.toString()).toBe(tableDocCanonical());
  });

  it("边界上返回 false 且不改动文档", () => {
    const v = mount(tableDoc());
    expect(runTableAction(v, "row-up", { tableIndex: 0, row: 1, col: 0 })).toBe(false);
    expect(runTableAction(v, "row-down", { tableIndex: 0, row: 2, col: 0 })).toBe(false);
    expect(runTableAction(v, "col-move-left", { tableIndex: 0, row: 0, col: 0 })).toBe(false);
    expect(runTableAction(v, "col-move-right", { tableIndex: 0, row: 0, col: 2 })).toBe(false);
    expect(v.state.doc.toString()).toBe(tableDoc());
  });

  it("col-move-right 移动列且对齐信息跟随列", () => {
    const v = mount(tableDoc());
    expect(runTableAction(v, "col-move-right", { tableIndex: 0, row: 0, col: 0 })).toBe(true);
    expect(v.state.doc.toString()).toBe(
      ["| B | A | C |", "| :---: | --- | ---: |", "| 2 | 1 | 3 |", "| 5 | 4 | 6 |"].join("\n"),
    );
  });

  it("行移动只占一步撤销历史", () => {
    const v = mount(tableDoc());
    runTableAction(v, "row-down", { tableIndex: 0, row: 1, col: 0 });
    // happy-dom 的同步 selectionchange 会让 undo 命令重入报错，改用 undoDepth 断言步数
    expect(undoDepth(v.state)).toBe(1);
  });
});

describe("握柄菜单的移动兜底项", () => {
  it("行菜单包含上移/下移且按边界禁用", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    // 第一个数据行：上移禁用（表头不可越）、下移可用
    openTableHandleMenu(
      v,
      el,
      el.querySelector(".cm-md-table-row-handle") as HTMLElement,
      "row",
      1,
      0,
    );
    let menu = document.querySelector(".cm-md-table-menu") as HTMLElement;
    expect(menu.querySelector('[data-table-action="row-up"]')?.hasAttribute("disabled")).toBe(true);
    expect(
      (menu.querySelector('[data-table-action="row-down"]') as HTMLButtonElement).disabled,
    ).toBe(false);
    closeTableMenu();
    // 第二个数据行：上移可用、下移禁用
    openTableHandleMenu(
      v,
      el,
      el.querySelector('.cm-md-table-row-handle[data-row="2"]') as HTMLElement,
      "row",
      2,
      0,
    );
    menu = document.querySelector(".cm-md-table-menu") as HTMLElement;
    expect((menu.querySelector('[data-table-action="row-up"]') as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(menu.querySelector('[data-table-action="row-down"]')?.hasAttribute("disabled")).toBe(
      true,
    );
    // 菜单项点击即执行移动
    (menu.querySelector('[data-table-action="row-up"]') as HTMLButtonElement).click();
    expect(v.state.doc.toString()).toBe(
      ["| A | B | C |", delim, "| 4 | 5 | 6 |", "| 1 | 2 | 3 |"].join("\n"),
    );
    closeTableMenu();
  });

  it("列菜单包含左移/右移且按边界禁用", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    openTableHandleMenu(
      v,
      el,
      el.querySelector(".cm-md-table-col-handle") as HTMLElement,
      "col",
      0,
      0,
    );
    const menu = document.querySelector(".cm-md-table-menu") as HTMLElement;
    expect(
      menu.querySelector('[data-table-action="col-move-left"]')?.hasAttribute("disabled"),
    ).toBe(true);
    expect(
      (menu.querySelector('[data-table-action="col-move-right"]') as HTMLButtonElement).disabled,
    ).toBe(false);
    closeTableMenu();
  });
});

describe("握柄拖拽排序手势", () => {
  it("按住拖动行松手：整行移动到落点，反馈清理干净，单步撤销", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    const handle = el.querySelector('.cm-md-table-row-handle[data-row="1"]') as HTMLElement;
    pointer(handle, "pointerdown", 10, 10);
    pointer(window, "pointermove", 10, 34);
    expect(document.querySelector(".cm-md-table-drag-indicator")).not.toBeNull();
    pointer(window, "pointerup", 10, 34);
    expect(v.state.doc.toString()).toBe(
      ["| A | B | C |", delim, "| 4 | 5 | 6 |", "| 1 | 2 | 3 |"].join("\n"),
    );
    expect(document.querySelector(".cm-md-table-drag-indicator")).toBeNull();
    expect(el.querySelector(".cm-md-table-dragging-src")).toBeNull();
    expect(document.body.classList.contains("cm-md-table-dragging")).toBe(false);
    expect(undoDepth(v.state)).toBe(1);
    expect(v.state.doc.toString()).toBe(
      ["| A | B | C |", delim, "| 4 | 5 | 6 |", "| 1 | 2 | 3 |"].join("\n"),
    );
  });

  it("按住拖动列松手：整列移动到落点", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    const handle = el.querySelector('.cm-md-table-col-handle[data-col="0"]') as HTMLElement;
    pointer(handle, "pointerdown", 10, 10);
    pointer(window, "pointermove", 34, 10);
    pointer(window, "pointerup", 34, 10);
    expect(v.state.doc.toString()).toBe(
      ["| B | C | A |", "| :---: | ---: | --- |", "| 2 | 3 | 1 |", "| 5 | 6 | 4 |"].join("\n"),
    );
  });

  it("移动小于阈值松手：不拖动，click 照常打开菜单", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    const handle = el.querySelector(".cm-md-table-row-handle") as HTMLElement;
    pointer(handle, "pointerdown", 10, 10);
    pointer(window, "pointermove", 11, 11); // 2px，未过阈值
    pointer(handle, "pointerup", 11, 11);
    pointer(handle, "click", 11, 11); // 浏览器随后合成的 click
    expect(document.querySelector(".cm-md-table-menu")).not.toBeNull();
    expect(v.state.doc.toString()).toBe(tableDoc());
    closeTableMenu();
  });

  it("Esc 取消拖拽：文档不变、反馈清理干净", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    const handle = el.querySelector(".cm-md-table-row-handle") as HTMLElement;
    pointer(handle, "pointerdown", 10, 10);
    pointer(window, "pointermove", 10, 30);
    expect(document.querySelector(".cm-md-table-drag-indicator")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".cm-md-table-drag-indicator")).toBeNull();
    expect(document.body.classList.contains("cm-md-table-dragging")).toBe(false);
    pointer(window, "pointerup", 10, 30);
    expect(v.state.doc.toString()).toBe(tableDoc());
  });

  it("拖回原位松手：不写文档也不进撤销历史", () => {
    const v = mount(tableDoc());
    const el = v.dom.querySelector(".cm-md-table") as HTMLElement;
    const handle = el.querySelector(".cm-md-table-row-handle") as HTMLElement;
    pointer(handle, "pointerdown", 10, 10);
    pointer(window, "pointermove", 10, 30);
    pointer(window, "pointermove", 10, 0); // 指回最上方 = 原位
    pointer(window, "pointerup", 10, 0);
    expect(v.state.doc.toString()).toBe(tableDoc());
    // 撤销栈没有拖拽残留：随后的普通编辑就是唯一的历史事件
    v.dispatch({ changes: { from: 0, insert: "X" } });
    expect(undoDepth(v.state)).toBe(1);
    expect(v.state.doc.toString().startsWith("X")).toBe(true);
  });
});
