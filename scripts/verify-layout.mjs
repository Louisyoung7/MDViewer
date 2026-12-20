import { chromium } from "playwright";
import { createChecks, ensureDevServer } from "./lib/harness.mjs";

const server = await ensureDevServer();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

const URL = server.url;
await page.goto(URL, { waitUntil: "networkidle" });
await page.evaluate(() => localStorage.removeItem("mdviewer.editorLayout"));
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(500);

const snap = () =>
  page.evaluate(() => {
    const wrap = document.getElementById("editor").getBoundingClientRect();
    const scroller = document.querySelector(".cm-scroller");
    const content = document.querySelector(".cm-content").getBoundingClientRect();
    const firstTable = document.querySelector(".cm-md-table-wrap");
    const mode = document.getElementById("editor").dataset.widthMode;
    const align = document.getElementById("editor").dataset.align;
    return {
      mode,
      align,
      editorLeft: Math.round(wrap.left),
      editorWidth: Math.round(wrap.width),
      contentLeft: Math.round(content.left),
      contentRight: Math.round(content.right),
      contentWidth: Math.round(content.width),
      marginLeft: Math.round(content.left - wrap.left),
      marginRight: Math.round(wrap.right - content.right),
      scrollerClientWidth: scroller.clientWidth,
      scrollerScrollWidth: scroller.scrollWidth,
      tableRight: firstTable ? Math.round(firstTable.getBoundingClientRect().right) : null,
      stored: localStorage.getItem("mdviewer.editorLayout"),
    };
  });

const report = {};
report.autoDefault = await snap();

// 打开面板
await page.click("#btn-layout");
await page.waitForTimeout(120);
report.menu = await page.evaluate(() => {
  const menu = document.getElementById("layout-menu");
  const input = document.getElementById("width-input");
  return {
    hidden: menu.hidden,
    inputDisabled: input.disabled,
    activeMode: menu.querySelector("[data-width-mode].active")?.dataset.widthMode,
    activeAlign: menu.querySelector("[data-align].active")?.dataset.align,
    hint: document.getElementById("width-hint").textContent,
  };
});

// 指定宽度 800 → 自动切 fixed；默认 align=center
await page.fill("#width-input", "800");
await page.press("#width-input", "Enter");
await page.waitForTimeout(200);
report.fixedCenter = await snap();

// 左对齐
await page.click('#layout-menu [data-align="left"]');
await page.waitForTimeout(150);
report.fixedLeft = await snap();

// 右对齐
await page.click('#layout-menu [data-align="right"]');
await page.waitForTimeout(150);
report.fixedRight = await snap();

// 回到居中
await page.click('#layout-menu [data-align="center"]');
await page.waitForTimeout(150);

// 手动指定超大宽度 → 钳制到 2000 且渲染按可用宽度收缩
await page.fill("#width-input", "9999");
await page.press("#width-input", "Enter");
await page.waitForTimeout(200);
report.clampedWide = await snap();
report.clampedInput = await page.inputValue("#width-input");

// 手动指定过小宽度 → 360
await page.fill("#width-input", "100");
await page.press("#width-input", "Enter");
await page.waitForTimeout(200);
report.clampedNarrow = await snap();
report.clampedNarrowInput = await page.inputValue("#width-input");

// 600px 固定宽度 + 居中，插入超长行验证折行不横向溢出
await page.fill("#width-input", "600");
await page.press("#width-input", "Enter");
await page.waitForTimeout(200);
await page.evaluate(() => {
  const v = window.__editor.view;
  const longLine = "LONGTOKEN".repeat(30) + "很长的中文段落".repeat(30);
  v.dispatch({ changes: { from: 0, to: 0, insert: longLine + "\n\n" } });
});
await page.waitForTimeout(300);
report.longLine = await page.evaluate(() => {
  const scroller = document.querySelector(".cm-scroller");
  const line = document.querySelector(".cm-line");
  const content = document.querySelector(".cm-content").getBoundingClientRect();
  const r = line.getBoundingClientRect();
  return {
    lineHeight: Math.round(r.height),
    lineRight: Math.round(r.right),
    contentRight: Math.round(content.right),
    scrollWidth: scroller.scrollWidth,
    clientWidth: scroller.clientWidth,
    noHorizontalOverflow: scroller.scrollWidth <= scroller.clientWidth + 1,
  };
});

// 恢复示例文档，切回 auto，验证关闭面板/外部点击/Escape
await page.click("#btn-reset");
await page.waitForTimeout(200);
await page.click("#btn-layout");
await page.waitForTimeout(100);
await page.click('#layout-menu [data-width-mode="auto"]');
await page.waitForTimeout(150);
report.backToAuto = await snap();

// 窄窗口：固定 800 居中，检查不溢出、被裁剪到可用宽度
await page.fill("#width-input", "800");
await page.press("#width-input", "Enter");
await page.waitForTimeout(150);
await page.setViewportSize({ width: 960, height: 800 });
await page.waitForTimeout(250);
report.narrowFixed = await snap();
await page.setViewportSize({ width: 1360, height: 900 });
await page.waitForTimeout(250);

