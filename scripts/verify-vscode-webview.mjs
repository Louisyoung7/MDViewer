import { chromium } from "playwright";
import { createChecks, ensureDevServer } from "./lib/harness.mjs";

/**
 * Webview 侧桥接验证：用假的 acquireVsCodeApi 模拟 VS Code webview 环境。
 * 验证：ready/init 握手、本地增量 edit、宿主 update 回放不回声、图片资源解析、
 * Ctrl+S/保存/导出/复制/外链消息、模式与光标持久化、独立文件功能被禁用。
 */
const server = await ensureDevServer();
const URL = server.url;
const browser = await chromium.launch({ headless: true });

/** 默认宿主设置（与协议 EditorSettings 对应）；各用例可覆盖 */
const defaultSettings = {
  typography: { fontFamily: "", fontSize: 14, lineHeight: 0, tabSize: 4, wordWrap: true },
  defaultMode: "live",
  codeLineNumbers: false,
  layout: { widthMode: "auto", width: 860, align: "center" },
};
const withSettings = (patch = {}) => ({
  ...defaultSettings,
  ...patch,
  typography: { ...defaultSettings.typography, ...(patch.typography ?? {}) },
  layout: { ...defaultSettings.layout, ...(patch.layout ?? {}) },
});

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
    // 模拟 VS Code webview 预载脚本：window 冒泡阶段把 Ctrl/Cmd+Z/Y 转发给宿主工作台
    window.__preloadForwarded = [];
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && [90, 89].includes(e.keyCode)) {
        e.preventDefault();
        window.__preloadForwarded.push({ key: e.key, code: e.code, shiftKey: e.shiftKey });
      }
    });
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
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "README.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: initText, settings: defaultSettings },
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
  const editsAfterSingle = await page.evaluate(
    () => window.__hostMessages.filter((m) => m.type === "edit").length,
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
    toast: document.getElementById("toast").hidden
      ? null
      : document.getElementById("toast").textContent,
  }));
  await page.evaluate(() => window.postMessage({ type: "dirty", dirty: false }, "*"));
  await page.waitForTimeout(50);
  report.dirtyHiddenAgain = await page.evaluate(() => document.getElementById("dirty-dot").hidden);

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

  /* ---------- 主题跟随 VS Code：body 主题类 + --vscode-* 变量，切换不刷新实时生效 ---------- */
  report.themeFollow = await page.evaluate(() => {
    const body = document.body;
    const style = body.style;
    const read = () => {
      const cs = getComputedStyle;
      return {
        bodyClass: body.className,
        bodyBg: cs(body).backgroundColor,
        sidebarBg: cs(document.querySelector(".outline")).backgroundColor,
        toolbarBg: cs(document.querySelector(".toolbar")).backgroundColor,
        editorBg: cs(document.querySelector(".cm-editor")).backgroundColor,
        editorFg: cs(document.querySelector(".cm-editor")).color,
        accentVar: cs(body).getPropertyValue("--accent").trim(),
        menuBgVar: cs(body).getPropertyValue("--menu-bg").trim(),
        selectionBg: cs(body).getPropertyValue("--selection-bg").trim(),
      };
    };
    // 模拟 VS Code 亮色主题
    body.className = "vscode-light";
    style.setProperty("--vscode-editor-background", "#ffffff");
    style.setProperty("--vscode-editor-foreground", "#333333");
    style.setProperty("--vscode-sideBar-background", "#f3f3f3");
    style.setProperty("--vscode-textLink-foreground", "#005fb8");
    style.setProperty("--vscode-foreground", "#1f1f1f");
    style.setProperty("--vscode-descriptionForeground", "#6c6c6c");
    style.setProperty("--vscode-menu-background", "#ffffff");
    style.setProperty("--vscode-editor-selectionBackground", "#add6ff");
    const light = read();
    // 切换为暗色主题：只换 body 类与变量值
    body.className = "vscode-dark";
    style.setProperty("--vscode-editor-background", "#1e1e1e");
    style.setProperty("--vscode-editor-foreground", "#d4d4d4");
    style.setProperty("--vscode-sideBar-background", "#252526");
    style.setProperty("--vscode-textLink-foreground", "#3794ff");
    style.setProperty("--vscode-foreground", "#cccccc");
    style.setProperty("--vscode-descriptionForeground", "#9d9d9d");
    style.setProperty("--vscode-menu-background", "#252526");
    style.setProperty("--vscode-editor-selectionBackground", "#264f78");
    const dark = read();
    // 高对比：边框走 contrastBorder
    body.className = "vscode-high-contrast";
    style.setProperty("--vscode-contrastBorder", "#ff0000");
    const contrastBorder = getComputedStyle(body).getPropertyValue("--border").trim();
    return { light, dark, contrastBorder };
  });

  /* ---------- 排版跟随 VS Code editor.*：settings 消息热更新 ---------- */
  const customTypography = withSettings({
    typography: {
      fontFamily: '"Fira Code", monospace',
      fontSize: 18,
      lineHeight: 30,
      tabSize: 2,
      wordWrap: false,
    },
  });
  await page.evaluate(
    (settings) => window.postMessage({ type: "settings", settings }, "*"),
    customTypography,
  );
  await page.waitForTimeout(150);
  const readTypography = () =>
    page.evaluate(() => {
      const rootStyle = document.documentElement.style;
      const cs = getComputedStyle;
      const content = document.querySelector(".cm-content");
      const editor = document.querySelector(".cm-editor");
      const scroller = document.querySelector(".cm-scroller");
      const inlineCode = document.querySelector(".cm-md-inline-code");
      const codeBlock = document.querySelector(".cm-md-codeblock");
      return {
        fontFamilyVar: rootStyle.getPropertyValue("--md-font-family"),
        codeFontVar: rootStyle.getPropertyValue("--md-code-font-family"),
        fontSizeVar: rootStyle.getPropertyValue("--md-font-size"),
        lineHeightVar: rootStyle.getPropertyValue("--md-line-height"),
        tabSizeVar: rootStyle.getPropertyValue("--md-tab-size"),
        editorFontSize: cs(editor).fontSize,
        scrollerLineHeight: cs(scroller).lineHeight,
        scrollerFontFamily: cs(scroller).fontFamily,
        contentWhiteSpace: cs(content).whiteSpace,
        contentClass: content.className,
        tabSizeComputed: cs(content).tabSize,
        inlineCodeFont: inlineCode ? cs(inlineCode).fontFamily : null,
        codeBlockFont: codeBlock ? cs(codeBlock).fontFamily : null,
      };
    });
  report.typographyHot = await readTypography();

  // 恢复默认排版（折行重新打开）
  await page.evaluate(
    (settings) => window.postMessage({ type: "settings", settings }, "*"),
    defaultSettings,
  );
  await page.waitForTimeout(150);
  report.typographyReset = await readTypography();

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
    ({ t, settings }) =>
      window.postMessage(
        {
          type: "init",
          text: t,
          fileName: "README.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: true,
          settings,
        },
        "*",
      ),
    { t: text, settings: defaultSettings },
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
      selHead: window.__editor.view.state.selection.main.head,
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

/* ================= 页面 3：撤销/重做与远端回放的历史隔离 ================= */
{
  const { page, errors } = await newPage();
  const text = "第一行内容\n";
  await page.evaluate(
    ({ text, settings }) =>
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "history.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      ),
    { text, settings: defaultSettings },
  );
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__editor.view.focus());

  await page.keyboard.type("ab");
  await page.waitForTimeout(650); // 超过 CM 历史分组间隔，分成两次撤销步骤
  await page.keyboard.type("cd");
  await page.waitForTimeout(150);

  const hostEdits = () =>
    page.evaluate(() => window.__hostMessages.filter((m) => m.type === "edit"));
  const docText = () => page.evaluate(() => window.__editor.view.state.doc.toString());

  const afterTyping = await docText();
  const editsAfterTyping = (await hostEdits()).length;

  // 宿主下发远端修改（追加“远端”）：不应进入撤销历史、不应回声
  const remoteText = afterTyping + "远端";
  await page.evaluate((t) => window.postMessage({ type: "update", text: t }, "*"), remoteText);
  await page.waitForTimeout(150);
  const afterRemote = {
    doc: await docText(),
    edits: (await hostEdits()).length,
  };

  // Ctrl+Z：只撤销本地最近一组输入 "cd"，远端追加的“远端”保留，并把反向增量发给宿主
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(150);
  const afterUndo1 = await docText();
  const lastUndoEdit = (await hostEdits()).at(-1);

  // 再撤销一组 "ab"
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(150);
  const afterUndo2 = await docText();

  // Ctrl+Y 重做 "ab"
  await page.keyboard.press("Control+y");
  await page.waitForTimeout(150);
  const afterUndoRedo = await docText();

  // 撤销/重做键不应被转发到宿主工作台（否则会触发 VS Code 原生撤销，与 CM 撤销打架）
  const preloadForwardedUndoKeys = await page.evaluate(() => window.__preloadForwarded.length);

  // 焦点在工具条按钮（非输入框、非 CM）时按 Ctrl+Z：直接作用于编辑器且不转发到宿主
  await page.evaluate(() => document.getElementById("btn-outline").focus());
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(150);
  const afterButtonUndo = await docText();
  const forwardedAfterButtonUndo = await page.evaluate(() => window.__preloadForwarded.length);

  // 输入框内 Ctrl+Z 保留浏览器原生行为：不转发给宿主、不调用 CM 撤销
  await page.evaluate(() => {
    const input = document.getElementById("width-input");
    input.focus();
    input.value = "640";
  });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(120);
  const afterInputUndo = await docText();
  const forwardedAfterInputUndo = await page.evaluate(() => window.__preloadForwarded.length);

  // 宿主菜单 / 命令撤销重做：扩展转发 history 消息 → 交由 CM 历史执行并回传增量
  const editsBeforeHostRedo = (await hostEdits()).length;
  await page.evaluate(() => window.postMessage({ type: "history", action: "redo" }, "*"));
  await page.waitForTimeout(150);
  const afterHostRedo = await docText();
  const hostRedoEdit = (await hostEdits()).at(-1);
  await page.evaluate(() => window.postMessage({ type: "history", action: "undo" }, "*"));
  await page.waitForTimeout(150);
  const afterHostUndo = await docText();
  const hostUndoEdit = (await hostEdits()).at(-1);
  const afterHostHistoryEdits = (await hostEdits()).length;

  report.webviewHistory = {
    afterTyping,
    editsAfterTyping,
    afterRemote,
    editsBeforeUndo: afterRemote.edits,
    afterUndo1,
    undo1RemovedOnlyLocalGroup: afterUndo1 === "第一行内容\nab远端" && afterUndo1.includes("远端"),
    undo1EditChanges: lastUndoEdit?.changes,
    undo1EditText: lastUndoEdit?.text,
    afterUndo2,
    afterUndoRedo,
    preloadForwardedUndoKeys,
    afterButtonUndo,
    forwardedAfterButtonUndo,
    afterInputUndo,
    forwardedAfterInputUndo,
    afterHostRedo,
    hostRedoEdit,
    afterHostUndo,
    hostUndoEdit,
    hostHistoryEdits: afterHostHistoryEdits - editsBeforeHostRedo,
    errors,
  };
  await page.close();
}

/* ================= 页面 4：宿主默认设置（无持久化状态时生效） ================= */
{
  const { page, errors } = await newPage();
  const hostDefaults = withSettings({
    typography: {
      fontFamily: "'Mock Mono', monospace",
      fontSize: 15,
      lineHeight: 0,
      tabSize: 2,
      wordWrap: true,
    },
    defaultMode: "source",
    layout: { widthMode: "fixed", width: 700, align: "left" },
  });
  await page.evaluate(
    ({ settings }) =>
      window.postMessage(
        {
          type: "init",
          text: "# 标题\n\n正文段落用于默认设置检查\n",
          fileName: "默认.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      ),
    { settings: hostDefaults },
  );
  await page.waitForTimeout(300);

  const readState = () =>
    page.evaluate(() => {
      const wrap = document.getElementById("editor");
      const wrapRect = wrap.getBoundingClientRect();
      const contentRect = document.querySelector(".cm-content").getBoundingClientRect();
      return {
        mode: window.__editor.mode,
        sourceActive: document.getElementById("mode-source").classList.contains("active"),
        liveActive: document.getElementById("mode-live").classList.contains("active"),
        widthMode: wrap.dataset.widthMode,
        align: wrap.dataset.align,
        contentWidth: Math.round(contentRect.width),
        gapLeft: Math.round(contentRect.left - wrapRect.left),
        gapRight: Math.round(wrapRect.right - contentRect.right),
        fontFamilyVar: document.documentElement.style.getPropertyValue("--md-font-family"),
        tabSizeVar: document.documentElement.style.getPropertyValue("--md-tab-size"),
        blockHandleRemoved:
          !document.getElementById("block-handle") && !document.getElementById("bh-add"),
      };
    });

  const beforeHot = await readState();

  // 宿主热更新：改默认模式为 live（不应改变当前正在编辑的 source 模式）
  await page.evaluate(
    (settings) => window.postMessage({ type: "settings", settings }, "*"),
    withSettings({ ...hostDefaults, defaultMode: "live" }),
  );
  await page.waitForTimeout(120);
  const afterHot = await readState();

  report.hostDefaults = {
    beforeHot,
    blockHandleRemoved: beforeHot.blockHandleRemoved,
    modeStaysSource: afterHot.mode === "source",
    errors,
  };
  await page.close();
}

/* ================= 页面 5：粘贴/拖入图片（saveImage 往返） ================= */
{
  const { page, errors } = await newPage();
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgQIAHwQ2WQAAAABJRU5ErkJggg==";
  await page.evaluate(
    ({ text, settings }) =>
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "images.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      ),
    { text: "# 图片测试\n\n正文\n", settings: defaultSettings },
  );
  await page.waitForTimeout(300);

  const saveImageMsgs = () =>
    page.evaluate(() => window.__hostMessages.filter((m) => m.type === "saveImage"));
  const docText = () => page.evaluate(() => window.__editor.view.state.doc.toString());

  // 剪贴板粘贴图片：拦截 paste → saveImage → 回传路径 → 插入 Markdown → 显示图片
  await page.evaluate((b64) => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.length } });
    v.focus();
    const bin = atob(b64);
    const bytes = new Uint8Array([...bin].map((c) => c.charCodeAt(0)));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "shot.png", { type: "image/png" }));
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    window.__pastePrevented = false;
    document.querySelector(".cm-content").dispatchEvent(ev);
    window.__pastePrevented = ev.defaultPrevented;
  }, pngBase64);
  await page.waitForTimeout(120);
  const pasteReq = (await saveImageMsgs()).at(-1);

  await page.evaluate((requestId) => {
    window.postMessage({ type: "imageSaved", requestId, relativePath: "md-demo.svg" }, "*");
  }, pasteReq?.requestId);
  await page.waitForTimeout(180);
  const afterPasteDoc = await docText();
  const pasteEdit = await page.evaluate(() =>
    window.__hostMessages.filter((m) => m.type === "edit").at(-1),
  );
  // 光标移开图片行，检查 Live Preview 渲染与相对路径解析
  await page.evaluate(() => {
    window.__editor.view.dispatch({ selection: { anchor: 0 } });
  });
  await page.waitForTimeout(250);
  const renderedAfterPaste = await page.evaluate(() => {
    const img = [...document.querySelectorAll(".cm-md-image")].at(-1);
    return {
      src: img?.getAttribute("src") ?? null,
      resolved: img?.src ?? null,
      naturalWidth: img?.naturalWidth ?? 0,
    };
  });

  // 保存失败：不插入、不产生编辑，toast 显示错误
  const editCountBeforeError = await page.evaluate(
    () => window.__hostMessages.filter((m) => m.type === "edit").length,
  );
  const docBeforeError = await docText();
  await page.evaluate((b64) => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.length } });
    const bin = atob(b64);
    const bytes = new Uint8Array([...bin].map((c) => c.charCodeAt(0)));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "fail.png", { type: "image/png" }));
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    document.querySelector(".cm-content").dispatchEvent(ev);
  }, pngBase64);
  await page.waitForTimeout(120);
  const failReq = (await saveImageMsgs()).at(-1);
  await page.evaluate((requestId) => {
    window.postMessage({ type: "imageError", requestId, message: "磁盘已满（模拟）" }, "*");
  }, failReq?.requestId);
  await page.waitForTimeout(150);
  const afterError = {
    docUnchanged: (await docText()) === docBeforeError,
    editCountUnchanged:
      (await page.evaluate(() => window.__hostMessages.filter((m) => m.type === "edit").length)) ===
      editCountBeforeError,
    toast: await page.evaluate(() => document.getElementById("toast").textContent),
    toastHidden: await page.evaluate(() => document.getElementById("toast").hidden),
  };

  // 拖入图片文件：在落点插入，fileName / mimeType 正确传给宿主
  const dropTarget = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("正文"),
    );
    const r = line.getBoundingClientRect();
    return { x: r.left + 4, y: r.top + r.height / 2 };
  });
  const saveCountBeforeDrop = (await saveImageMsgs()).length;
  await page.evaluate(({ x, y }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1, 2, 3, 4])], "drop.webp", { type: "image/webp" }));
    const target = document.querySelector(".cm-content");
    for (const type of ["dragenter", "dragover"]) {
      const ev = new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: x,
        clientY: y,
      });
      target.dispatchEvent(ev);
    }
    const drop = new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
      clientX: x,
      clientY: y,
    });
    target.dispatchEvent(drop);
    window.__dropPrevented = drop.defaultPrevented;
  }, dropTarget);
  await page.waitForTimeout(120);
  const dropReq = (await saveImageMsgs()).at(-1);
  await page.evaluate((requestId) => {
    window.postMessage({ type: "imageSaved", requestId, relativePath: "assets/drop.webp" }, "*");
  }, dropReq?.requestId);
  await page.waitForTimeout(150);
  const afterDropDoc = await docText();

  // 普通文字粘贴不应触发 saveImage
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "普通文字");
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    document.querySelector(".cm-content").dispatchEvent(ev);
  });
  await page.waitForTimeout(80);
  const textPasteSaveCount = (await saveImageMsgs()).length;

  report.imagePaste = {
    pastePrevented: await page.evaluate(() => window.__pastePrevented),
    pasteRequest: pasteReq
      ? {
          hasRequestId: typeof pasteReq.requestId === "string" && pasteReq.requestId.length > 0,
          dataMatches: pasteReq.data === pngBase64,
          mimeType: pasteReq.mimeType,
          fileName: pasteReq.fileName,
        }
      : null,
    afterPasteDoc,
    pasteInserted: afterPasteDoc.endsWith("![](md-demo.svg)"),
    pasteEditChanges: pasteEdit?.changes?.length,
    cursorAfterPaste: await page.evaluate(() => window.__editor.view.state.selection.main.head),
    renderedAfterPaste,
    afterError,
    drop: {
      dropPrevented: await page.evaluate(() => window.__dropPrevented),
      newRequests: (await saveImageMsgs()).length - saveCountBeforeDrop,
      fileName: dropReq?.fileName,
      mimeType: dropReq?.mimeType,
      inserted: afterDropDoc.includes("![](assets/drop.webp)"),
      startsWithHeading: afterDropDoc.startsWith("# 图片测试"),
    },
    textPasteNoSave: (await saveImageMsgs()).length === textPasteSaveCount,
    errors,
  };
  await page.close();
}

