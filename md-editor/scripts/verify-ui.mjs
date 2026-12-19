import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });

const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

await page.goto("http://127.0.0.1:5173/", { waitUntil: "networkidle" });
await page.waitForTimeout(500);

const report = {};

report.layout = await page.evaluate(() => {
  const sidebar = document.querySelector(".outline").getBoundingClientRect();
  const toolbar = document.querySelector(".toolbar").getBoundingClientRect();
  return {
    sidebarWidth: Math.round(sidebar.width),
    sidebarBg: getComputedStyle(document.querySelector(".outline")).backgroundColor,
    editorBg: getComputedStyle(document.querySelector(".cm-editor")).backgroundColor,
    toolbarHeight: Math.round(toolbar.height),
    toolbarIcons: document.querySelectorAll(".toolbar .icon-btn").length,
    firstLine: document.querySelector(".cm-line")?.textContent,
    bulletCount: document.querySelectorAll(".cm-md-bullet").length,
    treeRows: document.querySelectorAll(".otree-row").length,
    activeRow: document.querySelector(".otree-row.active")?.textContent,
    checkboxStyle: (() => {
      const cb = document.querySelector(".cm-md-checkbox");
      if (!cb) return null;
      const s = getComputedStyle(cb);
      return { appearance: s.appearance, bg: s.backgroundColor, border: s.borderColor };
    })(),
  };
});

// --- 块手柄 hover ---
const lineBox = await page.evaluate(() => {
  const el = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("这是"));
  const r = el.getBoundingClientRect();
  return { x: r.left + 60, y: r.top + r.height / 2 };
});
await page.mouse.move(lineBox.x, lineBox.y);
await page.waitForTimeout(200);
report.handle = await page.evaluate(() => {
  const h = document.getElementById("block-handle");
  const r = h.getBoundingClientRect();
  return { hidden: h.hidden, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) };
});
await page.screenshot({ path: "scripts/ui-top.png" });

// 点击 + 手柄插入段落
const beforeLines = await page.evaluate(() => window.__editor.view.state.doc.lines);
await page.click("#bh-add");
const afterLines = await page.evaluate(() => window.__editor.view.state.doc.lines);
report.handleInsert = { beforeLines, afterLines, ok: afterLines === beforeLines + 1 };
await page.click("#btn-reset");
await page.waitForTimeout(200);

// --- 大纲折叠 + 跳转 ---
const beforeHidden = await page.locator(".otree-children[hidden]").count();
await page.locator(".otree-chevron:not(.empty)").nth(1).click();
const afterHidden = await page.locator(".otree-children[hidden]").count();
report.outlineCollapse = { beforeHidden, afterHidden, ok: afterHidden === beforeHidden + 1 };
// 再点一次展开回来
await page.locator(".otree-chevron:not(.empty)").nth(1).click();
await page.waitForTimeout(150);

await page.locator(".otree-label").filter({ hasText: /^行内元素$/ }).click();
await page.waitForTimeout(200);
report.outlineJump = await page.evaluate(() => ({
  active: document.querySelector(".otree-row.active .otree-label")?.textContent,
  cursorLine: window.__editor.view.state.doc.lineAt(window.__editor.view.state.selection.main.head).number,
}));

// --- 工具栏：粗体 + 撤销 ---
await page.evaluate(() => {
  const v = window.__editor.view;
  const idx = v.state.doc.toString().indexOf("渲染态");
  v.dispatch({ selection: { anchor: idx, head: idx + "渲染态".length } });
});
await page.click('[data-format="bold"]');
report.bold = await page.evaluate(() => window.__editor.view.state.doc.toString().includes("**渲染态**"));
await page.click('[data-format="undo"]');
report.undo = await page.evaluate(() => !window.__editor.view.state.doc.toString().includes("**渲染态**"));

// --- 源码模式切换 ---
await page.click("#mode-source");
await page.waitForTimeout(150);
report.sourceMode = await page.evaluate(() => ({
  headings: document.querySelectorAll(".cm-md-h").length,
  tables: document.querySelectorAll(".cm-md-table").length,
  sourceActive: document.getElementById("mode-source").classList.contains("active"),
}));
await page.click("#mode-live");
await page.waitForTimeout(150);
report.liveMode = await page.evaluate(() => ({
  headings: document.querySelectorAll(".cm-md-h").length,
  tables: document.querySelectorAll(".cm-md-table").length,
  tablesVisible: document.querySelectorAll(".cm-md-table th").length,
  langBadges: [...document.querySelectorAll(".cm-md-lang-badge")].map((e) => e.textContent),
  fences: [...document.querySelectorAll(".cm-line")].filter((l) => l.textContent.includes("```")).length,
}));

// --- 设置菜单 ---
await page.click("#btn-settings");
report.menuOpen = await page.evaluate(() => !document.getElementById("settings-menu").hidden);

// --- 滚动到表格截图 ---
await page.evaluate(() => {
  document.getElementById("settings-menu").hidden = true;
  const table = document.querySelector(".cm-md-table");
  table?.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(300);
report.tableStyle = await page.evaluate(() => {
  const th = document.querySelector(".cm-md-table th");
  const td = document.querySelector(".cm-md-table td");
  if (!th) return null;
  return {
    border: getComputedStyle(td).borderTopColor,
    thBg: getComputedStyle(th).backgroundColor,
    width: Math.round(document.querySelector(".cm-md-table").getBoundingClientRect().width),
  };
});
await page.screenshot({ path: "scripts/ui-table.png" });

console.log(JSON.stringify(report, null, 2));
console.log("\n=== ERRORS ===");
console.log(errors.length ? errors.join("\n") : "none");

await browser.close();
