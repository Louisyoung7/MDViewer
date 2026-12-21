import { chromium } from "playwright";
import { createChecks, ensureDevServer } from "./lib/harness.mjs";

const server = await ensureDevServer();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  colorScheme: "dark",
});

const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

await page.goto(server.url, { waitUntil: "networkidle" });
await page.waitForTimeout(400);

// 硬编码 #1c1c1c 的黑白线图：暗色主题下应改写为 currentColor 并跟随 --fg
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 610" width="900" height="610" role="img" aria-label="三种传输特性 H(ω) 曲线比较">
<style>
.ax  { stroke:#1c1c1c; stroke-width:1.7; fill:none; stroke-linecap:round; }
.cv  { stroke:#1c1c1c; stroke-width:2; fill:none; stroke-linejoin:miter; }
.tk  { stroke:#1c1c1c; stroke-width:1.4; }
.hd  { fill:#1c1c1c; stroke:none; }
.lb  { fill:#1c1c1c; font-family:'Times New Roman','Nimbus Roman',serif; }
</style>
<line class="ax" x1="70" y1="500" x2="829" y2="500"/>
<polygon class="hd" points="838,500 828.5,495.2 828.5,504.8"/>
<line class="ax" x1="450" y1="500" x2="450" y2="89"/>
<polyline class="cv" points="170,500 450,210 730,500"/>
<polyline class="cv" points="310,500 450,210 590,500"/>
<text class="lb" x="460" y="92" font-size="22">H(ω)</text>
</svg>`;

await page.evaluate((source) => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: source },
    selection: { anchor: 0 },
  });
}, svg);
await page.waitForTimeout(500);

const readInk = () =>
  page.evaluate(() => {
    const wrap = document.querySelector(".cm-md-svg-rendered");
    if (!wrap) return { error: "SVG 未渲染" };
    const shadow = wrap.shadowRoot;
    const svgEl = shadow?.querySelector("svg");
    const line = shadow?.querySelector(".ax");
    const polygon = shadow?.querySelector(".hd");
    const css = svgEl?.querySelector("style")?.textContent ?? "";
    const strokeCs = line ? getComputedStyle(line) : null;
    const fillCs = polygon ? getComputedStyle(polygon) : null;
    return {
      rendered: true,
      stroke: strokeCs?.stroke ?? "",
      fill: fillCs?.fill ?? "",
      hostColor: svgEl ? getComputedStyle(svgEl).color : "",
      hasCurrentColor: /currentColor/.test(css),
      rawHexLeft: /#1c1c1c/i.test(css),
      error: wrap.dataset.svgError ?? "",
    };
  });

const dark = await readInk();
await page.emulateMedia({ colorScheme: "light" });
await page.waitForTimeout(250);
const light = await readInk();

const luma = (rgb) => {
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(rgb);
  if (!m) return Number.NaN;
  return (+m[1] * 0.299 + +m[2] * 0.587 + +m[3] * 0.114) / 255;
};

// --- 引用 SVG 图片：<img src="*.svg"> 无法改内部色，靠 body class + CSS 滤镜反转 ---
const dataSvg =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="white"/><line x1="10" y1="10" x2="190" y2="70" stroke="#1c1c1c" stroke-width="3"/></svg>',
  );
await page.evaluate((src) => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: `![测试图](${src})` },
    selection: { anchor: 0 },
  });
}, dataSvg);
await page.waitForTimeout(300);

const readRefImage = () =>
  page.evaluate(() => {
    const img = document.querySelector("img.cm-md-image");
    return {
      hasSvgClass: img?.classList.contains("cm-md-image-svg") ?? false,
      filter: img ? getComputedStyle(img).filter : "",
      bodyInvert: document.documentElement.getAttribute("data-svg-invert") === "on",
    };
  });

// 当前是 light（前面切过）；切回 dark 再读
await page.emulateMedia({ colorScheme: "dark" });
await page.waitForTimeout(250);
const refDark = await readRefImage();
await page.emulateMedia({ colorScheme: "light" });
await page.waitForTimeout(250);
const refLight = await readRefImage();

const report = {
  dark,
  light,
  darkLuma: luma(dark.stroke),
  lightLuma: luma(light.stroke),
  refImage: { refDark, refLight },
};
const { check, finish } = createChecks();

check("无页面错误", errors.length === 0, errors.join("\n"));
check("SVG 渲染成功", dark.rendered === true && dark.error === "", JSON.stringify(dark));
check("硬编码深色改写为 currentColor", dark.hasCurrentColor && !dark.rawHexLeft);
check(
  "暗色主题下线条为浅色",
  report.darkLuma > 0.5 && dark.stroke === dark.hostColor,
  JSON.stringify(dark),
);
check("亮色主题下线条为深色", report.lightLuma < 0.3, JSON.stringify(light));
check("主题切换后颜色跟随 -fg 变化", dark.stroke !== light.stroke);
check("引用 SVG 图片带反转标记 class", refDark.hasSvgClass && refLight.hasSvgClass);
check(
  "暗色主题下引用 SVG 图片应用反转滤镜",
  refDark.bodyInvert && refDark.filter.includes("invert"),
  JSON.stringify(refDark),
);
check(
  "亮色主题下引用 SVG 图片不反转",
  !refLight.bodyInvert && refLight.filter === "none",
  JSON.stringify(refLight),
);

console.log(JSON.stringify(report, null, 2));
console.log("\n=== ERRORS ===");
console.log(errors.length ? errors.join("\n") : "none");

await browser.close();
await server.close();
finish();
