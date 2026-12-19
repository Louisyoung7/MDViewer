import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });

const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

const URL = "http://127.0.0.1:5173/";
await page.goto(URL, { waitUntil: "networkidle" });
await page.evaluate(() => localStorage.removeItem("mdviewer.outlineWidth"));
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(400);

const report = {};

const snapshot = () =>
  page.evaluate(() => {
    const outline = document.getElementById("outline").getBoundingClientRect();
    const resizer = document.getElementById("outline-resizer");
    const rr = resizer.getBoundingClientRect();
    const editorWrap = document.getElementById("editor").getBoundingClientRect();
    const scroll = document.querySelector(".cm-scroller").getBoundingClientRect();
    return {
      outlineWidth: Math.round(outline.width),
      outlineRight: Math.round(outline.right),
      resizerCenterX: Math.round(rr.left + rr.width / 2),
      resizerWidth: Math.round(rr.width),
      resizerHidden: resizer.hidden,
      ariaNow: resizer.getAttribute("aria-valuenow"),
      dragging: resizer.classList.contains("dragging"),
      bodyResizing: document.body.classList.contains("resizing-outline"),
      editorLeft: Math.round(editorWrap.left),
      editorWidth: Math.round(editorWrap.width),
      scrollerWidth: Math.round(scroll.width),
      stored: localStorage.getItem("mdviewer.outlineWidth"),
    };
  });

report.initial = await snapshot();

// hover 时显示高亮条
const box = await page.locator("#outline-resizer").boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + 200);
await page.waitForTimeout(200);
report.hoverLine = await page.evaluate(() => {
  const resizer = document.getElementById("outline-resizer");
  return {
    hovered: resizer.matches(":hover"),
    afterOpacity: getComputedStyle(resizer, "::after").opacity,
    cursor: getComputedStyle(resizer).cursor,
  };
});

// 拖动 +100px
const y = 300;
const startX = box.x + box.width / 2;
await page.mouse.move(startX, y);
await page.mouse.down();
report.dragStart = await snapshot();
await page.mouse.move(startX + 50, y, { steps: 4 });
await page.waitForTimeout(60);
report.dragMid = await snapshot();
await page.mouse.move(startX + 100, y, { steps: 4 });
await page.waitForTimeout(80);
await page.mouse.up();
await page.waitForTimeout(150);
report.afterDrag = await snapshot();

// 刷新后恢复宽度
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(400);
report.afterReload = await snapshot();

// 拖到极左 / 极右，验证钳制
const box2 = await page.locator("#outline-resizer").boundingBox();
const x2 = box2.x + box2.width / 2;
await page.mouse.move(x2, y);
await page.mouse.down();
await page.mouse.move(-400, y, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(100);
report.clampMin = await snapshot();

const box3 = await page.locator("#outline-resizer").boundingBox();
const x3 = box3.x + box3.width / 2;
await page.mouse.move(x3, y);
await page.mouse.down();
await page.mouse.move(2200, y, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(100);
report.clampMax = await snapshot();

// 双击恢复默认
await page.mouse.dblclick(box3.x + 3, y);
await page.waitForTimeout(150);
report.afterDblclick = await snapshot();

// 键盘调整（聚焦拖拽条后）
await page.locator("#outline-resizer").focus();
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(80);
const afterKeyRight = await snapshot();
await page.keyboard.press("Shift+ArrowRight");
await page.waitForTimeout(80);
const afterShiftRight = await snapshot();
await page.keyboard.press("ArrowLeft");
await page.keyboard.press("Home");
await page.waitForTimeout(80);
const afterHome = await snapshot();
report.keyboard = {
  right: afterKeyRight.outlineWidth,
  shiftRight: afterShiftRight.outlineWidth,
  home: afterHome.outlineWidth,
  stored: afterHome.stored,
};

// 窄窗口：上限随窗口收缩，恢复窗口后回到偏好宽度
await page.locator("#outline-resizer").focus();
await page.keyboard.press("ArrowRight");
for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowRight");
await page.waitForTimeout(100);
const wide = await snapshot();
await page.setViewportSize({ width: 760, height: 800 });
await page.waitForTimeout(150);
const narrow = await snapshot();
await page.setViewportSize({ width: 1360, height: 900 });
await page.waitForTimeout(150);
const restored = await snapshot();
report.narrowWindow = {
  preferred: wide.outlineWidth,
  narrow: narrow.outlineWidth,
  restored: restored.outlineWidth,
};

// 隐藏大纲后拖拽条同步隐藏；恢复后宽度保持
await page.click("#btn-outline");
await page.waitForTimeout(100);
report.outlineHidden = await snapshot();
await page.click("#btn-outline");
await page.waitForTimeout(100);
report.outlineShown = await snapshot();

// 编辑器宽度与拖拽结果一致（CM6 已重新测量）
report.editorFits = report.afterDrag.editorWidth === 1360 - report.afterDrag.outlineWidth;

console.log(JSON.stringify(report, null, 2));
console.log("\n=== ERRORS ===");
console.log(errors.length ? errors.join("\n") : "none");

await browser.close();
