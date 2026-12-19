import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

/**
 * 性能基线：在浏览器里真实 dispatch，统计各交互的同步耗时分布。
 * 用法：node scripts/bench.mjs [label]
 * 结果同时打印并写入 /tmp/mdviewer-bench-<label>.json
 */
const label = process.argv[2] ?? "run";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });

const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

await page.goto("http://127.0.0.1:5173/", { waitUntil: "networkidle" });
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
      parts.push(`这是第 ${i} 段，包含 **粗体**、*斜体* 和 \`inline\` 以及 [链接](https://example.com/${i})。`);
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
        v.dispatch({ changes: { from: pos, to: pos, insert: "x" }, selection: { anchor: pos + 1 } });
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
      scroll.push(
        time(() => v.dispatch({ selection: { anchor: target }, scrollIntoView: true })),
      );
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
