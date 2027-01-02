import { chromium } from "playwright";
import { createChecks, ensureDevServer } from "./lib/harness.mjs";

const server = await ensureDevServer();
const URL = server.url;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });

const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push("CONSOLE: " + m.text());
});

await page.goto(URL, { waitUntil: "networkidle" });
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

// --- 块手柄（左侧 + / ⠿ 按钮）已移除 ---
const lineBox = await page.evaluate(() => {
  const el = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("这是"));
  const r = el.getBoundingClientRect();
  return { x: r.left + 60, y: r.top + r.height / 2 };
});
await page.mouse.move(lineBox.x, lineBox.y);
await page.waitForTimeout(200);
report.handle = await page.evaluate(() => ({
  removed:
    !document.getElementById("block-handle") &&
    !document.getElementById("bh-add") &&
    document.querySelectorAll(".block-handle, .grip").length === 0,
}));
await page.screenshot({ path: "scripts/ui-top.png" });
// 回到初始示例文档与视口，避免影响后续断言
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

await page
  .locator(".otree-label")
  .filter({ hasText: /^行内元素$/ })
  .click();
await page.waitForTimeout(200);
report.outlineJump = await page.evaluate(() => ({
  active: document.querySelector(".otree-row.active .otree-label")?.textContent,
  cursorLine: window.__editor.view.state.doc.lineAt(window.__editor.view.state.selection.main.head)
    .number,
}));

// --- 工具栏：粗体 + 撤销 ---
await page.evaluate(() => {
  const v = window.__editor.view;
  const idx = v.state.doc.toString().indexOf("渲染态");
  v.dispatch({ selection: { anchor: idx, head: idx + "渲染态".length } });
});
await page.click('[data-format="bold"]');
report.bold = await page.evaluate(() =>
  window.__editor.view.state.doc.toString().includes("**渲染态**"),
);
await page.click('[data-format="undo"]');
report.undo = await page.evaluate(
  () => !window.__editor.view.state.doc.toString().includes("**渲染态**"),
);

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
  fences: [...document.querySelectorAll(".cm-line")].filter((l) => l.textContent.includes("```"))
    .length,
}));

// --- 设置菜单 ---
await page.click("#btn-settings");
report.menuOpen = await page.evaluate(() => !document.getElementById("settings-menu").hidden);
await page.evaluate(() => {
  document.getElementById("settings-menu").hidden = true;
});

/* ================= 表格增强 M7：内联格式 / Tab 导航 / 行列命令 ================= */
{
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
  await page.evaluate((text) => {
    const v = window.__editor.view;
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: text },
      selection: { anchor: 0 },
    });
  }, tableDoc);
  await page.waitForTimeout(550); // KaTeX 首次加载是异步的

  const inline = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    katex: document.querySelectorAll(".cm-md-table .katex").length,
    mathErrors: document.querySelectorAll(".cm-md-table .cm-md-math-error").length,
    strong: document.querySelectorAll(".cm-md-table strong").length,
    em: document.querySelectorAll(".cm-md-table em").length,
    code: document.querySelectorAll(".cm-md-table code").length,
    del: document.querySelectorAll(".cm-md-table del").length,
    links: [...document.querySelectorAll(".cm-md-table a")].map((a) => ({
      text: a.textContent,
      href: a.getAttribute("href"),
    })),
    aligns: [...document.querySelectorAll(".cm-md-table th")].map(
      (e) => getComputedStyle(e).textAlign,
    ),
    tools: document.querySelectorAll(".cm-md-table-tools-btn").length,
  }));

  // 点击单元格进入就地编辑：表格保持渲染，只有该格显示源码输入框
  const cellPoint = await page.evaluate(() => {
    const td = document.querySelector('.cm-md-table td[data-row="1"][data-col="1"]');
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(cellPoint.x, cellPoint.y);
  await page.waitForTimeout(150);
  const editing = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    editors: document.querySelectorAll(".cm-md-table-cell-editor").length,
    editorText: document.querySelector(".cm-md-table-cell-editor")?.textContent,
    otherKatex: document.querySelectorAll(".cm-md-table .katex").length,
    otherStrong: document.querySelectorAll(".cm-md-table strong").length,
    tools: document.querySelectorAll(".cm-md-table-tools-btn").length,
  }));

  // Tab 在单元格间移动编辑焦点，Shift+Tab 回退
  await page.keyboard.press("Tab");
  const tabEditor = await page.evaluate(() => ({
    editors: document.querySelectorAll(".cm-md-table-cell-editor").length,
    text: document.querySelector(".cm-md-table-cell-editor")?.textContent,
  }));
  await page.keyboard.press("Shift+Tab");
  const shiftEditor = await page.evaluate(
    () => document.querySelector(".cm-md-table-cell-editor")?.textContent,
  );

  // Enter 提交：写回源码、表格仍渲染、其它格公式保留
  await page.locator(".cm-md-table-cell-editor").fill("就地编辑值");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  const committed = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    editors: document.querySelectorAll(".cm-md-table-cell-editor").length,
    docLine: window.__editor.view.state.doc.toString().split("\n")[4],
    strong: document.querySelectorAll(".cm-md-table strong").length,
    katex: document.querySelectorAll(".cm-md-table .katex").length,
  }));

  // 编辑态下直接点扩展命令：表格常驻、不必先退出编辑
  await page.mouse.click(cellPoint.x, cellPoint.y);
  await page.waitForTimeout(120);
  const beforeCmd = await page.evaluate(() => window.__editor.view.state.doc.toString());
  await page.click("#btn-table-menu");
  await page.click('[data-table-action="row-below"]');
  await page.waitForTimeout(180);
  const afterCmd = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    lines: window.__editor.view.state.doc.toString().split("\n").length,
    doc: window.__editor.view.state.doc.toString(),
  }));

  // 顶栏表格菜单：右加列 / 居中对齐 / 删列 / 删行
  const clickAction = async (action) => {
    await page.click("#btn-table-menu");
    await page.click(`[data-table-action="${action}"]`);
    await page.waitForTimeout(90);
    return page.evaluate(() => window.__editor.view.state.doc.toString());
  };
  const afterCol = await clickAction("col-right");
  const afterAlign = await clickAction("align-center");
  const afterColDelete = await clickAction("col-delete");
  const afterRowDelete = await clickAction("row-delete");

  await page.click('[data-format="undo"]');
  const afterUndo = await page.evaluate(() => window.__editor.view.state.doc.toString());

  // 源码模式是显式的源码编辑路径：表格源码可见
  await page.click("#mode-source");
  await page.waitForTimeout(150);
  const sourceMode = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("| 名称 |"),
    ),
  }));
  await page.click("#mode-live");
  await page.waitForTimeout(150);

  const restored = await page.evaluate(() => ({
    tables: document.querySelectorAll(".cm-md-table").length,
    strong: document.querySelectorAll(".cm-md-table strong").length,
    cells: [...document.querySelectorAll(".cm-md-table tr")].map((tr) => tr.cells.length),
  }));
  report.tableEnhance = {
    inline,
    mathRendered: inline.katex === 3 && inline.mathErrors === 0,
    clickEditsInPlace:
      editing.tables === 1 &&
      editing.editors === 1 &&
      editing.editorText === "`code`" &&
      editing.otherKatex === 3 &&
      editing.otherStrong === 1 &&
      editing.tools === 1,
    tabMovesEditor:
      tabEditor.editors === 1 &&
      tabEditor.text !== editing.editorText &&
      shiftEditor === editing.editorText,
    commitWritesSource:
      committed.tables === 1 &&
      committed.editors === 0 &&
      committed.docLine.includes("就地编辑值") &&
      committed.strong === 1 &&
      committed.katex === 3,
    commandDuringEdit: afterCmd.tables === 1 && afterCmd.lines === beforeCmd.split("\n").length + 1,
    sourceModeShowsMarkdown: sourceMode.tables === 0 && sourceMode.sourceVisible,
    colAdded:
      afterCol.split("\n")[2].split("|").length > afterCmd.doc.split("\n")[2].split("|").length,
    alignedCenter: afterAlign.includes(":---:"),
    colDeleted:
      afterColDelete.split("\n")[2].split("|").length < afterCol.split("\n")[2].split("|").length,
    rowDeleted: afterRowDelete.split("\n").length < afterColDelete.split("\n").length,
    undoRestored: afterUndo !== afterRowDelete,
    restored,
  };
}

