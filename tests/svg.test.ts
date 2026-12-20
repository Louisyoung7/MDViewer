import { describe, expect, it } from "vitest";
import { findSvgFragments, sanitizeSvg } from "../src/svg";

describe("findSvgFragments", () => {
  it("提取自闭合、普通与嵌套 SVG 片段", () => {
    const text = '前 <svg viewBox="0 0 1 1"/> 中 <svg><svg/></svg> 后';
    const fragments = findSvgFragments(text);
    expect(fragments.map((f) => text.slice(f.start, f.end))).toEqual([
      '<svg viewBox="0 0 1 1"/>',
      "<svg><svg/></svg>",
    ]);
  });

  it("忽略非 svg 标签名与未闭合片段", () => {
    expect(findSvgFragments("<svgx></svgx>")).toEqual([]);
    expect(findSvgFragments("<svg><circle/></svg")).toEqual([]);
  });
});

describe("sanitizeSvg", () => {
  it("接受普通 SVG 并拒绝脚本、事件与外部引用", () => {
    expect(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>').ok).toBe(
      true,
    );
    expect(
      sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'),
    ).toMatchObject({ ok: false });
    expect(
      sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" onclick="alert(1)"></svg>'),
    ).toMatchObject({ ok: false });
    expect(
      sanitizeSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png"/></svg>',
      ),
    ).toMatchObject({ ok: false });
    expect(sanitizeSvg("<!DOCTYPE svg><svg/>")).toMatchObject({ ok: false });
    expect(sanitizeSvg("")).toMatchObject({ ok: false });
  });
});
