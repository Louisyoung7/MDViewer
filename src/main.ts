import "./style.css";
import { undo, redo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { createEditor, type Mode } from "./editor";
import { FileManager, readDraft } from "./file";
import { extractHeadings, Outline } from "./outline";
import { SAMPLE, stressDoc } from "./sample";
import {
  toggleInline,
  toggleLinePrefix,
  cycleHeading,
  insertLink,
  insertBlock,
  insertTable,
  exportMarkdown,
} from "./format";

const editorWrap = document.getElementById("editor")!;
const outlineBody = document.getElementById("outline-body")!;
const outlinePanel = document.getElementById("outline")!;
const outlineBtn = document.getElementById("btn-outline")!;
const statEl = document.getElementById("stat")!;
const handle = document.getElementById("block-handle")!;
const bhAdd = document.getElementById("bh-add")!;
const settingsBtn = document.getElementById("btn-settings")!;
const settingsMenu = document.getElementById("settings-menu")!;
const modeLive = document.getElementById("mode-live")!;
const modeSource = document.getElementById("mode-source")!;
const docName = document.getElementById("doc-name")!;
const dirtyDot = document.getElementById("dirty-dot")!;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const toast = document.getElementById("toast")!;

let currentLine = 1;
let debounce: number | undefined;
let toastTimer: number | undefined;

function showToast(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 1800);
}

const outline = new Outline(outlineBody, (line) => jumpToLine(line));

const draft = readDraft();
const initialDoc = draft?.content ?? SAMPLE;
let fileManager: FileManager | undefined;

const editor = createEditor({
  parent: editorWrap,
  doc: initialDoc,
  onChange: (doc) => {
    fileManager?.noteChange();
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      updateStat(doc);
      refreshOutline();
    }, 120);
  },
  onCursor: (line) => {
    currentLine = line;
    outline.setActiveLine(line);
  },
});

const view = editor.view;

// 初始光标放在第 2 行（空行），首屏保持干净的渲染态、不露出 H1 的 #
{
  const line = view.state.doc.line(Math.min(2, view.state.doc.lines));
  view.dispatch({ selection: { anchor: line.from } });
}

function updateStat(doc?: string) {
  const text = doc ?? view.state.doc.toString();
  statEl.textContent = `${text.split("\n").length} 行 · ${text.length} 字`;
}

function refreshOutline() {
  outline.render(extractHeadings(view.state));
  outline.setActiveLine(currentLine);
}

function jumpToLine(line: number) {
  const state = view.state;
  const target = state.doc.line(Math.min(line, state.doc.lines));
  view.dispatch({
    selection: { anchor: target.from },
    scrollIntoView: true,
  });
  view.focus();
}

function replaceDoc(doc: string) {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: doc },
    selection: { anchor: 0 },
  });
  currentLine = 1;
  updateStat(doc);
  refreshOutline();
  view.focus();
}

const fm = new FileManager({
  view,
  getDoc: () => view.state.doc.toString(),
  applyDoc: (doc) => replaceDoc(doc),
  openInput: fileInput,
  initialName: draft?.name ?? "未命名.md",
  initialSaved: draft?.saved ?? SAMPLE,
  onState: (state) => {
    docName.textContent = state.name;
    docName.title = state.name;
    dirtyDot.hidden = !state.dirty;
    document.title = `${state.dirty ? "• " : ""}${state.name} — Markdown Live Preview`;
  },
  onStatus: showToast,
});
fileManager = fm;
(window as unknown as { __fileManager: FileManager }).__fileManager = fm;

function resetToSample() {
  replaceDoc(SAMPLE);
  fm.setBaseline("未命名.md", SAMPLE);
  fm.clearDraft();
}

/* ---------------- 初始化 ---------------- */
updateStat();
refreshOutline();

/* ---------------- 模式切换 ---------------- */
function setMode(mode: Mode) {
  editor.setMode(mode);
  modeLive.classList.toggle("active", mode === "live");
  modeSource.classList.toggle("active", mode === "source");
}

modeLive.addEventListener("click", () => setMode("live"));
modeSource.addEventListener("click", () => setMode("source"));