/* ================= 页面 6：独立 Web 跟随系统亮/暗外观 ================= */
{
  const readPalette = async (colorScheme) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, colorScheme });
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForTimeout(200);
    const out = await page.evaluate(() => {
      const body = getComputedStyle(document.body);
      const editor = getComputedStyle(document.querySelector(".cm-editor"));
      const outline = getComputedStyle(document.querySelector(".outline"));
      return {
        colorScheme:
          getComputedStyle(document.documentElement).colorScheme + " / " + body.colorScheme,
        bodyBg: body.backgroundColor,
        bodyFg: body.color,
        editorBg: editor.backgroundColor,
        outlineBg: outline.backgroundColor,
        accent: body.getPropertyValue("--accent").trim(),
      };
    });
    await page.close();
    return out;
  };
  report.standaloneTheme = {
    dark: await readPalette("dark"),
    light: await readPalette("light"),
  };
}

/* ================= 页面 7：KaTeX 公式 ================= */
{
  const mathDoc = [
    "# 公式测试",
    "",
    "行内 $a^2 + b^2 = c^2$ 和 $E=mc^2$；货币 $5 和 $10；转义 \\$x\\$；行内代码 `$y$`。",
    "",
    "$$",
    "\\frac{1}{2}",
    "$$",
    "",
    "$$x^2$$",
    "",
    "错误公式：$\\frac{1}{$ 结束",
    "",
    "```",
    "$z$",
    "```",
    "",
  ].join("\n");

  const { page, errors } = await newPage();
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "math.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: mathDoc, settings: defaultSettings },
  );
  await page.waitForTimeout(900);

  const rendered = await page.evaluate(() => {
    const lineWithText = (needle) =>
      [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes(needle));
    const line = lineWithText("行内");
    const errorEls = [...document.querySelectorAll(".cm-md-math-error")];
    return {
      inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
      blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
      inlineWidgets: document.querySelectorAll(".cm-md-math-inline").length,
      blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
      totalMath: document.querySelectorAll(".cm-md-math").length,
      lineKatexCount: line?.querySelectorAll(".katex").length ?? 0,
      lineKeepsCurrency: line?.textContent.includes("$5 和 $10") ?? false,
      lineKeepsEscaped: line?.textContent.includes("\\$x\\$") ?? false,
      lineKeepsInlineCode: line?.textContent.includes("$y$") ?? false,
      fencedKeepsDollar: [...document.querySelectorAll(".cm-line")].some(
        (l) => l.textContent.trim() === "$z$" && !l.querySelector(".cm-md-math"),
      ),
      errors: errorEls.map((el) => ({
        text: el.textContent,
        title: el.getAttribute("title"),
        inline: el.classList.contains("cm-md-math-inline"),
      })),
    };
  });

  // 点击行内公式 → 露出源码；移走光标恢复渲染
  const inlineBox = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-math-inline");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (inlineBox) await page.mouse.click(inlineBox.x, inlineBox.y);
  await page.waitForTimeout(250);
  const afterInlineClick = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    return {
      inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
      activeLine: line.number,
      lineShowsRaw: line.text.includes("$a^2 + b^2 = c^2$"),
    };
  });
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: 1 } });
  });
  await page.waitForTimeout(250);
  const afterLeaveInline = await page.evaluate(() => ({
    inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
  }));

  // 点击块级公式 → 源码显示在上方且下方继续渲染；移走光标恢复纯渲染
  const blockBox = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-math-block");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (blockBox) await page.mouse.click(blockBox.x, blockBox.y);
  await page.waitForTimeout(450);
  const afterBlockClick = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("\\frac{1}{2}"),
    );
    const firstWidget = document.querySelector(".cm-md-math-block");
    const sr = sourceLine?.getBoundingClientRect();
    const wr = firstWidget?.getBoundingClientRect();
    return {
      blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
      blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
      activeLine: line.number,
      sourceVisible: document.querySelector(".cm-content").innerText.includes("\\frac{1}{2}"),
      activeRendered: !!firstWidget?.querySelector(".katex"),
      sourceAboveWidget: !!sr && !!wr && sr.top < wr.top,
    };
  });
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: 0 } });
  });
  await page.waitForTimeout(300);
  const afterLeaveBlock = await page.evaluate(() => ({
    blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
    blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
    sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("\\frac{1}{2}"),
    ),
  }));

  // 多行公式常见写法：上下空行、行中闭合符、引用块；未闭合不应吞掉后文
  const mathVariants = {};
  for (const [name, text] of Object.entries({
    blankLines: "$$\n\na = b\n\n$$",
    blankBetween: "$$\na = b\n\nc = d\n$$",
    closeWithTag: "$$\na = b\n$$ \\tag{1}",
    closeInline: "$$\na = b $$ \\tag{1}",
    textWithCircledDigit:
      "$$\n\nT_s=\\frac{1}{R_B}=\\frac{1}{2000}=0.5\\ \\text{ms}\\qquad\\text{公式①}\n\n$$",
    // MathJax / wasysym 的 \circled{...}（圆周卷积、带圈数字）应兼容渲染，不报错回退
    mathjaxCircled: "圆周卷积\n\n$x(n)\\circled{+}h(n)$\n\n$$y(n)=x(n)\\circled{8}h(n)$$",
    quoted: "> $$\n> a = b\n> $$",
    unclosed: "$$\na = b\n\n正文\n\n# 下一节\n",
  })) {
    await page.evaluate((doc) => {
      const v = window.__editor.view;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: doc },
        selection: { anchor: 0 },
      });
    }, text);
    await page.waitForTimeout(300);
    mathVariants[name] = await page.evaluate(() => ({
      blocks: document.querySelectorAll(".cm-md-math-block").length,
      katex: document.querySelectorAll(".cm-md-math-block .katex").length,
      inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
      errors: document.querySelectorAll(".cm-md-math-error").length,
    }));
  }

  // 无公式文档首屏不加载 KaTeX；滚动到公式后才懒加载并渲染
  const lazyPage = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const lazyErrors = [];
  lazyPage.on("pageerror", (e) => lazyErrors.push("PAGEERROR: " + e.message));
  lazyPage.on("console", (m) => {
    if (m.type() === "error") lazyErrors.push("CONSOLE: " + m.text());
  });
  await lazyPage.addInitScript(() => {
    window.__hostMessages = [];
    const api = {
      postMessage(message) {
        window.__hostMessages.push(message);
      },
      getState() {
        return undefined;
      },
      setState() {},
    };
    window.acquireVsCodeApi = () => api;
  });
  await lazyPage.goto(URL, { waitUntil: "networkidle" });
  await lazyPage.waitForTimeout(250);
  const lazyDoc = "# 懒加载\n\n这里只有普通文本，没有公式。";
  await lazyPage.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "lazy.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: lazyDoc, settings: defaultSettings },
  );
  await lazyPage.waitForTimeout(400);
  const lazyBefore = await lazyPage.evaluate(() => ({
    mathWidgets: document.querySelectorAll(".cm-md-math").length,
    katexResources: performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((n) => /katex/i.test(n)),
  }));
  // 首次出现公式时才动态加载 KaTeX
  await lazyPage.evaluate(() => {
    const v = window.__editor.view;
    const end = v.state.doc.length;
    const insert = "\n\n$$\na^2 + b^2 = c^2\n$$\n";
    v.dispatch({
      changes: { from: end, insert },
      selection: { anchor: end + insert.length },
    });
  });
  await lazyPage.waitForTimeout(1000);
  const lazyAfter = await lazyPage.evaluate(() => ({
    blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
    blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
    katexResources: performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((n) => /katex/i.test(n)),
  }));

  report.math = {
    rendered,
    afterInlineClick,
    afterLeaveInline,
    afterBlockClick,
    afterLeaveBlock,
    mathVariants,
    lazy: { before: lazyBefore, after: lazyAfter, errors: lazyErrors },
    errors,
  };
  await lazyPage.close();
  await page.close();
}

/* ================= 页面 7b：块级公式边界与点击编辑 ================= */
{
  const { page, errors } = await newPage();
  const onlyFormula = "$$\nx = 1\n$$";
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "math-boundary.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: onlyFormula, settings: defaultSettings },
  );
  await page.waitForTimeout(900);
  const initial = await page.evaluate(() => ({
    blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
    blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
    sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("x = 1"),
    ),
  }));
  const box = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-math-block");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(450);
  const afterClick = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("x = 1"),
    );
    const widget = document.querySelector(".cm-md-math-block");
    const sr = sourceLine?.getBoundingClientRect();
    const wr = widget?.getBoundingClientRect();
    return {
      blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
      blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
      activeLine: line.number,
      lineText: line.text,
      sourceVisible: !!sourceLine,
      activeRendered: !!widget?.querySelector(".katex"),
      sourceAboveWidget: !!sr && !!wr && sr.top < wr.top,
    };
  });
  // 光标在公式块末尾 / 文档末尾（点击下方空白处）时不应保持源码态
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.length } });
  });
  await page.waitForTimeout(300);
  const afterEndCursor = await page.evaluate(() => ({
    blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
    blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
    sourceVisible: [...document.querySelectorAll(".cm-line")].some(
      (l) => l.textContent.trim() === "$$",
    ),
  }));
  report.mathBoundary = { initial, afterClick, afterEndCursor, errors };
  await page.close();
}

/* ================= 页面 7c：长文档整篇插入后块级元素仍能识别 ================= */
{
  // VS Code 打开文档时是一次性整篇插入（空编辑器 → 全文），若增量扫描截断前 4000 字符，
  // 4000 字符之后的 $$ 公式 / 内联 SVG / 表格会保持源码且无任何报错。
  const { page, errors } = await newPage();
  const filler = "这是一段普通正文，用来把公式推到文档四千字符之后。\n\n".repeat(160);
  const longDoc = [
    "# 第 4 步：算带宽",
    "",
    filler,
    "- 依据：2PSK 带宽公式 $B = 2f_s$（公式②）",
    "- 代入：$f_s = 1/T_s = 1/0.001 = 1000$ Hz",
    "- 推算：",
    "",
    "$$B=2f_s=2000\\ \\text{Hz}\\qquad\\text{公式②}$$",
    "",
    "- 结果：$B = 2000$ Hz",
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#00ff00"/></svg>',
    "",
    "| 列1 | 列2 |",
    "| --- | --- |",
    "| a | b |",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "long-doc.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: longDoc, settings: defaultSettings },
  );
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const s = window.__editor.view.scrollDOM;
    s.scrollTop = s.scrollHeight;
  });
  await page.waitForTimeout(700);
  const longDocBlocks = await page.evaluate(() => ({
    docLen: window.__editor.view.state.doc.length,
    blockMath: document.querySelectorAll(".cm-md-math-block .katex").length,
    blockMathText: [...document.querySelectorAll(".cm-md-math-block")].some((e) =>
      e.textContent.includes("公式②"),
    ),
    rawMathLineVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("$$B=2f_s"),
    ),
    svgRendered: [...document.querySelectorAll(".cm-md-svg-block")].filter(
      (e) => e.dataset.svgRendered === "true",
    ).length,
    tableRendered: document.querySelectorAll(".cm-md-table").length,
  }));
  report.longDocBlocks = { ...longDocBlocks, errors };
  await page.close();
}

