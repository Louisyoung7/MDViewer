import { describe, expect, it } from "vitest";
import { extractHeadings } from "../src/outline";
import { createMarkdownState } from "./helpers/editor";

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
});
