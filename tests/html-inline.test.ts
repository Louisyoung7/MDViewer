import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import {
  findInlineHtmlLinkAt,
  normalizeCssSize,
  parseHtmlImgTag,
  parseHtmlTag,
} from "../src/html-inline";
import { createLivePreview } from "../src/live-preview";
import { renderTableInline } from "../src/table";
import { createMarkdownState } from "./helpers/editor";

describe("parseHtmlTag", () => {
  it("解析开 / 闭 / 自闭合标签与属性", () => {
    expect(parseHtmlTag("<b>")).toEqual({
      name: "b",
      closing: false,
      selfClosing: false,
      attrs: {},
      raw: "<b>",
    });
    expect(parseHtmlTag("</B >")).toMatchObject({ name: "b", closing: true });
    const img = parseHtmlTag('<img src="a.png" width="96" alt="图" />');
    expect(img).toMatchObject({
      name: "img",
      closing: false,
      selfClosing: true,
      attrs: { src: "a.png", width: "96", alt: "图" },
    });
  });

  it("支持跨行标签、单双引号、无引号属性与布尔属性", () => {
    const tag = parseHtmlTag("<img\n  src='a.png'\n  width=96\n  hidden\n  title=\"a > b\">");
    expect(tag).toMatchObject({
      name: "img",
      selfClosing: false,
      attrs: { src: "a.png", width: "96", hidden: "", title: "a > b" },
    });
  });

  it("解码属性中的 HTML 实体", () => {
    const tag = parseHtmlTag('<a href="https://x.com/?a=1&amp;b=2" title="&quot;引号&quot;">');
    expect(tag?.attrs).toEqual({ href: "https://x.com/?a=1&b=2", title: '"引号"' });
  });

  it("非法 / 不完整标签返回 null", () => {
    for (const raw of ["<>", "plain text", "<b", '<img src="a.png>', "<b></b>"]) {
      expect(parseHtmlTag(raw)).toBeNull();
    }
  });
});

describe("parseHtmlImgTag", () => {
  it("保留并规整宽高与对齐", () => {
    expect(
      parseHtmlImgTag('<img src="a.png" alt="A" width="96" height="50%" align="Center">'),
    ).toEqual({
      src: "a.png",
      alt: "A",
      title: "",
      width: "96px",
      height: "50%",
      align: "center",
    });
    expect(normalizeCssSize("100%")).toBe("100%");
    expect(normalizeCssSize("bad")).toBeUndefined();
  });

  it("拒绝危险协议与缺少 src 的标签", () => {
    expect(parseHtmlImgTag('<img src="javascript:alert(1)">')).toBeNull();
    expect(parseHtmlImgTag("<img alt=x>")).toBeNull();
    expect(parseHtmlImgTag('<img src="a.png"> extra')).toBeNull();
    expect(parseHtmlImgTag("<div src='a.png'>")).toBeNull();
  });

  it("忽略非法宽高值但保留合法属性", () => {
    expect(parseHtmlImgTag('<img src="a.png" width="calc(100%)" height="20">')).toEqual({
      src: "a.png",
      alt: "",
      title: "",
      height: "20px",
    });
  });
});

describe("findInlineHtmlLinkAt", () => {
  it("在链接文字内命中 <a href>，链接外与危险协议不命中", () => {
    const doc = '前 <a href="https://example.com">链接</a> 后';
    const state = createMarkdownState(doc);
    const hit = findInlineHtmlLinkAt(state, doc.indexOf("链接") + 1);
    expect(hit).toEqual({
      url: "https://example.com",
      from: doc.indexOf(">") + 1,
      to: doc.indexOf("</a>"),
    });
    expect(findInlineHtmlLinkAt(state, 0)).toBeNull();

    const badDoc = '前 <a href="javascript:alert(1)">坏</a> 后';
    const badState = createMarkdownState(badDoc);
    expect(findInlineHtmlLinkAt(badState, badDoc.indexOf("坏"))).toBeNull();
  });
});