/* ================= 页面 8：锚点链接与标题导航 ================= */
{
  const { page, errors } = await newPage();
  const anchorDoc = [
    "# 顶部标题",
    "",
    "跳到[中文标题](#快速开始)，重复[第二处](#重复标题-1)，编码[路径](#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B)，失效[不存在](#没有这个标题)，外链[链接](https://example.com)。",
    "",
    "[单独链接](#快速开始)",
    "",
    ...Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行填充文本。`),
    "",
    "## 快速开始",
    "",
    "这里是快速开始正文。",
    "",
    "## 重复标题",
    "",
    "第一个重复标题的正文。",
    "",
    "## 重复标题",
    "",
    "第二个重复标题的正文。",
    "",
    "## C++ 与 ROS2！",
    "",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "anchors.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: anchorDoc, settings: defaultSettings },
  );
  await page.waitForTimeout(450);

  const linkBox = (label) =>
    page.evaluate((label) => {
      const el = [...document.querySelectorAll(".cm-md-link")].find(
        (e) => e.textContent.trim() === label,
      );
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, label);
  const resetTop = async () => {
    await page.evaluate(() => {
      const v = window.__editor.view;
      v.dispatch({ selection: { anchor: 0 } });
      v.scrollDOM.scrollTop = 0;
    });
    await page.waitForTimeout(300);
  };
  const selectionLine = () =>
    page.evaluate(() => {
      const v = window.__editor.view;
      const line = v.state.doc.lineAt(v.state.selection.main.head);
      return { line: line.number, lineText: line.text, scrolled: v.scrollDOM.scrollTop > 0 };
    });

  const initial = await page.evaluate(() => ({
    anchorTitles: [...document.querySelectorAll(".cm-md-anchor")].map((b) => b.title),
    anchorTextEmpty: [...document.querySelectorAll(".cm-md-anchor")].every(
      (b) => b.textContent === "",
    ),
  }));

  // 1) 渲染态点击中文锚点链接
  let box = await linkBox("中文标题");
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(350);
  const clickChinese = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const headingLine =
      v.state.doc
        .toString()
        .split("\n")
        .findIndex((t) => t === "## 快速开始") + 1;
    return {
      line: line.number,
      lineText: line.text,
      headingLine,
      scrolled: v.scrollDOM.scrollTop > 0,
      anchorTitles: [...document.querySelectorAll(".cm-md-anchor")].map((b) => b.title),
    };
  });

  // 2) 重复标题：链接 #重复标题-1 命中第二个同名标题
  await resetTop();
  box = await linkBox("第二处");
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(350);
  const clickDuplicate = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const dupLines = v.state.doc
      .toString()
      .split("\n")
      .map((t, i) => (t === "## 重复标题" ? i + 1 : 0))
      .filter(Boolean);
    return { line: line.number, lineText: line.text, dupLines };
  });

  // 3) URL 编码锚点（%E5%BF%AB...）解码后同样命中
  await resetTop();
  box = await linkBox("路径");
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(350);
  const clickEncoded = await selectionLine();

  // 3.5) 点击热区只跟随链接文字：整行只有链接时，点行内空白处不跳转，仍可定位 / 拖选；点文字才跳
  await resetTop();
  const linkGeometry = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find(
      (l) => l.textContent.trim() === "单独链接",
    );
    const link = line?.querySelector(".cm-md-link");
    if (!line || !link) return null;
    const lr = line.getBoundingClientRect();
    const kr = link.getBoundingClientRect();
    return {
      lineText: line.textContent,
      lineRight: lr.right,
      lineY: lr.top + lr.height / 2,
      lineWidth: lr.width,
      linkLeft: kr.left,
      linkY: kr.top + kr.height / 2,
      linkCenterX: kr.left + kr.width / 2,
      linkWidth: kr.width,
    };
  });
  let blankClick = null;
  let dragSelection = null;
  let linkTextClick = null;
  if (linkGeometry) {
    const { lineRight, lineY, lineWidth, linkLeft, linkY, linkCenterX, linkWidth } = linkGeometry;
    // 点该行远右侧空白：不跳转，正常把光标放到这一行
    await page.mouse.click(lineRight - 20, lineY);
    await page.waitForTimeout(250);
    blankClick = await page.evaluate(() => {
      const v = window.__editor.view;
      const line = v.state.doc.lineAt(v.state.selection.main.head);
      return {
        line: line.number,
        lineText: line.text,
        scrolled: v.scrollDOM.scrollTop > 0,
        empty: v.state.selection.main.empty,
      };
    });
    // 从行尾空白拖到行首：得到真实选区，而不是触发链接跳转
    await resetTop();
    await page.mouse.move(lineRight - 20, lineY);
    await page.mouse.down();
    await page.mouse.move(linkLeft + 2, linkY, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    dragSelection = await page.evaluate(() => {
      const v = window.__editor.view;
      const sel = v.state.selection.main;
      const line = v.state.doc.lineAt(sel.head);
      return {
        line: line.number,
        empty: sel.empty,
        selected: v.state.sliceDoc(sel.from, sel.to),
        lineText: line.text,
      };
    });
    // 点链接文字本身：正常跳转
    await resetTop();
    await page.mouse.click(linkCenterX, linkY);
    await page.waitForTimeout(300);
    linkTextClick = await page.evaluate(() => {
      const v = window.__editor.view;
      const line = v.state.doc.lineAt(v.state.selection.main.head);
      const headingLine =
        v.state.doc
          .toString()
          .split("\n")
          .findIndex((t) => t === "## 快速开始") + 1;
      return { line: line.number, headingLine };
    });
    linkGeometry.linkWidth = linkWidth;
    linkGeometry.lineWidth = lineWidth;
  }

  // 4) 编辑态（光标在链接节点内，露出源码）：普通点击不跳，Ctrl+点击跳转
  await resetTop();
  await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.doc.toString().indexOf("中文标题") + 1;
    v.dispatch({ selection: { anchor: pos } });
  });
  await page.waitForTimeout(250);
  const editingState = await page.evaluate(() => {
    const line = window.__editor.view.state.doc.line(3);
    return { lineText: line.text, showsSource: line.text.includes("[中文标题](#快速开始)") };
  });
  box = await linkBox("中文标题");
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(250);
  const plainClickActive = await selectionLine();
  box = await linkBox("中文标题");
  if (box) {
    await page.keyboard.down("Control");
    await page.mouse.click(box.x, box.y);
    await page.keyboard.up("Control");
  }
  await page.waitForTimeout(350);
  const ctrlClickActive = await selectionLine();

  // 5) 失效锚点：不移动光标，toast 给出提示
  await resetTop();
  box = await linkBox("不存在");
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(150);
  const deadAnchor = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const toast = document.getElementById("toast");
    return { line: line.number, toast: toast.textContent, toastHidden: toast.hidden };
  });

  // 6) 悬停标题显示锚点按钮，点击复制 #slug
  await resetTop();
  const hoverPoint = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("顶部标题"),
    );
    const r = line.getBoundingClientRect();
    return { x: r.left + 30, y: r.top + r.height / 2 };
  });
  await page.mouse.move(hoverPoint.x, hoverPoint.y);
  await page.waitForTimeout(250);
  const hoverHeading = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("顶部标题"),
    );
    const btn = line?.querySelector(".cm-md-anchor");
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return {
      opacity: getComputedStyle(btn).opacity,
      title: btn.title,
      textContent: btn.textContent,
      box: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
    };
  });
  if (hoverHeading) await page.mouse.click(hoverHeading.box.x, hoverHeading.box.y);
  await page.waitForTimeout(200);
  const copyAnchor = await page.evaluate(() => ({
    copied: window.__hostMessages.filter((m) => m.type === "copyText").at(-1) ?? null,
    toast: document.getElementById("toast").textContent,
    toastHidden: document.getElementById("toast").hidden,
  }));

  report.anchors = {
    initial,
    clickChinese,
    clickDuplicate,
    clickEncoded,
    linkHitArea: {
      geometry: linkGeometry,
      blankClick,
      dragSelection,
      linkTextClick,
    },
    editingState,
    plainClickActive,
    ctrlClickActive,
    deadAnchor,
    hoverHeading,
    copyAnchor,
    errors,
  };
  await page.close();
}

/* ================= 页面 9：代码块细节（语言菜单 / 未识别回退 / 行号） ================= */
{
  const { page, errors } = await newPage();
  const codeDoc = [
    "# 代码块",
    "",
    "```js",
    "const x = 1;",
    "console.log(x);",
    "```",
    "",
    "```unknownlang",
    "plain <tag> text",
    "```",
    "",
    "```",
    "no language here",
    "```",
    "",
    "```ts linenos",
    "const a = 1;",
    "const b = 2;",
    "```",
    "",
    "```python nolinenos",
    "print(1)",
    "```",
    "",
    "尾部正文",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "code.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: codeDoc, settings: defaultSettings },
  );
  await page.waitForTimeout(400);
  // 已知语言（js）的解析器是动态加载的：等首块出现高亮 token 再断言
  await page.waitForFunction(
    () => {
      const line = [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes("const x = 1;"),
      );
      return line ? line.querySelectorAll("span").length > 0 : false;
    },
    null,
    { timeout: 6000 },
  );

  const badgeCenter = (index) =>
    page.evaluate((index) => {
      const badge = document.querySelectorAll(".cm-md-lang-badge")[index];
      if (!badge) return null;
      const r = badge.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, index);

  const docLine = (number) =>
    page.evaluate((number) => window.__editor.view.state.doc.line(number).text, number);

  const readBadges = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".cm-md-lang-badge")].map((b) => ({
        text: b.textContent,
        lang: b.dataset.lang,
        unknown: b.classList.contains("cm-md-lang-unknown"),
        title: b.title,
      })),
    );

  const initial = await page.evaluate(() => {
    const codeLine = (text) =>
      [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes(text));
    const numbered = [...document.querySelectorAll(".cm-line.cm-md-code-line")];
    const firstNumbered = numbered[0];
    const pseudo = firstNumbered ? getComputedStyle(firstNumbered, "::before") : null;
    return {
      badges: [...document.querySelectorAll(".cm-md-lang-badge")].map((b) => ({
        text: b.textContent,
        lang: b.dataset.lang,
        unknown: b.classList.contains("cm-md-lang-unknown"),
        title: b.title,
      })),
      jsSpans: codeLine("const x = 1;")?.querySelectorAll("span").length ?? -1,
      unknownSpans: codeLine("plain <tag> text")?.querySelectorAll("span").length ?? -1,
      noLangSpans: codeLine("no language here")?.querySelectorAll("span").length ?? -1,
      numbered: numbered.map((l) => ({ text: l.textContent, ln: l.dataset.ln })),
      pseudoContent: pseudo?.content ?? null,
      pseudoPosition: pseudo?.position ?? null,
      editorLineCount: window.__editor.view.state.doc.lines,
      headers: document.querySelectorAll(".cm-md-code-head").length,
      tails: document.querySelectorAll(".cm-md-code-tail").length,
      fencesVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("```"),
      ),
      headerHeight:
        document.querySelector(".cm-md-code-head")?.getBoundingClientRect().height ?? null,
      toolsInsideHead: [...document.querySelectorAll(".cm-md-code-tools")].every(
        (t) => !!t.closest(".cm-md-code-head"),
      ),
      copyBtnRightGap: (() => {
        const head = document.querySelector(".cm-md-code-head");
        const copy = head?.querySelector(".cm-md-copy-btn");
        if (!head || !copy) return null;
        return Math.round(head.getBoundingClientRect().right - copy.getBoundingClientRect().right);
      })(),
      layering: (() => {
        const layer = document.querySelector(".cm-selectionLayer");
        const codeLine = document.querySelector(".cm-md-codeblock");
        return {
          selectionLayerZ: layer ? getComputedStyle(layer).zIndex : null,
          codeBeforeZ: codeLine ? getComputedStyle(codeLine, "::before").zIndex : null,
          codeBackground: codeLine ? getComputedStyle(codeLine).backgroundColor : null,
        };
      })(),
    };
  });

  // 1) 点击语言徽章打开菜单：常用语言列表 + 输入框 + 行号开关
  let box = await badgeCenter(0);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(200);
  const menuOpen = await page.evaluate(() => {
    const menu = document.querySelector(".cm-md-lang-menu");
    if (!menu) return null;
    const rect = menu.getBoundingClientRect();
    const items = [...menu.querySelectorAll(".cm-md-lang-item")];
    return {
      visible: !menu.hidden,
      itemCount: items.length,
      firstItems: items.slice(0, 4).map((i) => i.textContent),
      current: menu.querySelector(".cm-md-lang-item.current")?.textContent,
      hasInput: !!menu.querySelector(".cm-md-lang-input"),
      lineNumberChecked: menu.querySelector(".cm-md-lang-linenos input")?.checked,
      insideViewport:
        rect.left >= 0 &&
        rect.top >= 0 &&
        rect.right <= window.innerWidth &&
        rect.bottom <= window.innerHeight,
      tailCount: document.querySelectorAll(".cm-md-code-tail").length,
      fencesVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("```"),
      ),
    };
  });

  // 2) 从列表里选择语言：只改写 CodeInfo，其余文档不动
  await page.click('.cm-md-lang-menu .cm-md-lang-item[data-lang="python"]');
  await page.waitForTimeout(450);
  const switchLanguage = {
    fenceLine: await docLine(3),
    contentAfter: await docLine(4),
    badgeAfter: (await readBadges())[0],
    menuClosed: await page.evaluate(() => !document.querySelector(".cm-md-lang-menu")),
    tsFenceUntouched: await docLine(16),
    pythonSpans: await page.evaluate(() => {
      const line = [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes("const x = 1;"),
      );
      return line ? line.querySelectorAll("span").length : -1;
    }),
  };

  // 3) 自由输入切到 Rust（大小写不敏感 → 规范化为 rust）
  box = await badgeCenter(1);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(180);
  await page.fill(".cm-md-lang-menu .cm-md-lang-input", "Rust");
  await page.press(".cm-md-lang-menu .cm-md-lang-input", "Enter");
  await page.waitForTimeout(450);
  await page.waitForFunction(
    () => {
      const line = [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes("plain <tag> text"),
      );
      return line ? line.querySelectorAll("span").length > 0 : false;
    },
    null,
    { timeout: 6000 },
  );
  const freeInput = {
    fenceLine: await docLine(8),
    contentAfter: await docLine(9),
    badgeAfter: (await readBadges())[1],
    rustSpans: await page.evaluate(() => {
      const line = [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes("plain <tag> text"),
      );
      return line ? line.querySelectorAll("span").length : -1;
    }),
  };

  // 4) 非法输入（含空格）报错且不关菜单、不改文档
  box = await badgeCenter(2);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(180);
  await page.fill(".cm-md-lang-menu .cm-md-lang-input", "bad lang");
  await page.press(".cm-md-lang-menu .cm-md-lang-input", "Enter");
  await page.waitForTimeout(150);
  const invalidInput = await page.evaluate(() => {
    const error = document.querySelector(".cm-md-lang-error");
    return {
      menuStillOpen: !!document.querySelector(".cm-md-lang-menu"),
      error: error?.textContent ?? null,
      errorHidden: error?.hidden ?? true,
      docLine: window.__editor.view.state.doc.line(12).text,
    };
  });
  // 键盘操作：清空输入后两次 ArrowDown 选中 TypeScript，Enter 应用
  await page.fill(".cm-md-lang-menu .cm-md-lang-input", "");
  await page.press(".cm-md-lang-menu .cm-md-lang-input", "ArrowDown");
  await page.press(".cm-md-lang-menu .cm-md-lang-input", "ArrowDown");
  const keyboardFocused = await page.evaluate(
    () => document.querySelector(".cm-md-lang-menu .cm-md-lang-item.focused")?.textContent ?? null,
  );
  await page.press(".cm-md-lang-menu .cm-md-lang-input", "Enter");
  await page.waitForTimeout(400);
  const keyboardPick = {
    focused: keyboardFocused,
    fence: await page.evaluate(() => window.__editor.view.state.doc.line(12).text),
    badgeAfter: (await readBadges())[2],
  };

  // 5) 选择「纯文本」清除语言：保留 meta；`python nolinenos` → ` ``` nolinenos `
  box = await badgeCenter(4);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(180);
  await page.click('.cm-md-lang-menu .cm-md-lang-item[data-lang=""]');
  await page.waitForTimeout(350);
  const clearLanguage = {
    fenceLine: await docLine(21),
    contentAfter: await docLine(22),
    badgeAfter: (await readBadges())[4],
    pythonBadgeGone: (await readBadges())[4].lang !== "python",
  };

  // 6) 行号：单块开关写入 / 移除 meta 的 linenos / nolinenos
  const readNumbered = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".cm-line.cm-md-code-line")].map((l) => ({
        text: l.textContent,
        ln: l.dataset.ln,
      })),
    );
  box = await badgeCenter(3);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(180);
  const lineCheckBefore = await page.evaluate(
    () => document.querySelector(".cm-md-lang-linenos input")?.checked ?? null,
  );
  await page.click(".cm-md-lang-menu .cm-md-lang-linenos");
  await page.waitForTimeout(350);
  const toggleOff = {
    checkedBefore: lineCheckBefore,
    fence: await page.evaluate(() => window.__editor.view.state.doc.line(16).text),
    numbered: await readNumbered(),
    badgeStillTs: (await readBadges()).some((b) => b.lang === "ts"),
  };
  box = await badgeCenter(3);
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(180);
  await page.click(".cm-md-lang-menu .cm-md-lang-linenos");
  await page.waitForTimeout(350);
  const toggleOn = {
    fence: await page.evaluate(() => window.__editor.view.state.doc.line(16).text),
    numbered: await readNumbered(),
  };

  // 7) 全局配置热更新：js 块获得行号，nolinenos 块保持关闭
  await page.evaluate(
    (settings) => window.postMessage({ type: "settings", settings }, "*"),
    withSettings({ codeLineNumbers: true }),
  );
  await page.waitForTimeout(350);
  const globalOn = {
    numbered: await readNumbered(),
    jsLines: await page.evaluate(() => {
      const lines = [...document.querySelectorAll(".cm-line")].filter((l) =>
        ["const x = 1;", "console.log(x);"].includes(l.textContent),
      );
      return lines.map((l) => ({ ln: l.dataset.ln ?? null, cls: l.className }));
    }),
  };
  await page.evaluate(
    (settings) => window.postMessage({ type: "settings", settings }, "*"),
    withSettings({ codeLineNumbers: false }),
  );
  await page.waitForTimeout(350);
  const globalOff = {
    numbered: await readNumbered(),
  };

  // 8) 光标进入代码块露出源码，行号仍保留；移开恢复渲染
  const codePoint = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("console.log(x);"),
    );
    const r = line.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(codePoint.x, codePoint.y);
  await page.waitForTimeout(350);
  const editingState = await page.evaluate(() => {
    const v = window.__editor.view;
    return {
      cursorLine: v.state.doc.lineAt(v.state.selection.main.head).number,
      fenceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("```"),
      ),
      numberedCount: document.querySelectorAll(".cm-line.cm-md-code-line").length,
      badgeCount: document.querySelectorAll(".cm-md-lang-badge").length,
      headCount: document.querySelectorAll(".cm-md-code-head").length,
      toolsInHead: [...document.querySelectorAll(".cm-md-code-tools")].every(
        (t) => !!t.closest(".cm-md-code-head"),
      ),
    };
  });
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: 0 } });
  });
  await page.waitForTimeout(300);
  const restored = await page.evaluate(() => ({
    fencesVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("```"),
    ),
    tails: document.querySelectorAll(".cm-md-code-tail").length,
    badgeCount: document.querySelectorAll(".cm-md-lang-badge").length,
    hasPythonBadge: [...document.querySelectorAll(".cm-md-lang-badge")].some(
      (b) => b.dataset.lang === "python",
    ),
  }));

  // 9) 代码块内 Ctrl+A 只选代码正文；再次按全选整篇文档；正文里 Ctrl+A 仍是全选
  const setSel = (anchor) =>
    page.evaluate((a) => {
      const v = window.__editor.view;
      v.dispatch({ selection: { anchor: a } });
      v.focus();
    }, anchor);
  const readSel = () =>
    page.evaluate(() => {
      const v = window.__editor.view;
      const s = v.state.selection.main;
      return {
        from: s.from,
        to: s.to,
        text: v.state.sliceDoc(s.from, s.to),
        docLen: v.state.doc.length,
        fencesVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
          l.textContent.includes("```"),
        ),
      };
    });
  await setSel(await page.evaluate(() => window.__editor.view.state.doc.line(4).from));
  await page.keyboard.press("Control+a");
  await page.waitForTimeout(200);
  const ctrlAInBlock = await readSel();
  await page.keyboard.press("Control+a");
  await page.waitForTimeout(150);
  const ctrlAAgain = await readSel();
  await setSel(0);
  await page.keyboard.press("Control+a");
  await page.waitForTimeout(150);
  const ctrlAOutside = await readSel();

  // 10) 点击头部空白区域：光标落到首行代码，不进入隐藏围栏
  await setSel(0);
  const headerPoint = await page.evaluate(() => {
    const head = document.querySelector(".cm-md-code-head");
    const r = head.getBoundingClientRect();
    return { x: r.left + 60, y: r.top + r.height / 2 };
  });
  await page.mouse.click(headerPoint.x, headerPoint.y);
  await page.waitForTimeout(200);
  const headerClick = await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.selection.main.head;
    const line = v.state.doc.lineAt(pos);
    return {
      line: line.number,
      lineText: line.text,
      fencesVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("```"),
      ),
    };
  });

  // 11) 上下方向键跳过隐藏围栏行；首行 Backspace / 末行 Delete 不破坏代码块
  await setSel(await page.evaluate(() => window.__editor.view.state.doc.line(4).from));
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(150);
  const arrowUp = await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.selection.main.head;
    const line = v.state.doc.lineAt(pos);
    return { line: line.number, lineText: line.text };
  });
  const lastCodeEnd = await page.evaluate(() => window.__editor.view.state.doc.line(5).to);
  await setSel(lastCodeEnd);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(150);
  const arrowDown = await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.selection.main.head;
    const line = v.state.doc.lineAt(pos);
    return { line: line.number, lineText: line.text };
  });
  const docBeforeGuards = await page.evaluate(() => window.__editor.view.state.doc.toString());
  await setSel(lastCodeEnd);
  await page.keyboard.press("Delete");
  await page.waitForTimeout(120);
  await setSel(await page.evaluate(() => window.__editor.view.state.doc.line(4).from));
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(120);
  const boundaryGuards = await page.evaluate((before) => {
    const doc = window.__editor.view.state.doc.toString();
    return {
      docUnchanged: doc === before,
      deleteKeptFence: doc.includes("console.log(x);\n```"),
      backspaceKeptBlockStart: /```\w*\nconst x = 1;/.test(doc),
    };
  }, docBeforeGuards);

  report.codeBlocks = {
    initial,
    menuOpen,
    switchLanguage,
    freeInput,
    invalidInput,
    keyboardPick,
    clearLanguage,
    toggleOff,
    toggleOn,
    globalOn,
    globalOff,
    editingState,
    restored,
    ctrlAInBlock,
    ctrlAAgain,
    ctrlAOutside,
    headerClick,
    arrowUp,
    arrowDown,
    boundaryGuards,
    errors,
  };
  await page.close();
}

/* ================= 页面 10：内联 SVG 渲染与安全清洗 ================= */
{
  const { page, errors } = await newPage();
  await page.setViewportSize({ width: 1360, height: 1200 });
  const svgDoc = [
    "# SVG 测试",
    "",
    "![图片 SVG](md-demo.svg)",
    "",
    '<img src="md-demo.svg" alt="HTML SVG">',
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">',
    "  <defs>",
    '    <linearGradient id="g" x1="0" y1="0" x2="1" y2="0">',
    '      <stop offset="0" stop-color="#ff0000"/>',
    '      <stop offset="1" stop-color="#0000ff"/>',
    "    </linearGradient>",
    '    <clipPath id="clip"><rect width="120" height="60"/></clipPath>',
    "  </defs>",
    "  <style>.label { fill: currentColor; } .cm-content { display: none; } #box { stroke: #00ff00; } :root { --svg-accent: #123456; }</style>",
    '  <rect id="box" class="label" width="120" height="60" fill="url(#g)" clip-path="url(#clip)"/>',
    '  <text class="label" x="10" y="35">A</text>',
    "</svg>",
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">',
    '  <defs><linearGradient id="g"><stop offset="0" stop-color="#00ff00"/></linearGradient></defs>',
    '  <rect width="120" height="60" fill="url(#g)"/>',
    "</svg>",
    "",
    "<div>",
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><circle cx="20" cy="20" r="10" fill="#ffaa00"/></svg>',
    "</div>",
    "",
    '行内 <svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><rect width="30" height="20" fill="#00ff00"/></svg> 结束',
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" onload="window.__svgXss = 1">',
    "  <script>window.__svgXss = 99;</script>",
    '  <rect width="100" height="50" fill="red"/>',
    "</svg>",
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><use href="https://evil.example/x.svg#a"/></svg>',
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect></svg>',
    "",
    "尾部正文",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "svg.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: svgDoc, settings: defaultSettings },
  );
  await page.waitForTimeout(1200);

  const initial = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".cm-md-svg-block")];
    const rendered = blocks.filter((b) => b.dataset.svgRendered === "true");
    const infoOf = (b) => {
      const sr = b.shadowRoot;
      const svg = sr?.querySelector("svg");
      const grad = sr?.querySelector("linearGradient");
      const rect = sr?.querySelector("svg > rect");
      const text = sr?.querySelector("text");
      const clip = sr?.querySelector("clipPath");
      return {
        hasShadow: !!sr,
        svgTag: svg?.tagName ?? null,
        width: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
        height: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
        gradId: grad?.getAttribute("id") ?? null,
        clipId: clip?.getAttribute("id") ?? null,
        rectFill: rect?.getAttribute("fill") ?? null,
        clipAttr: rect?.getAttribute("clip-path") ?? null,
        boxStroke: rect ? getComputedStyle(rect).stroke : null,
        textFill: text ? getComputedStyle(text).fill : null,
        svgColor: svg ? getComputedStyle(svg).color : null,
        svgAccent: svg ? getComputedStyle(svg).getPropertyValue("--svg-accent").trim() : null,
        styleCount: sr ? sr.querySelectorAll("style").length : 0,
      };
    };
    return {
      renderedCount: rendered.length,
      totalBlocks: blocks.length,
      renderInfo: rendered.map(infoOf),
      inlineInfo: (() => {
        const inline = document.querySelector(".cm-md-svg-inline");
        const svg = inline?.shadowRoot?.querySelector("svg");
        return {
          exists: !!inline,
          rendered: inline?.dataset.svgRendered === "true",
          width: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
          height: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
          lineText: inline?.closest(".cm-line")?.textContent ?? null,
        };
      })(),
      imgs: [...document.querySelectorAll(".cm-md-image")].map((i) => ({
        src: i.getAttribute("src"),
        naturalWidth: i.naturalWidth,
      })),
      xss: window.__svgXss ?? null,
      contentDisplay: getComputedStyle(document.querySelector(".cm-content")).display,
      // 0.4.0 起 <div><svg>…</svg></div> 由 HTML 块整体渲染（内嵌 SVG 占位宿主）
      htmlSvgHosts: [...document.querySelectorAll(".cm-md-html-block .cm-md-html-svg")].map(
        (h) => ({
          rendered: h.dataset.svgRendered === "true",
          hasShadowSvg: !!h.shadowRoot?.querySelector("svg"),
        }),
      ),
      rawSvgLines: [...document.querySelectorAll(".cm-line")].filter(
        (l) => l.textContent.includes("<svg") && !l.querySelector(".cm-md-svg-error"),
      ).length,
      doc: window.__editor.view.state.doc.toString(),
    };
  });

  // 滚到底部检查被拦截 / 解析失败的 SVG 回退（回退为原始源码）
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("尾部正文") }, scrollIntoView: true });
  });
  await page.waitForTimeout(700);
  const blocked = await page.evaluate(() => {
    const errorsEls = [...document.querySelectorAll(".cm-md-svg-error")];
    return {
      errorCount: errorsEls.length,
      errorTexts: errorsEls.map((b) => ({
        text: b.textContent.slice(0, 60),
        error: b.dataset.svgError ?? null,
        hasShadow: !!b.shadowRoot,
      })),
      xss: window.__svgXss ?? null,
    };
  });
  // 回到顶部，保证后面的点击用例从第一张 SVG 开始
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("# SVG 测试") }, scrollIntoView: true });
  });
  await page.waitForTimeout(700);

  // 点击第一张 SVG：光标进入该块露出源码，源码显示在图形上方，图形继续渲染；移开后恢复纯图形
  const firstPoint = await page.evaluate(() => {
    const b = document.querySelector(".cm-md-svg-rendered");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + 30 };
  });
  if (firstPoint) await page.mouse.click(firstPoint.x, firstPoint.y);
  await page.waitForTimeout(400);
  const afterClick = await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.selection.main.head;
    const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("linearGradient"),
    );
    const activeWidget = document.querySelector(".cm-md-svg-block.cm-md-svg-rendered");
    const srcRect = sourceLine?.getBoundingClientRect();
    const widgetRect = activeWidget?.getBoundingClientRect();
    return {
      line: v.state.doc.lineAt(pos).number,
      lineText: v.state.doc.lineAt(pos).text.slice(0, 70),
      renderedCount: document.querySelectorAll(".cm-md-svg-rendered").length,
      sourceVisible: !!sourceLine,
      activeRendered: activeWidget?.dataset.svgRendered === "true",
      codeAboveSvg: !!srcRect && !!widgetRect && srcRect.top < widgetRect.top,
      docUnchanged: v.state.doc.toString().length,
    };
  });

  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("# SVG 测试") } });
  });
  await page.waitForTimeout(700);
  const restored = await page.evaluate(() => ({
    renderedCount: document.querySelectorAll(".cm-md-svg-rendered").length,
    errorCount: document.querySelectorAll(".cm-md-svg-error").length,
  }));

  // 编辑 SVG 源码后离开：按新源码重新渲染（stop-color 变更会反映到 shadow 内）
  const edited = await page.evaluate(async () => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    const start = doc.indexOf("<svg xmlns");
    v.dispatch({ selection: { anchor: start } });
    const idx = doc.indexOf("#ff0000");
    v.dispatch({ changes: { from: idx, to: idx + 7, insert: "#00ffff" } });
    v.dispatch({ selection: { anchor: 0 } });
    return { docHasCyan: v.state.doc.toString().includes("#00ffff") };
  });
  await page.waitForTimeout(700);
  const afterEdit = await page.evaluate(() => {
    const b = document.querySelector(".cm-md-svg-rendered");
    const stop = b?.shadowRoot?.querySelector("stop");
    return {
      stopColor: stop?.getAttribute("stop-color") ?? null,
      renderedCount: document.querySelectorAll(".cm-md-svg-rendered").length,
    };
  });

  // 引用形式 SVG（Markdown 图片引用 / 独立 HTML <img>）：点击后源码在上方，图片继续渲染
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("# SVG 测试") }, scrollIntoView: true });
  });
  await page.waitForTimeout(500);
  const refImageInfo = async (kind) => {
    const clickPoint = await page.evaluate((kind) => {
      const img = [...document.querySelectorAll(".cm-md-image")].find((i) =>
        kind === "md" ? i.alt === "图片 SVG" : i.alt === "HTML SVG",
      );
      if (!img) return null;
      img.scrollIntoView({ block: "center" });
      const r = img.getBoundingClientRect();
      return { x: r.left + 40, y: r.top + 24 };
    }, kind);
    if (!clickPoint) return null;
    await page.waitForTimeout(150);
    const freshPoint = await page.evaluate((kind) => {
      const img = [...document.querySelectorAll(".cm-md-image")].find((i) =>
        kind === "md" ? i.alt === "图片 SVG" : i.alt === "HTML SVG",
      );
      if (!img) return null;
      const r = img.getBoundingClientRect();
      return { x: r.left + 40, y: r.top + 24 };
    }, kind);
    if (freshPoint) await page.mouse.click(freshPoint.x, freshPoint.y);
    await page.waitForTimeout(400);
    return page.evaluate((kind) => {
      const sourceText =
        kind === "md" ? "![图片 SVG](md-demo.svg)" : '<img src="md-demo.svg" alt="HTML SVG">';
      const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes(sourceText),
      );
      const below = document.querySelector(".cm-md-image-below");
      const img = below?.querySelector("img");
      const textRectOf = (line) => {
        if (!line) return null;
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let top = Infinity;
        let bottom = -Infinity;
        let found = false;
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent.trim()) continue;
          if (n.parentElement?.closest(".cm-md-image-wrap")) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const r = range.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          top = Math.min(top, r.top);
          bottom = Math.max(bottom, r.bottom);
          found = true;
        }
        return found ? { top, bottom } : null;
      };
      const textRect = textRectOf(sourceLine);
      const wrapRect = below?.getBoundingClientRect();
      const v = window.__editor.view;
      return {
        line: v.state.doc.lineAt(v.state.selection.main.head).number,
        sourceVisible: !!sourceLine,
        belowCount: document.querySelectorAll(".cm-md-image-below").length,
        imageCount: document.querySelectorAll(".cm-md-image").length,
        imageRendered: (img?.naturalWidth ?? 0) > 0,
        codeAboveImage: !!textRect && !!wrapRect && textRect.bottom <= wrapRect.top + 1,
        docUnchanged: v.state.doc.toString().includes('alt="HTML SVG"'),
      };
    }, kind);
  };
  const refMdImage = await refImageInfo("md");
  const refHtmlImage = await refImageInfo("html");
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("尾部正文") }, scrollIntoView: true });
  });
  await page.waitForTimeout(500);
  const refSvgRestored = await page.evaluate(() => ({
    imageCount: document.querySelectorAll(".cm-md-image").length,
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
  }));
  report.refSvg = { refMdImage, refHtmlImage, refSvgRestored };

  // 引用位图与独立 HTML <img>：点击后源码在上方，图片继续渲染
  const rasterPng =
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAATElEQVR4nO3PQQkAMAzAwEqsfzObiD2OQSACLnN2v264oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCxy47gvi15gjQ8AAAAABJRU5ErkJggg==";
  const rasterDoc = [
    "# Raster 测试",
    "",
    `![位图](data:image/png;base64,${rasterPng})`,
    "",
    `<img src="data:image/png;base64,${rasterPng}" alt="HTML 位图">`,
    "",
    "尾部正文",
  ].join("\n");
  await page.evaluate((text) => {
    const v = window.__editor.view;
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: text },
      selection: { anchor: 0 },
    });
  }, rasterDoc);
  await page.waitForTimeout(400);
  const rasterInitial = await page.evaluate(() => ({
    imageCount: document.querySelectorAll(".cm-md-image").length,
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
    loaded: [...document.querySelectorAll(".cm-md-image")].every(
      (i) => i.naturalWidth === 64 && i.naturalHeight === 32,
    ),
  }));
  const rasterInfo = async (kind) => {
    await page.evaluate(() => {
      window.__editor.view.dispatch({ selection: { anchor: 0 } });
    });
    await page.waitForTimeout(200);
    const findPoint = () =>
      page.evaluate((kind) => {
        const img = [...document.querySelectorAll(".cm-md-image")].find((i) =>
          kind === "md" ? i.alt === "位图" : i.alt === "HTML 位图",
        );
        if (!img) return null;
        img.scrollIntoView({ block: "center" });
        const r = img.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, kind);
    await findPoint();
    await page.waitForTimeout(100);
    const point = await findPoint();
    if (!point) return null;
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(350);
    return page.evaluate((kind) => {
      const v = window.__editor.view;
      const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
        kind === "md" ? l.textContent.includes("![位图]") : l.textContent.includes("<img"),
      );
      const below = document.querySelector(".cm-md-image-below");
      const img = below?.querySelector("img");
      const textRectOf = (line) => {
        if (!line) return null;
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let top = Infinity;
        let bottom = -Infinity;
        let found = false;
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent.trim()) continue;
          if (n.parentElement?.closest(".cm-md-image-wrap")) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const r = range.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          top = Math.min(top, r.top);
          bottom = Math.max(bottom, r.bottom);
          found = true;
        }
        return found ? { top, bottom } : null;
      };
      const textRect = textRectOf(sourceLine);
      const wrapRect = below?.getBoundingClientRect();
      return {
        sourceVisible: !!sourceLine,
        belowCount: document.querySelectorAll(".cm-md-image-below").length,
        imageCount: document.querySelectorAll(".cm-md-image").length,
        imageRendered: (img?.naturalWidth ?? 0) === 64 && (img?.naturalHeight ?? 0) === 32,
        codeAboveImage: !!textRect && !!wrapRect && textRect.bottom <= wrapRect.top + 1,
        docUnchanged: v.state.doc.toString().includes("Raster 测试"),
      };
    }, kind);
  };
  const mdRaster = await rasterInfo("md");
  const htmlRaster = await rasterInfo("html");
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf("尾部正文") } });
  });
  await page.waitForTimeout(350);
  const rasterRestored = await page.evaluate(() => ({
    imageCount: document.querySelectorAll(".cm-md-image").length,
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
  }));
  report.refRaster = {
    initial: rasterInitial,
    md: mdRaster,
    html: htmlRaster,
    restored: rasterRestored,
  };

  report.inlineSvg = {
    initial,
    blocked,
    afterClick,
    restored,
    edited,
    afterEdit,
    errors,
  };
  await page.close();
}

/* ================= 页面 11：Mermaid 渲染、懒加载、缓存与主题 ================= */
{
  const { page, errors } = await newPage();
  await page.setViewportSize({ width: 1360, height: 1600 });
  const flow = "flowchart LR\n  Start[开始节点] --> End[结束节点]";
  const flow2 = "flowchart LR\n  Alpha[另一个图表] --> Beta[终点]";
  const seq =
    "sequenceDiagram\n  participant U as 用户\n  participant E as 编辑器\n  U->>E: 输入源码\n  E-->>U: 显示图形";
  const bad = "flowchart LR\n  A --> --> B";
  const mermaidDoc = [
    "# Mermaid 测试",
    "",
    "```mermaid",
    flow,
    "```",
    "",
    "```mermaid",
    flow,
    "```",
    "",
    "```mermaid",
    seq,
    "```",
    "",
    "```mermaid",
    flow2,
    "```",
    "",
    "```mermaid",
    bad,
    "```",
    "",
    "尾部正文",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "mermaid.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: mermaidDoc, settings: defaultSettings },
  );
  await page.waitForFunction(
    () => {
      const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
      return (
        blocks.length >= 5 &&
        blocks.every(
          (b) => b.dataset.mermaidState === "rendered" || b.dataset.mermaidState === "error",
        )
      );
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);

  const initial = await page.evaluate((expected) => {
    const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
    const infoOf = (b) => {
      const sr = b.querySelector(".cm-md-mermaid-canvas")?.shadowRoot;
      const svg = sr?.querySelector("svg");
      const vp = b.querySelector(".cm-md-mermaid-viewport");
      return {
        state: b.dataset.mermaidState,
        hasShadow: !!sr,
        hasSvg: !!svg,
        width: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
        height: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
        foreignObject: !!sr?.querySelector("foreignObject"),
        script: !!sr?.querySelector("script"),
        shadowText: sr?.textContent ?? "",
        overflowX: vp ? getComputedStyle(vp).overflowX : null,
        maxHeight: vp ? getComputedStyle(vp).maxHeight : null,
        viewportClientW: vp ? vp.clientWidth : 0,
        viewportScrollW: vp ? vp.scrollWidth : 0,
      };
    };
    const err = blocks.find((b) => b.dataset.mermaidState === "error");
    const scroller = document.querySelector(".cm-scroller");
    return {
      blockCount: blocks.length,
      infos: blocks.map(infoOf),
      stats: window.__mdMermaidStats(),
      error: err
        ? {
            failedClass: err.classList.contains("cm-md-mermaid-failed"),
            message: err.dataset.mermaidError ?? "",
            rawCode: err.querySelector(".cm-md-mermaid-error-code")?.textContent ?? "",
            headHeight: Math.round(
              err.querySelector(".cm-md-mermaid-error-head")?.getBoundingClientRect().height ?? 0,
            ),
          }
        : null,
      docUnchanged: window.__editor.view.state.doc.toString() === expected,
      scrollerW: Math.round(scroller?.getBoundingClientRect().width ?? 0),
      contentW: Math.round(
        document.querySelector(".cm-content")?.getBoundingClientRect().width ?? 0,
      ),
    };
  }, mermaidDoc);

  const readThemeFill = () =>
    page.evaluate(() => {
      const b = document.querySelector(".cm-md-mermaid-block[data-mermaid-state='rendered']");
      const sr = b?.querySelector(".cm-md-mermaid-canvas")?.shadowRoot;
      const svg = sr?.querySelector("svg");
      const fills = [...(sr?.querySelectorAll("rect") ?? [])]
        .slice(0, 4)
        .map((r) => getComputedStyle(r).fill);
      return {
        mode: b?.dataset.mermaidTheme ?? null,
        fills,
        svgVars: (svg?.getAttribute("style") ?? "").slice(0, 320),
        stats: window.__mdMermaidStats(),
      };
    });

  await page.evaluate(() => {
    const body = document.body;
    body.className = "vscode-dark";
    body.style.setProperty("--vscode-editor-background", "#1e1e1e");
    body.style.setProperty("--vscode-editor-foreground", "#d4d4d4");
    body.style.setProperty("--vscode-foreground", "#cccccc");
    body.style.setProperty("--vscode-descriptionForeground", "#9d9d9d");
    body.style.setProperty("--vscode-textLink-foreground", "#3794ff");
    body.style.setProperty("--vscode-textCodeBlock-background", "#2b2b2b");
    body.style.setProperty("--vscode-editorWidget-border", "#454545");
  });
  await page.waitForTimeout(1200);
  const themeDark = await readThemeFill();
  await page.evaluate(() => {
    const body = document.body;
    body.className = "vscode-light";
    body.style.setProperty("--vscode-editor-background", "#ffffff");
    body.style.setProperty("--vscode-editor-foreground", "#333333");
    body.style.setProperty("--vscode-foreground", "#1f1f1f");
    body.style.setProperty("--vscode-descriptionForeground", "#6c6c6c");
    body.style.setProperty("--vscode-textLink-foreground", "#005fb8");
    body.style.setProperty("--vscode-textCodeBlock-background", "#f6f6f6");
    body.style.setProperty("--vscode-editorWidget-border", "#d0d0d0");
  });
  await page.waitForTimeout(1200);
  const themeLight = await readThemeFill();
  const theme = {
    dark: themeDark,
    light: themeLight,
    changed: themeDark.fills.length > 0 && themeDark.fills.join("|") !== themeLight.fills.join("|"),
    rerendered: themeLight.stats.renders > initial.stats.renders,
    cacheClearedRerender: themeLight.stats.renders - initial.stats.renders >= 3,
  };

  // 点击图形 → 源码显示在上方可编辑（代码块界面接管），图形继续渲染在下方；移开光标 → 恢复为只显示图形
  const clickPoint = await page.evaluate(() => {
    const b = document.querySelector(".cm-md-mermaid-block");
    if (!b) return null;
    b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    return { x: r.left + Math.min(80, r.width / 2), y: r.top + Math.min(40, r.height / 2) };
  });
  if (clickPoint) await page.mouse.click(clickPoint.x, clickPoint.y);
  await page.waitForTimeout(450);
  const afterClick = await page.evaluate((expected) => {
    const v = window.__editor.view;
    const pos = v.state.selection.main.head;
    const head = document.querySelector(".cm-md-code-head");
    const badge = head?.querySelector(".cm-md-lang-badge");
    const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
    const below = document.querySelector(".cm-md-mermaid-block.cm-md-mermaid-below");
    const lastCodeLine = document.querySelector(".cm-md-code-last");
    const lastCodeRect = lastCodeLine?.getBoundingClientRect();
    const belowRect = below?.getBoundingClientRect();
    const belowShadow = below?.querySelector(".cm-md-mermaid-canvas")?.shadowRoot;
    return {
      lineText: v.state.doc.lineAt(pos).text,
      cursorInCode: v.state.doc.lineAt(pos).number,
      blockCount: blocks.length,
      renderedCount: blocks.filter((b) => b.dataset.mermaidState === "rendered").length,
      errorCount: blocks.filter((b) => b.dataset.mermaidState === "error").length,
      belowCount: document.querySelectorAll(".cm-md-mermaid-block.cm-md-mermaid-below").length,
      belowHasSvg: !!belowShadow?.querySelector("svg"),
      widgetBelowSource: !!lastCodeRect && !!belowRect && belowRect.top >= lastCodeRect.bottom - 1,
      codeHeads: document.querySelectorAll(".cm-md-code-head").length,
      headHeight: Math.round(head?.getBoundingClientRect().height ?? 0),
      badge: badge?.textContent ?? null,
      badgeTitle: badge?.getAttribute("title") ?? null,
      sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("Start[开始节点]"),
      ),
      docUnchanged: v.state.doc.toString() === expected,
    };
  }, mermaidDoc);

  await page.evaluate(() => window.__editor.view.dispatch({ selection: { anchor: 0 } }));
  await page.waitForFunction(
    () => {
      const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
      return blocks.length >= 5 && blocks[0]?.dataset.mermaidState === "rendered";
    },
    null,
    { timeout: 8000 },
  );
  await page.waitForTimeout(250);
  const restored = await page.evaluate(
    (expected) => ({
      blockCount: document.querySelectorAll(".cm-md-mermaid-block").length,
      renderedCount: document.querySelectorAll(
        ".cm-md-mermaid-block[data-mermaid-state='rendered']",
      ).length,
      errorCount: document.querySelectorAll(".cm-md-mermaid-block[data-mermaid-state='error']")
        .length,
      belowCount: document.querySelectorAll(".cm-md-mermaid-block.cm-md-mermaid-below").length,
      stats: window.__mdMermaidStats(),
      docUnchanged: window.__editor.view.state.doc.toString() === expected,
    }),
    mermaidDoc,
  );

  // 修改源码后离开：按新源码重新渲染
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    const idx = doc.indexOf("开始节点");
    v.dispatch({
      changes: { from: idx, to: idx + 4, insert: "新开始节点" },
      selection: { anchor: idx + 2 },
    });
  });
  await page.waitForTimeout(250);
  await page.evaluate(() => window.__editor.view.dispatch({ selection: { anchor: 0 } }));
  await page.waitForFunction(
    () => {
      const first = document.querySelector(".cm-md-mermaid-block");
      return (
        first?.dataset.mermaidState === "rendered" &&
        (first.querySelector(".cm-md-mermaid-canvas")?.shadowRoot?.textContent ?? "").includes(
          "新开始节点",
        )
      );
    },
    null,
    { timeout: 8000 },
  );
  const afterEdit = await page.evaluate(() => {
    const first = document.querySelector(".cm-md-mermaid-block");
    const sr = first?.querySelector(".cm-md-mermaid-canvas")?.shadowRoot;
    return {
      shadowTextHasNew: (sr?.textContent ?? "").includes("新开始节点"),
      hasSvg: !!sr?.querySelector("svg"),
      blockCount: document.querySelectorAll(".cm-md-mermaid-block").length,
      stats: window.__mdMermaidStats(),
      docHasNew: window.__editor.view.state.doc.toString().includes("新开始节点"),
    };
  });

  // 错误回退块点击 → 源码显示在上方可编辑，错误回退说明继续显示在下方；移开恢复为只显示错误回退
  const errClickPoint = await page.evaluate(() => {
    const b = document.querySelector(".cm-md-mermaid-block[data-mermaid-state='error']");
    if (!b) return null;
    b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + Math.min(60, r.height / 2) };
  });
  if (errClickPoint) await page.mouse.click(errClickPoint.x, errClickPoint.y);
  await page.waitForTimeout(450);
  const errorClick = await page.evaluate(
    (expected) => {
      const v = window.__editor.view;
      const pos = v.state.selection.main.head;
      return {
        lineText: v.state.doc.lineAt(pos).text,
        codeHeads: document.querySelectorAll(".cm-md-code-head").length,
        badge: document.querySelector(".cm-md-lang-badge")?.textContent ?? null,
        rawErrorVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
          l.textContent.includes("A --> --> B"),
        ),
        errorBlocks: document.querySelectorAll(".cm-md-mermaid-block[data-mermaid-state='error']")
          .length,
        errorBelow: document.querySelectorAll(
          ".cm-md-mermaid-block[data-mermaid-state='error'].cm-md-mermaid-below",
        ).length,
        docUnchanged: v.state.doc.toString() === expected,
      };
    },
    mermaidDoc.replace("开始节点", "新开始节点"),
  );
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.length } });
  });
  await page.waitForTimeout(900);
  const errorRestored = await page.evaluate(() => ({
    blockCount: document.querySelectorAll(".cm-md-mermaid-block").length,
    errorBlocks: document.querySelectorAll(".cm-md-mermaid-block[data-mermaid-state='error']")
      .length,
    renderedCount: document.querySelectorAll(".cm-md-mermaid-block[data-mermaid-state='rendered']")
      .length,
    belowCount: document.querySelectorAll(".cm-md-mermaid-block.cm-md-mermaid-below").length,
  }));

  report.mermaid = {
    initial,
    theme,
    afterClick,
    restored,
    afterEdit,
    errorClick,
    errorRestored,
    errors,
  };
  await page.close();
}

