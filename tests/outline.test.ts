import { describe, expect, it, vi } from "vitest";
import { extractHeadings, Outline } from "../src/outline";
import { createMarkdownState } from "./helpers/editor";

function graph(doc: string) {
  const headings = extractHeadings(createMarkdownState(doc));
  return headings;
}

describe("extractHeadings", () => {
  it("按文档顺序提取标题层级、文本、偏移与行号", () => {
    const state = createMarkdownState("# 一级\n\n正文\n\n## 二级\n\n### 三级\n");
    const headings = extractHeadings(state);
    expect(headings.map((h) => [h.level, h.text, h.line, h.from])).toEqual([
      [1, "一级", 1, 0],
      [2, "二级", 5, state.doc.line(5).from],
      [3, "三级", 7, state.doc.line(7).from],
    ]);
  });

  it("空标题使用占位文本", () => {
    const state = createMarkdownState("#\n");
    expect(extractHeadings(state)[0]?.text).toBe("(无标题)");
  });

  it("公式块里的 = 行产生的假标题不进大纲", () => {
    const state = createMarkdownState(
      [
        "# 第二章 信源与信息熵",
        "",
        "$$",
        "\\begin{bmatrix} X \\\\ P \\end{bmatrix}",
        "=",
        "\\begin{bmatrix}",
        "x_1 & x_2",
        "\\end{bmatrix}",
        "$$",
        "",
        "## 2. 信息熵与有记忆信源",
      ].join("\n"),
    );
    expect(extractHeadings(state).map((h) => h.text)).toEqual([
      "第二章 信源与信息熵",
      "2. 信息熵与有记忆信源",
    ]);
  });

  it("HTML 块内的 h1–h6 与 Markdown 标题按文档顺序合并进大纲", () => {
    const doc = [
      "# 一级",
      "",
      "<div>",
      "  <h2>HTML 二级</h2>",
      "  <p>内容</p>",
      "  <h3><b>加粗</b>三级</h3>",
      "</div>",
      "",
      "## Markdown 二级",
    ].join("\n");
    const state = createMarkdownState(doc);
    const headings = extractHeadings(state);
    expect(headings.map((h) => [h.level, h.text])).toEqual([
      [1, "一级"],
      [2, "HTML 二级"],
      [3, "加粗三级"],
      [2, "Markdown 二级"],
    ]);
    // HTML 标题的跳转位置指向开标签起点
    const htmlHeading = headings[1];
    expect(state.doc.lineAt(htmlHeading.from).text).toContain("<h2>");
  });
});

describe("Outline", () => {
  const doc = [
    "# 根",
    "",
    "## 甲",
    "",
    "### 甲一",
    "",
    "## 乙",
    "",
    "### 乙一",
    "",
    "# 另一章",
  ].join("\n");

  function renderOutline() {
    const container = document.createElement("div");
    const onJump = vi.fn();
    const outline = new Outline(container, onJump);
    outline.render(graph(doc));
    const rows = [...container.querySelectorAll<HTMLElement>(".otree-row")];
    return { container, outline, onJump, rows };
  }

  function visibleLabels(rows: HTMLElement[]) {
    return rows
      .filter(
        (row) => !row.closest(".otree-node")?.hidden && !row.closest(".otree-children[hidden]"),
      )
      .map((row) => row.querySelector(".otree-label")?.textContent);
  }

  it("搜索过滤只显示匹配标题及其祖先", () => {
    const { container, outline, rows } = renderOutline();
    expect(rows).toHaveLength(6);

    outline.setFilter("乙一");
    expect(visibleLabels(rows)).toEqual(["根", "乙", "乙一"]);

    outline.setFilter("不存在的标题");
    expect(container.querySelector(".otree-empty:not([hidden])")?.textContent).toBe(
      "（无匹配标题）",
    );

    outline.setFilter("");
    expect(visibleLabels(rows)).toHaveLength(6);
  });

  it("全部折叠 / 全部展开", () => {
    const { container, outline, rows } = renderOutline();
    outline.collapseAll();
    expect(container.querySelectorAll(".otree-children[hidden]")).toHaveLength(3);
    expect(visibleLabels(rows)).toEqual(["根", "另一章"]);
    expect(outline.isAllCollapsed()).toBe(true);

    outline.expandAll();
    expect(container.querySelectorAll(".otree-children[hidden]")).toHaveLength(0);
    expect(visibleLabels(rows)).toHaveLength(6);
    expect(outline.isAllCollapsed()).toBe(false);
  });

  it("单按钮切换并同步折叠状态回调", () => {
    const container = document.createElement("div");
    const states: boolean[] = [];
    const outline = new Outline(
      container,
      () => {},
      (allCollapsed) => states.push(allCollapsed),
    );
    outline.render(graph(doc));
    outline.toggleAll();
    expect(outline.isAllCollapsed()).toBe(true);
    outline.toggleAll();
    expect(outline.isAllCollapsed()).toBe(false);
    outline.toggleAll();
    // 手动展开任意一个父节点后，整体不再处于“全部折叠”
    container.querySelector<HTMLButtonElement>(".otree-chevron:not(.empty)")?.click();
    expect(outline.isAllCollapsed()).toBe(false);
    expect(states).toEqual([true, false, true, false]);
  });

  it("同名同级标题的折叠互不影响", () => {
    const container = document.createElement("div");
    const outline = new Outline(container, () => {});
    outline.render(graph("# 章\n\n## 小节\n\n## 小节\n\n### 子项\n"));
    const chevrons = [
      ...container.querySelectorAll<HTMLButtonElement>(".otree-chevron:not(.empty)"),
    ];
    chevrons[0]?.click();
    expect(container.querySelectorAll(".otree-children[hidden]")).toHaveLength(1);
    chevrons[1]?.click();
    expect(container.querySelectorAll(".otree-children[hidden]")).toHaveLength(2);
  });

  it("标题中的行内公式渲染为数学节点", () => {
    const container = document.createElement("div");
    const outline = new Outline(container, () => {});
    outline.render(graph("## 公式 $E = mc^2$ 演示\n"));
    const label = container.querySelector(".otree-label");
    expect(label?.querySelector(".otree-math")).not.toBeNull();
    expect(label?.textContent).toContain("公式");
    expect(label?.textContent).toContain("演示");
  });

  it("超过 300 个标题时跟随与折叠/展开保持正确", () => {
    const lines: string[] = [];
    for (let i = 1; i <= 360; i++) {
      lines.push(`## 章节 ${i}`);
      lines.push("");
    }
    const headings = extractHeadings(createMarkdownState(lines.join("\n")));
    const container = document.createElement("div");
    const outline = new Outline(container, () => {});
    outline.render(headings);
    expect(container.querySelectorAll(".otree-row")).toHaveLength(360);

    outline.setActiveLine(headings[359].line);
    expect(container.querySelector(".otree-row.active .otree-label")?.textContent).toBe("章节 360");

    outline.collapseAll();
    expect(container.querySelectorAll(".otree-row")).toHaveLength(360);
    outline.expandAll();
    expect(container.querySelectorAll(".otree-children[hidden]")).toHaveLength(0);
  });
});