/* ---------------- 侧栏 / 重置 ---------------- */
outlineBtn.addEventListener("click", () => {
  const hidden = outlinePanel.classList.toggle("hidden");
  outlineBtn.classList.toggle("active", !hidden);
});

document.getElementById("btn-reset")!.addEventListener("click", () => resetToSample());
document.getElementById("btn-open")!.addEventListener("click", () => fm.requestOpen());
document.getElementById("btn-save")!.addEventListener("click", () => void fm.save());

/* ---------------- 顶部格式化按钮 ---------------- */
const formatActions: Record<string, () => void> = {
  heading: () => cycleHeading(view),
  bold: () => toggleInline(view, "**"),
  italic: () => toggleInline(view, "*"),
  strike: () => toggleInline(view, "~~"),
  link: () => insertLink(view),
  quote: () => toggleLinePrefix(view, "> "),
  code: () => toggleInline(view, "`"),
  hr: () => insertBlock(view, "\n---\n"),
  ul: () => toggleLinePrefix(view, "- "),
  ol: () => toggleLinePrefix(view, "1. "),
  task: () => toggleLinePrefix(view, "- [ ] "),
  table: () => insertTable(view),
  math: () => toggleInline(view, "$"),
  undo: () => {
    view.focus();
    undo(view);
  },
  redo: () => {
    view.focus();
    redo(view);
  },
};

document.querySelectorAll<HTMLButtonElement>("[data-format]").forEach((btn) => {
  btn.addEventListener("click", () => {
    formatActions[btn.dataset.format ?? ""]?.();
  });
});

/* ---------------- 搜索 / 导出 / 更多菜单 ---------------- */
document.getElementById("btn-search")!.addEventListener("click", () => {
  openSearchPanel(view);
});
document.getElementById("btn-export")!.addEventListener("click", () => {
  exportMarkdown(view.state.doc.toString(), fm.currentName);
});

settingsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  settingsMenu.hidden = !settingsMenu.hidden;
});
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("#settings-menu") && !t.closest("#btn-settings")) {
    settingsMenu.hidden = true;
  }
});
settingsMenu.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-menu]");
  if (!b) return;
  settingsMenu.hidden = true;
  if (b.dataset.menu === "open") fm.requestOpen();
  if (b.dataset.menu === "save") void fm.save();
  if (b.dataset.menu === "reset") resetToSample();
  if (b.dataset.menu === "stress") {
    replaceDoc(stressDoc());
    fm.setBaseline("压力测试.md", "");
    showToast("已生成压力测试文档");
  }
  if (b.dataset.menu === "export") exportMarkdown(view.state.doc.toString(), fm.currentName);
});

/* ---------------- 段落左侧悬浮手柄（+ / 拖拽点） ---------------- */
let hoverLine: { from: number; to: number } | null = null;

editorWrap.addEventListener("mousemove", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest(".block-handle")) return;
  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
  if (pos == null) {
    handle.hidden = true;
    return;
  }
  const line = view.state.doc.lineAt(pos);
  const coords = view.coordsAtPos(line.from);
  if (!coords) {
    handle.hidden = true;
    return;
  }
  const wrapRect = editorWrap.getBoundingClientRect();
  const top = coords.top - wrapRect.top + (coords.bottom - coords.top) / 2 - 11;
  const left = Math.max(4, coords.left - wrapRect.left - 50);
  handle.style.transform = `translate(${left}px, ${top}px)`;
  handle.hidden = false;
  hoverLine = { from: line.from, to: line.to };
});

editorWrap.addEventListener("mouseleave", () => {
  handle.hidden = true;
});

bhAdd.addEventListener("mousedown", (e) => e.preventDefault());
bhAdd.addEventListener("click", () => {
  if (!hoverLine) return;
  const to = hoverLine.to;
  view.dispatch({
    changes: { from: to, to, insert: "\n" },
    selection: { anchor: to + 1 },
  });
  view.focus();
  handle.hidden = true;
});

// 暴露到 window 方便调试
(window as unknown as { __editor: typeof editor }).__editor = editor;