/* ================= 表格行/列握柄与无首尾管道符修复 ================= */
{
  const setDoc = async (text) => {
    await page.evaluate((t) => {
      const v = window.__editor.view;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: t },
        selection: { anchor: 0 },
      });
    }, text);
    await page.waitForTimeout(450);
  };
  const getDoc = () => page.evaluate(() => window.__editor.view.state.doc.toString());

  // 省略首尾管道符的合法 GFM 表格：列操作后首尾列内容必须保留
  await setDoc(
    [
      "# 表格握柄",
      "",
      "名称 | 值 | 备注",
      "--- | :---: | ---",
      "A | a | x",
      "B | b | y",
      "",
      "尾部正文",
    ].join("\n"),
  );
  const handles = await page.evaluate(() => ({
    col: document.querySelectorAll(".cm-md-table-col-handle").length,
    row: document.querySelectorAll(".cm-md-table-row-handle").length,
  }));
  await page.locator('.cm-md-table-col-handle[data-col="1"]').hover();
  await page.waitForTimeout(220);
  const colHandleOpacity = await page.evaluate(
    () => getComputedStyle(document.querySelector('.cm-md-table-col-handle[data-col="1"]')).opacity,
  );
  await page.locator('.cm-md-table-col-handle[data-col="1"]').click();
  await page.waitForTimeout(100);
  const colMenu = await page.evaluate(() => ({
    kind: document.querySelector(".cm-md-table-menu")?.dataset.tableMenuKind,
    items: [...document.querySelectorAll(".cm-md-table-menu button")].map((b) => b.textContent),
    active: document.querySelector(".cm-md-table-menu button.is-active")?.textContent,
  }));
  await page.click('[data-table-action="col-right"]');
  await page.waitForTimeout(200);
  const afterColHandle = await getDoc();
  const noOuterPreserved =
    afterColHandle.includes("| A | a |    | x |") &&
    afterColHandle.includes("| B | b |    | y |") &&
    afterColHandle.includes("| --- | :---: | --- | --- |");

  // 行握柄：无需先点单元格，整行插入且原内容不丢
  await setDoc(
    [
      "# 表格握柄",
      "",
      "| A | B |",
      "| --- | --- |",
      "| a1 | b1 |",
      "| a2 | b2 |",
      "",
      "尾部正文",
    ].join("\n"),
  );
  await page.locator('.cm-md-table-row-handle[data-row="2"]').hover();
  await page.waitForTimeout(220);
  const rowHandleOpacity = await page.evaluate(
    () => getComputedStyle(document.querySelector('.cm-md-table-row-handle[data-row="2"]')).opacity,
  );
  await page.locator('.cm-md-table-row-handle[data-row="2"]').click();
  await page.waitForTimeout(100);
  const rowMenuItems = await page.evaluate(() =>
    [...document.querySelectorAll(".cm-md-table-menu button")].map((b) => b.textContent),
  );
  await page.click('[data-table-action="row-above"]');
  await page.waitForTimeout(200);
  const afterRowHandle = await getDoc();
  const rowHandleOk =
    afterRowHandle.includes("| a1 | b1 |") &&
    afterRowHandle.includes("| a2 | b2 |") &&
    afterRowHandle.split("\n").length === 9;

  // 编辑中直接操作列握柄：先提交未写回文本再插列
  const cellPoint = await page.evaluate(() => {
    const td = document.querySelector('.cm-md-table td[data-row="1"][data-col="0"]');
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(cellPoint.x, cellPoint.y);
  await page.waitForTimeout(120);
  // 点击单元格不再全选内容：显式选中格内文本，保留「编辑态直接操作握柄会先提交文本」的断言
  await page.locator(".cm-md-table-cell-editor").selectText();
  await page.keyboard.type("编辑中");
  await page.locator('.cm-md-table-col-handle[data-col="0"]').click();
  await page.waitForTimeout(100);
  const menuWhileEdit = await page.evaluate(() => {
    const m = document.querySelector(".cm-md-table-menu");
    return m ? { rect: m.getBoundingClientRect().toJSON(), kind: m.dataset.tableMenuKind } : null;
  });
  await page.click('[data-table-action="col-left"]');
  await page.waitForTimeout(220);
  const afterEditCol = await getDoc();
  const handlesAfterEditCol = await page.evaluate(() => ({
    col: document.querySelectorAll(".cm-md-table-col-handle").length,
    row: document.querySelectorAll(".cm-md-table-row-handle").length,
  }));
  const editThenHandleOk =
    afterEditCol.includes("|    | 编辑中 | b1 |") &&
    afterEditCol.includes("|    | a2 | b2 |") &&
    handlesAfterEditCol.col === 3 &&
    handlesAfterEditCol.row === 3 &&
    menuWhileEdit?.kind === "col" &&
    menuWhileEdit.rect.width > 0;

  // Esc 取消单元格编辑后握柄恢复
  await setDoc(["# T", "", "| A | B |", "| --- | --- |", "| a1 | b1 |", "", "尾"].join("\n"));
  const cancelPoint = await page.evaluate(() => {
    const td = document.querySelector('.cm-md-table td[data-row="1"][data-col="0"]');
    const r = td.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(cancelPoint.x, cancelPoint.y);
  await page.waitForTimeout(120);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const handlesAfterCancel = await page.evaluate(() => ({
    row: document.querySelectorAll(".cm-md-table-row-handle").length,
    col: document.querySelectorAll(".cm-md-table-col-handle").length,
  }));

  // 紧跟表格的普通文本行：列操作不能吞掉其内容
  await setDoc(["# T", "", "| A | B |", "| --- | --- |", "| a1 | b1 |", "尾部正文"].join("\n"));
  await page.locator('.cm-md-table-col-handle[data-col="0"]').click();
  await page.waitForTimeout(100);
  await page.click('[data-table-action="col-right"]');
  await page.waitForTimeout(200);
  const tailKept = (await getDoc()).includes("尾部正文");

  await page.click("#btn-reset");
  await page.waitForTimeout(200);

  report.tableHandles = {
    handles,
    colHandleOpacity,
    colMenu,
    afterColHandle,
    noOuterPreserved,
    rowHandleOpacity,
    rowMenuItems,
    afterRowHandle,
    menuWhileEdit,
    afterEditCol,
    handlesAfterEditCol,
    handlesAfterCancel,
    tailKept,
    checks: {
      handlesMounted: handles.col === 3 && handles.row === 2,
      colHandleRevealsOnHover: Number(colHandleOpacity) > 0.9,
      colMenuSpecific:
        colMenu.kind === "col" &&
        colMenu.items.join(",") ===
          "在左边插入一列,在右边插入一列,左移一列,右移一列,删除列,居左,居中,居右" &&
        colMenu.active === "居中",
      noOuterPipesPreserved: noOuterPreserved,
      rowHandleRevealsOnHover: Number(rowHandleOpacity) > 0.9,
      rowMenuSpecific:
        rowMenuItems.join(",") === "在上方插入一行,在下方插入一行,上移一行,下移一行,删除行",
      rowHandleInsertPreservesContent: rowHandleOk,
      editThenColHandle: editThenHandleOk,
      cancelRestoresHandles: handlesAfterCancel.row === 1 && handlesAfterCancel.col === 2,
      trailingParagraphKept: tailKept,
    },
  };
}

/* ================= 表格修复：空行高度 / 单元格编辑与格内撤销 / 整表删除 ================= */
{
  const setDoc = async (text) => {
    await page.evaluate((t) => {
      const v = window.__editor.view;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: t },
        selection: { anchor: 0 },
      });
    }, text);
    await page.waitForTimeout(420);
  };
  const getDoc = () => page.evaluate(() => window.__editor.view.state.doc.toString());

  await setDoc(["# T", "", "| A | B |", "| --- | --- |", "| a1 | b1 |", "", "尾部正文"].join("\n"));
  await page.locator('.cm-md-table-row-handle[data-row="1"]').click();
  await page.waitForTimeout(100);
  await page.click('[data-table-action="row-below"]');
  await page.waitForTimeout(220);
  const rowHeights = await page.evaluate(() =>
    [...document.querySelectorAll(".cm-md-table tr")].map((tr) =>
      Math.round(tr.getBoundingClientRect().height),
    ),
  );

  // 点击进入编辑：不再全选；输入追加、格内 Ctrl+Z 可回退，退格只删一个字符
  const cellPoint = await page.evaluate(() => {
    const td = document.querySelector('.cm-md-table td[data-row="1"][data-col="0"]');
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(cellPoint.x, cellPoint.y);
  await page.waitForTimeout(140);
  await page.keyboard.press("End");
  await page.keyboard.type("X");
  await page.waitForTimeout(60);
  const appendedText = await page.evaluate(
    () => document.querySelector(".cm-md-table-cell-editor")?.textContent,
  );
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(60);
  const afterOneBackspace = await page.evaluate(
    () => document.querySelector(".cm-md-table-cell-editor")?.textContent,
  );
  await page.keyboard.type("Y");
  await page.waitForTimeout(60);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(80);
  const afterInCellUndo = await page.evaluate(
    () => document.querySelector(".cm-md-table-cell-editor")?.textContent,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);

  // 右上角按钮改为红色垃圾箱：点击删除整张表格，Ctrl+Z 可恢复
  await page.locator(".cm-md-table-wrap").hover();
  await page.waitForTimeout(140);
  const deleteBtn = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-table-delete-btn");
    return {
      count: document.querySelectorAll(".cm-md-table-delete-btn").length,
      title: el?.getAttribute("title") ?? "",
      color: el ? getComputedStyle(el).color : "",
      toolsCount: document.querySelectorAll(".cm-md-table-tools-btn").length,
    };
  });
  await page.locator(".cm-md-table-delete-btn").click();
  await page.waitForTimeout(200);
  const afterDelete = await getDoc();
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(200);
  const afterDeleteUndo = await getDoc();

  report.tableFixes = {
    rowHeights,
    appendedText,
    afterOneBackspace,
    afterInCellUndo,
    deleteBtn,
    afterDelete,
    afterDeleteUndo,
    checks: {
      insertedRowHeightMatches:
        rowHeights.length === 3 && rowHeights.every((h) => Math.abs(h - rowHeights[0]) <= 1),
      clickDoesNotSelectAll: appendedText === "a1X",
      backspaceDeletesOneChar: afterOneBackspace === "a1",
      inCellUndoRestores: afterInCellUndo === "a1",
      deleteButtonIsRedTrash:
        deleteBtn.count === 1 &&
        deleteBtn.toolsCount === 1 &&
        deleteBtn.title === "删除整个表格" &&
        deleteBtn.color === "rgb(224, 108, 117)",
      deleteRemovesWholeTable:
        !afterDelete.includes("| A | B |") && afterDelete.includes("尾部正文"),
      deleteUndoRestoresTable:
        afterDeleteUndo.includes("| A | B |") && afterDeleteUndo.includes("| a1 | b1 |"),
    },
  };

  await page.click("#btn-reset");
  await page.waitForTimeout(200);
}

/* ================= 表格单元格编辑：单一 CodeMirror 历史栈 ================= */
{
  const setDoc = async (text) => {
    await page.evaluate((t) => {
      const v = window.__editor.view;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: t },
        selection: { anchor: 0 },
      });
    }, text);
    await page.waitForTimeout(450);
  };
  const getDoc = () => page.evaluate(() => window.__editor.view.state.doc.toString());
  const base = ["# T", "", "| A | B |", "| --- | --- |", "| a1 | b1 |", "", "尾部正文"].join("\n");
  await setDoc(base);
  const enterCell = async () => {
    const pt = await page.evaluate(() => {
      const td = document.querySelector('.cm-md-table td[data-row="1"][data-col="0"]');
      if (!td) return null;
      const r = td.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(140);
    await page.evaluate(() => {
      window.__editNode = document.querySelector(".cm-md-table-cell-editor");
    });
  };
  const editorState = () =>
    page.evaluate(() => ({
      doc: window.__editor.view.state.doc.toString(),
      editorText: document.querySelector(".cm-md-table-cell-editor")?.textContent ?? null,
      sameNode: window.__editNode === document.querySelector(".cm-md-table-cell-editor"),
      connected: window.__editNode?.isConnected ?? false,
      focused: document.activeElement === window.__editNode,
    }));

  // 输入即时写回文档；同一组连续输入一次撤销整组回退，且编辑框 DOM/焦点不重建
  await enterCell();
  await page.keyboard.press("End");
  await page.keyboard.type("XYZ");
  await page.waitForTimeout(90);
  const duringEdit = await editorState();
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(120);
  const afterUndo = await editorState();
  await page.keyboard.press("Control+y");
  await page.waitForTimeout(120);
  const afterRedo = await editorState();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(180);
  const afterCommit = await getDoc();
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(180);
  const afterCommitUndo = await getDoc();
  const tableCellText = () =>
    page.evaluate(
      () =>
        document.querySelector('.cm-md-table td[data-row="1"][data-col="0"]')?.textContent ?? null,
    );
  // 提交后撤销：表格 widget DOM 应随文档立刻重渲染（不能等点击单元格才刷新）
  const afterCommitUndoCell = await tableCellText();
  await page.keyboard.press("Control+y");
  await page.waitForTimeout(180);
  const afterCommitRedo = await getDoc();
  const afterCommitRedoCell = await tableCellText();

  // Esc 取消跨多组（>500ms 间隔）输入：全部回退到进入编辑前，不残留历史脏数据
  await setDoc(base);
  await enterCell();
  await page.keyboard.press("End");
  await page.keyboard.type("Q");
  await page.waitForTimeout(650);
  await page.keyboard.type("R");
  await page.waitForTimeout(90);
  const beforeEsc = await getDoc();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(220);
  const afterEsc = await getDoc();

  // 紧跟表格、无空行分隔且不带管道符的普通文本行：渲染为正文，不并入表格
  await setDoc(["| 姓名 | 年龄 |", "| --- | --- |", "| 张伟 | 28 |", "asdas"].join("\n"));
  const trailing = await page.evaluate(() => ({
    cells: [...document.querySelectorAll(".cm-md-table th, .cm-md-table td")].map(
      (c) => c.textContent?.trim() ?? "",
    ),
    lines: [...document.querySelectorAll(".cm-line")].map((l) => l.textContent ?? ""),
  }));

  report.tableSingleHistory = {
    duringEdit,
    afterUndo,
    afterRedo,
    afterCommit,
    afterCommitUndo,
    afterCommitUndoCell,
    afterCommitRedo,
    afterCommitRedoCell,
    beforeEsc,
    afterEsc,
    trailing,
    checks: {
      liveWritesDoc: duringEdit.doc.includes("| a1XYZ |"),
      keepsEditorDom:
        duringEdit.editorText === "a1XYZ" &&
        duringEdit.sameNode &&
        duringEdit.connected &&
        duringEdit.focused,
      groupUndoOnce: afterUndo.editorText === "a1" && afterUndo.doc.includes("| a1 |"),
      undoKeepsEditorAlive: afterUndo.sameNode && afterUndo.connected && afterUndo.focused,
      redoRestoresGroup: afterRedo.editorText === "a1XYZ",
      commitPersists: afterCommit.includes("| a1XYZ |"),
      undoAfterCommitReverts: afterCommitUndo.includes("| a1 |"),
      commitUndoRefreshesTable: afterCommitUndoCell === "a1",
      commitRedoRefreshesTable:
        afterCommitRedo.includes("| a1XYZ |") && afterCommitRedoCell === "a1XYZ",
      escRevertsMultiGroup: beforeEsc.includes("| a1QR |") && afterEsc === base,
      trailingParagraphNotInTable:
        !trailing.cells.includes("asdas") &&
        trailing.cells.includes("张伟") &&
        trailing.lines.some((t) => t.includes("asdas")),
    },
  };
  await page.click("#btn-reset");
  await page.waitForTimeout(200);
}

/* ================= 新增：图片 / 链接 / 代码复制 / 搜索 ================= */
await page.evaluate(() => {
  document.getElementById("settings-menu").hidden = true;
});
await page.click("#btn-reset");
await page.waitForTimeout(250);

report.image = await page.evaluate(() => {
  const img = document.querySelector(".cm-md-image");
  return {
    count: document.querySelectorAll(".cm-md-image").length,
    src: img?.getAttribute("src") ?? null,
    complete: img?.complete ?? false,
    naturalWidth: img?.naturalWidth ?? 0,
  };
});
const imgBox = await page.locator(".cm-md-image").first().boundingBox();
if (imgBox) {
  await page.mouse.click(imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2);
  await page.waitForTimeout(150);
}
report.imageClick = await page.evaluate(() => ({
  images: document.querySelectorAll(".cm-md-image").length,
  sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
    l.textContent.includes("!["),
  ),
}));
await page.click("#btn-reset");
await page.waitForTimeout(200);

