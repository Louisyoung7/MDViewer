import { describe, expect, it } from "vitest";
import {
  ALLOWED_ATTR_SET,
  ALLOWED_TAG_SET,
  ATOMIC_INLINE_TAGS,
  CONTAINER_TAGS,
  DROP_CONTENT_TAGS,
  hasDangerousUrlProtocol,
  INLINE_HTML_RENDER_MAP,
  INLINE_HTML_TAG_STYLE,
  isAllowedHref,
  isAllowedSrc,
  MARKDOWN_EMBED_CONTAINER_TAGS,
  SAFE_STYLE_PROPERTIES,
  sanitizeInlineStyle,
  VOID_TAGS,
} from "../src/html-policy";

describe("HTML 标签分类策略", () => {
  it("白名单覆盖常见排版标签，危险标签进入丢弃集合", () => {
    for (const tag of ["div", "details", "table", "img", "a", "sub", "sup", "kbd"]) {
      expect(ALLOWED_TAG_SET.has(tag)).toBe(true);
    }
    // media（video / audio / source）已放开为安全源渲染
    for (const tag of ["video", "audio", "source", "time"]) {
      expect(ALLOWED_TAG_SET.has(tag)).toBe(true);
    }
    for (const tag of ["script", "style", "form", "iframe", "svg", "math", "canvas", "template"]) {
      expect(DROP_CONTENT_TAGS.has(tag)).toBe(true);
    }
    expect(VOID_TAGS).toEqual(new Set(["br", "hr", "img"]));
    expect(ATOMIC_INLINE_TAGS).toEqual(new Set(["br", "img", "wbr"]));
  });

  it("属性白名单排除样式、类名、ID 与事件属性", () => {
    for (const attr of ["align", "src", "href", "width", "height", "title", "open"]) {
      expect(ALLOWED_ATTR_SET.has(attr)).toBe(true);
    }
    // style / id / target / type / cite / poster 不在通用白名单，走专用清洗逻辑
    for (const attr of ["style", "class", "id", "srcset", "onclick", "onerror"]) {
      expect(ALLOWED_ATTR_SET.has(attr)).toBe(false);
    }
  });

  it("容器与行内样式分类表保持稳定", () => {
    expect(CONTAINER_TAGS).toEqual(["div", "details", "table", "ul", "ol", "blockquote"]);
    expect(MARKDOWN_EMBED_CONTAINER_TAGS.has("details")).toBe(true);
    expect(MARKDOWN_EMBED_CONTAINER_TAGS.has("div")).toBe(true);
    expect(INLINE_HTML_TAG_STYLE).toMatchObject({
      b: "cm-md-strong",
      strong: "cm-md-strong",
      i: "cm-md-em",
      u: "cm-md-html-u",
      s: "cm-md-strike",
      mark: "cm-md-html-mark",
      kbd: "cm-md-html-kbd",
      code: "cm-md-inline-code",
      small: "cm-md-html-small",
      sub: "cm-md-sub",
      sup: "cm-md-sup",
    });
    expect(INLINE_HTML_TAG_STYLE.span).toBeUndefined();
    // 行内渲染表在样式标签之外额外识别链接标签
    expect(INLINE_HTML_RENDER_MAP.a).toBe("cm-md-link");
    expect(INLINE_HTML_RENDER_MAP.sub).toBe("cm-md-sub");
  });
});

describe("HTML URL 安全策略", () => {
  const dangerous = [
    "javascript:alert(1)",
    " javascript:alert(1)",
    "java\nscript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
  ];

  it("判断危险协议（含空白 / 控制字符拆分绕过）", () => {
    for (const url of dangerous) expect(hasDangerousUrlProtocol(url)).toBe(true);
    expect(hasDangerousUrlProtocol("https://example.com")).toBe(false);
    expect(hasDangerousUrlProtocol("data:image/png;base64,AAAA")).toBe(false);
  });

  it("链接只允许安全外链与文内锚点", () => {
    expect(isAllowedHref("https://example.com")).toBe(true);
    expect(isAllowedHref("http://example.com/a")).toBe(true);
    expect(isAllowedHref("mailto:a@b.com")).toBe(true);
    expect(isAllowedHref(" #关于 ")).toBe(true);
    expect(isAllowedHref("#")).toBe(false);
    expect(isAllowedHref("")).toBe(false);
    expect(isAllowedHref("ftp://example.com/a")).toBe(false);
    for (const url of dangerous) expect(isAllowedHref(url)).toBe(false);
  });

  it("图片来源允许相对路径与安全 data URI，拒绝危险协议", () => {
    expect(isAllowedSrc("assets/a.png")).toBe(true);
    expect(isAllowedSrc("https://example.com/a.png")).toBe(true);
    expect(isAllowedSrc("data:image/svg+xml,<svg/>")).toBe(true);
    expect(isAllowedSrc("")).toBe(false);
    for (const url of dangerous) expect(isAllowedSrc(url)).toBe(false);
  });
});

describe("安全 style 子集", () => {
  it("只保留白名单属性并规范化输出", () => {
    expect(SAFE_STYLE_PROPERTIES.has("position")).toBe(false);
    expect(SAFE_STYLE_PROPERTIES.has("z-index")).toBe(false);
    expect(sanitizeInlineStyle("text-align: center; width: 100px; ; color: red")).toBe(
      "text-align: center; width: 100px; color: red",
    );
    expect(sanitizeInlineStyle("display: flex; gap: 8px; justify-content: center")).toBe(
      "display: flex; gap: 8px; justify-content: center",
    );
  });

  it("过滤非白名单属性与危险值", () => {
    expect(sanitizeInlineStyle("position: fixed; z-index: 10; width: 10px")).toBe("width: 10px");
    expect(sanitizeInlineStyle("width: expression(alert(1))")).toBe("");
    expect(sanitizeInlineStyle("border: 1px solid url(https://x/a.png)")).toBe("");
    expect(sanitizeInlineStyle("color: red; background: url(x)")).toBe("color: red");
    expect(sanitizeInlineStyle("width: 10px\\20px")).toBe("");
    expect(sanitizeInlineStyle('color: "red"; width: 10px')).toBe("width: 10px");
    expect(sanitizeInlineStyle("width: 10px\u0007")).toBe("");
    expect(sanitizeInlineStyle("width: 10px; content: x; -moz-binding: url(x)")).toBe(
      "width: 10px",
    );
    expect(sanitizeInlineStyle("")).toBe("");
  });
});
