import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { ensureDevServer } from "./lib/harness.mjs";

/**
 * 性能基线：在浏览器里真实 dispatch，统计各交互的同步耗时分布。
 * 用法：node scripts/bench.mjs [label]
 * 结果同时打印并写入 /tmp/mdviewer-bench-<label>.json
 */
const label = process.argv[2] ?? "run";
const server = await ensureDevServer();
const DEV_URL = server.url;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });

const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

await page.goto(DEV_URL, { waitUntil: "networkidle" });
await page.waitForTimeout(400);

/** 在页面内按目标行数构造含标题、列表、代码块、表格的文档 */
async function runDoc(lines) {
  const setDocMs = await page.evaluate((targetLines) => {
    const v = window.__editor.view;
    const parts = [];
    let ln = 0;
    let i = 1;
    while (ln < targetLines) {
      parts.push(`## 章节 ${i}`);
      parts.push("");
      parts.push(
        `这是第 ${i} 段，包含 **粗体**、*斜体* 和 \`inline\` 以及 [链接](https://example.com/${i})。`,
      );
      parts.push("");
      ln += 4;
      if (i % 25 === 0) {
        parts.push("| 列 A | 列 B | 列 C |");
        parts.push("| :--- | :---: | ---: |");
        parts.push("| 1 | 2 | 3 |");
        parts.push("");
        ln += 4;
      }
      if (i % 40 === 0) {
        parts.push("```ts");
        parts.push("const n: number = 1;");
        parts.push("```");
        parts.push("");
        ln += 4;
      }
      i++;
    }
    const doc = parts.join("\n");
    const t0 = performance.now();
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: doc },
      selection: { anchor: 0 },
    });
    return performance.now() - t0;
  }, lines);

  await page.waitForTimeout(250);

  const res = await page.evaluate(() => {
    const v = window.__editor.view;
    const stats = (arr) => {
      const a = [...arr].sort((x, y) => x - y);
      const at = (q) => a[Math.min(a.length - 1, Math.floor(q * a.length))];
      return {
        n: a.length,
        mean: +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(3),
        p50: +at(0.5).toFixed(3),
        p95: +at(0.95).toFixed(3),
        max: +a[a.length - 1].toFixed(3),
      };
    };
    const time = (fn) => {
      const t0 = performance.now();
      fn();
      return performance.now() - t0;
    };

    v.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    const viewport = v.visibleRanges[0] ?? { from: 0, to: v.state.doc.length };

    // 1) 连续输入：在可见范围内逐字符插入
    const typing = [];
    let pos = Math.max(viewport.from + 10, Math.min(viewport.to - 10, viewport.from + 200));
    for (let i = 0; i < 30; i++) {
      const t = time(() => {
        v.dispatch({
          changes: { from: pos, to: pos, insert: "x" },
          selection: { anchor: pos + 1 },
        });
      });
      typing.push(t);
      pos++;
    }

    // 2) 光标移动：当前视口内连续向下 40 行
    const cursor = [];
    const baseLine = v.state.doc.lineAt(pos).number;
    for (let i = 1; i <= 40; i++) {
      const ln = v.state.doc.line(Math.min(v.state.doc.lines, baseLine + i));
      cursor.push(time(() => v.dispatch({ selection: { anchor: ln.from } })));
    }

    // 3) 滚动跳转：在全文均匀取 25 个位置，scrollIntoView
    const scroll = [];
    for (let i = 1; i <= 25; i++) {
      const target = Math.floor((v.state.doc.length * i) / 26);
      scroll.push(time(() => v.dispatch({ selection: { anchor: target }, scrollIntoView: true })));
    }

    // 4) 模式切换：Live -> Source -> Live
    const modeToggle = [];
    for (let i = 0; i < 6; i++) {
      const m = i % 2 === 0 ? "source" : "live";
      modeToggle.push(time(() => window.__editor.setMode(m)));
    }

    // 5) 大纲高亮：在可见的大纲行上连续移动光标 30 次（selchange 触发 outline.setActiveLine）
    v.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    const outline = [];
    for (let i = 0; i < 30; i++) {
      const ln = v.state.doc.line(Math.min(v.state.doc.lines, 2 + i * 4));
      outline.push(time(() => v.dispatch({ selection: { anchor: ln.from } })));
    }

    // 收尾：放回文首
    v.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });

    return {
      lines: v.state.doc.lines,
      chars: v.state.doc.length,
      typing: stats(typing),
      cursor: stats(cursor),
      scroll: stats(scroll),
      modeToggle: stats(modeToggle),
      outline: stats(outline),
    };
  });

  return {
    targetLines: lines,
    setDocMs: +setDocMs.toFixed(3),
    ...res,
  };
}