// 懒加载：纯文本文档不加载 mermaid / DOMPurify，出现首个 mermaid 块后才按需加载
{
  const { page, errors } = await newPage();
  await page.evaluate(
    ({ settings }) => {
      window.postMessage(
        {
          type: "init",
          text: "# 纯文本\n\n普通段落，没有图表。\n",
          fileName: "plain.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { settings: defaultSettings },
  );
  await page.waitForTimeout(700);
  const before = await page.evaluate(() => ({
    blocks: document.querySelectorAll(".cm-md-mermaid-block").length,
    stats: window.__mdMermaidStats(),
    resources: performance
      .getEntriesByType("resource")
      .map((r) => r.name)
      .filter((n) =>
        /(node_modules\/\.vite\/deps\/(mermaid|dompurify)|mermaid\.js|dompurify\.js)/i.test(n),
      ),
  }));
  await page.evaluate(
    (text) => window.postMessage({ type: "update", text }, "*"),
    "# 新增图表\n\n```mermaid\nflowchart LR\n  X[懒加载] --> Y[按需加载]\n```\n",
  );
  await page.waitForFunction(
    () => {
      const b = document.querySelector(".cm-md-mermaid-block");
      return (
        b?.dataset.mermaidState === "rendered" &&
        !!b.querySelector(".cm-md-mermaid-canvas")?.shadowRoot?.querySelector("svg")
      );
    },
    null,
    { timeout: 15000 },
  );
  const after = await page.evaluate(() => ({
    blocks: [...document.querySelectorAll(".cm-md-mermaid-block")].map(
      (b) => b.dataset.mermaidState,
    ),
    stats: window.__mdMermaidStats(),
    resources: performance
      .getEntriesByType("resource")
      .map((r) => r.name)
      .filter((n) =>
        /(node_modules\/\.vite\/deps\/(mermaid|dompurify)|mermaid\.js|dompurify\.js)/i.test(n),
      )
      .map((n) => n.split("/").pop()),
    rendered: !!document
      .querySelector(".cm-md-mermaid-block")
      ?.querySelector(".cm-md-mermaid-canvas")
      ?.shadowRoot?.querySelector("svg"),
  }));
  report.mermaidLazy = { before, after, errors };
  await page.close();
}

/* ================= 页面 12：SVG / Mermaid 放大按钮与独立预览窗口 ================= */
{
  const { page, errors } = await newPage();
  await page.setViewportSize({ width: 1360, height: 1600 });
  const svgSource = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120">',
    '  <rect x="10" y="10" width="280" height="100" fill="#4f8cff"/>',
    '  <text x="150" y="65" text-anchor="middle" fill="#ffffff" font-size="20">SVG 预览样例</text>',
    "</svg>",
  ].join("\n");
  const badSvg = '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>';
  const previewDoc = [
    "# 图形放大预览",
    "",
    svgSource,
    "",
    "![SVG 引用](md-demo.svg)",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[预览窗口] --> B[放大查看]",
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "  A --> --> B",
    "```",
    "",
    badSvg,
    "",
    "尾部正文",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) => {
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "preview.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      );
    },
    { text: previewDoc, settings: defaultSettings },
  );
  await page.waitForFunction(
    () => {
      const mermaidOk = [...document.querySelectorAll(".cm-md-mermaid-block")].every(
        (b) => b.dataset.mermaidState === "rendered" || b.dataset.mermaidState === "error",
      );
      const m = document.querySelector(".cm-md-mermaid-block");
      return (
        !!document.querySelector(".cm-md-svg-rendered") &&
        m &&
        m.dataset.mermaidState === "rendered" &&
        mermaidOk
      );
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);

  const base = await page.evaluate(
    (expected) => ({
      svgOuter: document.querySelectorAll(".cm-md-svg-outer").length,
      svgButtons: document.querySelectorAll(".cm-md-svg-outer > .cm-md-preview-btn").length,
      svgErrorButtons: document.querySelectorAll(".cm-md-svg-error .cm-md-preview-btn").length,
      svgErrorOuterBtn: [...document.querySelectorAll(".cm-md-svg-outer")]
        .filter((o) => o.querySelector(".cm-md-svg-error"))
        .map((o) => o.querySelectorAll(":scope > .cm-md-preview-btn").length),
      imageButtons: document.querySelectorAll(".cm-md-image-wrap > .cm-md-preview-btn").length,
      mermaidButtons: [...document.querySelectorAll(".cm-md-mermaid-block")].map((b) => {
        const btn = b.querySelector(":scope > .cm-md-preview-btn");
        return {
          state: b.dataset.mermaidState,
          hasBtn: !!btn,
          display: btn ? getComputedStyle(btn).display : null,
        };
      }),
      cursor: window.__editor.view.state.selection.main.head,
      docUnchanged: window.__editor.view.state.doc.toString() === expected,
    }),
    previewDoc,
  );

  // 悬停显形
  const svgOuter = page
    .locator(".cm-md-svg-outer", { has: page.locator(".cm-md-svg-block.cm-md-svg-rendered") })
    .first();
  await svgOuter.scrollIntoViewIfNeeded();
  await svgOuter.hover();
  await page.waitForTimeout(200);
  const svgBtnOpacity = await svgOuter
    .locator(":scope > .cm-md-preview-btn")
    .evaluate((b) => getComputedStyle(b).opacity);
  await svgOuter.locator(":scope > .cm-md-preview-btn").click();
  await page.waitForTimeout(250);

  const readPreview = () =>
    page.evaluate(() => {
      const root = document.querySelector(".md-preview-backdrop[data-preview-root]");
      if (!root) return null;
      const sr = root.querySelector(".md-preview-graphic")?.shadowRoot;
      const stage = root.querySelector(".md-preview-stage");
      const zoom = root.querySelector(".md-preview-zoom")?.textContent ?? "";
      const transform = stage?.style.transform ?? "";
      const scaleMatch = /scale\(([\d.]+)\)/.exec(transform);
      return {
        kind: root.dataset.previewKind ?? null,
        title: root.querySelector(".md-preview-title")?.textContent ?? "",
        subtitle: root.querySelector(".md-preview-subtitle")?.textContent ?? null,
        zoom,
        zoomPct: Number.parseFloat(zoom),
        scale: scaleMatch ? Number.parseFloat(scaleMatch[1]) : 0,
        transform,
        hasShadowSvg: !!sr?.querySelector("svg"),
        hasShadowImg: !!sr?.querySelector("img"),
        imgSrc: sr?.querySelector("img")?.getAttribute("src") ?? null,
        imgNaturalW: sr?.querySelector("img")?.naturalWidth ?? 0,
        srText: (sr?.textContent ?? "").slice(0, 120),
        stageW: stage ? Math.round(stage.getBoundingClientRect().width) : 0,
        bodyBg: getComputedStyle(root.querySelector(".md-preview-body")).backgroundColor,
        bodyCursor: getComputedStyle(root.querySelector(".md-preview-body")).cursor,
      };
    });

  const svgOpen = await readPreview();
  const afterSvgOpen = await page.evaluate(
    (expected) => ({
      cursor: window.__editor.view.state.selection.main.head,
      codeHeads: document.querySelectorAll(".cm-md-code-head").length,
      docUnchanged: window.__editor.view.state.doc.toString() === expected,
    }),
    previewDoc,
  );

  // 缩放按钮
  await page.click('[data-preview-action="zoom-in"]');
  await page.waitForTimeout(120);
  const svgZoomIn = await readPreview();
  await page.click('[data-preview-action="zoom-out"]');
  await page.waitForTimeout(120);
  const svgZoomOut = await readPreview();
  await page.click('[data-preview-action="actual"]');
  await page.waitForTimeout(120);
  const svgActual = await readPreview();
  await page.click('[data-preview-action="fit"]');
  await page.waitForTimeout(120);
  const svgFit = await readPreview();

  // 滚轮缩放（以鼠标位置为锚点）与拖拽平移
  const bodyBox = await page.locator(".md-preview-body").boundingBox();
  await page.mouse.move(bodyBox.x + bodyBox.width / 2 + 100, bodyBox.y + bodyBox.height / 2);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(120);
  const svgWheel = await readPreview();
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bodyBox.x + bodyBox.width / 2 + 60, bodyBox.y + bodyBox.height / 2 + 40, {
    steps: 4,
  });
  await page.mouse.up();
  await page.waitForTimeout(120);
  const svgPan = await readPreview();
  // 双击：非适应态 → 适应窗口；适应态 → 100%
  await page.mouse.dblclick(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await page.waitForTimeout(120);
  const svgDblFit = await readPreview();
  await page.mouse.dblclick(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await page.waitForTimeout(120);
  const svgDblActual = await readPreview();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const afterSvgClose = await page.evaluate(() => ({
    closed: !document.querySelector(".md-preview-backdrop[data-preview-root]"),
    bodyOverflow: document.body.style.overflow,
  }));

  // Mermaid 预览窗口：不切入源码编辑态
  const mermaidBlock = page.locator(".cm-md-mermaid-block[data-mermaid-state='rendered']").first();
  await mermaidBlock.scrollIntoViewIfNeeded();
  await mermaidBlock.hover();
  await page.waitForTimeout(200);
  const mermaidBtnOpacity = await mermaidBlock
    .locator(":scope > .cm-md-preview-btn")
    .evaluate((b) => getComputedStyle(b).opacity);
  const mermaidCursorBefore = await page.evaluate(
    () => window.__editor.view.state.selection.main.head,
  );
  await mermaidBlock.locator(":scope > .cm-md-preview-btn").click();
  await page.waitForTimeout(250);
  const mermaidOpen = await readPreview();
  await page.click('[data-preview-action="zoom-in"]');
  await page.waitForTimeout(120);
  const mermaidZoomIn = await readPreview();
  const afterMermaidOpen = await page.evaluate(
    (expected) => ({
      cursor: window.__editor.view.state.selection.main.head,
      codeHeads: document.querySelectorAll(".cm-md-code-head").length,
      states: [...document.querySelectorAll(".cm-md-mermaid-block")].map(
        (b) => b.dataset.mermaidState,
      ),
      docUnchanged: window.__editor.view.state.doc.toString() === expected,
    }),
    previewDoc,
  );
  await page.click('[data-preview-action="close"]');
  await page.waitForTimeout(150);
  const afterMermaidClose = await page.evaluate(
    () => !document.querySelector(".md-preview-backdrop[data-preview-root]"),
  );

  // 引用 SVG 图片（<img>）：打开图片预览，点击遮罩关闭
  const imageWrap = page
    .locator(".cm-md-image-wrap", { has: page.locator('img[src*=".svg"]') })
    .first();
  await imageWrap.scrollIntoViewIfNeeded();
  await imageWrap.hover();
  await page.waitForTimeout(200);
  const imageBtnOpacity = await imageWrap
    .locator(":scope > .cm-md-preview-btn")
    .evaluate((b) => getComputedStyle(b).opacity);
  await imageWrap.locator(":scope > .cm-md-preview-btn").click();
  await page.waitForTimeout(300);
  const imageOpen = await readPreview();
  await page.mouse.click(5, 5);
  await page.waitForTimeout(150);
  const afterImageClose = await page.evaluate(
    () => !document.querySelector(".md-preview-backdrop[data-preview-root]"),
  );

  report.previewWindow = {
    base,
    svg: {
      svgBtnOpacity,
      open: svgOpen,
      afterOpen: afterSvgOpen,
      zoomIn: svgZoomIn,
      zoomOut: svgZoomOut,
      actual: svgActual,
      fit: svgFit,
      wheel: svgWheel,
      pan: svgPan,
      dblFit: svgDblFit,
      dblActual: svgDblActual,
      afterClose: afterSvgClose,
      checks: {
        openedSvg:
          svgOpen?.kind === "svg" &&
          svgOpen?.title === "SVG 预览" &&
          svgOpen?.hasShadowSvg === true,
        cursorAndDocUntouched:
          afterSvgOpen.cursor === base.cursor &&
          afterSvgOpen.codeHeads === 0 &&
          afterSvgOpen.docUnchanged === true,
        zoomInGrows:
          (svgZoomIn?.scale ?? 0) > (svgOpen?.scale ?? 0) &&
          (svgZoomIn?.zoomPct ?? 0) > (svgOpen?.zoomPct ?? 0),
        zoomOutShrinks: (svgZoomOut?.scale ?? 0) < (svgZoomIn?.scale ?? 0),
        actualIs100: svgActual?.zoom === "100%" && Math.abs((svgActual?.scale ?? 0) - 1) < 0.001,
        fitRestores:
          svgFit?.zoom === svgOpen?.zoom &&
          Math.abs((svgFit?.scale ?? 0) - (svgOpen?.scale ?? 0)) < 0.001,
        wheelZooms:
          (svgWheel?.scale ?? 0) > (svgFit?.scale ?? 0) &&
          svgWheel?.transform !== svgFit?.transform,
        panMoves: svgPan?.transform !== svgWheel?.transform,
        dblTogglesFit: svgDblFit?.zoom === svgOpen?.zoom,
        dblTogglesActual: svgDblActual?.zoom === "100%",
        closedByEsc: afterSvgClose.closed === true && afterSvgClose.bodyOverflow === "",
      },
    },
    mermaid: {
      mermaidBtnOpacity,
      open: mermaidOpen,
      zoomIn: mermaidZoomIn,
      afterOpen: afterMermaidOpen,
      afterClose: afterMermaidClose,
      checks: {
        opened:
          mermaidOpen?.kind === "mermaid" &&
          mermaidOpen?.hasShadowSvg === true &&
          mermaidOpen?.subtitle === "flowchart LR",
        zoomInGrows: (mermaidZoomIn?.scale ?? 0) > (mermaidOpen?.scale ?? 0),
        cursorUntouched:
          afterMermaidOpen.cursor === mermaidCursorBefore && afterMermaidOpen.codeHeads === 0,
        statesUnchanged:
          afterMermaidOpen.states.join(",") === "rendered,error" &&
          afterMermaidOpen.docUnchanged === true,
        closedByButton: afterMermaidClose === true,
      },
    },
    image: {
      imageBtnOpacity,
      open: imageOpen,
      afterClose: afterImageClose,
      checks: {
        opened:
          imageOpen?.kind === "image" &&
          imageOpen?.hasShadowImg === true &&
          imageOpen?.imgNaturalW > 0,
        closedByBackdrop: afterImageClose === true,
      },
    },
    errors,
  };
  await page.close();
}

/* ================= 页面 13：表格增强（内联格式 / 命令回写 / 撤销） ================= */
{
  const { page, errors } = await newPage();
  const tableDoc = [
    "# 表格增强",
    "",
    "| 名称 | 值 | 备注 |",
    "| :--- | :---: | ---: |",
    "| **粗体** | `code` | [链接](https://example.com) |",
    "| *斜体* | ~~删除线~~ | 普通 |",
    "| $T_s=1/R_B$ | $B_{2ASK}=2f_s$ | $\\sigma_n^2=n_0B$ |",
    "| 第三行 | x | y |",
    "尾部正文",
  ].join("\n");
  await page.evaluate(
    ({ text, settings }) =>
      window.postMessage(
        {
          type: "init",
          text,
          fileName: "table.md",
          resourceBase: location.origin + "/",
          resourceRoot: location.origin + "/",
          dirty: false,
          settings,
        },
        "*",
      ),
    { text: tableDoc, settings: defaultSettings },
  );
  await page.waitForTimeout(800); // KaTeX 动态 chunk 首次加载

  const initial = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    katex: document.querySelectorAll(".cm-md-table .katex").length,
    mathErrors: document.querySelectorAll(".cm-md-table .cm-md-math-error").length,
    strong: document.querySelectorAll(".cm-md-table strong").length,
    em: document.querySelectorAll(".cm-md-table em").length,
    code: document.querySelectorAll(".cm-md-table code").length,
    del: document.querySelectorAll(".cm-md-table del").length,
    links: [...document.querySelectorAll(".cm-md-table a")].map((a) => a.getAttribute("href")),
    aligns: [...document.querySelectorAll(".cm-md-table th")].map(
      (e) => getComputedStyle(e).textAlign,
    ),
    editCount: window.__hostMessages.filter((m) => m.type === "edit").length,
  }));

  // 点击单元格进入就地编辑：表格常驻渲染，编辑提交走宿主增量回写
  const cellPoint = await page.evaluate(() => {
    const td = document.querySelector('.cm-md-table td[data-row="1"][data-col="1"]');
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(cellPoint.x, cellPoint.y);
  await page.waitForTimeout(180);
  const editing = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    editors: document.querySelectorAll(".cm-md-table-cell-editor").length,
    editorText: document.querySelector(".cm-md-table-cell-editor")?.textContent,
    otherKatex: document.querySelectorAll(".cm-md-table .katex").length,
    tools: document.querySelectorAll(".cm-md-table-tools-btn").length,
  }));

  await page.locator(".cm-md-table-cell-editor").fill("宿主编辑值");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  const committed = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    editors: document.querySelectorAll(".cm-md-table-cell-editor").length,
    hasText: window.__editor.view.state.doc.toString().includes("宿主编辑值"),
    edits: window.__hostMessages.filter((m) => m.type === "edit"),
  }));

  await page.click("#btn-table-menu");
  await page.click('[data-table-action="col-right"]');
  await page.waitForTimeout(180);
  const afterCol = await page.evaluate(() => ({
    header: window.__editor.view.state.doc.toString().split("\n")[2],
    doc: window.__editor.view.state.doc.toString(),
    cursor: window.__editor.view.state.selection.main.head,
    edits: window.__hostMessages.filter((m) => m.type === "edit"),
  }));

  // 宿主回放同一真值：文档一致、不产生回声 edit、光标保留
  const expected = afterCol.doc;
  await page.evaluate((text) => window.postMessage({ type: "update", text }, "*"), expected);
  await page.waitForTimeout(180);
  const remote = await page.evaluate(
    (text) => ({
      docMatches: window.__editor.view.state.doc.toString() === text,
      editCount: window.__hostMessages.filter((m) => m.type === "edit").length,
      cursor: window.__editor.view.state.selection.main.head,
    }),
    expected,
  );

  await page.keyboard.press("Control+z");
  await page.waitForTimeout(180);
  const afterUndo = await page.evaluate(() => ({
    header: window.__editor.view.state.doc.toString().split("\n")[2],
    docUnchangedFromRemote:
      window.__editor.view.state.doc.toString() !== window.__hostMessages.at(-1)?.text,
  }));

  // 行/列握柄：无需先点单元格，列专属菜单直接插列并保留单元格内容
  await page.locator('.cm-md-table-col-handle[data-col="0"]').click();
  await page.waitForTimeout(120);
  const handleMenu = await page.evaluate(() => ({
    kind: document.querySelector(".cm-md-table-menu")?.dataset.tableMenuKind,
    items: [...document.querySelectorAll(".cm-md-table-menu button")].map((b) => b.textContent),
  }));
  await page.click('[data-table-action="col-left"]');
  await page.waitForTimeout(180);
  const afterHandleCol = await page.evaluate(() => ({
    header: window.__editor.view.state.doc.toString().split("\n")[2],
    doc: window.__editor.view.state.doc.toString(),
    edits: window.__hostMessages.filter((m) => m.type === "edit").length,
  }));

  report.webviewTable = {
    initial,
    editing,
    committed: {
      tables: committed.tables,
      editors: committed.editors,
      hasText: committed.hasText,
      editCount: committed.edits.length,
    },
    colEditChanges: afterCol.edits.at(-1)?.changes?.length ?? 0,
    remote,
    afterUndo,
    handleMenu,
    afterHandleCol: { header: afterHandleCol.header, edits: afterHandleCol.edits },
    checks: {
      inlineRendered:
        initial.strong === 1 &&
        initial.em === 1 &&
        initial.code === 1 &&
        initial.del === 1 &&
        initial.links.includes("https://example.com") &&
        initial.aligns.join(",") === "left,center,right",
      mathRendered: initial.katex === 3 && initial.mathErrors === 0,
      clickEditsInPlace:
        editing.tables === 1 &&
        editing.editors === 1 &&
        editing.editorText === "`code`" &&
        editing.otherKatex === 3 &&
        editing.tools === 1,
      cellEditWrittenBack:
        committed.tables === 1 &&
        committed.editors === 0 &&
        committed.hasText &&
        committed.edits.length === 1,
      colWrittenBack: afterCol.header.split("|").length === 6 && afterCol.edits.length > 0,
      remoteNoEcho:
        remote.docMatches &&
        remote.editCount === afterCol.edits.length &&
        remote.cursor === afterCol.cursor,
      undoRestored: afterUndo.header.split("|").length === 5,
      handleColInsert:
        handleMenu.kind === "col" &&
        handleMenu.items.join(",") ===
          "在左边插入一列,在右边插入一列,左移一列,右移一列,删除列,居左,居中,居右" &&
        afterHandleCol.header.split("|").length === 6 &&
        afterHandleCol.doc.includes("**粗体**") &&
        afterHandleCol.doc.includes("| 第三行 |") &&
        afterHandleCol.doc.includes("| 名称 |") &&
        afterHandleCol.edits > afterCol.edits.length,
    },
    errors,
  };
  await page.close();
}