// 大纲拖宽后 fixed 内容仍居中在剩余编辑区
const resizerBox = await page.locator("#outline-resizer").boundingBox();
await page.mouse.move(resizerBox.x + resizerBox.width / 2, 300);
await page.mouse.down();
await page.mouse.move(resizerBox.x + resizerBox.width / 2 + 100, 300, { steps: 3 });
await page.mouse.up();
await page.waitForTimeout(250);
report.afterOutlineResize = await snap();

// 恢复大纲宽度，auto + 刷新持久化
await page.mouse.dblclick((await page.locator("#outline-resizer").boundingBox()).x + 3, 300);
await page.waitForTimeout(150);
await page.click("#btn-layout");
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(400);
report.afterReload = await snap();

// 点击外部 / Escape 关闭面板
await page.click("#btn-layout");
await page.waitForTimeout(80);
await page.keyboard.press("Escape");
await page.waitForTimeout(80);
const escClosed = await page.evaluate(() => document.getElementById("layout-menu").hidden);
await page.click("#btn-layout");
await page.mouse.click(700, 500);
await page.waitForTimeout(80);
const outsideClosed = await page.evaluate(() => document.getElementById("layout-menu").hidden);
report.menuClose = { escClosed, outsideClosed };

const { check, eq, finish } = createChecks();
const r = report;
check("无页面错误", errors.length === 0, errors.join("\n"));
eq("autoDefault.mode", r.autoDefault.mode, "auto");
eq("autoDefault.align", r.autoDefault.align, "center");
check(
  "auto 模式铺满编辑区且无水平溢出",
  r.autoDefault.contentWidth === r.autoDefault.editorWidth &&
    r.autoDefault.marginLeft === 0 &&
    r.autoDefault.marginRight === 0 &&
    r.autoDefault.scrollerScrollWidth <= r.autoDefault.scrollerClientWidth,
);
check(
  "布局面板初始状态",
  !r.menu.hidden &&
    !r.menu.inputDisabled &&
    r.menu.activeMode === "auto" &&
    r.menu.activeAlign === "center",
);
check("布局面板提示文案", r.menu.hint.includes("自适应"));
eq("fixedCenter.mode", r.fixedCenter.mode, "fixed");
eq("fixedCenter.align", r.fixedCenter.align, "center");
check(
  "固定宽度居中",
  r.fixedCenter.contentWidth === 800 &&
    r.fixedCenter.marginLeft === r.fixedCenter.marginRight &&
    r.fixedCenter.marginLeft === 136,
);
eq(
  "fixedCenter 持久化",
  r.fixedCenter.stored,
  JSON.stringify({ widthMode: "fixed", width: 800, align: "center" }),
);
eq("fixedLeft.align", r.fixedLeft.align, "left");
check(
  "固定宽度左对齐",
  r.fixedLeft.contentWidth === 800 &&
    r.fixedLeft.marginLeft === 0 &&
    r.fixedLeft.contentLeft === r.fixedLeft.editorLeft &&
    r.fixedLeft.marginRight === 272,
);
eq("fixedRight.align", r.fixedRight.align, "right");
check(
  "固定宽度右对齐",
  r.fixedRight.contentWidth === 800 &&
    r.fixedRight.marginRight === 0 &&
    r.fixedRight.contentRight === r.fixedRight.editorLeft + r.fixedRight.editorWidth &&
    r.fixedRight.marginLeft === 272,
);
eq("clampedWide 超宽自动收缩", r.clampedWide.contentWidth, 1040);
check(
  "clampedWide 边距",
  r.clampedWide.marginLeft === 16 &&
    r.clampedWide.marginRight === 16 &&
    r.clampedWide.stored.includes('"width":2000'),
);
eq("clampedInput", r.clampedInput, "2000");
eq("clampedNarrow 最窄 360", r.clampedNarrow.contentWidth, 360);
eq("clampedNarrowInput", r.clampedNarrowInput, "360");
check(
  "长行折行无水平溢出",
  r.longLine.noHorizontalOverflow && r.longLine.scrollWidth <= r.longLine.clientWidth,
);
eq("backToAuto.mode", r.backToAuto.mode, "auto");
check(
  "切回 auto 铺满",
  r.backToAuto.contentWidth === r.backToAuto.editorWidth &&
    r.backToAuto.marginLeft === 0 &&
    r.backToAuto.marginRight === 0,
);
eq("narrowFixed.mode", r.narrowFixed.mode, "fixed");
check(
  "窄窗口固定宽度自动收缩",
  r.narrowFixed.contentWidth === 640 &&
    r.narrowFixed.marginLeft === 16 &&
    r.narrowFixed.marginRight === 16,
);
check(
  "大纲拖拽后编辑面重新居中",
  r.afterOutlineResize.contentWidth === 800 &&
    r.afterOutlineResize.contentLeft - r.afterOutlineResize.editorLeft === 86,
);
check(
  "刷新后恢复固定宽度布局",
  r.afterReload.mode === "fixed" &&
    r.afterReload.align === "center" &&
    r.afterReload.contentWidth === 800,
);
check("面板 Esc / 点击外部关闭", r.menuClose.escClosed && r.menuClose.outsideClosed);

console.log(JSON.stringify(report, null, 2));
console.log("\n=== ERRORS ===");
console.log(errors.length ? errors.join("\n") : "none");
await browser.close();
await server.close();
finish();
