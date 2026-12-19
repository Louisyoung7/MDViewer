import { chromium } from "playwright";

/**
 * Webview 侧桥接验证：用假的 acquireVsCodeApi 模拟 VS Code webview 环境。
 * 验证：ready/init 握手、本地增量 edit、宿主 update 回放不回声、图片资源解析、
 * Ctrl+S/保存/导出/复制/外链消息、模式与光标持久化、独立文件功能被禁用。
 */
const URL = "http://127.0.0.1:5173/";
const browser = await chromium.launch({ headless: true });

async function newPage(presetState) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push("CONSOLE: " + m.text());
  });
  await page.addInitScript((preset) => {
    window.__hostMessages = [];
    window.__savedState = preset ?? undefined;
    const api = {
      postMessage(message) {
        window.__hostMessages.push(message);
      },
      getState() {
        return window.__savedState;
      },
      setState(state) {
        window.__savedState = state;
      },
    };
    window.acquireVsCodeApi = () => api;
  }, presetState);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(250);
  return { page, errors };
}

const report = {};

/* ================= 页面 1：完整交互 ================= */
{
  const { page, errors } = await newPage();
  const hostMsgs = () => page.evaluate(() => window.__hostMessages);

  report.handshake = await page.evaluate(() => ({
    readySent: window.__hostMessages.some((m) => m.type === "ready"),
    fileManagerDisabled: window.__fileManager === undefined,
    openHidden: getComputedStyle(document.getElementById("btn-open")).display === "none",
    resetHidden: getComputedStyle(document.getElementById("btn-reset")).display === "none",
    settingsHidden: getComputedStyle(document.getElementById("btn-settings")).display === "none",
    saveVisible: getComputedStyle(document.getElementById("btn-save")).display !== "none",
    initialDoc: window.__editor.view.state.doc.toString(),
  }));

  const initText = [
    "# 标题",
    "",
    "正文有 **粗体** 和 `code`，以及[链接](https://example.com)。",
    "",
    "![图1](md-demo.svg)",
    "![图2](/md-demo.svg)",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
  ].join("\n");
  await page.evaluate(
    ({ text }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "README.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
        },
        "*",
      );
    },
    { text: initText },
  );
  await page.waitForTimeout(400);

  report.init = await page.evaluate(() => {
    const v = window.__editor.view;
    const imgs = [...document.querySelectorAll(".cm-md-image")];
    return {
      name: document.getElementById("doc-name").textContent,
      docMatches: v.state.doc.toString().startsWith("# 标题\n"),
      stat: document.getElementById("stat").textContent,
      cursorLine: v.state.doc.lineAt(v.state.selection.main.head).number,
      firstLineRendered: document.querySelector(".cm-line")?.textContent,
      headingClass: !!document.querySelector(".cm-md-h1"),
      outlineRows: document.querySelectorAll(".otree-row").length,
      dirtyHidden: document.getElementById("dirty-dot").hidden,
      images: imgs.map((i) => ({
        src: i.getAttribute("src"),
        w: i.naturalWidth,
        href: i.src,
      })),
      langBadge: document.querySelector(".cm-md-lang-badge")?.textContent ?? null,
    };
  });

  // 本地编辑 → 增量 edit 消息
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ changes: { from: 0, to: 0, insert: "X" } });
  });
  await page.waitForTimeout(80);
  const editsAfterSingle = await page.evaluate(() =>
    window.__hostMessages.filter((m) => m.type === "edit").length,
  );
  const lastEdit = (await hostMsgs()).filter((m) => m.type === "edit").at(-1);
  report.localSingleEdit = {
    editsCount: editsAfterSingle,
    changes: lastEdit?.changes,
    textStartsX: lastEdit?.text?.startsWith("X# 标题"),
  };

  // 一次事务里两处修改 → 一条 edit 消息含两条 change（多选区/合并编辑场景）
  await page.evaluate(() => {
    const v = window.__editor.view;
    const len = v.state.doc.length;
    v.dispatch({
      changes: [
        { from: 0, to: 1, insert: "" },
        { from: len, to: len, insert: "尾" },
      ],
    });
  });
  await page.waitForTimeout(80);
  const lastEdit2 = (await hostMsgs()).filter((m) => m.type === "edit").at(-1);
  report.localMultiEdit = {
    changes: lastEdit2?.changes,
    sorted: (lastEdit2?.changes ?? []).every((c, i, a) => i === 0 || a[i - 1].from <= c.from),
  };

  // 宿主 update 回放：最小差异 + 不回声 + 保留光标
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: 3 } });
  });
  await page.waitForTimeout(50);
  const editCountBeforeRemote = (await hostMsgs()).filter((m) => m.type === "edit").length;
  const remoteText = initText + "\n宿主追加的段落\n";
  await page.evaluate((text) => window.postMessage({ type: "update", text }, "*"), remoteText);
  await page.waitForTimeout(150);
  report.remoteUpdate = await page.evaluate(
    ({ before, expected }) => {
      const v = window.__editor.view;
      return {
        docMatches: v.state.doc.toString() === expected,
        cursorAfter: v.state.selection.main.head,
        editCountBefore: before,
        editCountAfter: window.__hostMessages.filter((m) => m.type === "edit").length,
      };
    },
    { before: editCountBeforeRemote, expected: remoteText },
  );

  // dirty / status 消息
  await page.evaluate(() => {
    window.postMessage({ type: "dirty", dirty: true }, "*");
    window.postMessage({ type: "status", message: "已保存 README.md" }, "*");
  });
  await page.waitForTimeout(80);
  report.hostNotices = await page.evaluate(() => ({
    dirtyVisible: !document.getElementById("dirty-dot").hidden,
    toast: document.getElementById("toast").hidden ? null : document.getElementById("toast").textContent,
  }));
  await page.evaluate(() => window.postMessage({ type: "dirty", dirty: false }, "*"));
  await page.waitForTimeout(50);
  report.dirtyHiddenAgain = await page.evaluate(
    () => document.getElementById("dirty-dot").hidden,
  );

  // 保存：Ctrl+S 与保存按钮
  const savesBefore = (await hostMsgs()).filter((m) => m.type === "save").length;
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(60);
  const savesAfterKey = (await hostMsgs()).filter((m) => m.type === "save").length;
  await page.click("#btn-save");
  await page.waitForTimeout(60);
  const savesAfterBtn = (await hostMsgs()).filter((m) => m.type === "save").length;
  report.save = { savesBefore, savesAfterKey, savesAfterBtn };

  // 顶栏格式化（选区加粗）也走增量同步
  await page.evaluate(() => {
    const v = window.__editor.view;
    const idx = v.state.doc.toString().indexOf("正文有");
    v.dispatch({ selection: { anchor: idx, head: idx + 3 } });
  });
  await page.click('[data-format="bold"]');
  await page.waitForTimeout(100);
  report.toolbarBold = await page.evaluate(() => ({
    docHasBold: window.__editor.view.state.doc.toString().includes("**正文有**"),
    lastEditChanges: window.__hostMessages.filter((m) => m.type === "edit").at(-1)?.changes?.length,
  }));

  // 复制代码块 → copyText 消息
  await page.locator(".cm-md-copy-btn").first().click();
  await page.waitForTimeout(100);
  report.copyCode = await page.evaluate(() => ({
    msg: window.__hostMessages.filter((m) => m.type === "copyText").at(-1),
    label: document.querySelector(".cm-md-copy-btn")?.textContent,
  }));

  // Ctrl + 点击链接 → openLink 消息
  await page.evaluate(() => {
    const linkEl = [...document.querySelectorAll(".cm-md-link")].find((e) =>
      e.textContent.includes("链接"),
    );
    if (!linkEl) return;
    const r = linkEl.getBoundingClientRect();
    linkEl.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        clientX: r.left + 4,
        clientY: r.top + r.height / 2,
        button: 0,
        ctrlKey: true,
      }),
    );
  });
  await page.waitForTimeout(100);
  report.openLink = await page.evaluate(() =>
    window.__hostMessages.filter((m) => m.type === "openLink").at(-1),
  );

  // 导出 → export 消息
  await page.click("#btn-export");
  await page.waitForTimeout(120);
  report.exportMsg = await page.evaluate(() => {
    const m = window.__hostMessages.filter((x) => x.type === "export").at(-1);
    return m ? { suggestedName: m.suggestedName, hasText: m.text.includes("# 标题") } : null;
  });

  // 模式持久化
  await page.click("#mode-source");
  await page.waitForTimeout(80);
  report.modePersist = await page.evaluate(() => ({
    mode: window.__editor.mode,
    savedMode: window.__savedState?.mode,
  }));

  report.page1Errors = errors;
  await page.close();
}