await page.evaluate(() => {
  window.__copied = null;
  navigator.clipboard.writeText = async (t) => {
    window.__copied = t;
  };
});
await page.locator(".cm-md-copy-btn").first().click();
await page.waitForTimeout(150);
report.copyCode = await page.evaluate(() => ({
  copied: window.__copied?.includes("function greet") ?? false,
  label: document.querySelector(".cm-md-copy-btn")?.textContent,
}));

await page.evaluate(() => {
  window.__opened = [];
  window.open = (...args) => {
    window.__opened.push(args[0]);
    return null;
  };
});
await page.evaluate(() => {
  const v = window.__editor.view;
  v.scrollDOM.scrollTop = 0;
});
await page.waitForTimeout(250);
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
report.linkOpen = await page.evaluate(() => window.__opened);

await page.click("#btn-search");
await page.waitForTimeout(150);
report.searchPanel = await page.evaluate(() => {
  const panel = document.querySelector(".cm-panels");
  const s = panel ? getComputedStyle(panel) : null;
  return {
    exists: !!panel,
    bg: s?.backgroundColor ?? null,
    color: s?.color ?? null,
    hasInput: !!document.querySelector(".cm-textfield"),
  };
});
await page.evaluate(() => document.querySelector(".cm-search button[name='close']")?.click());
await page.waitForTimeout(100);

/* ================= 新增：输入手感（Enter/Tab/快捷键/格式边界） ================= */
const pressKeys = async (doc, cursor, keys) => {
  await page.evaluate(
    ({ doc, cursor }) => {
      const v = window.__editor.view;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: doc },
        selection: { anchor: cursor },
      });
      v.focus();
    },
    { doc, cursor },
  );
  for (const k of keys) await page.keyboard.press(k);
  return page.evaluate(() => window.__editor.view.state.doc.toString());
};

report.keymap = {
  ul: await pressKeys("- item", 6, ["Enter"]),
  ol: await pressKeys("1. one", 6, ["Enter"]),
  task: await pressKeys("- [x] done", 10, ["Enter"]),
  quote: await pressKeys("> quote", 7, ["Enter"]),
  exitEmpty: await pressKeys("- item\n- ", 9, ["Enter"]),
  codeEnter: await pressKeys("```md\n- item\n```", 12, ["Enter"]),
  tabIndent: await pressKeys("- item", 6, ["Tab"]),
  shiftTab: await pressKeys("  - item", 8, ["Shift+Tab"]),
};

await page.evaluate(() => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: "bold italic" },
    selection: { anchor: 0 },
  });
  v.focus();
});
await page.keyboard.press("Shift+End");
await page.keyboard.press("Control+b");
const boldOn = await page.evaluate(() => window.__editor.view.state.doc.toString());
await page.keyboard.press("Control+b");
const boldOff = await page.evaluate(() => window.__editor.view.state.doc.toString());
report.shortcuts = { boldOn, boldOff };

await page.evaluate(() => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: "a **bold** b" },
    selection: { anchor: 2, head: 10 },
  });
  v.focus();
});
await page.click('[data-format="bold"]');
report.unwrapSelection = await page.evaluate(() => window.__editor.view.state.doc.toString());

await page.evaluate(() => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: "one two" },
    selection: { anchor: 0 },
  });
  const ES = v.state.selection.constructor;
  v.dispatch({ selection: ES.create([ES.range(0, 3), ES.range(4, 7)], 0) });
  v.focus();
});
await page.click('[data-format="bold"]');
report.multiSelectionBold = await page.evaluate(() => window.__editor.view.state.doc.toString());

/* ================= 新增：文件闭环 ================= */
await page.click("#btn-reset");
await page.waitForTimeout(200);

await page.evaluate(() => {
  const v = window.__editor.view;
  v.dispatch({ changes: { from: 0, to: 0, insert: "DRAFT " } });
});
await page.waitForTimeout(400);
report.dirtyState = await page.evaluate(() => ({
  dirtyVisible: !document.getElementById("dirty-dot").hidden,
  titleHasDot: document.title.startsWith("• "),
  draftSaved: (
    JSON.parse(localStorage.getItem("mdviewer:draft:v1") || "{}").content || ""
  ).startsWith("DRAFT "),
}));

await page.click("#btn-reset");
await page.waitForTimeout(200);
await page.setInputFiles("#file-input", {
  name: "hello.md",
  mimeType: "text/markdown",
  buffer: Buffer.from("# Hello\n\n这是 **测试** 文件。\n"),
});
await page.waitForTimeout(350);
report.openFile = await page.evaluate(() => ({
  name: document.getElementById("doc-name").textContent,
  dirtyHidden: document.getElementById("dirty-dot").hidden,
  docStart: window.__editor.view.state.doc.toString().slice(0, 20),
  toast: document.getElementById("toast").hidden
    ? null
    : document.getElementById("toast").textContent,
}));

await page.evaluate(() => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: v.state.doc.length, to: v.state.doc.length, insert: "\n新增一行" },
  });
  window.__written = null;
  window.__pickerCalls = 0;
  window.showSaveFilePicker = async () => {
    window.__pickerCalls++;
    return {
      name: "hello.md",
      createWritable: async () => ({
        write: async (t) => {
          window.__written = t;
        },
        close: async () => {},
      }),
    };
  };
  v.focus();
});
await page.keyboard.press("Control+s");
await page.waitForTimeout(300);
report.saveFile = await page.evaluate(() => ({
  wroteNewLine: window.__written?.includes("新增一行") ?? false,
  pickerCalls: window.__pickerCalls,
  dirtyHidden: document.getElementById("dirty-dot").hidden,
  title: document.title,
}));
await page.evaluate(() => {
  window.__written = null;
});
await page.click("#btn-save");
await page.waitForTimeout(300);
report.saveReusesHandle = await page.evaluate(() => ({
  wrote: !!window.__written,
  pickerCalls: window.__pickerCalls,
}));

await page.evaluate(() => {
  window.__openClicked = 0;
  document.getElementById("file-input").click = () => {
    window.__openClicked++;
  };
});
await page.keyboard.press("Control+o");
await page.waitForTimeout(100);
report.ctrlOpen = await page.evaluate(() => window.__openClicked);

await page.evaluate(() => {
  const dt = new DataTransfer();
  dt.items.add(new File(["- 拖拽进来的文件\n"], "drop.md", { type: "text/markdown" }));
  const target = document.querySelector(".cm-editor");
  target.dispatchEvent(
    new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }),
  );
  target.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }),
  );
});
report.dropTarget = await page.evaluate(() =>
  document.querySelector(".cm-editor").classList.contains("drop-target"),
);
await page.evaluate(() => {
  const dt = new DataTransfer();
  dt.items.add(new File(["- 拖拽进来的文件\n"], "drop.md", { type: "text/markdown" }));
  const target = document.querySelector(".cm-editor");
  target.dispatchEvent(
    new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
  );
});
await page.waitForTimeout(350);
report.dropOpen = await page.evaluate(() => ({
  name: document.getElementById("doc-name").textContent,
  docStart: window.__editor.view.state.doc.toString().slice(0, 20),
}));

// 未保存修改 + 刷新恢复草稿
await page.evaluate(() => {
  const v = window.__editor.view;
  v.dispatch({
    changes: { from: v.state.doc.length, to: v.state.doc.length, insert: "\nDRAFT_MARK" },
  });
});
await page.waitForTimeout(400);
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(400);
report.draftRestore = await page.evaluate(() => ({
  name: document.getElementById("doc-name").textContent,
  dirtyVisible: !document.getElementById("dirty-dot").hidden,
  restored: window.__editor.view.state.doc.toString().includes("DRAFT_MARK"),
}));
await page.click("#btn-reset");
await page.waitForTimeout(200);

