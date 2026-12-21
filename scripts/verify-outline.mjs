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

await page.goto(server.url, { waitUntil: "networkidle" });
await page.waitForTimeout(500);

const report = {};

const readOutline = () =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll(".otree-row")];
    const visible = rows
      .filter(
        (row) => !row.closest(".otree-node")?.hidden && !row.closest(".otree-children[hidden]"),
      )
      .map((row) => row.querySelector(".otree-label")?.textContent ?? "");
    const toggle = document.getElementById("outline-toggle-all");
    const iconVisible = (selector) => {
      const el = toggle.querySelector(selector);
      return el ? getComputedStyle(el).display !== "none" : false;
    };
    return {
      total: rows.length,
      visible,
      hiddenNodes: document.querySelectorAll(".otree-node[hidden]").length,
      hiddenChildren: document.querySelectorAll(".otree-children[hidden]").length,
      collapsedChevrons: document.querySelectorAll(".otree-chevron.collapsed").length,
      searchValue: document.getElementById("outline-search").value,
      clearHidden: document.getElementById("outline-search-clear").hidden,
      toggle: {
        title: toggle.title,
        aria: toggle.getAttribute("aria-label"),
        allCollapsed: toggle.classList.contains("all-collapsed"),
        collapseIcon: iconVisible(".outline-icon-collapse"),
        expandIcon: iconVisible(".outline-icon-expand"),
      },
    };
  });

// --- 搜索过滤 ---
await page.fill("#outline-search", "引用");
await page.waitForTimeout(80);
report.search = await readOutline();
await page.fill("#outline-search", "不存在的标题");
await page.waitForTimeout(80);
report.searchNoMatch = await page.evaluate(() => ({
  visibleRows: [...document.querySelectorAll(".otree-row")].filter((row) => {
    const node = row.closest(".otree-node");
    return node && !node.hidden && !row.closest(".otree-children[hidden]");
  }).length,
  message: document.querySelector(".outline-body .otree-empty:not([hidden])")?.textContent ?? "",
}));

await page.click("#outline-search-clear");
await page.waitForTimeout(80);
report.searchCleared = await readOutline();

// --- 全部折叠 / 全部展开（单按钮切换） ---
await page.click("#outline-toggle-all");
await page.waitForTimeout(80);
report.collapseAll = await readOutline();
await page.click("#outline-toggle-all");
await page.waitForTimeout(80);
report.expandAll = await readOutline();

// --- 大纲标题内的公式渲染 ---
await page.evaluate(() => {
  const v = window.__editor.view;
  const doc =
    "# 公式大纲\n\n## 质能 $E = mc^2$\n\n## 求和 $\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$\n";
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: doc },
    selection: { anchor: doc.length },
  });
});
await page.waitForTimeout(300);
let formulaReady = true;
try {
  await page.waitForFunction(
    () => document.querySelectorAll(".otree-label .otree-math .katex").length >= 2,
    null,
    { timeout: 8000 },
  );
} catch {
  formulaReady = false;
}
report.formula = await page.evaluate(() => ({
  mathNodes: document.querySelectorAll(".otree-label .otree-math").length,
  katex: document.querySelectorAll(".otree-label .otree-math .katex").length,
  errors: document.querySelectorAll(".otree-label .cm-md-math-error").length,
  labels: [...document.querySelectorAll(".otree-label")].map((l) => l.getAttribute("aria-label")),
}));
report.formulaReady = formulaReady;

// --- 点击大纲：标题停在视口 30% 高度 ---
await page.evaluate(() => {
  const v = window.__editor.view;
  const parts = [];
  for (let i = 1; i <= 80; i++) {
    parts.push(`## 章节 ${i}`);
    parts.push("");
    for (let j = 1; j <= 4; j++) {
      parts.push(`第 ${i} 节第 ${j} 段正文，用于撑开文档高度并验证大纲跳转定位。`);
      parts.push("");
    }
  }
  const doc = parts.join("\n");
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: doc },
    selection: { anchor: 0 },
  });
});
await page.waitForTimeout(350);
await page
  .locator(".otree-label")
  .filter({ hasText: /^章节 40$/ })
  .click();