/* ================= 页面 2：恢复持久化的模式与光标 ================= */
{
  const { page, errors } = await newPage({
    cursor: 7,
    mode: "source",
    outlineWidth: 333,
    editorWidthMode: "fixed",
    editorWidth: 777,
    editorAlign: "left",
  });
  const text = "# 标题\n\n正文一段。\n";
  await page.evaluate(
    (t) =>
      window.postMessage(
        {
          type: "init",
          text: t,
          fileName: "README.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: true,
        },
        "*",
      ),
    text,
  );
  await page.waitForTimeout(300);
  report.restore = await page.evaluate(() => {
    const v = window.__editor.view;
    return {
      mode: window.__editor.mode,
      sourceActive: document.getElementById("mode-source").classList.contains("active"),
      liveActive: document.getElementById("mode-live").classList.contains("active"),
      cursor: v.state.selection.main.head,
      dirtyVisible: !document.getElementById("dirty-dot").hidden,
      fencesVisibleInSource: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("# 标题"),
      ),
      outlineWidth: Math.round(document.getElementById("outline").getBoundingClientRect().width),
      layoutVisible: getComputedStyle(document.getElementById("btn-layout")).display !== "none",
      layoutMode: document.getElementById("editor").dataset.widthMode,
      layoutAlign: document.getElementById("editor").dataset.align,
      contentWidth: Math.round(document.querySelector(".cm-content").getBoundingClientRect().width),
      contentLeft: Math.round(document.querySelector(".cm-content").getBoundingClientRect().left),
      widthInput: document.getElementById("width-input").value,
    };
  });
  // 大纲宽度拖拽：写入 vscode.setState 持久化（不依赖 localStorage）
  const resizerBox = await page.locator("#outline-resizer").boundingBox();
  const rx = resizerBox.x + resizerBox.width / 2;
  await page.mouse.move(rx, 300);
  await page.mouse.down();
  await page.mouse.move(rx + 50, 300, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  report.outlineResizePersist = await page.evaluate(() => ({
    width: Math.round(document.getElementById("outline").getBoundingClientRect().width),
    savedWidth: window.__savedState?.outlineWidth,
    savedCursor: window.__savedState?.cursor,
    savedMode: window.__savedState?.mode,
  }));
  // 页面宽度与对齐：切换右对齐 / 手动改宽度也写入 vscode.setState，且不覆盖其它字段
  await page.click("#btn-layout");
  await page.waitForTimeout(100);
  await page.click('#layout-menu [data-align="right"]');
  await page.waitForTimeout(120);
  await page.fill("#width-input", "640");
  await page.press("#width-input", "Enter");
  await page.waitForTimeout(150);
  report.layoutChangePersist = await page.evaluate(() => {
    const wrap = document.getElementById("editor").getBoundingClientRect();
    const content = document.querySelector(".cm-content").getBoundingClientRect();
    return {
      mode: document.getElementById("editor").dataset.widthMode,
      align: document.getElementById("editor").dataset.align,
      contentWidth: Math.round(content.width),
      gapLeft: Math.round(content.left - wrap.left),
      gapRight: Math.round(wrap.right - content.right),
      saved: {
        editorWidthMode: window.__savedState?.editorWidthMode,
        editorWidth: window.__savedState?.editorWidth,
        editorAlign: window.__savedState?.editorAlign,
        outlineWidth: window.__savedState?.outlineWidth,
        cursor: window.__savedState?.cursor,
        mode: window.__savedState?.mode,
      },
    };
  });
  report.page2Errors = errors;
  await page.close();
}

console.log(JSON.stringify(report, null, 2));
await browser.close();