/* ================= 新增：独立 Web 粘贴 / 拖入图片（Blob 兜底 + 提示） ================= */
{
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgQIAHwQ2WQAAAABJRU5ErkJggg==";
  const beforeImages = await page.evaluate(() => document.querySelectorAll(".cm-md-image").length);
  await page.evaluate((b64) => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true });
    v.focus();
    const bin = atob(b64);
    const bytes = new Uint8Array([...bin].map((c) => c.charCodeAt(0)));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "shot.png", { type: "image/png" }));
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    window.__imagePastePrevented = false;
    document.querySelector(".cm-content").dispatchEvent(ev);
    window.__imagePastePrevented = ev.defaultPrevented;
  }, pngBase64);
  await page.waitForTimeout(250);
  const afterPaste = await page.evaluate(() => ({
    docHasBlob: /!\[\]\(blob:[^)]+\)/.test(window.__editor.view.state.doc.toString()),
    pastePrevented: window.__imagePastePrevented,
    toast: document.getElementById("toast").textContent,
    toastHidden: document.getElementById("toast").hidden,
  }));
  // 光标移开图片行，检查 Blob 图片在渲染态加载并显示
  await page.evaluate(() => {
    window.__editor.view.dispatch({ selection: { anchor: 0 } });
  });
  await page.waitForTimeout(350);
  const rendered = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll(".cm-md-image")];
    const last = imgs.at(-1);
    return {
      count: imgs.length,
      lastSrcIsBlob: (last?.getAttribute("src") ?? "").startsWith("blob:"),
      lastNaturalWidth: last?.naturalWidth ?? 0,
    };
  });

  // 拖入图片：插入到落点，不触发 FileManager 的「打开文件」
  const dropPoint = await page.evaluate(() => {
    const line =
      [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes("纯 Markdown 文本"),
      ) ?? document.querySelector(".cm-line");
    const r = line.getBoundingClientRect();
    return { x: r.left + 4, y: r.top + r.height / 2 };
  });
  const docBeforeDrop = await page.evaluate(() => window.__editor.view.state.doc.toString());
  await page.evaluate(({ x, y }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1, 2, 3])], "dropped.png", { type: "image/png" }));
    const target = document.querySelector(".cm-content");
    for (const type of ["dragenter", "dragover"]) {
      target.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
          clientX: x,
          clientY: y,
        }),
      );
    }
    target.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: x,
        clientY: y,
      }),
    );
  }, dropPoint);
  await page.waitForTimeout(250);
  report.standaloneImagePaste = {
    beforeImages,
    afterPaste,
    rendered,
    drop: await page.evaluate((beforeDoc) => {
      const doc = window.__editor.view.state.doc.toString();
      return {
        inserted: (doc.match(/!\[\]\(blob:/g) ?? []).length >= 2,
        notOpenedAsFile: document.getElementById("doc-name").textContent === "未命名.md",
        beforeLength: beforeDoc.length,
        afterLength: doc.length,
      };
    }, docBeforeDrop),
    errors,
  };
}

/* ================= 新增：独立 Web 公式渲染（样例 + 点击露源码） ================= */
{
  await page.click("#btn-reset");
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const v = window.__editor.view;
    const text = v.state.doc.toString();
    const line = v.state.doc.lineAt(text.indexOf("行内公式"));
    v.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
  });
  await page.waitForTimeout(1200);
  const sampleMath = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("行内公式"),
    );
    return {
      inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
      blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
      inlineWidgets: document.querySelectorAll(".cm-md-math-inline").length,
      blockWidgets: document.querySelectorAll(".cm-md-math-block").length,
      errors: document.querySelectorAll(".cm-md-math-error").length,
      lineKeepsCurrency: line?.textContent.includes("$5 和 $10") ?? false,
      lineKeepsInlineCode: line?.textContent.includes("$x$") ?? false,
    };
  });

  // 点击行内公式 → 露出源码
  const inlineBox = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-math-inline");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (inlineBox) await page.mouse.click(inlineBox.x, inlineBox.y);
  await page.waitForTimeout(300);
  const inlineReveal = await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    return {
      inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
      lineShowsRaw: line.text.includes("$E = mc^2$") || line.text.includes("$S = \\pi r^2$"),
      lineNumber: line.number,
    };
  });
  await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.doc.toString().indexOf("行内公式"));
    v.dispatch({ selection: { anchor: line.from } });
  });
  await page.waitForTimeout(300);
  const inlineRestored = await page.evaluate(() => ({
    inlineKatex: document.querySelectorAll(".cm-md-math-inline .katex").length,
  }));

  // 点击块级公式 → 源码显示在上方，渲染公式保留在下方；移走光标恢复纯渲染
  await page.evaluate(() => {
    document.querySelector(".cm-md-math-block")?.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(300);
  const blockBox = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-math-block");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (blockBox) await page.mouse.click(blockBox.x, blockBox.y);
  await page.waitForTimeout(450);
  const blockReveal = await page.evaluate(() => {
    const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("\\int_{-\\infty}"),
    );
    const widget = document.querySelector(".cm-md-math-block");
    const sr = sourceLine?.getBoundingClientRect();
    const wr = widget?.getBoundingClientRect();
    return {
      blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
      sourceVisible: !!sourceLine,
      activeRendered: !!widget?.querySelector(".katex"),
      sourceAboveWidget: !!sr && !!wr && sr.top < wr.top,
    };
  });
  await page.evaluate(() => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.doc.toString().indexOf("### 公式"));
    v.dispatch({ selection: { anchor: line.from } });
  });
  await page.waitForTimeout(450);
  const blockRestored = await page.evaluate(() => ({
    blockKatex: document.querySelectorAll(".cm-md-math-block .katex").length,
    sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("\\int_{-\\infty}"),
    ),
  }));

  report.standaloneMath = {
    sampleMath,
    inlineReveal,
    inlineRestored,
    blockReveal,
    blockRestored,
    errors,
  };
}

/* ================= 新增：公式里的 "*" 不被误判成强调标记 ================= */
await page.click("#btn-reset");
await page.waitForTimeout(300);
await page.evaluate(() => {
  const v = window.__editor.view;
  const line =
    "**公式卡**：$x^*=\\arg\\max_{x_i}p(x_i\\mid y_j)$；$p(x_i\\mid y_j)=\\dfrac{p(x_i)p(y_j\\mid x_i)}{p(y_j)}$；等概时 $x^*=\\arg\\max_{x_i}p(y_j\\mid x_i)$（ML）。";
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: line },
    selection: { anchor: 0 },
  });
});
await page.waitForTimeout(600);
report.mathEmphasis = await page.evaluate(() => {
  const line = document.querySelector(".cm-line");
  return {
    emCount: line.querySelectorAll(".cm-md-em").length,
    strongText: line.querySelector(".cm-md-strong")?.textContent ?? null,
    mathWidgets: document.querySelectorAll(".cm-md-math-inline").length,
    lineText: line.textContent,
  };
});

/* ================= 新增：独立 Web 锚点链接跳转 ================= */
{
  await page.click("#btn-reset");
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.__editor.view.scrollDOM.scrollTop = 0;
  });
  await page.waitForTimeout(250);
  const box = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".cm-md-link")].find((e) =>
      e.textContent.includes("为什么这样更快"),
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(350);
  const standaloneAnchorJump = await page.evaluate((clicked) => {
    const v = window.__editor.view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const expectedLine =
      v.state.doc
        .toString()
        .split("\n")
        .findIndex((t) => t === "## 为什么这样更快") + 1;
    return {
      clicked,
      line: line.number,
      expectedLine,
      lineText: line.text,
      scrolled: v.scrollDOM.scrollTop > 0,
      anchorWidgets: document.querySelectorAll(".cm-md-anchor").length,
      toastHidden: document.getElementById("toast").hidden,
    };
  }, !!box);
  report.standaloneAnchors = { standaloneAnchorJump, errors };
}

