import { syntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { type InlineHtmlTag, pairInlineHtmlTags, parseInlineHtmlTag } from "../src/live-preview";
import { createMarkdownState } from "./helpers/editor";

/** 从与编辑器一致的语法树里提取段落内的 HTMLTag 节点 */
function tagsOf(doc: string): InlineHtmlTag[] {
  const state = createMarkdownState(doc);
  const tree = syntaxTree(state);
  const tags: InlineHtmlTag[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name !== "HTMLTag") return;
      const parsed = parseInlineHtmlTag(state.sliceDoc(ref.from, ref.to));
      if (parsed) tags.push({ ...parsed, from: ref.from, to: ref.to, parent: ref.node.parent });
    },
  });
  return tags;
}

describe("parseInlineHtmlTag", () => {
  it("解析开标签与闭标签（大小写不敏感）", () => {
    expect(parseInlineHtmlTag("<sub>")).toEqual({ name: "sub", closing: false });
    expect(parseInlineHtmlTag("</SUB>")).toEqual({ name: "sub", closing: true });
    expect(parseInlineHtmlTag("< sub >")).toEqual({ name: "sub", closing: false });
  });

  it("忽略带属性的非格式化标签误入与非法文本", () => {
    expect(parseInlineHtmlTag("<span>")).toEqual({ name: "span", closing: false });
    expect(parseInlineHtmlTag("plain text")).toBeNull();
    expect(parseInlineHtmlTag("<>")).toBeNull();
  });
});

describe("pairInlineHtmlTags", () => {
  it("成对 sub 标签配对成功", () => {
    const tags = tagsOf("图中 (a) <sub>矩形特性</sub> 说明");
    const pairs = pairInlineHtmlTags(tags);
    expect(pairs.length).toBe(1);
    expect(pairs[0].cls).toBe("cm-md-sub");
    expect(pairs[0].open.name).toBe("sub");
    expect(pairs[0].close.name).toBe("sub");
  });

  it("sup 标签映射到 cm-md-sup", () => {
    const pairs = pairInlineHtmlTags(tagsOf("水分子 H<sub>2</sub>O，能量 x<sup>2</sup>"));
    expect(pairs.map((p) => p.cls)).toEqual(["cm-md-sub", "cm-md-sup"]);
  });

  it("非白名单标签被忽略", () => {
    const pairs = pairInlineHtmlTags(tagsOf("<span>包裹</span> <foo>裸标签</foo>"));
    expect(pairs.length).toBe(0);
  });

  it("扩展后的常用样式标签按语义 class 配对", () => {
    const pairs = pairInlineHtmlTags(
      tagsOf("<b>粗体</b> <i>斜体</i> <kbd>Ctrl</kbd> <mark>高亮</mark>"),
    );
    expect(pairs.map((p) => p.cls)).toEqual([
      "cm-md-strong",
      "cm-md-em",
      "cm-md-html-kbd",
      "cm-md-html-mark",
    ]);
  });

  it("嵌套标签按栈严格配对，交叉标签保持未配对", () => {
    const nested = pairInlineHtmlTags(tagsOf("<b><i>x</i></b>"));
    expect(nested.map((p) => p.open.name)).toEqual(["b", "i"]);
    const crossing = pairInlineHtmlTags(tagsOf("<b><i>x</b></i>"));
    expect(crossing.map((p) => p.open.name)).toEqual(["b"]);
  });

  it("未闭合 / 多余闭标签不产生配对", () => {
    expect(pairInlineHtmlTags(tagsOf("<sub>未闭合")).length).toBe(0);
    expect(pairInlineHtmlTags(tagsOf("多余闭合</sub>")).length).toBe(0);
  });

  it("跨段落不误配", () => {
    const pairs = pairInlineHtmlTags(tagsOf("<sub>第一段\n\n第二段</sub>"));
    expect(pairs.length).toBe(0);
  });

  it("同段落内嵌套同标签按栈配对", () => {
    const pairs = pairInlineHtmlTags(tagsOf("<sub>a<sub>b</sub>c</sub>"));
    expect(pairs.length).toBe(2);
  });
});
