import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectHtmlGroups, createHtmlField } from "../src/html-block";
import { createMarkdownState } from "./helpers/editor";

const README_HEADER = [
  '<div align="center">',
  '  <img src="icon.png" width="96" alt="图标" />',
  "",
  "<h1>Demo</h1>",
  "",
  "<p><b>一句介绍</b></p>",
  "",
  "<p>",
  '  <a href="https://example.com/releases"><img alt="版本" src="badge.svg" /></a>',
  '  <a href="#关于">关于</a>',
  "</p>",
  "</div>",
  "",
  "---",
  "",
  "## 关于",
].join("\n");

describe("HTML 区块分组", () => {
  it("把空行分隔的 README 头部 HTMLBlock 合并为一个区域", () => {
    const state = createMarkdownState(README_HEADER);
    const groups = collectHtmlGroups(state);
    expect(groups).toHaveLength(1);
    expect(groups[0].source.startsWith('<div align="center">')).toBe(true);
    expect(groups[0].source.endsWith("</div>")).toBe(true);
    expect(groups[0].source).not.toContain("## 关于");
  });

  it("跳过单行独立 img、含 svg 的块与不闭合容器", () => {
    const doc = [
      '<img src="a.png" alt="A">',
      "",
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>',
      "",
      "<div><b>标题</b></div>",
      "",
      "普通正文",
      "",
      "<details>",
      "<summary>折叠</summary>",
      "",
      "正文",
      "",
      "</details>",
    ].join("\n");
    const groups = collectHtmlGroups(createMarkdownState(doc));
    expect(groups).toHaveLength(1);
    expect(groups[0].source).toBe("<div><b>标题</b></div>");
  });
});

describe("HTML 字段渲染", () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    document.body.replaceChildren();
  });

  function mount(doc: string, resolveImageSrc?: (src: string) => string): EditorView {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    view = new EditorView({
      state: createMarkdownState(doc, [createHtmlField({ host: { resolveImageSrc } })]),
      parent,
    });
    return view;
  }

  it("渲染清洗后的 HTML：居中容器、标题、徽章与链接", async () => {
    const v = mount(README_HEADER, (src) => `resolved:${src}`);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block h1")?.textContent).toBe("Demo");
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block");
    expect(block?.querySelector("div")?.getAttribute("align")).toBe("center");
    expect(block?.querySelector(".cm-md-html-img")?.getAttribute("src")).toBe("resolved:icon.png");
    expect(block?.querySelectorAll(".cm-md-html-img")).toHaveLength(2);
    expect(block?.querySelector('a[href="https://example.com/releases"]')?.className).toContain(
      "cm-md-html-link",
    );
    expect(block?.querySelector('a[href="#关于"]')?.getAttribute("title")).toContain("#关于");
    // 文档边界（0）不激活：首屏保持渲染态
    expect(v.contentDOM.querySelector(".cm-md-html-below")).toBeNull();
  });

  it("光标进入区域内部显示源码并继续在下方渲染，移出恢复", async () => {
    const v = mount(README_HEADER);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block h1")?.textContent).toBe("Demo");
    });
    v.dispatch({ selection: { anchor: 1 } });
    expect(v.contentDOM.querySelector(".cm-md-html-below")).not.toBeNull();
    expect(v.contentDOM.querySelector(".cm-md-html-below h1")?.textContent).toBe("Demo");
    expect(
      [...v.contentDOM.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("<div align"),
      ),
    ).toBe(true);

    v.dispatch({ selection: { anchor: v.state.doc.length } });
    expect(v.contentDOM.querySelector(".cm-md-html-below")).toBeNull();
    expect(v.contentDOM.querySelectorAll(".cm-md-html-block")).toHaveLength(1);
  });

  it("过滤脚本、事件属性、危险协议与样式类名", async () => {
    const doc = [
      '<div align="center" class="cm-line" id="x" style="color:red">',
      '<p onclick="window.__xss = 1"><b>安全</b><script>window.__xss = 2</script></p>',
      '<img src="x.png" onerror="window.__xss = 3" />',
      '<a href="javascript:window.__xss = 4">坏链接</a>',
      '<a href="ftp://example.com/x">未知协议</a>',
      "<style>body { color: red }</style>",
      "</div>",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block b")?.textContent).toBe("安全");
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block");
    expect(block?.querySelector("script")).toBeNull();
    expect(block?.querySelector("style")).toBeNull();
    expect(block?.querySelector("[onclick], [onerror]")).toBeNull();
    expect(block?.querySelector("a[href]")).toBeNull();
    expect(block?.querySelector("div")?.getAttribute("class")).not.toBe("cm-line");
    expect(block?.querySelector("div")?.hasAttribute("style")).toBe(false);
    expect(block?.textContent).toContain("安全");
    expect(block?.textContent).not.toContain("window.__xss");
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it("跨行独立 img 按块级 HTML 渲染并保留显式宽高", async () => {
    const doc = [
      "<img",
      '  src="a.png"',
      '  alt="图"',
      '  width="96"',
      '  height="48"',
      '  align="center">',
    ].join("\n");
    expect(collectHtmlGroups(createMarkdownState(doc))).toHaveLength(1);
    const v = mount(doc, (src) => `resolved:${src}`);
    await vi.waitFor(() => {
      expect(
        v.contentDOM.querySelector(".cm-md-html-block img.cm-md-html-img")?.getAttribute("src"),
      ).toBe("resolved:a.png");
    });
    const img = v.contentDOM.querySelector(".cm-md-html-block img") as HTMLImageElement | null;
    expect(img?.style.width).toBe("96px");
    expect(img?.style.height).toBe("48px");
  });
});