/* ================= 新增：独立 Web 代码块（语言菜单 / 行号示例） ================= */
{
  await page.click("#btn-reset");
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.doc.toString().indexOf("```ts");
    if (pos >= 0) v.scrollDOM.scrollTop = v.lineBlockAt(pos).top;
  });
  await page.waitForTimeout(350);
  const sampleBlocks = await page.evaluate(() => ({
    badges: [...document.querySelectorAll(".cm-md-lang-badge")].map((b) => ({
      text: b.textContent,
      lang: b.dataset.lang,
    })),
    numbered: [...document.querySelectorAll(".cm-line.cm-md-code-line")].map((l) => ({
      text: l.textContent,
      ln: l.dataset.ln,
    })),
    headers: document.querySelectorAll(".cm-md-code-head").length,
    tails: document.querySelectorAll(".cm-md-code-tail").length,
    fencesVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("```"),
    ),
    headerHeight:
      document.querySelector(".cm-md-code-head")?.getBoundingClientRect().height ?? null,
    toolsInHead: [...document.querySelectorAll(".cm-md-code-tools")].every(
      (t) => !!t.closest(".cm-md-code-head"),
    ),
    layering: (() => {
      const layer = document.querySelector(".cm-selectionLayer");
      const codeLine = document.querySelector(".cm-md-codeblock");
      return {
        selectionLayerZ: layer ? getComputedStyle(layer).zIndex : null,
        codeBeforeZ: codeLine ? getComputedStyle(codeLine, "::before").zIndex : null,
        codeBackground: codeLine ? getComputedStyle(codeLine).backgroundColor : null,
      };
    })(),
  }));

  // 点击第一个语言徽章打开菜单（先滚动到代码块区域，否则徽章在视口外点不到）
  await page.evaluate(() => {
    document.querySelector(".cm-md-lang-badge")?.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(300);
  const badgeBox = await page.evaluate(() => {
    const badge = document.querySelector(".cm-md-lang-badge");
    if (!badge) return null;
    const r = badge.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (badgeBox) await page.mouse.click(badgeBox.x, badgeBox.y);
  await page.waitForTimeout(200);
  const menu = await page.evaluate(() => {
    const el = document.querySelector(".cm-md-lang-menu");
    if (!el) return null;
    const items = [...el.querySelectorAll(".cm-md-lang-item")];
    return {
      visible: !el.hidden,
      itemCount: items.length,
      current: el.querySelector(".cm-md-lang-item.current")?.textContent,
      hasInput: !!el.querySelector(".cm-md-lang-input"),
    };
  });

  // 自由输入切换语言：只改围栏 info，且高亮跟随新语言
  if (menu) {
    await page.fill(".cm-md-lang-menu .cm-md-lang-input", "Rust");
    await page.press(".cm-md-lang-menu .cm-md-lang-input", "Enter");
  }
  await page.waitForTimeout(500);
  const switched = await page.evaluate(() => {
    const doc = window.__editor.view.state.doc.toString();
    const fence = doc.split("\n").find((l) => l.startsWith("```rust")) ?? null;
    const codeLine = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("function greet"),
    );
    return {
      fence,
      badge: document.querySelector(".cm-md-lang-badge")?.textContent ?? null,
      badgeLang: document.querySelector(".cm-md-lang-badge")?.dataset.lang ?? null,
      menuClosed: !document.querySelector(".cm-md-lang-menu"),
      highlightSpans: codeLine ? codeLine.querySelectorAll("span").length : -1,
    };
  });
  report.standaloneCodeBlocks = { sampleBlocks, menu, switched, errors };
  await page.click("#btn-reset");
  await page.waitForTimeout(250);
}

/* ================= 新增：独立 Web 内联 SVG 渲染与安全回退 ================= */
{
  await page.setViewportSize({ width: 1360, height: 1500 });
  await page.click("#btn-reset");
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    const pos = doc.indexOf("### SVG 图形");
    v.dispatch({ selection: { anchor: pos } });
    v.scrollDOM.scrollTop = Math.max(0, v.lineBlockAt(pos).top - 120);
  });
  await page.waitForFunction(
    () => {
      const rendered = document.querySelectorAll('.cm-md-svg-block[data-svg-rendered="true"]');
      const failed = document.querySelectorAll(".cm-md-svg-block.cm-md-svg-error");
      return rendered.length === 2 && failed.length === 1;
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(200);
  const sampleSvg = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".cm-md-svg-block")];
    const rendered = blocks.filter((b) => b.dataset.svgRendered === "true");
    const errors = blocks.filter((b) => b.classList.contains("cm-md-svg-error"));
    const infos = rendered.map((b) => {
      const sr = b.shadowRoot;
      const svg = sr?.querySelector("svg");
      const grad = sr?.querySelector("linearGradient");
      const rect = sr?.querySelector("svg > rect");
      return {
        gradId: grad?.getAttribute("id") ?? null,
        rectFill: rect?.getAttribute("fill") ?? null,
        width: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
        height: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
      };
    });
    return {
      renderedCount: rendered.length,
      errorCount: errors.length,
      errorText: errors[0]?.textContent.slice(0, 40) ?? null,
      gradIds: infos.map((i) => i.gradId),
      fillsMatch:
        infos.length === 2 && infos.every((i) => i.gradId && i.rectFill === `url(#${i.gradId})`),
      distinctIds: new Set(infos.map((i) => i.gradId)).size === infos.length,
      infos,
      xss: window.__mdSvgXss ?? null,
      htmlImages: document.querySelectorAll(".cm-md-image").length,
    };
  });

  const firstBox = await page.evaluate(() => {
    const b = document.querySelector(".cm-md-svg-rendered");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + 30 };
  });
  if (firstBox) await page.mouse.click(firstBox.x, firstBox.y);
  await page.waitForTimeout(400);
  const svgClick = await page.evaluate(() => {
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
      lineText: v.state.doc.lineAt(pos).text.slice(0, 60),
      renderedCount: document.querySelectorAll(".cm-md-svg-rendered").length,
      sourceVisible: !!sourceLine,
      activeRendered: activeWidget?.dataset.svgRendered === "true",
      codeAboveSvg: !!srcRect && !!widgetRect && srcRect.top < widgetRect.top,
    };
  });
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    const pos = doc.indexOf("### SVG 图形");
    v.dispatch({ selection: { anchor: pos } });
    v.scrollDOM.scrollTop = Math.max(0, v.lineBlockAt(pos).top - 120);
  });
  await page.waitForFunction(
    () => {
      const rendered = document.querySelectorAll('.cm-md-svg-block[data-svg-rendered="true"]');
      const failed = document.querySelectorAll(".cm-md-svg-block.cm-md-svg-error");
      return rendered.length === 2 && failed.length === 1;
    },
    null,
    { timeout: 15000 },
  );
  const svgRestored = await page.evaluate(() => ({
    renderedCount: document.querySelectorAll(".cm-md-svg-rendered").length,
    errorCount: document.querySelectorAll(".cm-md-svg-error").length,
  }));

  // 引用形式 SVG（Markdown 图片 / HTML <img>）：点击后源码在上方，图片继续渲染
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    const pos = doc.indexOf("### SVG 图形");
    v.dispatch({ selection: { anchor: pos } });
    v.scrollDOM.scrollTop = Math.max(0, v.lineBlockAt(pos).top - 120);
  });
  await page.waitForTimeout(500);
  const refSvgClick = await (async () => {
    const point = await page.evaluate(() => {
      const img = document.querySelector(".cm-md-image");
      if (!img) return null;
      const r = img.getBoundingClientRect();
      return { x: r.left + 40, y: r.top + 24 };
    });
    if (!point) return null;
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(400);
    return page.evaluate(() => {
      const sourceLine = [...document.querySelectorAll(".cm-line")].find((l) =>
        l.textContent.includes("![SVG 图片](/md-demo.svg)"),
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
        imageRendered: (img?.naturalWidth ?? 0) > 0,
        codeAboveImage: !!textRect && !!wrapRect && textRect.bottom <= wrapRect.top + 1,
        docUnchanged: window.__editor.view.state.doc
          .toString()
          .includes("![SVG 图片](/md-demo.svg)"),
      };
    });
  })();
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    const pos = doc.indexOf("### SVG 图形");
    v.dispatch({ selection: { anchor: pos } });
    v.scrollDOM.scrollTop = Math.max(0, v.lineBlockAt(pos).top - 120);
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".cm-md-image").length === 2 &&
      !document.querySelector(".cm-md-image-below"),
    null,
    { timeout: 15000 },
  );
  const refSvgRestored = await page.evaluate(() => ({
    imageCount: document.querySelectorAll(".cm-md-image").length,
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
  }));

  report.standaloneSvg = {
    sampleSvg,
    svgClick,
    svgRestored,
    refSvgClick,
    refSvgRestored,
    errors,
  };
  await page.click("#btn-reset");
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.waitForTimeout(200);
}

/* ================= 新增：独立 Web 引用位图与独立 HTML <img> 点击显隐 ================= */
{
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAATElEQVR4nO3PQQkAMAzAwEqsfzObiD2OQSACLnN2v264oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCxy47gvi15gjQ8AAAAABJRU5ErkJggg==";
  const dataUri = `data:image/png;base64,${pngBase64}`;
  const rasterDoc = [
    "# Raster 测试",
    "",
    `![位图](${dataUri})`,
    "",
    `<img src="${dataUri}" alt="HTML 位图">`,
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
  await page.waitForTimeout(300);
  const initial = await page.evaluate(() => ({
    imageCount: document.querySelectorAll(".cm-md-image").length,
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
    loaded: [...document.querySelectorAll(".cm-md-image")].every(
      (i) => i.naturalWidth === 64 && i.naturalHeight === 32,
    ),
  }));
  const inspectImageClick = async (kind) => {
    await page.evaluate(() => {
      window.__editor.view.dispatch({ selection: { anchor: 0 } });
    });
    await page.waitForTimeout(200);
    const clickPoint = await page.evaluate((kind) => {
      const img = [...document.querySelectorAll(".cm-md-image")].find((i) =>
        kind === "md" ? i.alt === "位图" : i.alt === "HTML 位图",
      );
      if (!img) return null;
      img.scrollIntoView({ block: "center" });
      const r = img.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, kind);
    if (!clickPoint) return null;
    await page.waitForTimeout(100);
    const freshPoint = await page.evaluate((kind) => {
      const img = [...document.querySelectorAll(".cm-md-image")].find((i) =>
        kind === "md" ? i.alt === "位图" : i.alt === "HTML 位图",
      );
      if (!img) return null;
      const r = img.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, kind);
    await page.mouse.click(freshPoint.x, freshPoint.y);
    await page.waitForTimeout(350);
    return page.evaluate((kind) => {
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
        docUnchanged: window.__editor.view.state.doc.toString().includes("Raster 测试"),
      };
    }, kind);
  };
  const mdImage = await inspectImageClick("md");
  // 点击下方继续渲染的位图，应保持编辑态
  const belowRect = await page.evaluate(() => {
    const img = document.querySelector(".cm-md-image-below img");
    if (!img) return null;
    const r = img.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (belowRect) await page.mouse.click(belowRect.x, belowRect.y);
  await page.waitForTimeout(250);
  const afterBelowClick = await page.evaluate(() => ({
    sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("![位图]"),
    ),
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
  }));
  const htmlImage = await inspectImageClick("html");
  await page.evaluate(() => {
    const v = window.__editor.view;
    v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf("尾部正文") } });
  });
  await page.waitForTimeout(300);
  const restored = await page.evaluate(() => ({
    imageCount: document.querySelectorAll(".cm-md-image").length,
    belowCount: document.querySelectorAll(".cm-md-image-below").length,
  }));
  report.standaloneImageBelow = {
    initial,
    mdImage,
    afterBelowClick,
    htmlImage,
    restored,
  };
  await page.click("#btn-reset");
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.waitForTimeout(200);
}

/* ================= 新增：独立 Web Mermaid 渲染与主题切换 ================= */
{
  await page.setViewportSize({ width: 1360, height: 1500 });
  await page.click("#btn-reset");
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("### Mermaid 图表") }, scrollIntoView: true });
  });
  await page.waitForFunction(
    () => {
      const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
      return (
        blocks.length >= 3 &&
        blocks.every(
          (b) => b.dataset.mermaidState === "rendered" || b.dataset.mermaidState === "error",
        )
      );
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);
  const sampleMermaid = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
    const rendered = blocks.filter((b) => b.dataset.mermaidState === "rendered");
    const err = blocks.find((b) => b.dataset.mermaidState === "error");
    return {
      blockCount: blocks.length,
      states: blocks.map((b) => b.dataset.mermaidState),
      renderedSvgs: rendered.filter((b) =>
        b.querySelector(".cm-md-mermaid-canvas")?.shadowRoot?.querySelector("svg"),
      ).length,
      hasFlowText: rendered.some((b) =>
        (b.querySelector(".cm-md-mermaid-canvas")?.shadowRoot?.textContent ?? "").includes(
          "Markdown 源码",
        ),
      ),
      hasSeqText: rendered.some((b) =>
        (b.querySelector(".cm-md-mermaid-canvas")?.shadowRoot?.textContent ?? "").includes("用户"),
      ),
      errorMessage: (err?.dataset.mermaidError ?? "").slice(0, 90),
      errorRawCode: err?.querySelector(".cm-md-mermaid-error-code")?.textContent ?? "",
      stats: window.__mdMermaidStats(),
      contentW: Math.round(document.querySelector(".cm-content").getBoundingClientRect().width),
      editorW: Math.round(document.getElementById("editor").getBoundingClientRect().width),
    };
  });

  await page.evaluate(() => {
    document.querySelector(".cm-md-mermaid-block")?.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(200);
  const graphPoint = await page.evaluate(() => {
    const b = document.querySelector(".cm-md-mermaid-block");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + Math.min(80, r.width / 2), y: r.top + Math.min(40, r.height / 2) };
  });
  if (graphPoint) await page.mouse.click(graphPoint.x, graphPoint.y);
  await page.waitForTimeout(450);
  const mermaidClick = await page.evaluate(() => {
    const v = window.__editor.view;
    const pos = v.state.selection.main.head;
    const below = document.querySelector(".cm-md-mermaid-block.cm-md-mermaid-below");
    const lastCodeLine = document.querySelector(".cm-md-code-last");
    const lastCodeRect = lastCodeLine?.getBoundingClientRect();
    const belowRect = below?.getBoundingClientRect();
    const mermaidHeads = [...document.querySelectorAll(".cm-md-code-head")].filter(
      (h) => h.querySelector(".cm-md-lang-badge")?.textContent === "mermaid",
    );
    return {
      lineText: v.state.doc.lineAt(pos).text,
      blockCount: document.querySelectorAll(".cm-md-mermaid-block").length,
      belowCount: document.querySelectorAll(".cm-md-mermaid-block.cm-md-mermaid-below").length,
      belowHasSvg: !!below
        ?.querySelector(".cm-md-mermaid-canvas")
        ?.shadowRoot?.querySelector("svg"),
      widgetBelowSource: !!lastCodeRect && !!belowRect && belowRect.top >= lastCodeRect.bottom - 1,
      codeHeads: mermaidHeads.length,
      badge: mermaidHeads[0]?.querySelector(".cm-md-lang-badge")?.textContent ?? null,
      headHeight: Math.round(mermaidHeads[0]?.getBoundingClientRect().height ?? 0),
      sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
        l.textContent.includes("A[Markdown 源码]"),
      ),
    };
  });

  await page.evaluate(() => {
    const v = window.__editor.view;
    const doc = v.state.doc.toString();
    v.dispatch({ selection: { anchor: doc.indexOf("### 公式") }, scrollIntoView: true });
  });
  await page.waitForFunction(
    () => {
      const blocks = [...document.querySelectorAll(".cm-md-mermaid-block")];
      return blocks.length >= 3 && blocks[0]?.dataset.mermaidState === "rendered";
    },
    null,
    { timeout: 8000 },
  );
  const mermaidRestored = await page.evaluate(() => ({
    blockCount: document.querySelectorAll(".cm-md-mermaid-block").length,
    states: [...document.querySelectorAll(".cm-md-mermaid-block")].map(
      (b) => b.dataset.mermaidState,
    ),
    belowCount: document.querySelectorAll(".cm-md-mermaid-block.cm-md-mermaid-below").length,
    codeHeads: [...document.querySelectorAll(".cm-md-code-head")].filter(
      (h) => h.querySelector(".cm-md-lang-badge")?.textContent === "mermaid",
    ).length,
    sourceVisible: [...document.querySelectorAll(".cm-line")].some((l) =>
      l.textContent.includes("A[Markdown 源码]"),
    ),
  }));

  // 主题跟随 prefers-color-scheme：亮 → 暗切换后缓存失效并重新渲染
  const readTheme = () =>
    page.evaluate(() => {
      const b = [...document.querySelectorAll(".cm-md-mermaid-block")].find(
        (x) => x.dataset.mermaidState === "rendered",
      );
      const sr = b?.querySelector(".cm-md-mermaid-canvas")?.shadowRoot;
      const svg = sr?.querySelector("svg");
      const rects = [...(sr?.querySelectorAll("rect") ?? [])].slice(0, 4);
      return {
        mode: b?.dataset.mermaidTheme ?? null,
        fills: rects.map((r) => getComputedStyle(r).fill),
        style: (svg?.getAttribute("style") ?? "").slice(0, 320),
        stats: window.__mdMermaidStats(),
      };
    });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(1100);
  const lightTheme = await readTheme();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(1300);
  const darkTheme = await readTheme();
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(900);
  const themeSwitch = {
    light: lightTheme,
    dark: darkTheme,
    changed:
      lightTheme.mode === "light" &&
      darkTheme.mode === "dark" &&
      lightTheme.style !== darkTheme.style &&
      lightTheme.fills.join("|") !== darkTheme.fills.join("|"),
    rerendered: darkTheme.stats.renders > lightTheme.stats.renders,
  };

  report.standaloneMermaid = { sampleMermaid, mermaidClick, mermaidRestored, themeSwitch, errors };
  await page.click("#btn-reset");
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.waitForTimeout(200);
}