await browser.close();
await server.close();

const { check, deepEq, finish } = createChecks();
const r = report;
const allTrue = (obj) => Object.values(obj).every(Boolean);

// 页面报错
deepEq("页面 1 无报错", r.page1Errors, []);
deepEq("页面 2 无报错", r.page2Errors, []);

// 握手与初始文档
check(
  "webview 握手与独立文件功能隐藏",
  r.handshake.readySent &&
    r.handshake.fileManagerDisabled &&
    r.handshake.openHidden &&
    r.handshake.resetHidden &&
    r.handshake.settingsHidden &&
    r.handshake.saveVisible &&
    r.handshake.initialDoc === "",
);
check(
  "init 初始化文档与界面",
  r.init.name === "README.md" &&
    r.init.docMatches &&
    r.init.stat === "11 行 · 119 字" &&
    r.init.cursorLine === 2 &&
    r.init.firstLineRendered.includes("标题") &&
    r.init.headingClass &&
    r.init.outlineRows === 1 &&
    r.init.dirtyHidden &&
    r.init.langBadge === "ts" &&
    r.init.images.length === 2 &&
    r.init.images.every((i) => i.w === 640 && i.src.endsWith("/md-demo.svg") && i.href === i.src),
  JSON.stringify(r.init),
);
deepEq("本地单次编辑", r.localSingleEdit, {
  editsCount: 1,
  changes: [{ from: 0, to: 0, insert: "X" }],
  textStartsX: true,
});
check(
  "本地多次编辑",
  r.localMultiEdit.changes.length === 2 &&
    r.localMultiEdit.changes[0].from === 0 &&
    r.localMultiEdit.changes[0].to === 1 &&
    r.localMultiEdit.changes[0].insert === "" &&
    r.localMultiEdit.changes[1].from === 120 &&
    r.localMultiEdit.changes[1].to === 120 &&
    r.localMultiEdit.changes[1].insert === "尾" &&
    r.localMultiEdit.sorted,
);
check(
  "宿主更新回放不回声",
  r.remoteUpdate.docMatches &&
    r.remoteUpdate.cursorAfter === 3 &&
    r.remoteUpdate.editCountBefore === 2 &&
    r.remoteUpdate.editCountAfter === 2,
);
check(
  "宿主通知",
  r.hostNotices.dirtyVisible && r.hostNotices.toast === "已保存 README.md" && r.dirtyHiddenAgain,
);
check(
  "保存快捷键与按钮",
  r.save.savesBefore === 0 && r.save.savesAfterKey === 1 && r.save.savesAfterBtn === 2,
);
check("工具栏加粗", r.toolbarBold.docHasBold && r.toolbarBold.lastEditChanges === 1);
deepEq("复制代码块消息", r.copyCode, {
  msg: { type: "copyText", text: "const a = 1;" },
  label: "已复制",
});
deepEq("打开外链消息", r.openLink, { type: "openLink", url: "https://example.com" });
check("导出消息", r.exportMsg.suggestedName === "README.md" && r.exportMsg.hasText);
deepEq("模式持久化", r.modePersist, { mode: "source", savedMode: "source" });