describe("表格单元格行内 HTML", () => {
  it("渲染常用成对标签、br、链接与图片", () => {
    const el = document.createElement("td");
    renderTableInline(
      el,
      '<b>粗</b> <u>下</u> <mark>高</mark> <kbd>Ctrl</kbd> <small>小</small> H<sub>2</sub><br><a href="https://example.com">链接</a> <img src="a.png" width="24" height="12" align="left">',
    );
    expect(el.querySelector("strong")?.textContent).toBe("粗");
    expect(el.querySelector("u")?.textContent).toBe("下");
    expect(el.querySelector("mark")?.textContent).toBe("高");
    expect(el.querySelector("kbd")?.textContent).toBe("Ctrl");
    expect(el.querySelector("small")?.textContent).toBe("小");
    expect(el.querySelector("sub")?.textContent).toBe("2");
    expect(el.querySelector("br")).not.toBeNull();
    const link = el.querySelector("a");
    expect(link?.textContent).toBe("链接");
    expect(link?.getAttribute("href")).toBe("https://example.com");
    const img = el.querySelector("img");
    expect(img?.getAttribute("src")).toBe("a.png");
    expect(img?.style.width).toBe("24px");
    expect(img?.style.height).toBe("12px");
    expect(img?.style.float).toBe("left");
    expect(el.textContent).not.toContain("<b>");
  });

  it("与 Markdown 内联标记和公式混排", () => {
    const el = document.createElement("td");
    renderTableInline(el, "<b>**粗**与$T_s=1/R_B$</b> <i>斜</i>");
    expect(el.querySelector("strong")?.querySelector("strong")?.textContent).toBe("粗");
    expect(el.querySelector("strong .cm-md-math-inline")).not.toBeNull();
    expect(el.querySelector("em")?.textContent).toBe("斜");
    expect(el.textContent).not.toContain("<b>");
  });

  it("嵌套标签正确配对，未闭合 / 不支持的标签保持源码", () => {
    const el = document.createElement("td");
    renderTableInline(el, "<b><i>嵌套</i></b> <u>未闭合");
    expect(el.querySelector("strong em")?.textContent).toBe("嵌套");
    expect(el.textContent).toContain("<u>未闭合");
    expect(el.textContent).not.toContain("<b>");
  });

  it("危险链接退化为源码，注释隐藏", () => {
    const el = document.createElement("td");
    renderTableInline(el, 'a <!-- 注释 --> <a href="javascript:alert(1)">坏</a>');
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).not.toContain("注释");
    expect(el.textContent).toContain('<a href="javascript:alert(1)">坏</a>');
  });
});

