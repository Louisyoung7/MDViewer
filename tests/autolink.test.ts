import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { matchAngleAutolinkAt, parseAngleAutolink, resolveAutolinkHref } from "../src/autolink";
import { createHtmlField } from "../src/html-block";
import { parseHtmlTag, scanHtmlTags } from "../src/html-inline";
import { renderMarkdownInto } from "../src/html-markdown";
import { createLivePreview, findLinkAt } from "../src/live-preview";
import { renderTableInline } from "../src/table";
import { createMarkdownState } from "./helpers/editor";

describe("自动链接解析", () => {
  it("识别尖括号 URL 与邮箱并归一化 href", () => {
    expect(parseAngleAutolink("<https://github.com/aoci-spec/aoci-code>")).toEqual({
      raw: "<https://github.com/aoci-spec/aoci-code>",
      text: "https://github.com/aoci-spec/aoci-code",
      href: "https://github.com/aoci-spec/aoci-code",
    });
    expect(parseAngleAutolink("<foo@example.com>")).toEqual({
      raw: "<foo@example.com>",
      text: "foo@example.com",
      href: "mailto:foo@example.com",
    });
    expect(parseAngleAutolink("<not a link>")).toBeNull();
  });

  it("归一化 GFM 裸链接（邮箱 / www / 完整 URL）", () => {
    expect(resolveAutolinkHref("foo@example.com")).toBe("mailto:foo@example.com");
    expect(resolveAutolinkHref("www.example.com/a")).toBe("http://www.example.com/a");
    expect(resolveAutolinkHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(resolveAutolinkHref("普通文本")).toBeNull();
    expect(matchAngleAutolinkAt("看 <https://example.com> 后", 2)?.end).toBe(23);
  });

  it("HTML 标签解析与扫描不把自动链接当作标签", () => {
    expect(parseHtmlTag("<https://example.com>")).toBeNull();
    expect(parseHtmlTag("<foo@example.com>")).toBeNull();
    expect(scanHtmlTags("a <https://example.com> b <b>ok</b>").map((t) => t.name)).toEqual([
      "b",
      "b",
    ]);
  });
});

describe("Live Preview 自动链接渲染", () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.replaceChildren();
  });

  function mount(doc: string): EditorView {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    view = new EditorView({
      state: createMarkdownState(doc, [createLivePreview({})]),
      parent,
    });
    return view;
  }

  it("尖括号链接、邮箱与 GFM 裸链接显示可见文字并套用链接样式", () => {
    const doc = [
      "9. 参考链接",
      "",
      "- AOCI-CODE 仓库：<https://github.com/aoci-spec/aoci-code>（中文 README：`README.zh-CN.md`）",
      "- MCP 传输规范（2025-06-18）：<https://modelcontextprotocol.io/specification/2025-06-18/basic/transports>",
      "- 邮箱 <foo@example.com>、裸链 https://example.com/bare 与 www.example.com",
      "- 普通链接 [文档](https://example.com/hidden)",
    ].join("\n");
    const v = mount(doc);
    const linkTexts = [...v.contentDOM.querySelectorAll(".cm-md-link")].map(
      (el) => el.textContent ?? "",
    );
    expect(linkTexts).toContain("https://github.com/aoci-spec/aoci-code");
    expect(linkTexts).toContain(
      "https://modelcontextprotocol.io/specification/2025-06-18/basic/transports",
    );
    expect(linkTexts).toContain("foo@example.com");
    expect(linkTexts).toContain("https://example.com/bare");
    expect(linkTexts).toContain("www.example.com");
    expect(linkTexts).toContain("文档");

    // 尖括号被隐藏，但 URL 文字保留；普通链接的目标地址仍然隐藏
    const visible = v.contentDOM.textContent ?? "";
    expect(visible).not.toContain("<https://github.com/aoci-spec/aoci-code>");
    expect(visible).toContain("https://github.com/aoci-spec/aoci-code");
    expect(visible).not.toContain("https://example.com/hidden");
    // 行内代码仍是代码，不被自动链接抢走
    expect(v.contentDOM.querySelector(".cm-md-inline-code")?.textContent).toBe("README.zh-CN.md");
  });

  it("光标进入自动链接显示源码，点击解析出归一化后的可打开地址", () => {
    const doc =
      "看 <https://example.com/a> 与 <foo@example.com>、www.example.com 和 https://bare.example.com";
    const v = mount(doc);
    const anglePos = doc.indexOf("https://example.com/a");
    expect(findLinkAt(v.state, anglePos + 2)).toMatchObject({
      url: "https://example.com/a",
    });
    const emailPos = doc.indexOf("foo@example.com");
    expect(findLinkAt(v.state, emailPos + 2)).toMatchObject({
      url: "mailto:foo@example.com",
    });
    const wwwPos = doc.indexOf("www.example.com");
    expect(findLinkAt(v.state, wwwPos + 2)).toMatchObject({
      url: "http://www.example.com",
    });
    const barePos = doc.indexOf("https://bare.example.com");
    expect(findLinkAt(v.state, barePos + 2)).toMatchObject({
      url: "https://bare.example.com",
    });

    v.dispatch({ selection: { anchor: anglePos + 2 } });
    const sourceLine = [...v.contentDOM.querySelectorAll(".cm-line")].find((line) =>
      line.textContent?.includes("example.com/a"),
    );
    expect(sourceLine?.textContent).toContain("<https://example.com/a>");
    expect(sourceLine?.querySelector(".cm-md-source")).not.toBeNull();
  });
});