// 主题跟随与排版热更新
check(
  "浅色主题变量",
  r.themeFollow.light.bodyClass === "vscode-light" &&
    r.themeFollow.light.bodyBg === "rgb(255, 255, 255)" &&
    r.themeFollow.light.editorBg === "rgb(255, 255, 255)" &&
    r.themeFollow.light.accentVar === "#005fb8" &&
    r.themeFollow.light.menuBgVar === "#ffffff" &&
    r.themeFollow.light.selectionBg === "#add6ff",
  JSON.stringify(r.themeFollow.light),
);
check(
  "深色主题变量",
  r.themeFollow.dark.bodyClass === "vscode-dark" &&
    r.themeFollow.dark.bodyBg === "rgb(30, 30, 30)" &&
    r.themeFollow.dark.editorBg === "rgb(30, 30, 30)" &&
    r.themeFollow.dark.accentVar === "#3794ff" &&
    r.themeFollow.dark.menuBgVar === "#252526" &&
    r.themeFollow.dark.selectionBg === "#264f78" &&
    r.themeFollow.contrastBorder === "#ff0000",
  JSON.stringify(r.themeFollow.dark),
);
check(
  "排版热更新",
  r.typographyHot.fontFamilyVar === '"Fira Code", monospace' &&
    r.typographyHot.codeFontVar === '"Fira Code", monospace' &&
    r.typographyHot.fontSizeVar === "18px" &&
    r.typographyHot.lineHeightVar === "30px" &&
    r.typographyHot.tabSizeVar === "2" &&
    r.typographyHot.editorFontSize === "18px" &&
    r.typographyHot.scrollerLineHeight === "30px" &&
    r.typographyHot.contentWhiteSpace === "pre" &&
    r.typographyHot.contentClass === "cm-content" &&
    r.typographyHot.tabSizeComputed === "2",
  JSON.stringify(r.typographyHot),
);
check(
  "排版重置",
  r.typographyReset.fontFamilyVar.includes("-apple-system") &&
    r.typographyReset.codeFontVar === "" &&
    r.typographyReset.fontSizeVar === "14px" &&
    r.typographyReset.lineHeightVar === "1.78" &&
    r.typographyReset.tabSizeVar === "4" &&
    r.typographyReset.editorFontSize === "14px" &&
    r.typographyReset.contentWhiteSpace === "break-spaces" &&
    r.typographyReset.contentClass.includes("cm-lineWrapping") &&
    r.typographyReset.tabSizeComputed === "4",
  JSON.stringify(r.typographyReset),
);
check(
  "状态恢复",
  r.restore.mode === "source" &&
    r.restore.sourceActive &&
    !r.restore.liveActive &&
    r.restore.cursor === 7 &&
    r.restore.dirtyVisible &&
    r.restore.fencesVisibleInSource &&
    r.restore.outlineWidth === 333 &&
    r.restore.layoutVisible &&
    r.restore.layoutMode === "fixed" &&
    r.restore.layoutAlign === "left" &&
    r.restore.contentWidth === 777 &&
    r.restore.contentLeft === 333 &&
    r.restore.widthInput === "777",
  JSON.stringify(r.restore),
);
check(
  "大纲拖拽宽度持久化",
  r.outlineResizePersist.width === 383 &&
    r.outlineResizePersist.savedWidth === 383 &&
    r.outlineResizePersist.savedCursor === 7 &&
    r.outlineResizePersist.savedMode === "source",
);
check(
  "布局变更持久化",
  r.layoutChangePersist.mode === "fixed" &&
    r.layoutChangePersist.align === "right" &&
    r.layoutChangePersist.contentWidth === 640 &&
    r.layoutChangePersist.gapLeft === 337 &&
    r.layoutChangePersist.gapRight === 0,
);
// 回归：拖拽大纲宽度 / 改布局都不能把编辑器光标挪走（曾被 removeAllRanges 清成 0）
check(
  "大纲拖拽与布局变更后光标保持不变",
  r.layoutChangePersist.selHead === 7 && r.layoutChangePersist.saved.cursor === 7,
);
deepEq("布局变更保存字段", r.layoutChangePersist.saved, {
  editorWidthMode: "fixed",
  editorWidth: 640,
  editorAlign: "right",
  outlineWidth: 383,
  cursor: 7,
  mode: "source",
});

