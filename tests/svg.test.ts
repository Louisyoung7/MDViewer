import { describe, expect, it } from "vitest";
import { adaptSvgInk, findSvgFragments, sanitizeSvg } from "../src/svg";

function parseSvg(source: string): Element {
  return new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
}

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

describe("adaptSvgInk", () => {
  it("属性与 <style> 里的近黑墨水色改写为 currentColor", () => {
    const svg = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">
      <style>.ax { stroke:#1c1c1c; fill:none; } .t { color: rgb(0,0,0); }</style>
      <rect fill="#000" stroke="black"/>
      <circle fill="#333" stroke="#808080"/>
    </svg>`);
    adaptSvgInk(svg);
    const css = svg.querySelector("style")?.textContent ?? "";
    expect(css).toContain("stroke: currentColor");
    expect(css).toContain("color: currentColor");
    expect(css).toContain("fill:none");
    const rect = svg.querySelector("rect")!;
    expect(rect.getAttribute("fill")).toBe("currentColor");
    expect(rect.getAttribute("stroke")).toBe("currentColor");
    const circle = svg.querySelector("circle")!;
    expect(circle.getAttribute("fill")).toBe("currentColor");
    // 中灰不是墨水色，保持原样
    expect(circle.getAttribute("stroke")).toBe("#808080");
  });

  it("彩色、白色、none 与 url(#id) 引用保持原样", () => {
    const svg = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="g"><stop stop-color="#ffffff"/></linearGradient></defs>
      <rect fill="url(#g)" stroke="#ff0000" stroke-width="2"/>
      <circle fill="white"/>
    </svg>`);
    adaptSvgInk(svg);
    expect(svg.querySelector("rect")?.getAttribute("fill")).toBe("url(#g)");
    expect(svg.querySelector("rect")?.getAttribute("stroke")).toBe("#ff0000");
    expect(svg.querySelector("circle")?.getAttribute("fill")).toBe("white");
    expect(svg.querySelector("stop")?.getAttribute("stop-color")).toBe("#ffffff");
  });

  it("传输特性曲线示例：深色调全部改写、none 与字体声明保留", () => {
    const svg = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg"><style>
      .ax { stroke:#1c1c1c; stroke-width:1.7; fill:none; stroke-linecap:round; }
      .hd { fill:#1c1c1c; stroke:none; }
      .lb { fill:#1c1c1c; font-family:'Times New Roman',serif; }
    </style><line class="ax"/><polygon class="hd"/><text class="lb">H</text></svg>`);
    adaptSvgInk(svg);
    const css = svg.querySelector("style")?.textContent ?? "";
    expect(css).not.toContain("#1c1c1c");
    expect(css).toContain("stroke: currentColor");
    expect(css).toContain("fill: currentColor");
    expect(css).toContain("fill:none");
    expect(css).toContain("font-family:'Times New Roman',serif");
  });
});