describe("表格单元格与 HTML 容器内嵌 Markdown 的自动链接", () => {
  it("表格单元格渲染自动链接、裸链接并保留行内代码与 HTML 标签", () => {
    const el = document.createElement("td");
    renderTableInline(
      el,
      "仓库 <https://github.com/aoci-spec/aoci-code> 邮箱 <foo@example.com> 裸链 https://example.com/x 代码 `<https://in.code>` <b>粗</b>",
    );
    const links = [...el.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual([
      "https://github.com/aoci-spec/aoci-code",
      "foo@example.com",
      "https://example.com/x",
    ]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://github.com/aoci-spec/aoci-code",
      "mailto:foo@example.com",
      "https://example.com/x",
    ]);
    expect(el.querySelector("code")?.textContent).toBe("<https://in.code>");
    expect(el.querySelector("strong")?.textContent).toBe("粗");
    expect(el.textContent).not.toContain("<https://github.com");
  });

  it("HTML 容器内嵌 Markdown 直接渲染自动链接", () => {
    const box = document.createElement("div");
    renderMarkdownInto(
      box,
      "见 <https://example.com/a> 与 <foo@example.com>、https://bare.example.com，`<https://in.code>` 和 [文档](https://docs.example.com)",
    );
    const links = [...box.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual([
      "https://example.com/a",
      "foo@example.com",
      "https://bare.example.com",
      "文档",
    ]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/a",
      "mailto:foo@example.com",
      "https://bare.example.com",
      "https://docs.example.com",
    ]);
    expect(box.querySelector("code")?.textContent).toBe("<https://in.code>");
  });

  it("details 块内的尖括号自动链接不被 DOMParser 误当 HTML 标签", () => {
    const doc = [
      "<details>",
      "<summary>参考链接</summary>",
      "",
      "- AOCI-CODE 仓库：<https://github.com/aoci-spec/aoci-code>（中文 README：`README.zh-CN.md`）",
      "- 代码示例：`<https://in.code>`",
      "",
      "</details>",
    ].join("\n");
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({
      state: createMarkdownState(doc, [createHtmlField({})]),
      parent,
    });
    try {
      const block = view.contentDOM.querySelector(".cm-md-html-block") as HTMLElement | null;
      expect(block).not.toBeNull();
      const anchor = block?.querySelector("a");
      expect(anchor?.getAttribute("href")).toBe("https://github.com/aoci-spec/aoci-code");
      expect(anchor?.textContent).toBe("https://github.com/aoci-spec/aoci-code");
      expect(block?.textContent).not.toContain("<https://github.com");
      const code = Array.from(block?.querySelectorAll("code") ?? []).find((el) =>
        el.textContent?.includes("<https://in.code>"),
      );
      expect(code?.textContent).toBe("<https://in.code>");
    } finally {
      view.destroy();
      document.body.replaceChildren();
    }
  });
});