await page.waitForTimeout(250);
report.jump = await page.evaluate(() => {
  const v = window.__editor.view;
  let targetLine = 1;
  for (let n = 1; n <= v.state.doc.lines; n++) {
    if (v.state.doc.line(n).text.trim() === "## 章节 40") {
      targetLine = n;
      break;
    }
  }
  const pos = v.state.doc.line(targetLine).from;
  const scroller = v.scrollDOM.getBoundingClientRect();
  const coords = v.coordsAtPos(pos);
  return {
    targetLine,
    topRatio: coords ? +((coords.top - scroller.top) / scroller.height).toFixed(3) : null,
    active: document.querySelector(".otree-row.active .otree-label")?.textContent ?? "",
    cursorLine: v.state.doc.lineAt(v.state.selection.main.head).number,
    cursorText: v.state.doc.lineAt(v.state.selection.main.head).text.trim(),
  };
});

// --- 滚动跟随：滚轮滚动后目录高亮跟随视口阅读位置（光标不变） ---
await page.evaluate(() => {
  const v = window.__editor.view;
  const parts = [];
  for (let i = 1; i <= 40; i++) {
    parts.push(`## 滚动章节 ${i}`);
    parts.push("");
    for (let j = 1; j <= 10; j++) {
      parts.push(`第 ${i} 节第 ${j} 段正文，用于撑开高度验证滚动跟随高亮。`);
      parts.push("");
    }
  }
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: parts.join("\n") },
    selection: { anchor: 0 },
  });
  v.scrollDOM.scrollTop = 0;
});
await page.waitForTimeout(350);

// 读取当前高亮，以及视口 30% 阅读锚点"应该"对应的标题
const readScrollFollow = () =>
  page.evaluate(() => {
    const v = window.__editor.view;
    const box = v.scrollDOM.getBoundingClientRect();
    const content = v.contentDOM.getBoundingClientRect();
    const x = content.left + Math.min(20, Math.max(1, content.width / 4));
    const y = box.top + box.height * 0.3;
    const pos = v.posAtCoords({ x, y }, false);
    const anchorLine = v.state.doc.lineAt(pos).number;
    let expected = "";
    for (let n = 1; n <= anchorLine; n++) {
      const t = v.state.doc.line(n).text.trim();
      if (/^#{1,6}\s+/.test(t)) expected = t.replace(/^#{1,6}\s+/, "");
    }
    return {
      active: document.querySelector(".otree-row.active .otree-label")?.textContent ?? "",
      expected,
      cursor: v.state.doc.lineAt(v.state.selection.main.head).number,
      scrollTop: Math.round(v.scrollDOM.scrollTop),
      anchorLine,
    };
  });

const beforeScroll = await readScrollFollow();

// 模拟滚轮滚动：只改 scrollTop，selection 保持在开头
await page.evaluate(() => {
  const v = window.__editor.view;
  v.scrollDOM.scrollTop = Math.round(v.scrollDOM.scrollHeight * 0.55);
});
await page.waitForTimeout(200);
const afterScroll = await readScrollFollow();
report.scrollFollow = { beforeScroll, afterScroll };

// --- 超长文档（>300 标题）：跟随 / 折叠 / 展开性能 ---
await page.evaluate(() => {
  const v = window.__editor.view;
  const parts = ["# 总目录", ""];
  for (let i = 1; i <= 360; i++) {
    parts.push(`## 章节 ${i}`);
    parts.push("");
    parts.push(`这是第 ${i} 段正文。`);
    parts.push("");
  }
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: parts.join("\n") },
    selection: { anchor: 0 },
  });
});
await page.waitForTimeout(350);
report.large = await page.evaluate(() => {
  const v = window.__editor.view;
  const time = (fn) => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  };
  const visibleCount = () =>
    [...document.querySelectorAll(".otree-row")].filter((row) => {
      const node = row.closest(".otree-node");
      return node && !node.hidden && !row.closest(".otree-children[hidden]");
    }).length;

  const rows = document.querySelectorAll(".otree-row").length;
  const toggle = document.getElementById("outline-toggle-all");
  const collapseMs = time(() => toggle.click());
  const afterCollapse = visibleCount();
  const expandMs = time(() => toggle.click());
  const afterExpand = visibleCount();

  const positions = [];
  for (let n = 1; n <= v.state.doc.lines; n++) {
    const line = v.state.doc.line(n);
    if (line.text.startsWith("## 章节")) positions.push(line.from);
  }
  const follow = [];
  for (let i = 0; i < 100; i++) {
    const pos = positions[(i * 3) % positions.length];
    follow.push(time(() => v.dispatch({ selection: { anchor: pos } })));
  }
  v.dispatch({ selection: { anchor: positions[positions.length - 1] } });
  const sorted = [...follow].sort((a, b) => a - b);
  return {
    headings: positions.length + 1,
    rows,
    collapseMs: +collapseMs.toFixed(3),
    expandMs: +expandMs.toFixed(3),
    afterCollapse,
    afterExpand,
    followMean: +(follow.reduce((s, x) => s + x, 0) / follow.length).toFixed(3),
    followMax: +sorted[sorted.length - 1].toFixed(3),
    activeAfterLast: document.querySelector(".otree-row.active .otree-label")?.textContent ?? "",
  };
});