/* ================= 新增：独立 Web 图形放大预览窗口 ================= */
{
  await page.setViewportSize({ width: 1360, height: 1100 });
  await page.click("#btn-reset");
  await page.waitForTimeout(250);
  const previewDoc = [
    "# 预览窗口测试",
    "",
    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120"><rect x="10" y="10" width="280" height="100" fill="#4f8cff"/><text x="150" y="65" text-anchor="middle" fill="#ffffff" font-size="20">SVG 预览</text></svg>',
    "",
    "![SVG 引用](md-demo.svg)",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[预览窗口] --> B[放大查看]",
    "```",
    "",
    "尾部正文",
  ].join("\n");
  await page.evaluate((text) => {
    const v = window.__editor.view;
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: text },
      selection: { anchor: 0 },
    });
  }, previewDoc);
  await page.waitForFunction(
    () => {
      const m = document.querySelector(".cm-md-mermaid-block");
      return (
        !!document.querySelector(".cm-md-svg-rendered") &&
        m?.dataset.mermaidState === "rendered" &&
        document.querySelectorAll(".cm-md-image-wrap > .cm-md-preview-btn").length > 0
      );
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);
  const readPreview = () =>
    page.evaluate(() => {
      const root = document.querySelector(".md-preview-backdrop[data-preview-root]");
      if (!root) return null;
      const sr = root.querySelector(".md-preview-graphic")?.shadowRoot;
      return {
        kind: root.dataset.previewKind ?? null,
        zoom: root.querySelector(".md-preview-zoom")?.textContent ?? "",
        transform: root.querySelector(".md-preview-stage")?.style.transform ?? "",
        hasSvg: !!sr?.querySelector("svg"),
        hasImg: !!sr?.querySelector("img"),
        title: root.querySelector(".md-preview-title")?.textContent ?? "",
      };
    });

  const mermaidBlock = page.locator(".cm-md-mermaid-block").first();
  await mermaidBlock.hover();
  await page.waitForTimeout(150);
  await mermaidBlock.locator(":scope > .cm-md-preview-btn").click();
  await page.waitForTimeout(250);
  const mermaidOpen = await readPreview();
  await page.click('[data-preview-action="zoom-in"]');
  await page.waitForTimeout(120);
  const mermaidZoom = await readPreview();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  const svgOuter = page.locator(".cm-md-svg-outer").first();
  await svgOuter.scrollIntoViewIfNeeded();
  await svgOuter.hover();
  await page.waitForTimeout(150);
  await svgOuter.locator(":scope > .cm-md-preview-btn").click();
  await page.waitForTimeout(250);
  const svgOpen = await readPreview();
  await page.click('[data-preview-action="actual"]');
  await page.waitForTimeout(120);
  const svgActual = await readPreview();
  await page.click('[data-preview-action="fit"]');
  await page.waitForTimeout(120);
  const svgFit = await readPreview();
  await page.click('[data-preview-action="close"]');
  await page.waitForTimeout(150);

  const imageWrap = page
    .locator(".cm-md-image-wrap", { has: page.locator('img[src*=".svg"]') })
    .first();
  await imageWrap.scrollIntoViewIfNeeded();
  await imageWrap.hover();
  await page.waitForTimeout(150);
  await imageWrap.locator(":scope > .cm-md-preview-btn").click();
  await page.waitForTimeout(300);
  const imageOpen = await readPreview();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const closed = await page.evaluate(() => !document.querySelector(".md-preview-backdrop"));

  report.standalonePreview = {
    mermaidOpen,
    mermaidZoom,
    svgOpen,
    svgActual,
    svgFit,
    imageOpen,
    closed,
    errors,
    checks: {
      mermaidOpened: mermaidOpen?.kind === "mermaid" && mermaidOpen?.hasSvg === true,
      mermaidZoomed:
        Number.parseFloat(mermaidZoom?.zoom ?? "0") > Number.parseFloat(mermaidOpen?.zoom ?? "0"),
      svgOpened: svgOpen?.kind === "svg" && svgOpen?.hasSvg === true,
      svgActual100: svgActual?.zoom === "100%",
      svgFitRestored: svgFit?.zoom === svgOpen?.zoom,
      imageOpened: imageOpen?.kind === "image" && imageOpen?.hasImg === true,
      closed,
    },
  };
  await page.click("#btn-reset");
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.waitForTimeout(200);
}

/* ================= 独立 Web：多行公式边界写法 ================= */
{
  const variantPage = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const variantErrors = [];
  variantPage.on("pageerror", (e) => variantErrors.push("PAGEERROR: " + e.message));
  variantPage.on("console", (m) => {
    if (m.type() === "error") variantErrors.push("CONSOLE: " + m.text());
  });
  await variantPage.goto(URL, { waitUntil: "networkidle" });
  const variants = {};
  for (const [name, text] of Object.entries({
    blankLines: "$$\n\na = b\n\n$$",
    blankBetween: "$$\na = b\n\nc = d\n$$",
    closeWithTag: "$$\na = b\n$$ \\tag{1}",
    closeInline: "$$\na = b $$ \\tag{1}",
    textWithCircledDigit:
      "$$\n\nT_s=\\frac{1}{R_B}=\\frac{1}{2000}=0.5\\ \\text{ms}\\qquad\\text{公式①}\n\n$$",
    closeWithPunctuation: "$$\na = b\n$$。",
    closeWithProse: "$$\na = b\n$$ 后续正文",
    singleLinePeriod: "$$a = b$$。",
    singleLineProse: "$$E = mc^2$$ 这是正文，不应进入公式",
    invisibleChars: "$$\nA\u200b = \\, B\u00a0+\u3000C\n$$",
    userCoaxFormula:
      "$$U=\\displaystyle\\int_a^b E_r\\,dr=\\frac{\\lambda}{2\\pi\\varepsilon_0}\\ln\\frac ba\\Rightarrow\n" +
      "\\boxed{E_r=\\frac{U}{r\\ln(b/a)}},\\ D_r=\\frac{\\varepsilon_0 U}{r\\ln(b/a)}$$。",
    quoted: "> $$\n> a = b\n> $$",
    unclosed: "$$\na = b\n\n正文\n\n# 下一节\n",
  })) {
    await variantPage.evaluate((doc) => {
      const v = window.__editor.view;
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: doc },
        selection: { anchor: 0 },
      });
    }, text);
    await variantPage.waitForTimeout(300);
    variants[name] = await variantPage.evaluate(() => ({
      blocks: document.querySelectorAll(".cm-md-math-block").length,
      katex: document.querySelectorAll(".cm-md-math-block .katex").length,
      errors: document.querySelectorAll(".cm-md-math-error").length,
      suffix: document.querySelector(".cm-md-math-suffix")?.textContent ?? "",
    }));
  }
  report.standaloneMathVariants = { variants, errors: variantErrors };
  await variantPage.close();
}

/* ================= 独立 Web：行内 HTML 标签（<sub>/<sup>）渲染 ================= */
{
  const htmlPage = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const htmlErrors = [];
  htmlPage.on("pageerror", (e) => htmlErrors.push("PAGEERROR: " + e.message));
  htmlPage.on("console", (m) => {
    if (m.type() === "error") htmlErrors.push("CONSOLE: " + m.text());
  });
  await htmlPage.goto(URL, { waitUntil: "networkidle" });
  const doc = [
    "# 说明",
    "",
    "图中 (a) <sub>矩形特性</sub>；(b) <sup>宽三角形</sup>",
    "",
    "水分子 H<sub>2</sub>O，未闭合 <sub>坏标签",
  ].join("\n");
  await htmlPage.evaluate((text) => {
    const v = window.__editor.view;
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: text },
      selection: { anchor: 0 },
    });
  }, doc);
  await htmlPage.waitForTimeout(350);
  // 非编辑态：标签字面量应隐藏，内容带语义 class
  report.inlineHtml = await htmlPage.evaluate(() => {
    const subSpans = [...document.querySelectorAll(".cm-md-sub")].map((e) => e.textContent);
    const supSpans = [...document.querySelectorAll(".cm-md-sup")].map((e) => e.textContent);
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("矩形"),
    );
    return {
      subSpans,
      supSpans,
      lineText: line?.textContent ?? "",
      rawTagVisible: (line?.textContent ?? "").includes("<sub>"),
    };
  });
  // 光标进入所在段落：露出源码
  await htmlPage.evaluate(() => {
    const v = window.__editor.view;
    const idx = v.state.doc.toString().indexOf("矩形特性");
    v.dispatch({ selection: { anchor: idx } });
  });
  await htmlPage.waitForTimeout(250);
  report.inlineHtml.active = await htmlPage.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((l) =>
      l.textContent.includes("矩形"),
    );
    return {
      rawTagVisible: (line?.textContent ?? "").includes("<sub>"),
      sourceMark: line?.querySelector(".cm-md-source") !== null,
    };
  });
  report.inlineHtml.errors = htmlErrors;
  await htmlPage.close();
}