// 撤销/重做与默认设置
check(
  "webview 撤销重做与远端编辑",
  r.webviewHistory.afterTyping === "abcd第一行内容\n" &&
    r.webviewHistory.editsAfterTyping === 4 &&
    r.webviewHistory.afterRemote.doc === "abcd第一行内容\n远端" &&
    r.webviewHistory.afterRemote.edits === 4 &&
    r.webviewHistory.afterUndo1 === "ab第一行内容\n远端" &&
    r.webviewHistory.undo1RemovedOnlyLocalGroup === false &&
    r.webviewHistory.undo1EditText === "ab第一行内容\n远端" &&
    r.webviewHistory.afterUndo2 === "第一行内容\n远端" &&
    r.webviewHistory.afterUndoRedo === "ab第一行内容\n远端" &&
    r.webviewHistory.preloadForwardedUndoKeys === 0 &&
    r.webviewHistory.afterButtonUndo === "第一行内容\n远端" &&
    r.webviewHistory.forwardedAfterButtonUndo === 0 &&
    r.webviewHistory.afterInputUndo === "第一行内容\n远端" &&
    r.webviewHistory.forwardedAfterInputUndo === 0 &&
    r.webviewHistory.afterHostRedo === "ab第一行内容\n远端" &&
    r.webviewHistory.hostRedoEdit?.text === "ab第一行内容\n远端" &&
    r.webviewHistory.afterHostUndo === "第一行内容\n远端" &&
    r.webviewHistory.hostUndoEdit?.text === "第一行内容\n远端" &&
    r.webviewHistory.hostHistoryEdits === 2 &&
    r.webviewHistory.errors.length === 0,
  JSON.stringify(r.webviewHistory),
);
check(
  "宿主默认设置与热更新",
  r.hostDefaults.beforeHot.mode === "source" &&
    r.hostDefaults.beforeHot.sourceActive &&
    !r.hostDefaults.beforeHot.liveActive &&
    r.hostDefaults.beforeHot.widthMode === "fixed" &&
    r.hostDefaults.beforeHot.align === "left" &&
    r.hostDefaults.beforeHot.contentWidth === 700 &&
    r.hostDefaults.beforeHot.gapLeft === 0 &&
    r.hostDefaults.beforeHot.gapRight === 372 &&
    r.hostDefaults.beforeHot.fontFamilyVar === "'Mock Mono', monospace" &&
    r.hostDefaults.beforeHot.tabSizeVar === "2" &&
    r.hostDefaults.blockHandleRemoved &&
    r.hostDefaults.modeStaysSource &&
    r.hostDefaults.errors.length === 0,
  JSON.stringify(r.hostDefaults),
);

// 图片粘贴与拖拽
check(
  "图片粘贴请求与插入",
  r.imagePaste.pastePrevented &&
    r.imagePaste.pasteRequest.hasRequestId &&
    r.imagePaste.pasteRequest.dataMatches &&
    r.imagePaste.pasteRequest.mimeType === "image/png" &&
    r.imagePaste.pasteRequest.fileName === "shot.png" &&
    r.imagePaste.pasteInserted &&
    r.imagePaste.pasteEditChanges === 1 &&
    r.imagePaste.cursorAfterPaste === 33 &&
    r.imagePaste.afterPasteDoc.includes("![](md-demo.svg)") &&
    r.imagePaste.renderedAfterPaste.resolved.endsWith("/md-demo.svg") &&
    r.imagePaste.renderedAfterPaste.naturalWidth === 640,
  JSON.stringify(r.imagePaste),
);
check(
  "图片粘贴失败回退",
  r.imagePaste.afterError.docUnchanged &&
    r.imagePaste.afterError.editCountUnchanged &&
    r.imagePaste.afterError.toast === "图片保存失败：磁盘已满（模拟）" &&
    !r.imagePaste.afterError.toastHidden,
);
check(
  "图片拖拽与纯文本粘贴",
  r.imagePaste.drop.dropPrevented &&
    r.imagePaste.drop.newRequests === 1 &&
    r.imagePaste.drop.fileName === "drop.webp" &&
    r.imagePaste.drop.mimeType === "image/webp" &&
    r.imagePaste.drop.inserted &&
    r.imagePaste.drop.startsWithHeading &&
    r.imagePaste.textPasteNoSave &&
    r.imagePaste.errors.length === 0,
  JSON.stringify(r.imagePaste.drop),
);
check(
  "独立主题",
  r.standaloneTheme.dark.colorScheme === "dark / dark" &&
    r.standaloneTheme.dark.bodyBg === "rgb(40, 44, 52)" &&
    r.standaloneTheme.dark.editorBg === "rgb(40, 44, 52)" &&
    r.standaloneTheme.dark.outlineBg === "rgb(33, 37, 43)" &&
    r.standaloneTheme.dark.accent === "#61afef" &&
    r.standaloneTheme.light.colorScheme === "dark / light" &&
    r.standaloneTheme.light.bodyBg === "rgb(250, 250, 250)" &&
    r.standaloneTheme.light.editorBg === "rgb(250, 250, 250)" &&
    r.standaloneTheme.light.outlineBg === "rgb(240, 240, 241)" &&
    r.standaloneTheme.light.accent === "#4078f2",
  JSON.stringify(r.standaloneTheme),
);

// 公式
check(
  "公式渲染与错误回退",
  r.math.rendered.inlineKatex === 2 &&
    r.math.rendered.blockKatex === 2 &&
    r.math.rendered.inlineWidgets === 3 &&
    r.math.rendered.blockWidgets === 2 &&
    r.math.rendered.totalMath === 5 &&
    r.math.rendered.lineKatexCount === 2 &&
    r.math.rendered.lineKeepsCurrency &&
    r.math.rendered.lineKeepsEscaped &&
    r.math.rendered.lineKeepsInlineCode &&
    r.math.rendered.fencedKeepsDollar &&
    r.math.rendered.errors.length === 1 &&
    r.math.rendered.errors[0].text === "$\\frac{1}{$" &&
    r.math.rendered.errors[0].title.includes("公式渲染失败") &&
    r.math.rendered.errors[0].inline === true,
  JSON.stringify(r.math.rendered),
);
check(
  "公式点击显隐与恢复",
  r.math.afterInlineClick.inlineKatex === 1 &&
    r.math.afterInlineClick.activeLine === 3 &&
    r.math.afterInlineClick.lineShowsRaw &&
    r.math.afterLeaveInline.inlineKatex === 2 &&
    r.math.afterBlockClick.blockWidgets === 2 &&
    r.math.afterBlockClick.blockKatex === 2 &&
    r.math.afterBlockClick.activeLine === 6 &&
    r.math.afterBlockClick.sourceVisible &&
    r.math.afterBlockClick.activeRendered &&
    r.math.afterBlockClick.sourceAboveWidget &&
    r.math.afterLeaveBlock.blockWidgets === 2 &&
    r.math.afterLeaveBlock.blockKatex === 2 &&
    r.math.afterLeaveBlock.sourceVisible === false,
  JSON.stringify(r.math.afterBlockClick),
);
for (const [name, value] of Object.entries(r.math.mathVariants)) {
  if (name === "unclosed") {
    check(
      "公式边界 unclosed",
      value.blocks === 0 && value.katex === 0 && value.errors === 0,
      JSON.stringify(value),
    );
  } else if (name === "mathjaxCircled") {
    check(
      "公式边界 mathjaxCircled",
      value.blocks === 1 && value.katex === 1 && value.inlineKatex === 1 && value.errors === 0,
      JSON.stringify(value),
    );
  } else {
    check(
      `公式边界 ${name}`,
      value.blocks === 1 && value.katex === 1 && value.errors === 0,
      JSON.stringify(value),
    );
  }
}
check(
  "公式懒加载",
  r.math.lazy.before.mathWidgets === 0 &&
    r.math.lazy.before.katexResources.length === 0 &&
    r.math.lazy.after.blockWidgets === 1 &&
    r.math.lazy.after.blockKatex === 1 &&
    r.math.lazy.after.katexResources.some((u) => u.includes("katex")) &&
    r.math.lazy.errors.length === 0 &&
    r.math.errors.length === 0,
  JSON.stringify(r.math.lazy),
);
check(
  "公式块边界显隐",
  r.mathBoundary.initial.blockWidgets === 1 &&
    r.mathBoundary.initial.blockKatex === 1 &&
    !r.mathBoundary.initial.sourceVisible &&
    r.mathBoundary.afterClick.blockWidgets === 1 &&
    r.mathBoundary.afterClick.blockKatex === 1 &&
    r.mathBoundary.afterClick.activeLine === 2 &&
    r.mathBoundary.afterClick.lineText === "x = 1" &&
    r.mathBoundary.afterClick.sourceVisible &&
    r.mathBoundary.afterClick.activeRendered &&
    r.mathBoundary.afterClick.sourceAboveWidget &&
    r.mathBoundary.afterEndCursor.blockWidgets === 1 &&
    r.mathBoundary.afterEndCursor.blockKatex === 1 &&
    !r.mathBoundary.afterEndCursor.sourceVisible &&
    r.mathBoundary.errors.length === 0,
  JSON.stringify(r.mathBoundary),
);
check(
  "长文档懒渲染",
  r.longDocBlocks.docLen === 4628 &&
    r.longDocBlocks.blockMath === 1 &&
    r.longDocBlocks.blockMathText &&
    !r.longDocBlocks.rawMathLineVisible &&
    r.longDocBlocks.svgRendered === 1 &&
    r.longDocBlocks.tableRendered === 1 &&
    r.longDocBlocks.errors.length === 0,
  JSON.stringify(r.longDocBlocks),
);

// 锚点
const anchorTitles = [
  "复制链接 #顶部标题",
  "复制链接 #快速开始",
  "复制链接 #重复标题",
  "复制链接 #重复标题-1",
  "复制链接 #c-与-ros2",
];
deepEq("锚点初始标题", r.anchors.initial.anchorTitles, anchorTitles);
check(
  "锚点中文跳转",
  r.anchors.initial.anchorTextEmpty &&
    r.anchors.clickChinese.line === 48 &&
    r.anchors.clickChinese.lineText === "## 快速开始" &&
    r.anchors.clickChinese.headingLine === 48 &&
    r.anchors.clickChinese.scrolled &&
    JSON.stringify(r.anchors.clickChinese.anchorTitles) === JSON.stringify(anchorTitles),
  JSON.stringify(r.anchors.clickChinese),
);
check(
  "锚点重复标题",
  r.anchors.clickDuplicate.line === 56 &&
    r.anchors.clickDuplicate.lineText === "## 重复标题" &&
    r.anchors.clickDuplicate.dupLines.join(",") === "52,56" &&
    r.anchors.clickEncoded.line === 48 &&
    r.anchors.clickEncoded.lineText === "## 快速开始" &&
    r.anchors.clickEncoded.scrolled,
  JSON.stringify(r.anchors.clickDuplicate),
);
check(
  "锚点点击区域",
  r.anchors.linkHitArea.geometry.lineText === "单独链接" &&
    r.anchors.linkHitArea.geometry.linkWidth > 0 &&
    r.anchors.linkHitArea.blankClick.line === 5 &&
    r.anchors.linkHitArea.blankClick.lineText === "[单独链接](#快速开始)" &&
    !r.anchors.linkHitArea.blankClick.scrolled &&
    r.anchors.linkHitArea.blankClick.empty &&
    r.anchors.linkHitArea.dragSelection.line === 5 &&
    !r.anchors.linkHitArea.dragSelection.empty &&
    r.anchors.linkHitArea.dragSelection.selected.includes("单独链接](") &&
    r.anchors.linkHitArea.linkTextClick.line === 48 &&
    r.anchors.linkHitArea.linkTextClick.headingLine === 48,
  JSON.stringify(r.anchors.linkHitArea),
);
check(
  "锚点编辑态与修饰键",
  r.anchors.editingState.showsSource &&
    r.anchors.plainClickActive.line === 3 &&
    !r.anchors.plainClickActive.scrolled &&
    r.anchors.ctrlClickActive.line === 48 &&
    r.anchors.ctrlClickActive.scrolled,
  JSON.stringify(r.anchors.plainClickActive),
);
check(
  "失效锚点提示",
  r.anchors.deadAnchor.line === 1 &&
    r.anchors.deadAnchor.toast === "未找到锚点：#没有这个标题" &&
    !r.anchors.deadAnchor.toastHidden,
);
check(
  "标题锚点复制",
  r.anchors.hoverHeading.opacity === "1" &&
    r.anchors.hoverHeading.title === "复制链接 #顶部标题" &&
    r.anchors.hoverHeading.textContent === "" &&
    r.anchors.copyAnchor.copied.type === "copyText" &&
    r.anchors.copyAnchor.copied.text === "#顶部标题" &&
    r.anchors.copyAnchor.toast === "已复制锚点链接 #顶部标题" &&
    !r.anchors.copyAnchor.toastHidden &&
    r.anchors.errors.length === 0,
  JSON.stringify(r.anchors.copyAnchor),
);

// 代码块
check(
  "代码块初始渲染",
  r.codeBlocks.initial.badges.length === 5 &&
    r.codeBlocks.initial.badges.map((b) => b.lang).join(",") === "js,unknownlang,,ts,python" &&
    r.codeBlocks.initial.badges[1].unknown &&
    r.codeBlocks.initial.badges[1].title.includes("未识别语言") &&
    r.codeBlocks.initial.badges[2].title === "纯文本（点击选择语言）" &&
    r.codeBlocks.initial.jsSpans === 5 &&
    r.codeBlocks.initial.unknownSpans === 0 &&
    r.codeBlocks.initial.noLangSpans === 0 &&
    r.codeBlocks.initial.numbered.length === 2 &&
    r.codeBlocks.initial.numbered[0].text === "const a = 1;" &&
    r.codeBlocks.initial.numbered[0].ln === "1" &&
    r.codeBlocks.initial.numbered[1].text === "const b = 2;" &&
    r.codeBlocks.initial.numbered[1].ln === "2" &&
    r.codeBlocks.initial.pseudoContent === '"1"' &&
    r.codeBlocks.initial.pseudoPosition === "absolute" &&
    r.codeBlocks.initial.headers === 5 &&
    r.codeBlocks.initial.tails === 5 &&
    !r.codeBlocks.initial.fencesVisible &&
    r.codeBlocks.initial.headerHeight === 28 &&
    r.codeBlocks.initial.toolsInsideHead &&
    r.codeBlocks.initial.copyBtnRightGap === 14 &&
    r.codeBlocks.initial.layering.selectionLayerZ === "-2" &&
    r.codeBlocks.initial.layering.codeBeforeZ === "-3" &&
    r.codeBlocks.initial.layering.codeBackground === "rgba(0, 0, 0, 0)",
  JSON.stringify(r.codeBlocks.initial),
);
check(
  "代码块语言菜单",
  r.codeBlocks.menuOpen.visible &&
    r.codeBlocks.menuOpen.itemCount === 24 &&
    r.codeBlocks.menuOpen.firstItems.join(",") === "纯文本,TypeScript,JavaScript,TSX" &&
    r.codeBlocks.menuOpen.current === "JavaScript" &&
    r.codeBlocks.menuOpen.hasInput &&
    !r.codeBlocks.menuOpen.lineNumberChecked &&
    r.codeBlocks.menuOpen.insideViewport &&
    r.codeBlocks.menuOpen.tailCount === 5 &&
    !r.codeBlocks.menuOpen.fencesVisible,
  JSON.stringify(r.codeBlocks.menuOpen),
);
check(
  "代码块切换语言",
  r.codeBlocks.switchLanguage.fenceLine === "```python" &&
    r.codeBlocks.switchLanguage.contentAfter === "const x = 1;" &&
    r.codeBlocks.switchLanguage.badgeAfter.text === "python" &&
    r.codeBlocks.switchLanguage.badgeAfter.lang === "python" &&
    r.codeBlocks.switchLanguage.badgeAfter.title === "Python（点击切换语言）" &&
    r.codeBlocks.switchLanguage.menuClosed &&
    r.codeBlocks.switchLanguage.tsFenceUntouched === "```ts linenos" &&
    r.codeBlocks.switchLanguage.pythonSpans === 5,
  JSON.stringify(r.codeBlocks.switchLanguage),
);
check(
  "代码块自由输入语言",
  r.codeBlocks.freeInput.fenceLine === "```rust" &&
    r.codeBlocks.freeInput.contentAfter === "plain <tag> text" &&
    r.codeBlocks.freeInput.badgeAfter.text === "rust" &&
    r.codeBlocks.freeInput.badgeAfter.title === "Rust（点击切换语言）" &&
    r.codeBlocks.freeInput.rustSpans === 5,
  JSON.stringify(r.codeBlocks.freeInput),
);
check(
  "代码块非法语言提示",
  r.codeBlocks.invalidInput.menuStillOpen &&
    r.codeBlocks.invalidInput.error === "语言名不能包含空格或反引号" &&
    !r.codeBlocks.invalidInput.errorHidden &&
    r.codeBlocks.invalidInput.docLine === "```",
  JSON.stringify(r.codeBlocks.invalidInput),
);
check(
  "代码块键盘选择与清空",
  r.codeBlocks.keyboardPick.focused === "TypeScript" &&
    r.codeBlocks.keyboardPick.fence === "```ts" &&
    r.codeBlocks.keyboardPick.badgeAfter.lang === "ts" &&
    r.codeBlocks.clearLanguage.fenceLine === "``` nolinenos" &&
    r.codeBlocks.clearLanguage.contentAfter === "print(1)" &&
    r.codeBlocks.clearLanguage.badgeAfter.text === "纯文本" &&
    r.codeBlocks.clearLanguage.badgeAfter.lang === "" &&
    r.codeBlocks.clearLanguage.badgeAfter.title === "纯文本（点击选择语言）" &&
    r.codeBlocks.clearLanguage.pythonBadgeGone,
  JSON.stringify(r.codeBlocks.clearLanguage),
);
check(
  "代码块行号开关",
  r.codeBlocks.toggleOff.checkedBefore &&
    r.codeBlocks.toggleOff.fence === "```ts nolinenos" &&
    r.codeBlocks.toggleOff.numbered.length === 0 &&
    r.codeBlocks.toggleOff.badgeStillTs &&
    r.codeBlocks.toggleOn.fence === "```ts linenos" &&
    r.codeBlocks.toggleOn.numbered.length === 2 &&
    r.codeBlocks.toggleOn.numbered[0].ln === "1" &&
    r.codeBlocks.toggleOn.numbered[1].ln === "2",
  JSON.stringify(r.codeBlocks.toggleOn),
);
check(
  "代码块全局行号",
  r.codeBlocks.globalOn.numbered.length === 6 &&
    r.codeBlocks.globalOn.numbered.map((n) => n.ln).join(",") === "1,2,1,1,1,2" &&
    r.codeBlocks.globalOn.jsLines.length === 2 &&
    r.codeBlocks.globalOn.jsLines[0].cls === "cm-line cm-md-codeblock cm-md-code-line" &&
    r.codeBlocks.globalOn.jsLines[1].cls ===
      "cm-line cm-md-codeblock cm-md-code-line cm-md-code-last" &&
    r.codeBlocks.globalOff.numbered.length === 2,
  JSON.stringify(r.codeBlocks.globalOn),
);
check(
  "代码块编辑态与恢复",
  r.codeBlocks.editingState.cursorLine === 5 &&
    !r.codeBlocks.editingState.fenceVisible &&
    r.codeBlocks.editingState.numberedCount === 2 &&
    r.codeBlocks.editingState.badgeCount === 5 &&
    r.codeBlocks.editingState.headCount === 5 &&
    r.codeBlocks.editingState.toolsInHead &&
    !r.codeBlocks.restored.fencesVisible &&
    r.codeBlocks.restored.tails === 5 &&
    r.codeBlocks.restored.badgeCount === 5 &&
    r.codeBlocks.restored.hasPythonBadge,
  JSON.stringify(r.codeBlocks.editingState),
);
check(
  "代码块选择与边界保护",
  r.codeBlocks.ctrlAInBlock.from === 17 &&
    r.codeBlocks.ctrlAInBlock.to === 45 &&
    r.codeBlocks.ctrlAInBlock.text === "const x = 1;\nconsole.log(x);" &&
    r.codeBlocks.ctrlAInBlock.docLen === 186 &&
    !r.codeBlocks.ctrlAInBlock.fencesVisible &&
    r.codeBlocks.ctrlAAgain.from === 0 &&
    r.codeBlocks.ctrlAAgain.to === 186 &&
    r.codeBlocks.ctrlAOutside.from === 0 &&
    r.codeBlocks.ctrlAOutside.to === 186 &&
    r.codeBlocks.headerClick.line === 4 &&
    r.codeBlocks.headerClick.lineText === "const x = 1;" &&
    !r.codeBlocks.headerClick.fencesVisible &&
    r.codeBlocks.arrowUp.line === 2 &&
    r.codeBlocks.arrowUp.lineText === "" &&
    r.codeBlocks.arrowDown.line === 7 &&
    r.codeBlocks.arrowDown.lineText === "" &&
    r.codeBlocks.boundaryGuards.docUnchanged &&
    r.codeBlocks.boundaryGuards.deleteKeptFence &&
    r.codeBlocks.boundaryGuards.backspaceKeptBlockStart &&
    r.codeBlocks.errors.length === 0,
  JSON.stringify(r.codeBlocks.boundaryGuards),
);

