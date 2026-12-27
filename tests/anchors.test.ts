import { describe, expect, it } from "vitest";
import { headingAnchorsOf, parseAnchorHref, resolveAnchor, slugifyHeading } from "../src/anchors";
import { createMarkdownState } from "./helpers/editor";

describe("slugifyHeading", () => {
  it("小写、去标点、空白折叠为连字符并保留中文", () => {
    expect(slugifyHeading("Hello, World!")).toBe("hello-world");
    expect(slugifyHeading("快速开始 Quick Start")).toBe("快速开始-quick-start");
    expect(slugifyHeading("foo_bar-baz")).toBe("foo_bar-baz");
    expect(slugifyHeading("  Multiple   spaces  ")).toBe("multiple-spaces");
    expect(slugifyHeading("!!!")).toBe("section");
    expect(slugifyHeading("")).toBe("section");
  });
});

describe("parseAnchorHref", () => {
  it("解析文内锚点并支持 URL 编码", () => {
    expect(parseAnchorHref("#hello")).toBe("hello");
    expect(parseAnchorHref("  #%E5%BF%AB%E9%80%9F")).toBe("快速");
    expect(parseAnchorHref("https://example.com/#x")).toBeNull();
    expect(parseAnchorHref("#")).toBe("");
    expect(parseAnchorHref("#%E0%A4%A")).toBe("%E0%A4%A");
  });
});

describe("公式块中的假标题", () => {
  const mathDoc = [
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
  ].join("\n");

  it("公式块里的 = 行被当成 setext 下划线时，不产生假标题 / 假锚点", () => {
    const state = createMarkdownState(mathDoc);
    const anchors = headingAnchorsOf(state);
    expect(anchors.map((a) => a.text)).toEqual(["第二章 信源与信息熵", "2. 信息熵与有记忆信源"]);
    expect(anchors.some((a) => a.text.includes("$"))).toBe(false);
  });
});

describe("headingAnchorsOf / resolveAnchor", () => {
  const doc = [
    "# 快速开始",
    "",
    "## Hello, **World**!",
    "",
    "### Hello, World!",
    "",
    "Setext Title",
    "============",
  ].join("\n");

  it("提取 ATX / Setext 标题并按规则生成 slug", () => {
    const state = createMarkdownState(doc);
    const anchors = headingAnchorsOf(state);
    expect(anchors.map((a) => [a.level, a.text, a.slug, a.line])).toEqual([
      [1, "快速开始", "快速开始", 1],
      [2, "Hello, **World**!", "hello-world", 3],
      [3, "Hello, World!", "hello-world-1", 5],
      [1, "Setext Title", "setext-title", 7],
    ]);
  });

  it("按 slug、中文、URL 编码与可读文本解析锚点", () => {
    const state = createMarkdownState(doc);
    expect(resolveAnchor(state, "#hello-world")?.line).toBe(3);
    expect(resolveAnchor(state, "#hello-world-1")?.line).toBe(5);
    expect(resolveAnchor(state, "#快速开始")?.line).toBe(1);
    expect(resolveAnchor(state, "#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B")?.line).toBe(1);
    expect(resolveAnchor(state, "#Hello, World!")?.line).toBe(3);
    expect(resolveAnchor(state, "#missing")).toBeNull();
    expect(resolveAnchor(state, "https://example.com")).toBeNull();
  });
});
