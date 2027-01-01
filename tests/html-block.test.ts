import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAnchor } from "../src/anchors";
import {
  buildSourceOffsetMap,
  collectHtmlGroups,
  createHtmlField,
  resolveClickOffset,
} from "../src/html-block";
import { htmlRegionsOf } from "../src/html-regions";
import { svgBlocksOf, svgField } from "../src/svg";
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

  it("跳过单行独立 img 与纯 svg 块，保留普通 HTML 与跨 Markdown 的 details 容器", () => {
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
    expect(groups).toHaveLength(2);
    expect(groups[0].source).toBe("<div><b>标题</b></div>");
    expect(groups[1].source.startsWith("<details>")).toBe(true);
    expect(groups[1].source.endsWith("</details>")).toBe(true);
    const regions = htmlRegionsOf(createMarkdownState(doc));
    expect(regions[0].embedded).toBe(false);
    expect(regions[1].embedded).toBe(true);
  });

  it("容器闭合判断忽略注释、属性引号与代码区间里的标签字样", () => {
    const doc = ['<div data-x="</div>">', "  <!-- </div> -->", "  <b>x</b>", "</div>"].join("\n");
    const groups = collectHtmlGroups(createMarkdownState(doc));
    expect(groups).toHaveLength(1);
    expect(groups[0].from).toBe(0);
    expect(groups[0].to).toBe(doc.length);

    const withFence = [
      "<details>",
      "<summary>说明</summary>",
      "",
      "```html",
      "</details>",
      "```",
      "",
      "正文",
      "",
      "</details>",
    ].join("\n");
    const regions = htmlRegionsOf(createMarkdownState(withFence));
    expect(regions).toHaveLength(1);
    expect(regions[0].embedded).toBe(true);
    expect(regions[0].to).toBe(withFence.length);
  });

  it("未闭合的 details / 非可跨 Markdown 的未闭合容器不成为区域", () => {
    expect(collectHtmlGroups(createMarkdownState("<details>\n\n正文"))).toHaveLength(0);
    expect(collectHtmlGroups(createMarkdownState("<table><tr><td>x"))).toHaveLength(0);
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
      '<div align="center" class="cm-line" id="x" style="color:red; position:fixed">',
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
    // style 走安全子集：color 保留，position 丢弃；class / id（非标题）不复制
    expect(block?.querySelector("div")?.getAttribute("style")).toBe("color: red");
    expect(block?.querySelector("div")?.hasAttribute("id")).toBe(false);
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

  it("跨空行 details 渲染内嵌 Markdown，summary 保留原生折叠能力", async () => {
    const doc = [
      "前文",
      "",
      "<details open>",
      "<summary><b>标题</b></summary>",
      "",
      "内部 **Markdown** 正文",
      "",
      "- 列表项",
      "",
      "</details>",
      "",
      "后文",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block details")).not.toBeNull();
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block") as HTMLElement;
    const details = block.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(block.querySelector("summary b")?.textContent).toBe("标题");
    const p = Array.from(block.querySelectorAll("p")).find((el) =>
      el.textContent?.includes("内部"),
    );
    expect(p?.textContent).toBe("内部 Markdown 正文");
    expect(p?.querySelector("strong")?.textContent).toBe("Markdown");
    expect(block.querySelector("li")?.textContent).toBe("列表项");
    expect(block.textContent).not.toContain("**");
  });

  it("details 内 Markdown 代码块里的标签字样不会破坏容器或变成 DOM 元素", async () => {
    const doc = [
      "<details open>",
      "<summary>示例</summary>",
      "",
      "```html",
      "</details>",
      "<div>code</div>",
      "```",
      "",
      "行内 `<span>` 代码",
      "",
      "</details>",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block pre code")).not.toBeNull();
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block") as HTMLElement;
    expect(block.querySelector("details")).not.toBeNull();
    expect(block.querySelector("pre code")?.textContent).toBe("</details>\n<div>code</div>");
    // 代码里的 <div> 与 <span> 都只是代码文本，不产生真实元素
    expect(block.querySelector("div")).toBeNull();
    expect(block.querySelector("span")).toBeNull();
    const inlineCode = Array.from(block.querySelectorAll("code")).find((el) =>
      el.textContent?.includes("<span>"),
    );
    expect(inlineCode?.textContent).toBe("<span>");
  });

  it("div 包裹 Markdown 与内嵌 svg：由 HTML 块统一渲染，svgField 不重复认领", async () => {
    const doc = [
      '<div align="center">',
      "",
      "## 标题",
      "",
      "段落 **粗体** [链接](https://example.com)",
      "",
      '<svg width="40" height="40"><rect width="10" height="10"/></svg>',
      "",
      "</div>",
    ].join("\n");
    const state = createMarkdownState(doc);
    expect(htmlRegionsOf(state)).toHaveLength(1);
    expect(htmlRegionsOf(state)[0].embedded).toBe(true);
    expect(svgBlocksOf(createMarkdownState(doc, [createHtmlField(), svgField]))).toHaveLength(0);
    expect(
      svgBlocksOf(
        createMarkdownState('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>', [
          createHtmlField(),
          svgField,
        ]),
      ),
    ).toHaveLength(1);

    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block h2")?.textContent).toBe("标题");
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block") as HTMLElement;
    expect(block.querySelector("p strong")?.textContent).toBe("粗体");
    expect(block.querySelector('a[href="https://example.com"]')?.textContent).toBe("链接");
    const host = block.querySelector(".cm-md-html-svg") as HTMLElement | null;
    expect(host?.dataset.svgRendered).toBe("true");
    expect(host?.shadowRoot?.innerHTML ?? "").toContain("<svg");
    // 阴影 DOM 内的 svg 不应出现在块级 light DOM
    expect(block.querySelector("svg")).toBeNull();
  });

  it("空行分隔的多个纯 SVG 块不合并进 HTML 区域，仍各自归 svgField", () => {
    const svg1 =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5"/></svg>';
    const svg2 =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="5"/></svg>';
    const doc = [svg1, "", svg2, "", "普通正文"].join("\n");
    const state = createMarkdownState(doc);
    expect(collectHtmlGroups(state)).toHaveLength(0);
    expect(svgBlocksOf(createMarkdownState(doc, [createHtmlField(), svgField]))).toHaveLength(2);
    // 普通 HTML 块与 SVG 块相邻（空行分隔）时互不合并
    const mixed = ["<div><b>标题</b></div>", "", svg1].join("\n");
    const mixedState = createMarkdownState(mixed);
    expect(collectHtmlGroups(mixedState)).toHaveLength(1);
    expect(svgBlocksOf(createMarkdownState(mixed, [createHtmlField(), svgField]))).toHaveLength(1);
  });

  it("引用块与列表项内的 HTML 块按行收集、去引用前缀后渲染", async () => {
    const doc = [
      "> 引用文字",
      ">",
      "> <div>",
      "> <b>引用内 HTML</b>",
      "> </div>",
      "",
      "- 项目",
      "",
      "  <div><i>列表内</i></div>",
    ].join("\n");
    const state = createMarkdownState(doc);
    const regions = htmlRegionsOf(state);
    expect(regions).toHaveLength(2);
    expect(regions[0].source).toBe("<div>\n<b>引用内 HTML</b>\n</div>");

    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelectorAll(".cm-md-html-block")).toHaveLength(2);
    });
    const blocks = Array.from(v.contentDOM.querySelectorAll(".cm-md-html-block"));
    expect(blocks[0].querySelector("b")?.textContent).toBe("引用内 HTML");
    expect(blocks[1].querySelector("i")?.textContent).toBe("列表内");
    expect(blocks[0].textContent).not.toContain(">");
  });

  it("编辑态原地 patch 复用 DOM，并保留用户手动折叠的 details 状态", async () => {
    const doc = [
      "<details open>",
      "<summary>标题</summary>",
      "",
      "正文内容",
      "",
      "</details>",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block details")).not.toBeNull();
    });
    v.dispatch({ selection: { anchor: doc.indexOf("正文") + 1 } });
    const below = v.contentDOM.querySelector(".cm-md-html-below") as HTMLElement | null;
    expect(below).not.toBeNull();
    const details = below?.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    details.open = false;

    const head = v.state.selection.main.head;
    v.dispatch({ changes: { from: head, insert: "新" } });
    const belowAfter = v.contentDOM.querySelector(".cm-md-html-below") as HTMLElement;
    expect(belowAfter).toBe(below);
    const detailsAfter = belowAfter.querySelector("details") as HTMLDetailsElement;
    expect(detailsAfter).toBe(details);
    expect(detailsAfter.open).toBe(false);
    expect(belowAfter.textContent).toContain("正新文内容");
  });

  it("点击渲染元素按源码偏移定位光标（标签映射与 Markdown 节点文本匹配）", async () => {
    const doc = [
      '<div align="center">',
      "<p><b>粗体</b></p>",
      "<details>",
      "<summary>摘要</summary>",
      "",
      "**加粗** 文本",
      "",
      "</details>",
      "</div>",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block b")).not.toBeNull();
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block") as HTMLElement;
    const map = buildSourceOffsetMap(block, doc);
    const b = block.querySelector("b") as HTMLElement;
    expect(map.get(b)).toBe(doc.indexOf("<b>"));
    const strong = block.querySelector("strong") as HTMLElement;
    expect(resolveClickOffset(block, strong, doc, map)).toBe(doc.indexOf("**加粗**") + 2);

    b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(v.state.selection.main.head).toBe(doc.indexOf("<b>"));
  });

  it("标题 id 作为锚点目标保留，其余元素的 id 不复制", async () => {
    const doc = [
      "<div>",
      '  <h2 id="quick-start">快速开始</h2>',
      '  <p id="para-id">正文</p>',
      '  <h3 id="1bad id">坏 id</h3>',
      "</div>",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block h2")).not.toBeNull();
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block");
    expect(block?.querySelector("h2")?.getAttribute("id")).toBe("quick-start");
    expect(block?.querySelector("p")?.hasAttribute("id")).toBe(false);
    expect(block?.querySelector("h3")?.hasAttribute("id")).toBe(false);
    // 锚点链接可以直接解析到该标题
    const heading = resolveAnchor(v.state, "#quick-start");
    expect(heading?.text).toBe("快速开始");
  });

  it("target=_blank 自动补 rel，ol 的 type 只保留合法值", async () => {
    const doc = [
      "<div>",
      '  <a href="https://example.com" target="_blank" rel="opener">外链</a>',
      '  <ol type="A" start="3" reversed><li>项</li></ol>',
      '  <ol type="bad"><li>项</li></ol>',
      "</div>",
    ].join("\n");
    const v = mount(doc);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block a")).not.toBeNull();
    });
    const block = v.contentDOM.querySelector(".cm-md-html-block");
    const a = block?.querySelector("a");
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(block?.querySelector('ol[type="A"]')?.getAttribute("start")).toBe("3");
    expect(block?.querySelector('ol[type="A"]')?.hasAttribute("reversed")).toBe(true);
    expect(block?.querySelector('ol[type="bad"]')).toBeNull();
  });

  it("video / audio 用安全源渲染，危险源移除", async () => {
    const doc = [
      '<video src="demo.mp4" poster="cover.png" controls width="320"></video>',
      "",
      "<audio controls></audio>",
      "",
      '<video src="javascript:alert(1)"></video>',
      "",
      "<video><source src='clip.mp4'></video>",
    ].join("\n");
    const v = mount(doc, (src) => `resolved:${src}`);
    await vi.waitFor(() => {
      expect(v.contentDOM.querySelector(".cm-md-html-block video.cm-md-html-media")).not.toBeNull();
    });
    // 每个独立媒体段落自成一块；危险协议块整体退化为源码回退
    const videos = [...v.contentDOM.querySelectorAll(".cm-md-html-block video")];
    expect(videos).toHaveLength(2);
    const video = v.contentDOM.querySelector('video[src="resolved:demo.mp4"]');
    expect(video?.getAttribute("poster")).toBe("resolved:cover.png");
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.classList.contains("cm-md-html-media")).toBe(true);
    // 无 src 的 audio 保留控件属性但不带 src
    const audio = v.contentDOM.querySelector(".cm-md-html-block audio");
    expect(audio?.hasAttribute("src")).toBe(false);
    expect(audio?.hasAttribute("controls")).toBe(true);
    // 危险协议：媒体移除后整块回退为源码显示
    const fallback = v.contentDOM.querySelector(".cm-md-html-fallback");
    expect(fallback).not.toBeNull();
    expect(fallback?.querySelector("video")).toBeNull();
    // source 的 src 提升到媒体元素并走宿主路径解析
    expect(v.contentDOM.querySelector('video[src="resolved:clip.mp4"]')).not.toBeNull();
  });
});
