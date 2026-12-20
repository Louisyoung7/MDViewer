import { describe, expect, it } from "vitest";
import { findInlineMathInLine, mathBlocksOf, mathField } from "../src/math";
import { createMarkdownState } from "./helpers/editor";

const blocksOf = (doc: string) => mathBlocksOf(createMarkdownState(doc, [mathField]));

describe("findInlineMathInLine", () => {
  it("识别基本行内公式并返回文档绝对区间", () => {
    expect(findInlineMathInLine("前 $x^2$ 后", 100, [])).toEqual([
      { from: 102, to: 107, tex: "x^2" },
    ]);
  });

  it("忽略货币、转义、空格边界与 $$", () => {
    expect(findInlineMathInLine("价格 $5-$10 不是公式", 0, [])).toEqual([]);
    expect(findInlineMathInLine("\\$x$ y", 0, [])).toEqual([]);
    expect(findInlineMathInLine("$ x$ 和 $x $", 0, [])).toEqual([]);
    expect(findInlineMathInLine("$$x$$", 0, [])).toEqual([]);
  });

  it("支持同一行多个公式并跳过 skipRanges（行内代码等）", () => {
    const text = "$a$ 和 $b$ 与 `$c$`";
    const cStart = text.indexOf("`");
    expect(findInlineMathInLine(text, 0, [[cStart, text.length]]).map((m) => m.tex)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("块级公式解析（mathField）", () => {
  it("支持单行与多行 $$...$$", () => {
    expect(blocksOf("$$a = b$$")).toEqual([
      expect.objectContaining({ tex: "a = b", raw: "$$a = b$$" }),
    ]);
    const blocks = blocksOf("$$\na = b\nc\n$$");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.tex).toBe("a = b\nc");
    expect(blocks[0]?.from).toBe(0);
    expect(blocks[0]?.to).toBe(13);
  });

  it("引用块中的块级公式按去掉 > 前缀后的内容解析", () => {
    const blocks = blocksOf("> $$\n> E = mc^2\n> $$");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.tex).toBe("E = mc^2");
    expect(blocks[0]?.raw).toBe("> $$\n> E = mc^2\n> $$");
  });

  it("闭合符可在行首、行尾或行中（支持 $$ 后接 \\tag）", () => {
    const inlineClose = blocksOf("$$\nx = 1\n$$ \\tag{1}\n");
    expect(inlineClose).toHaveLength(1);
    expect(inlineClose[0]?.tex).toBe("x = 1\n\\tag{1}");

    const tailClose = blocksOf("$$ a = b $$\n");
    expect(tailClose[0]?.tex).toBe("a = b");
  });

  it("允许最多两个连续空行，连续空行过多则终止未闭合块", () => {
    expect(blocksOf("$$\na\n\nb\n$$")[0]?.tex).toBe("a\n\nb");
    expect(blocksOf("$$\na\n\n\n\nb\n$$\n正文")).toEqual([]);
  });

  it("未闭合块不会吞掉后续标题或代码围栏", () => {
    expect(blocksOf("$$\na\n# 标题\n$$\n正文")).toEqual([]);
    expect(blocksOf("$$\na\n```\n$$\n```\n")).toEqual([]);
  });

  it("跳过围栏代码块内的 $$", () => {
    expect(blocksOf("```\n$$\na = b\n$$\n```")).toEqual([]);
  });
});