const { check, eq, deepEq, finish } = createChecks();
const r = report;
const allTrue = (obj) => Object.values(obj).every(Boolean);

check("无页面错误", errors.length === 0, errors.join("\n"));

// 初始布局与主题
eq("初始大纲宽度", r.layout.sidebarWidth, 288);
check(
  "界面配色",
  r.layout.sidebarBg === "rgb(240, 240, 241)" && r.layout.editorBg === "rgb(250, 250, 250)",
);
check("工具栏高度与图标数", r.layout.toolbarHeight === 44 && r.layout.toolbarIcons === 26);
check(
  "初始文档与大纲",
  r.layout.firstLine.includes("Live Preview") &&
    r.layout.bulletCount >= 2 &&
    r.layout.treeRows === 11 &&
    r.layout.activeRow === "Live Preview 演示",
);
check(
  "任务列表复选框样式",
  r.layout.checkboxStyle?.appearance === "none" &&
    r.layout.checkboxStyle?.bg === "rgb(64, 120, 242)",
);

// 左侧块手柄已移除，大纲正常
check("块手柄已移除", r.handle.removed === true);
check(
  "大纲折叠",
  r.outlineCollapse.ok && r.outlineCollapse.afterHidden === r.outlineCollapse.beforeHidden + 1,
);
deepEq("大纲跳转", r.outlineJump, { active: "行内元素", cursorLine: 11 });
check("加粗与撤销", r.bold === true && r.undo === true);

// 源码 / 实时模式与布局面板
check(
  "源码模式隐藏渲染",
  r.sourceMode.sourceActive && r.sourceMode.headings === 0 && r.sourceMode.tables === 0,
);
check(
  "实时模式渲染",
  r.liveMode.headings === 5 &&
    r.liveMode.tables === 0 &&
    r.liveMode.fences === 0 &&
    r.liveMode.langBadges.join(",") === "ts,json",
);
check("布局面板打开", r.menuOpen === true);

// 表格内联渲染与交互
check(
  "表格内联渲染",
  r.tableEnhance.inline.tables === 1 &&
    r.tableEnhance.inline.katex === 3 &&
    r.tableEnhance.inline.mathErrors === 0 &&
    r.tableEnhance.inline.strong === 1 &&
    r.tableEnhance.inline.em === 1 &&
    r.tableEnhance.inline.code === 1 &&
    r.tableEnhance.inline.del === 1 &&
    r.tableEnhance.inline.links[0]?.href === "https://example.com" &&
    r.tableEnhance.inline.aligns.join(",") === "left,center,right" &&
    r.tableEnhance.inline.tools === 1,
);
check(
  "表格交互",
  r.tableEnhance.mathRendered &&
    r.tableEnhance.clickEditsInPlace &&
    r.tableEnhance.tabMovesEditor &&
    r.tableEnhance.commitWritesSource &&
    r.tableEnhance.commandDuringEdit &&
    r.tableEnhance.sourceModeShowsMarkdown &&
    r.tableEnhance.colAdded &&
    r.tableEnhance.alignedCenter &&
    r.tableEnhance.colDeleted &&
    r.tableEnhance.rowDeleted &&
    r.tableEnhance.undoRestored &&
    r.tableEnhance.restored.tables === 1,
);

// 表格握柄
check(
  "表格握柄挂载与悬停",
  r.tableHandles.handles.col === 3 &&
    r.tableHandles.handles.row === 2 &&
    r.tableHandles.colHandleOpacity === "1" &&
    r.tableHandles.rowHandleOpacity === "1",
);
deepEq("列菜单项", r.tableHandles.colMenu.items, [
  "在左边插入一列",
  "在右边插入一列",
  "左移一列",
  "右移一列",
  "删除列",
  "居左",
  "居中",
  "居右",
]);
eq("列菜单当前对齐", r.tableHandles.colMenu.active, "居中");
eq(
  "列柄插入 Markdown",
  r.tableHandles.afterColHandle,
  "# 表格握柄\n\n| 名称 | 值 |    | 备注 |\n| --- | :---: | --- | --- |\n| A | a |    | x |\n| B | b |    | y |\n\n尾部正文",
);
deepEq("行菜单项", r.tableHandles.rowMenuItems, [
  "在上方插入一行",
  "在下方插入一行",
  "上移一行",
  "下移一行",
  "删除行",
]);
eq(
  "行柄插入 Markdown",
  r.tableHandles.afterRowHandle,
  "# 表格握柄\n\n| A | B |\n| --- | --- |\n| a1 | b1 |\n|    |    |\n| a2 | b2 |\n\n尾部正文",
);
eq(
  "编辑态插入列",
  r.tableHandles.afterEditCol,
  "# 表格握柄\n\n|    | A | B |\n| --- | --- | --- |\n|    | 编辑中 | b1 |\n|    |    |    |\n|    | a2 | b2 |\n\n尾部正文",
);
check(
  "表格握柄断言",
  allTrue(r.tableHandles.checks) &&
    r.tableHandles.menuWhileEdit?.kind === "col" &&
    r.tableHandles.menuWhileEdit?.rect?.width > 0,
  JSON.stringify(r.tableHandles.checks),
);
check(
  "表格修复（空行高度 / 单元格编辑 / 整表删除）",
  allTrue(r.tableFixes.checks),
  JSON.stringify(r.tableFixes.checks),
);
check(
  "表格单元格单一撤销栈",
  allTrue(r.tableSingleHistory.checks),
  JSON.stringify(r.tableSingleHistory),
);

// 图片、复制、外链、搜索
check("图片加载", r.image.count === 1 && r.image.complete && r.image.naturalWidth === 640);
check("点击图片显示源码", r.imageClick.images === 1 && r.imageClick.sourceVisible === true);
check("复制代码块", r.copyCode.copied === true && r.copyCode.label === "已复制");
deepEq("点击外链", r.linkOpen, ["https://example.com"]);
check(
  "搜索面板样式",
  r.searchPanel.exists &&
    r.searchPanel.bg === "rgb(240, 240, 241)" &&
    r.searchPanel.color === "rgb(56, 58, 66)" &&
    r.searchPanel.hasInput,
);

// 快捷键与编辑辅助
deepEq("快捷键映射", r.keymap, {
  ul: "- item\n- ",
  ol: "1. one\n2. ",
  task: "- [x] done\n- [ ] ",
  quote: "> quote\n> ",
  exitEmpty: "- item\n",
  codeEnter: "```md\n- item\n\n```",
  tabIndent: "  - item",
  shiftTab: "- item",
});
check(
  "加粗快捷键切换",
  r.shortcuts.boldOn === "**bold italic**" && r.shortcuts.boldOff === "bold italic",
);
eq("选中内容取消包裹", r.unwrapSelection, "a bold b");
eq("多光标加粗", r.multiSelectionBold, "**one** **two**");

// 文件管理
check(
  "脏状态提示",
  r.dirtyState.dirtyVisible && r.dirtyState.titleHasDot && r.dirtyState.draftSaved,
);
check(
  "打开文件",
  r.openFile.name === "hello.md" &&
    r.openFile.dirtyHidden === true &&
    r.openFile.docStart.startsWith("# Hello") &&
    r.openFile.toast === "已打开 hello.md",
);
check(
  "保存文件",
  r.saveFile.wroteNewLine === true &&
    r.saveFile.pickerCalls === 1 &&
    r.saveFile.dirtyHidden === true &&
    r.saveFile.title === "hello.md — Markdown Live Preview",
);
check("保存复用句柄", r.saveReusesHandle.wrote === true && r.saveReusesHandle.pickerCalls === 1);
eq("Ctrl+O 打开文件", r.ctrlOpen, 1);
check("拖拽目标", r.dropTarget === true);
eq("拖拽打开文件", r.dropOpen.name, "drop.md");
check(
  "草稿恢复",
  r.draftRestore.name === "drop.md" &&
    r.draftRestore.dirtyVisible === true &&
    r.draftRestore.restored === true,
);

// 独立 Web：图片粘贴与拖拽
check(
  "独立 Web 粘贴图片",
  r.standaloneImagePaste.beforeImages === 1 &&
    r.standaloneImagePaste.afterPaste.docHasBlob &&
    r.standaloneImagePaste.afterPaste.pastePrevented &&
    r.standaloneImagePaste.afterPaste.toast.includes("独立 Web") &&
    r.standaloneImagePaste.rendered.count === 1 &&
    r.standaloneImagePaste.rendered.lastSrcIsBlob &&
    r.standaloneImagePaste.rendered.lastNaturalWidth === 1 &&
    r.standaloneImagePaste.drop.inserted &&
    r.standaloneImagePaste.drop.notOpenedAsFile,
);
check(
  "独立 Web 粘贴图片无报错",
  r.standaloneImagePaste.errors.length === 0,
  r.standaloneImagePaste.errors.join("\n"),
);

// 公式里的 "*" 不被误判成强调标记
check(
  "公式内的 * 不误判为强调",
  r.mathEmphasis.emCount === 0 &&
    r.mathEmphasis.strongText === "公式卡" &&
    r.mathEmphasis.mathWidgets === 3,
  JSON.stringify(r.mathEmphasis),
);

// 独立 Web：公式
check(
  "独立 Web 示例公式",
  r.standaloneMath.sampleMath.inlineKatex === 2 &&
    r.standaloneMath.sampleMath.blockKatex === 2 &&
    r.standaloneMath.sampleMath.inlineWidgets === 2 &&
    r.standaloneMath.sampleMath.blockWidgets === 2 &&
    r.standaloneMath.sampleMath.errors === 0 &&
    r.standaloneMath.sampleMath.lineKeepsCurrency &&
    r.standaloneMath.sampleMath.lineKeepsInlineCode,
);
check(
  "独立 Web 行内公式显隐",
  r.standaloneMath.inlineReveal.inlineKatex === 2 &&
    r.standaloneMath.inlineReveal.lineShowsRaw &&
    r.standaloneMath.inlineReveal.lineNumber === 124 &&
    r.standaloneMath.inlineRestored.inlineKatex === 2,
);
check(
  "独立 Web 块级公式显隐",
  r.standaloneMath.blockReveal.blockKatex === 2 &&
    r.standaloneMath.blockReveal.sourceVisible &&
    r.standaloneMath.blockReveal.activeRendered &&
    r.standaloneMath.blockReveal.sourceAboveWidget &&
    r.standaloneMath.blockRestored.blockKatex === 2 &&
    r.standaloneMath.blockRestored.sourceVisible === false,
);
check(
  "独立 Web 公式无报错",
  r.standaloneMath.errors.length === 0,
  r.standaloneMath.errors.join("\n"),
);