const result = { label, timestamp: new Date().toISOString() };
result.doc3000 = await runDoc(3000);
result.doc12000 = await runDoc(12000);

/* ---------------- 大表格（60 行，含内联格式）交互性能 ---------------- */
result.tableLarge = await page.evaluate(async () => {
  const v = window.__editor.view;
  window.__editor.setMode("live");
  const rows = ["| 列 A | 列 B | 列 C |", "| :--- | :---: | ---: |"];
  for (let i = 1; i <= 60; i++) {
    rows.push(`| **行${i}** | \`c${i}\` | [链接${i}](https://example.com) |`);
  }
  const docText = `# 大表格\n\n${rows.join("\n")}\n\n尾部正文\n`;
  const t0 = performance.now();
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: docText },
    selection: { anchor: 0 },
  });
  const setDocMs = performance.now() - t0;

  const pos = v.state.doc.toString().indexOf("行1");
  v.dispatch({ selection: { anchor: pos } });
  const cursor = [];
  for (let i = 0; i < 30; i++) {
    const t = performance.now();
    v.dispatch({ selection: { anchor: Math.min(v.state.doc.length, pos + i * 3) } });
    cursor.push(performance.now() - t);
  }

  // 连续 5 次「下方插入行」：测菜单命令 + 源码回写 + 重建 decoration 的同步耗时
  const cmd = [];
  for (let i = 0; i < 5; i++) {
    document.getElementById("btn-table-menu").click();
    const t = performance.now();
    document.querySelector('[data-table-action="row-below"]').click();
    cmd.push(performance.now() - t);
  }

  const stats = (arr) => {
    const a = [...arr].sort((x, y) => x - y);
    return {
      p50: +a[Math.floor(a.length * 0.5)].toFixed(3),
      p95: +a[Math.floor(a.length * 0.95)].toFixed(3),
      max: +a[a.length - 1].toFixed(3),
    };
  };
  // 光标移出表格，等一帧让 widget 恢复，确认大表格确实走渲染路径
  v.dispatch({ selection: { anchor: 0 } });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return {
    rows: 60,
    setDocMs: +setDocMs.toFixed(3),
    cursor: stats(cursor),
    commands: stats(cmd),
    tables: document.querySelectorAll(".cm-md-table").length,
  };
});

/* ---------------- Mermaid：首次渲染 / 缓存命中渲染 ---------------- */
result.mermaidDev = await page.evaluate(async () => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: "# M\n" },
    selection: { anchor: 0 },
  });
  await new Promise((r) => setTimeout(r, 200));
  window.__mdMermaidReset();
  const waitRenderedCount = (count) =>
    new Promise((resolveWait, reject) => {
      const start = performance.now();
      const deadline = start + 20000;
      const check = () => {
        const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
        const ok =
          blocks.length >= count &&
          blocks
            .slice(0, count)
            .every(
              (b) => b.dataset.mermaidState === "rendered" || b.dataset.mermaidState === "error",
            );
        if (ok) resolveWait(performance.now() - start);
        else if (performance.now() > deadline) reject(new Error("mermaid timeout"));
        else requestAnimationFrame(check);
      };
      check();
    });
  const doc1 = "# M\n\n```mermaid\nflowchart LR\n  A[首次] --> B[渲染]\n```\n";
  const t0 = performance.now();
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: doc1 },
    selection: { anchor: 0 },
  });
  await waitRenderedCount(1);
  const firstRenderMs = performance.now() - t0;
  const statsAfterFirst = window.__mdMermaidStats();
  const doc2 = `${doc1}\n\`\`\`mermaid\nflowchart LR\n  C[缓存命中] --> D[图表]\n\`\`\`\n`;
  const t1 = performance.now();
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: doc2 },
    selection: { anchor: 0 },
  });
  await waitRenderedCount(2);
  const secondRenderMs = performance.now() - t1;
  const statsAfterSecond = window.__mdMermaidStats();
  return {
    firstRenderMs: +firstRenderMs.toFixed(3),
    secondRenderMs: +secondRenderMs.toFixed(3),
    statsAfterFirst,
    statsAfterSecond,
  };
});