describe("live preview 行内 HTML 渲染", () => {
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
      state: createMarkdownState(doc, [createLivePreview({ resolveImageSrc })]),
      parent,
    });
    return view;
  }

  it("成对标签隐藏字面量并套用语义 class，光标进入段落露出源码", () => {
    const doc =
      "\n前文 <b>粗体</b> <i>斜体</i> <u>下划线</u> <s>删除</s> <kbd>Ctrl</kbd> <mark>高亮</mark> <small>小字</small> 后文";
    const v = mount(doc);
    const line = () =>
      [...v.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent?.includes("粗体"));
    expect(line()?.textContent).not.toContain("<b>");
    expect(v.contentDOM.querySelector(".cm-md-strong")?.textContent).toBe("粗体");
    expect(v.contentDOM.querySelector(".cm-md-em")?.textContent).toBe("斜体");
    expect(v.contentDOM.querySelector(".cm-md-html-u")?.textContent).toBe("下划线");
    expect(v.contentDOM.querySelector(".cm-md-strike")?.textContent).toBe("删除");
    expect(v.contentDOM.querySelector(".cm-md-html-kbd")?.textContent).toBe("Ctrl");
    expect(v.contentDOM.querySelector(".cm-md-html-mark")?.textContent).toBe("高亮");
    expect(v.contentDOM.querySelector(".cm-md-html-small")?.textContent).toBe("小字");

    // 光标进入所在段落：标签按源码色显示
    v.dispatch({ selection: { anchor: doc.indexOf("粗体") } });
    expect(line()?.textContent).toContain("<b>");
    expect(line()?.textContent).toContain("</b>");
    expect(line()?.querySelector(".cm-md-source")).not.toBeNull();
  });

  it("行内 br / a / img 渲染为对应元素并保留尺寸与对齐", () => {
    const doc =
      '\n前文 <br> <a href="https://example.com">链接</a> <img src="a.png" alt="图" width="96" height="48" align="center"> 后文';
    const v = mount(doc, (src) => `resolved:${src}`);
    const br = v.contentDOM.querySelector("br.cm-md-html-br");
    expect(br).not.toBeNull();
    const link = v.contentDOM.querySelector(".cm-md-link");
    expect(link?.textContent).toBe("链接");
    const img = v.contentDOM.querySelector(".cm-md-image") as HTMLImageElement | null;
    expect(img?.getAttribute("src")).toBe("resolved:a.png");
    expect(img?.style.width).toBe("96px");
    expect(img?.style.height).toBe("48px");
    expect(img?.closest(".cm-md-image-wrap")?.classList.contains("cm-md-image-align-center")).toBe(
      true,
    );
    expect(v.contentDOM.textContent).not.toContain("<br>");
    expect(v.contentDOM.textContent).not.toContain("<a href");
  });

  it("单行独立 img（HTMLBlock）保留宽高与对齐", () => {
    const doc = '\n<img src="b.png" alt="B" width="96" align="left">';
    const v = mount(doc, (src) => `resolved:${src}`);
    const img = v.contentDOM.querySelector(".cm-md-image") as HTMLImageElement | null;
    expect(img?.getAttribute("src")).toBe("resolved:b.png");
    expect(img?.style.width).toBe("96px");
    expect(img?.closest(".cm-md-image-wrap")?.classList.contains("cm-md-image-align-left")).toBe(
      true,
    );
  });

  it("未闭合标签、危险链接保持源码显示", () => {
    const doc = '\n前文 <b>未闭合 <a href="javascript:alert(1)">坏</a>';
    const v = mount(doc);
    const line = [...v.contentDOM.querySelectorAll(".cm-line")].find((l) =>
      l.textContent?.includes("未闭合"),
    );
    expect(line?.textContent).toContain("<b>");
    expect(line?.textContent).toContain('<a href="javascript:alert(1)">');
    expect(v.contentDOM.querySelector(".cm-md-strong")).toBeNull();
    expect(v.contentDOM.querySelector(".cm-md-link")).toBeNull();
  });

  it("HTML 注释默认隐藏，光标进入段落露出源码", () => {
    const doc = "\n前文 <!-- 隐藏注释 --> 后文";
    const v = mount(doc);
    const line = () =>
      [...v.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent?.includes("前文"));
    expect(line()?.textContent).not.toContain("隐藏注释");
    v.dispatch({ selection: { anchor: doc.indexOf("前文") } });
    expect(line()?.textContent).toContain("<!-- 隐藏注释 -->");
  });

  it("标题、列表与引用中的行内 HTML 同样生效", () => {
    const v = mount("\n# 标题 <b>T</b>\n\n- 列表 <i>I</i>\n\n> 引用 <u>Q</u>");
    expect(v.contentDOM.querySelector(".cm-md-strong")?.textContent).toBe("T");
    expect(v.contentDOM.querySelector(".cm-md-em")?.textContent).toBe("I");
    expect(v.contentDOM.querySelector(".cm-md-html-u")?.textContent).toBe("Q");
    expect(v.contentDOM.textContent).not.toContain("<b>");
    expect(v.contentDOM.textContent).not.toContain("<i>");
  });

  it("与 Markdown 强调混排时不产生装饰冲突", () => {
    const v = mount("\n**粗体 <b>内</b> 结尾** 及 <b>**强调**</b>");
    const line = [...v.contentDOM.querySelectorAll(".cm-line")].find((l) =>
      l.textContent?.includes("粗体"),
    );
    expect(line?.textContent).toContain("粗体 内 结尾");
    expect(line?.textContent).toContain("强调");
    expect(line?.textContent).not.toContain("<b>");
    expect(v.contentDOM.querySelectorAll(".cm-md-strong").length).toBeGreaterThanOrEqual(2);
  });
});