const { check, eq, deepEq, finish } = createChecks();
const r = report;

check("无页面错误", errors.length === 0, errors.join("\n"));

deepEq("搜索过滤显示匹配及祖先", r.search.visible, ["Live Preview 演示", "试试这些", "引用与列表"]);
check("搜索时清空按钮可见且存在隐藏节点", !r.search.clearHidden && r.search.hiddenNodes > 0);
check(
  "搜索无匹配提示",
  r.searchNoMatch.visibleRows === 0 && r.searchNoMatch.message === "（无匹配标题）",
);
check(
  "清空搜索恢复全部标题",
  r.searchCleared.searchValue === "" &&
    r.searchCleared.clearHidden === true &&
    r.searchCleared.visible.length === 11,
);

check(
  "全部折叠",
  r.collapseAll.hiddenChildren > 0 &&
    r.collapseAll.visible.length === 1 &&
    r.collapseAll.collapsedChevrons > 0 &&
    r.collapseAll.toggle.allCollapsed &&
    r.collapseAll.toggle.title === "全部展开" &&
    r.collapseAll.toggle.aria === "全部展开" &&
    r.collapseAll.toggle.collapseIcon === false &&
    r.collapseAll.toggle.expandIcon === true,
);
check(
  "全部展开",
  r.expandAll.hiddenChildren === 0 &&
    r.expandAll.visible.length === 11 &&
    r.expandAll.collapsedChevrons === 0 &&
    r.expandAll.toggle.allCollapsed === false &&
    r.expandAll.toggle.title === "全部折叠" &&
    r.expandAll.toggle.aria === "全部折叠" &&
    r.expandAll.toggle.collapseIcon === true &&
    r.expandAll.toggle.expandIcon === false,
);

check(
  "大纲公式渲染",
  r.formulaReady &&
    r.formula.mathNodes === 2 &&
    r.formula.katex === 2 &&
    r.formula.errors === 0 &&
    r.formula.labels.includes("质能 $E = mc^2$"),
);

check(
  "点击大纲定位到 30% 高度",
  r.jump.topRatio !== null &&
    Math.abs(r.jump.topRatio - 0.3) <= 0.04 &&
    r.jump.cursorLine === r.jump.targetLine &&
    r.jump.cursorText === "## 章节 40",
);
eq("跳转后大纲高亮同步", r.jump.active, "章节 40");

check(
  "滚轮滚动后高亮跟随视口、光标保持不变",
  r.scrollFollow.afterScroll.scrollTop > r.scrollFollow.beforeScroll.scrollTop &&
    r.scrollFollow.afterScroll.active === r.scrollFollow.afterScroll.expected &&
    r.scrollFollow.afterScroll.active !== r.scrollFollow.beforeScroll.active &&
    r.scrollFollow.afterScroll.cursor === r.scrollFollow.beforeScroll.cursor,
  JSON.stringify(r.scrollFollow),
);

check(
  "超长文档渲染全部标题",
  r.large.headings === 361 && r.large.rows === 361,
  `headings=${r.large.headings} rows=${r.large.rows}`,
);
check(
  "超长文档全部折叠 / 展开",
  r.large.afterCollapse === 1 &&
    r.large.afterExpand === 361 &&
    r.large.collapseMs < 500 &&
    r.large.expandMs < 500,
  JSON.stringify({
    afterCollapse: r.large.afterCollapse,
    afterExpand: r.large.afterExpand,
    collapseMs: r.large.collapseMs,
    expandMs: r.large.expandMs,
  }),
);
check(
  "超长文档跟随性能与高亮",
  r.large.followMean < 50 && r.large.followMax < 300 && r.large.activeAfterLast === "章节 360",
  JSON.stringify({
    followMean: r.large.followMean,
    followMax: r.large.followMax,
    activeAfterLast: r.large.activeAfterLast,
  }),
);

console.log(JSON.stringify(report, null, 2));
console.log("\n=== ERRORS ===");
console.log(errors.length ? errors.join("\n") : "none");

await browser.close();
await server.close();
finish();