/* ---------------- 冷启动到可输入（开发服务器） ---------------- */
{
  const p = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const t0 = Date.now();
  await p.goto(DEV_URL, { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => !!window.__editor && !!document.querySelector(".cm-content"));
  await p.evaluate(() => window.__editor.view.focus());
  await p.keyboard.type("x");
  const typed = await p.evaluate(() => window.__editor.view.state.doc.toString().includes("x"));
  result.coldStart = { ms: Date.now() - t0, editable: typed };
  await p.close();
}

/* ---------------- 构建产物：主 chunk 体积 / Mermaid 懒加载实际字节 ---------------- */
async function measureBuiltBundle() {
  const distDir = resolve("extension/media/webview");
  const htmlPath = join(distDir, "index.html");
  if (!existsSync(htmlPath)) return { available: false };
  const html = readFileSync(htmlPath, "utf8");
  const entryMatch = /src="\.\/(assets\/[^"]+\.js)"/.exec(html);
  const entryFile = entryMatch ? entryMatch[1] : null;
  const assetsDir = join(distDir, "assets");
  const files = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
  let assetsBytes = 0;
  for (const f of files) {
    const st = statSync(join(assetsDir, f));
    if (st.isFile()) assetsBytes += st.size;
  }
  const mainChunkBytes =
    entryFile && existsSync(join(distDir, entryFile)) ? statSync(join(distDir, entryFile)).size : 0;
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".png": "image/png",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
  };
  const server = createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const full = resolve(distDir, rel);
      if (
        (full !== distDir && !full.startsWith(distDir + sep)) ||
        !existsSync(full) ||
        !statSync(full).isFile()
      ) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", mime[extname(full)] || "application/octet-stream");
      res.end(readFileSync(full));
    } catch {
      res.statusCode = 500;
      res.end();
    }
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;
  const p = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme: "light" });
  const bundleErrors = [];
  p.on("pageerror", (e) => bundleErrors.push(e.message));
  let out;
  try {
    const t0 = Date.now();
    await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
    await p.waitForFunction(() => !!window.__editor && !!document.querySelector(".cm-content"));
    const coldStartMs = Date.now() - t0;
    await p.waitForTimeout(300);
    const before = await p.evaluate(() =>
      performance.getEntriesByType("resource").map((r) => r.name.split("/").pop()),
    );
    const firstRenderMs = await p.evaluate(async () => {
      const v = window.__editor.view;
      const doc = "# M\n\n```mermaid\nflowchart LR\n  A[冷启动] --> B[Mermaid 图表]\n```\n";
      const start = performance.now();
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: doc },
        selection: { anchor: 0 },
      });
      await new Promise((resolveWait, reject) => {
        const deadline = performance.now() + 20000;
        const check = () => {
          const b = document.querySelector(".cm-md-mermaid-block");
          if (b?.dataset.mermaidState === "rendered") resolveWait();
          else if (performance.now() > deadline) reject(new Error("built mermaid timeout"));
          else requestAnimationFrame(check);
        };
        check();
      });
      return performance.now() - start;
    });
    const after = await p.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((r) => ({ name: r.name.split("/").pop(), bytes: r.decodedBodySize })),
    );
    const beforeSet = new Set(before);
    const added = after.filter((r) => !beforeSet.has(r.name));
    const mermaidChunks = added.filter((r) => !/^index-.*\.css$/.test(r.name));
    out = {
      available: true,
      mainChunkBytes,
      assetsCount: files.length,
      assetsTotalBytes: assetsBytes,
      coldStartMs,
      firstRenderMs: +firstRenderMs.toFixed(3),
      mermaidRuntimeBytes: mermaidChunks.reduce((s, r) => s + r.bytes, 0),
      mermaidRuntimeChunks: mermaidChunks.length,
      mermaidRuntimeTop: [...mermaidChunks].sort((a, b) => b.bytes - a.bytes).slice(0, 6),
      errors: bundleErrors,
    };
  } finally {
    await p.close();
    server.close();
  }
  return out;
}
/* ---------------- 大纲 >300 标题：跟随 / 过滤 / 折叠展开 ---------------- */
result.outlineLarge = await page.evaluate(async () => {
  const v = window.__editor.view;
  window.__editor.setMode("live");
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
  await new Promise((r) => setTimeout(r, 320));

  const stats = (arr) => {
    const a = [...arr].sort((x, y) => x - y);
    const at = (q) => a[Math.min(a.length - 1, Math.floor(q * a.length))];
    return {
      n: a.length,
      mean: +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(3),
      p50: +at(0.5).toFixed(3),
      p95: +at(0.95).toFixed(3),
      max: +a[a.length - 1].toFixed(3),
    };
  };
  const visibleCount = () =>
    [...document.querySelectorAll(".otree-node")].filter((n) => !n.hidden).length;
  const time = (fn) => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  };

  const rows = document.querySelectorAll(".otree-row").length;
  const toggle = document.getElementById("outline-toggle-all");
  const collapseMs = time(() => toggle.click());
  const afterCollapse = visibleCount();
  const expandMs = time(() => toggle.click());
  const afterExpand = visibleCount();

  const input = document.getElementById("outline-search");
  const filterTimes = [];
  let afterFilter = 0;
  for (const q of ["章节 3", "章节 36", "章节 360"]) {
    input.value = q;
    filterTimes.push(time(() => input.dispatchEvent(new Event("input", { bubbles: true }))));
    afterFilter = visibleCount();
  }
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));

  const headingPositions = [];
  for (let n = 1; n <= v.state.doc.lines; n++) {
    const line = v.state.doc.line(n);
    if (line.text.startsWith("## 章节")) headingPositions.push(line.from);
  }
  const follow = [];
  for (let i = 0; i < 80; i++) {
    const anchor = headingPositions[(i * 4) % headingPositions.length];
    follow.push(time(() => v.dispatch({ selection: { anchor } })));
  }

  return {
    headings: headingPositions.length + 1,
    rows,
    collapseMs: +collapseMs.toFixed(3),
    expandMs: +expandMs.toFixed(3),
    afterCollapse,
    afterExpand,
    filter: stats(filterTimes),
    afterFilter,
    follow: stats(follow),
  };
});

result.bundle = await measureBuiltBundle();

// IME 组合输入（中文）：用 CDP 模拟候选与提交
try {
  const focused = await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: "第一行测试文本\n第二行\n" },
      selection: { anchor: 0 },
    });
    v.focus();
    return v.hasFocus;
  });
  const cdp = await page.context().newCDPSession(page);
  const t0 = Date.now();
  await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
  await page.waitForTimeout(80);
  await cdp.send("Input.insertText", { text: "你" });
  const compositionMs = Date.now() - t0;
  const text = await page.evaluate(() => window.__editor.view.state.doc.toString());
  result.ime = { focused, compositionMs, inserted: text.includes("你"), text: text.slice(0, 20) };
} catch (e) {
  result.ime = { error: String(e) };
}

result.errors = errors;
console.log(JSON.stringify(result, null, 2));
const out = `/tmp/mdviewer-bench-${label}.json`;
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(`\nsaved: ${out}`);
await browser.close();
await server.close();