// 独立 Web：锚点
check(
  "独立 Web 锚点跳转",
  r.standaloneAnchors.standaloneAnchorJump.clicked &&
    r.standaloneAnchors.standaloneAnchorJump.line ===
      r.standaloneAnchors.standaloneAnchorJump.expectedLine &&
    r.standaloneAnchors.standaloneAnchorJump.lineText === "## 为什么这样更快" &&
    r.standaloneAnchors.standaloneAnchorJump.scrolled &&
    r.standaloneAnchors.standaloneAnchorJump.anchorWidgets === 3 &&
    r.standaloneAnchors.standaloneAnchorJump.toastHidden,
);
check(
  "独立 Web 锚点无报错",
  r.standaloneAnchors.errors.length === 0,
  r.standaloneAnchors.errors.join("\n"),
);

// 独立 Web：代码块
check(
  "独立 Web 代码块示例",
  JSON.stringify(r.standaloneCodeBlocks.sampleBlocks.badges) ===
    JSON.stringify([
      { text: "ts", lang: "ts" },
      { text: "json", lang: "json" },
    ]) &&
    r.standaloneCodeBlocks.sampleBlocks.numbered.length === 4 &&
    r.standaloneCodeBlocks.sampleBlocks.headers === 2 &&
    r.standaloneCodeBlocks.sampleBlocks.tails === 2 &&
    r.standaloneCodeBlocks.sampleBlocks.fencesVisible === false &&
    r.standaloneCodeBlocks.sampleBlocks.headerHeight === 28 &&
    r.standaloneCodeBlocks.sampleBlocks.toolsInHead &&
    r.standaloneCodeBlocks.sampleBlocks.layering.selectionLayerZ === "-2" &&
    r.standaloneCodeBlocks.sampleBlocks.layering.codeBeforeZ === "-3",
  JSON.stringify(r.standaloneCodeBlocks.sampleBlocks),
);
check(
  "独立 Web 语言菜单",
  r.standaloneCodeBlocks.menu.visible &&
    r.standaloneCodeBlocks.menu.itemCount > 0 &&
    r.standaloneCodeBlocks.menu.current === "TypeScript" &&
    r.standaloneCodeBlocks.menu.hasInput,
);
check(
  "独立 Web 切换语言",
  r.standaloneCodeBlocks.switched.fence === "```rust" &&
    r.standaloneCodeBlocks.switched.badge === "rust" &&
    r.standaloneCodeBlocks.switched.badgeLang === "rust" &&
    r.standaloneCodeBlocks.switched.menuClosed &&
    r.standaloneCodeBlocks.switched.highlightSpans > 0,
);
check(
  "独立 Web 代码块无报错",
  r.standaloneCodeBlocks.errors.length === 0,
  r.standaloneCodeBlocks.errors.join("\n"),
);

// 独立 Web：SVG
check(
  "独立 Web SVG 渲染与隔离",
  r.standaloneSvg.sampleSvg.renderedCount === 2 &&
    r.standaloneSvg.sampleSvg.errorCount === 1 &&
    r.standaloneSvg.sampleSvg.fillsMatch &&
    r.standaloneSvg.sampleSvg.distinctIds &&
    r.standaloneSvg.sampleSvg.xss === null &&
    r.standaloneSvg.sampleSvg.htmlImages >= 2,
  JSON.stringify(r.standaloneSvg.sampleSvg),
);
check(
  "独立 Web SVG 点击显隐",
  r.standaloneSvg.svgClick.lineText.includes("<svg xmlns") &&
    r.standaloneSvg.svgClick.renderedCount === 2 &&
    r.standaloneSvg.svgClick.sourceVisible &&
    r.standaloneSvg.svgClick.activeRendered &&
    r.standaloneSvg.svgClick.codeAboveSvg &&
    r.standaloneSvg.svgRestored.renderedCount === 2 &&
    r.standaloneSvg.svgRestored.errorCount === 1,
);
check(
  "独立 Web 引用 SVG",
  r.standaloneSvg.refSvgClick.sourceVisible &&
    r.standaloneSvg.refSvgClick.belowCount === 1 &&
    r.standaloneSvg.refSvgClick.imageCount >= 2 &&
    r.standaloneSvg.refSvgClick.imageRendered &&
    r.standaloneSvg.refSvgClick.codeAboveImage &&
    r.standaloneSvg.refSvgClick.docUnchanged &&
    r.standaloneSvg.refSvgRestored.imageCount >= 2 &&
    r.standaloneSvg.refSvgRestored.belowCount === 0,
);
check(
  "独立 Web SVG 无报错",
  r.standaloneSvg.errors.length === 0,
  r.standaloneSvg.errors.join("\n"),
);
check(
  "独立 Web 引用位图与 HTML img 点击显隐",
  r.standaloneImageBelow.initial.imageCount === 2 &&
    r.standaloneImageBelow.initial.belowCount === 0 &&
    r.standaloneImageBelow.initial.loaded &&
    r.standaloneImageBelow.mdImage.sourceVisible &&
    r.standaloneImageBelow.mdImage.belowCount === 1 &&
    r.standaloneImageBelow.mdImage.imageCount === 2 &&
    r.standaloneImageBelow.mdImage.imageRendered &&
    r.standaloneImageBelow.mdImage.codeAboveImage &&
    r.standaloneImageBelow.mdImage.docUnchanged &&
    r.standaloneImageBelow.afterBelowClick.sourceVisible &&
    r.standaloneImageBelow.afterBelowClick.belowCount === 1 &&
    r.standaloneImageBelow.htmlImage.sourceVisible &&
    r.standaloneImageBelow.htmlImage.belowCount === 1 &&
    r.standaloneImageBelow.htmlImage.imageCount === 2 &&
    r.standaloneImageBelow.htmlImage.imageRendered &&
    r.standaloneImageBelow.htmlImage.codeAboveImage &&
    r.standaloneImageBelow.htmlImage.docUnchanged &&
    r.standaloneImageBelow.restored.imageCount === 2 &&
    r.standaloneImageBelow.restored.belowCount === 0,
  JSON.stringify(r.standaloneImageBelow),
);

// 独立 Web：Mermaid
check(
  "独立 Web Mermaid 渲染",
  r.standaloneMermaid.sampleMermaid.blockCount === 3 &&
    r.standaloneMermaid.sampleMermaid.states.join(",") === "rendered,rendered,error" &&
    r.standaloneMermaid.sampleMermaid.renderedSvgs === 2 &&
    r.standaloneMermaid.sampleMermaid.hasFlowText &&
    r.standaloneMermaid.sampleMermaid.hasSeqText &&
    r.standaloneMermaid.sampleMermaid.errorMessage.includes("Expected a node id") &&
    r.standaloneMermaid.sampleMermaid.errorRawCode.includes("A --> --> B") &&
    r.standaloneMermaid.sampleMermaid.contentW === r.standaloneMermaid.sampleMermaid.editorW,
);
check(
  "独立 Web Mermaid 点击显隐",
  r.standaloneMermaid.mermaidClick.lineText === "flowchart LR" &&
    r.standaloneMermaid.mermaidClick.blockCount === 3 &&
    r.standaloneMermaid.mermaidClick.belowCount === 1 &&
    r.standaloneMermaid.mermaidClick.belowHasSvg &&
    r.standaloneMermaid.mermaidClick.widgetBelowSource &&
    r.standaloneMermaid.mermaidClick.codeHeads === 1 &&
    r.standaloneMermaid.mermaidClick.badge === "mermaid" &&
    r.standaloneMermaid.mermaidClick.headHeight === 28 &&
    r.standaloneMermaid.mermaidClick.sourceVisible &&
    r.standaloneMermaid.mermaidRestored.blockCount === 3 &&
    r.standaloneMermaid.mermaidRestored.states.join(",") === "rendered,rendered,error" &&
    r.standaloneMermaid.mermaidRestored.belowCount === 0 &&
    r.standaloneMermaid.mermaidRestored.codeHeads === 0 &&
    r.standaloneMermaid.mermaidRestored.sourceVisible === false,
);
check(
  "独立 Web Mermaid 主题切换",
  r.standaloneMermaid.themeSwitch.changed &&
    r.standaloneMermaid.themeSwitch.rerendered &&
    r.standaloneMermaid.themeSwitch.light.mode === "light" &&
    r.standaloneMermaid.themeSwitch.dark.mode === "dark" &&
    r.standaloneMermaid.themeSwitch.light.fills.join("|") !==
      r.standaloneMermaid.themeSwitch.dark.fills.join("|"),
);
check(
  "独立 Web Mermaid 无报错",
  r.standaloneMermaid.errors.length === 0,
  r.standaloneMermaid.errors.join("\n"),
);

// 独立 Web：图形放大预览
check(
  "独立 Web 图形预览窗口",
  allTrue(r.standalonePreview.checks) &&
    r.standalonePreview.closed &&
    r.standalonePreview.errors.length === 0,
  JSON.stringify(r.standalonePreview.checks),
);

// 独立 Web：多行公式边界
for (const [name, value] of Object.entries(r.standaloneMathVariants.variants)) {
  if (name === "unclosed") {
    check(
      "独立 Web 公式边界 unclosed",
      value.blocks === 0 && value.katex === 0 && value.errors === 0,
      JSON.stringify(value),
    );
  } else {
    check(
      `独立 Web 公式边界 ${name}`,
      value.blocks === 1 && value.katex === 1 && value.errors === 0,
      JSON.stringify(value),
    );
  }
}
check(
  "独立 Web 单行公式后缀正文保留",
  r.standaloneMathVariants.variants.singleLinePeriod.suffix === "。" &&
    r.standaloneMathVariants.variants.singleLineProse.suffix === "这是正文，不应进入公式",
  JSON.stringify({
    period: r.standaloneMathVariants.variants.singleLinePeriod.suffix,
    prose: r.standaloneMathVariants.variants.singleLineProse.suffix,
  }),
);
check(
  "独立 Web 公式边界无报错",
  r.standaloneMathVariants.errors.length === 0,
  r.standaloneMathVariants.errors.join("\n"),
);

// 独立 Web：行内 HTML 标签渲染
check(
  "行内 sub 标签隐藏且内容带样式",
  r.inlineHtml.subSpans.includes("矩形特性") &&
    r.inlineHtml.subSpans.includes("2") &&
    !r.inlineHtml.rawTagVisible,
  JSON.stringify(r.inlineHtml),
);
check(
  "行内 sup 标签内容带样式",
  r.inlineHtml.supSpans.includes("宽三角形"),
  JSON.stringify(r.inlineHtml.supSpans),
);
check(
  "未闭合 sub 不误渲染为标签",
  !r.inlineHtml.subSpans.includes("坏标签"),
  JSON.stringify(r.inlineHtml.subSpans),
);
check(
  "光标进入段落露出行内标签源码",
  r.inlineHtml.active.rawTagVisible && r.inlineHtml.active.sourceMark,
  JSON.stringify(r.inlineHtml.active),
);
check("行内 HTML 标签渲染无报错", r.inlineHtml.errors.length === 0, r.inlineHtml.errors.join("\n"));

console.log(JSON.stringify(report, null, 2));
console.log("\n=== ERRORS ===");
console.log(errors.length ? errors.join("\n") : "none");

await browser.close();
await server.close();
finish();