// 引用 SVG 与内联 SVG
check(
  "引用 SVG 点击显隐",
  r.refSvg.refMdImage.line === 3 &&
    r.refSvg.refMdImage.sourceVisible &&
    r.refSvg.refMdImage.belowCount === 1 &&
    r.refSvg.refMdImage.imageCount === 2 &&
    r.refSvg.refMdImage.imageRendered &&
    r.refSvg.refMdImage.codeAboveImage &&
    r.refSvg.refMdImage.docUnchanged &&
    r.refSvg.refHtmlImage.line === 5 &&
    r.refSvg.refHtmlImage.sourceVisible &&
    r.refSvg.refHtmlImage.belowCount === 1 &&
    r.refSvg.refHtmlImage.imageCount === 2 &&
    r.refSvg.refHtmlImage.imageRendered &&
    r.refSvg.refHtmlImage.codeAboveImage &&
    r.refSvg.refHtmlImage.docUnchanged &&
    r.refSvg.refSvgRestored.imageCount === 2 &&
    r.refSvg.refSvgRestored.belowCount === 0,
  JSON.stringify(r.refSvg),
);
check(
  "webview 引用位图与 HTML img 点击显隐",
  r.refRaster.initial.imageCount === 2 &&
    r.refRaster.initial.belowCount === 0 &&
    r.refRaster.initial.loaded &&
    r.refRaster.md.sourceVisible &&
    r.refRaster.md.belowCount === 1 &&
    r.refRaster.md.imageCount === 2 &&
    r.refRaster.md.imageRendered &&
    r.refRaster.md.codeAboveImage &&
    r.refRaster.md.docUnchanged &&
    r.refRaster.html.sourceVisible &&
    r.refRaster.html.belowCount === 1 &&
    r.refRaster.html.imageCount === 2 &&
    r.refRaster.html.imageRendered &&
    r.refRaster.html.codeAboveImage &&
    r.refRaster.html.docUnchanged &&
    r.refRaster.restored.imageCount === 2 &&
    r.refRaster.restored.belowCount === 0,
  JSON.stringify(r.refRaster),
);
check(
  "内联 SVG 初始渲染",
  r.inlineSvg.initial.renderedCount === 2 &&
    r.inlineSvg.initial.totalBlocks === 5 &&
    r.inlineSvg.initial.renderInfo.length === 2 &&
    r.inlineSvg.initial.renderInfo.every((i) => i.hasShadow && i.svgTag === "svg") &&
    r.inlineSvg.initial.renderInfo[0].gradId === "md-svg-1-g" &&
    r.inlineSvg.initial.renderInfo[0].clipId === "md-svg-1-clip" &&
    r.inlineSvg.initial.renderInfo[0].rectFill === "url(#md-svg-1-g)" &&
    r.inlineSvg.initial.renderInfo[0].clipAttr === "url(#md-svg-1-clip)" &&
    r.inlineSvg.initial.renderInfo[0].boxStroke === "rgb(0, 255, 0)" &&
    r.inlineSvg.initial.renderInfo[0].textFill === "rgb(56, 58, 66)" &&
    r.inlineSvg.initial.renderInfo[0].svgAccent === "#123456" &&
    r.inlineSvg.initial.renderInfo[0].styleCount === 2 &&
    r.inlineSvg.initial.renderInfo[1].gradId === "md-svg-2-g" &&
    // div 包裹的 SVG 由 HTML 块渲染：占位宿主就绪且 Shadow DOM 内有图形
    r.inlineSvg.initial.htmlSvgHosts.length === 1 &&
    r.inlineSvg.initial.htmlSvgHosts.every((h) => h.rendered && h.hasShadowSvg) &&
    r.inlineSvg.initial.inlineInfo.exists &&
    r.inlineSvg.initial.inlineInfo.rendered &&
    r.inlineSvg.initial.inlineInfo.lineText === "行内  结束" &&
    r.inlineSvg.initial.imgs.length === 2 &&
    r.inlineSvg.initial.imgs.every((i) => i.naturalWidth === 640) &&
    r.inlineSvg.initial.xss === null &&
    r.inlineSvg.initial.contentDisplay === "block" &&
    r.inlineSvg.initial.rawSvgLines === 0,
  JSON.stringify(r.inlineSvg.initial),
);
check(
  "内联 SVG 安全回退",
  r.inlineSvg.blocked.errorCount === 3 &&
    r.inlineSvg.blocked.errorTexts.length === 3 &&
    r.inlineSvg.blocked.errorTexts[0].error.includes("事件属性 onload、<script>") &&
    r.inlineSvg.blocked.errorTexts[1].error.includes("外部引用 href") &&
    r.inlineSvg.blocked.errorTexts[2].error.includes("SVG 语法解析失败") &&
    r.inlineSvg.blocked.errorTexts.every((e) => !e.hasShadow) &&
    r.inlineSvg.blocked.xss === null,
  JSON.stringify(r.inlineSvg.blocked),
);
check(
  "内联 SVG 点击与重渲染",
  r.inlineSvg.afterClick.line === 7 &&
    r.inlineSvg.afterClick.lineText.startsWith("<svg xmlns") &&
    r.inlineSvg.afterClick.renderedCount === 4 &&
    r.inlineSvg.afterClick.sourceVisible &&
    r.inlineSvg.afterClick.activeRendered &&
    r.inlineSvg.afterClick.codeAboveSvg &&
    r.inlineSvg.afterClick.docUnchanged === 1535 &&
    r.inlineSvg.restored.renderedCount === 4 &&
    r.inlineSvg.restored.errorCount === 3 &&
    r.inlineSvg.edited.docHasCyan &&
    r.inlineSvg.afterEdit.stopColor === "#00ffff" &&
    r.inlineSvg.afterEdit.renderedCount === 4 &&
    r.inlineSvg.errors.length === 0,
  JSON.stringify(r.inlineSvg.afterClick),
);

// Mermaid
check(
  "Mermaid 初始渲染",
  r.mermaid.initial.blockCount === 5 &&
    r.mermaid.initial.infos.length === 5 &&
    r.mermaid.initial.infos.map((i) => i.state).join(",") ===
      "rendered,rendered,rendered,rendered,error" &&
    r.mermaid.initial.infos
      .slice(0, 4)
      .every((i) => i.hasShadow && i.hasSvg && !i.foreignObject && !i.script) &&
    r.mermaid.initial.infos[0].shadowText.includes("开始节点") &&
    r.mermaid.initial.infos[2].shadowText.includes("输入源码") &&
    r.mermaid.initial.error.failedClass &&
    r.mermaid.initial.error.message.includes("Expected a node id") &&
    r.mermaid.initial.error.rawCode === "flowchart LR\n  A --> --> B" &&
    r.mermaid.initial.error.headHeight === 28 &&
    r.mermaid.initial.docUnchanged &&
    r.mermaid.initial.scrollerW === r.mermaid.initial.contentW,
  JSON.stringify(r.mermaid.initial),
);
check(
  "Mermaid 主题切换",
  r.mermaid.theme.dark.mode === "dark" &&
    r.mermaid.theme.light.mode === "light" &&
    r.mermaid.theme.dark.fills.join("|") !== r.mermaid.theme.light.fills.join("|") &&
    r.mermaid.theme.changed &&
    r.mermaid.theme.rerendered &&
    r.mermaid.theme.cacheClearedRerender,
  JSON.stringify({ changed: r.mermaid.theme.changed, rerendered: r.mermaid.theme.rerendered }),
);
check(
  "Mermaid 点击与恢复",
  r.mermaid.afterClick.lineText === "flowchart LR" &&
    r.mermaid.afterClick.cursorInCode === 4 &&
    r.mermaid.afterClick.blockCount === 5 &&
    r.mermaid.afterClick.renderedCount === 4 &&
    r.mermaid.afterClick.errorCount === 1 &&
    r.mermaid.afterClick.belowCount === 1 &&
    r.mermaid.afterClick.belowHasSvg &&
    r.mermaid.afterClick.widgetBelowSource &&
    r.mermaid.afterClick.codeHeads === 1 &&
    r.mermaid.afterClick.headHeight === 28 &&
    r.mermaid.afterClick.badge === "mermaid" &&
    r.mermaid.afterClick.badgeTitle === "Mermaid 图表（点击切换语言）" &&
    r.mermaid.afterClick.sourceVisible &&
    r.mermaid.afterClick.docUnchanged &&
    r.mermaid.restored.blockCount === 5 &&
    r.mermaid.restored.renderedCount === 4 &&
    r.mermaid.restored.errorCount === 1 &&
    r.mermaid.restored.belowCount === 0 &&
    r.mermaid.restored.docUnchanged,
  JSON.stringify(r.mermaid.afterClick),
);
check(
  "Mermaid 编辑重渲染与错误块",
  r.mermaid.afterEdit.shadowTextHasNew &&
    r.mermaid.afterEdit.hasSvg &&
    r.mermaid.afterEdit.blockCount === 5 &&
    r.mermaid.afterEdit.docHasNew &&
    r.mermaid.errorClick.lineText === "flowchart LR" &&
    r.mermaid.errorClick.codeHeads === 1 &&
    r.mermaid.errorClick.badge === "mermaid" &&
    r.mermaid.errorClick.rawErrorVisible &&
    r.mermaid.errorClick.errorBlocks === 1 &&
    r.mermaid.errorClick.errorBelow === 1 &&
    r.mermaid.errorClick.docUnchanged &&
    r.mermaid.errorRestored.blockCount === 5 &&
    r.mermaid.errorRestored.errorBlocks === 1 &&
    r.mermaid.errorRestored.renderedCount === 4 &&
    r.mermaid.errorRestored.belowCount === 0 &&
    r.mermaid.errors.length === 0,
  JSON.stringify(r.mermaid.afterEdit),
);
check(
  "Mermaid 懒加载",
  r.mermaidLazy.before.blocks === 0 &&
    r.mermaidLazy.before.stats.renders === 0 &&
    r.mermaidLazy.before.stats.cacheHits === 0 &&
    r.mermaidLazy.before.resources.length === 0 &&
    r.mermaidLazy.after.blocks.join(",") === "rendered" &&
    r.mermaidLazy.after.stats.renders === 1 &&
    r.mermaidLazy.after.stats.cacheHits === 0 &&
    r.mermaidLazy.after.resources.some((u) => u.includes("mermaid.js")) &&
    r.mermaidLazy.after.resources.some((u) => u.includes("dompurify.js")) &&
    r.mermaidLazy.after.rendered &&
    r.mermaidLazy.errors.length === 0,
  JSON.stringify(r.mermaidLazy),
);

// 预览窗口
check(
  "预览窗口触发按钮",
  r.previewWindow.base.svgOuter === 2 &&
    r.previewWindow.base.svgButtons === 1 &&
    r.previewWindow.base.svgErrorButtons === 0 &&
    r.previewWindow.base.svgErrorOuterBtn.join(",") === "0" &&
    r.previewWindow.base.imageButtons === 1 &&
    r.previewWindow.base.mermaidButtons.length === 2 &&
    r.previewWindow.base.mermaidButtons[0].state === "rendered" &&
    r.previewWindow.base.mermaidButtons[0].hasBtn &&
    r.previewWindow.base.mermaidButtons[0].display === "flex" &&
    r.previewWindow.base.mermaidButtons[1].state === "error" &&
    r.previewWindow.base.mermaidButtons[1].hasBtn &&
    r.previewWindow.base.mermaidButtons[1].display === "none" &&
    r.previewWindow.base.cursor === 9 &&
    r.previewWindow.base.docUnchanged,
  JSON.stringify(r.previewWindow.base),
);
check(
  "SVG 预览窗口",
  allTrue(r.previewWindow.svg.checks) &&
    r.previewWindow.svg.svgBtnOpacity === "1" &&
    r.previewWindow.svg.open.kind === "svg" &&
    r.previewWindow.svg.open.title === "SVG 预览" &&
    r.previewWindow.svg.open.hasShadowSvg &&
    r.previewWindow.svg.afterOpen.cursor === 9 &&
    r.previewWindow.svg.afterOpen.codeHeads === 0 &&
    r.previewWindow.svg.afterClose.closed &&
    r.previewWindow.svg.afterClose.bodyOverflow === "",
  JSON.stringify(r.previewWindow.svg.checks),
);
check(
  "Mermaid 预览窗口",
  allTrue(r.previewWindow.mermaid.checks) &&
    r.previewWindow.mermaid.mermaidBtnOpacity === "1" &&
    r.previewWindow.mermaid.open.kind === "mermaid" &&
    r.previewWindow.mermaid.open.title === "Mermaid 预览" &&
    r.previewWindow.mermaid.open.subtitle === "flowchart LR" &&
    r.previewWindow.mermaid.afterOpen.cursor === 9 &&
    r.previewWindow.mermaid.afterOpen.states.join(",") === "rendered,error" &&
    r.previewWindow.mermaid.afterClose,
  JSON.stringify(r.previewWindow.mermaid.checks),
);
check(
  "图片预览窗口",
  allTrue(r.previewWindow.image.checks) &&
    r.previewWindow.image.imageBtnOpacity === "1" &&
    r.previewWindow.image.open.kind === "image" &&
    r.previewWindow.image.open.title === "SVG 图片预览" &&
    r.previewWindow.image.open.subtitle === "SVG 引用" &&
    r.previewWindow.image.open.hasShadowImg &&
    r.previewWindow.image.open.imgNaturalW === 640 &&
    r.previewWindow.image.open.imgSrc.endsWith("/md-demo.svg") &&
    r.previewWindow.image.afterClose &&
    r.previewWindow.errors.length === 0,
  JSON.stringify(r.previewWindow.image.checks),
);

// webview 表格
check(
  "webview 表格初始渲染",
  r.webviewTable.initial.tables === 1 &&
    r.webviewTable.initial.katex === 3 &&
    r.webviewTable.initial.mathErrors === 0 &&
    r.webviewTable.initial.strong === 1 &&
    r.webviewTable.initial.em === 1 &&
    r.webviewTable.initial.code === 1 &&
    r.webviewTable.initial.del === 1 &&
    r.webviewTable.initial.links.join(",") === "https://example.com" &&
    r.webviewTable.initial.aligns.join(",") === "left,center,right" &&
    r.webviewTable.initial.editCount === 0,
  JSON.stringify(r.webviewTable.initial),
);
check(
  "webview 表格编辑与握柄",
  r.webviewTable.editing.tables === 1 &&
    r.webviewTable.editing.editors === 1 &&
    r.webviewTable.editing.editorText === "`code`" &&
    r.webviewTable.editing.otherKatex === 3 &&
    r.webviewTable.editing.tools === 1 &&
    r.webviewTable.committed.tables === 1 &&
    r.webviewTable.committed.editors === 0 &&
    r.webviewTable.committed.hasText &&
    r.webviewTable.committed.editCount === 1 &&
    r.webviewTable.colEditChanges === 1 &&
    r.webviewTable.remote.docMatches &&
    r.webviewTable.remote.editCount === 2 &&
    r.webviewTable.remote.cursor === 82 &&
    r.webviewTable.afterUndo.header === "| 名称 | 值 | 备注 |" &&
    r.webviewTable.afterUndo.docUnchangedFromRemote === false &&
    r.webviewTable.handleMenu.kind === "col" &&
    r.webviewTable.handleMenu.items.join(",") ===
      "在左边插入一列,在右边插入一列,左移一列,右移一列,删除列,居左,居中,居右" &&
    r.webviewTable.afterHandleCol.header === "|    | 名称 | 值 | 备注 |" &&
    r.webviewTable.afterHandleCol.edits === 4 &&
    allTrue(r.webviewTable.checks) &&
    r.webviewTable.errors.length === 0,
  JSON.stringify(r.webviewTable.checks),
);

finish();
