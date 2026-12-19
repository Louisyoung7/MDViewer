import "./style.css";
import { undo, redo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { createEditor, type Mode } from "./editor";
import { FileManager, readDraft } from "./file";
import { extractHeadings, Outline } from "./outline";
import { SAMPLE, stressDoc } from "./sample";
import { createVsCodeHost, getVsCodeApi, VsCodeBridge } from "./vscode-bridge";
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
const outlineResizer = document.getElementById("outline-resizer")!;
const outlineBtn = document.getElementById("btn-outline")!;
const mainEl = document.querySelector<HTMLElement>(".main")!;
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

/** 在 VS Code webview 中：走宿主同步；否则：独立 Web 模式（本地文件闭环 + 草稿） */
const vscodeApi = getVsCodeApi();
const vscodeHost = vscodeApi ? createVsCodeHost(vscodeApi) : undefined;

let currentLine = 1;
let debounce: number | undefined;
let toastTimer: number | undefined;
let bridge: VsCodeBridge | null = null;
let fileManager: FileManager | undefined;
let currentFileName = "未命名.md";

function showToast(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 1800);
}

const outline = new Outline(outlineBody, (line) => jumpToLine(line));

const draft = vscodeApi ? null : readDraft();
const initialDoc = vscodeApi ? "" : (draft?.content ?? SAMPLE);
currentFileName = draft?.name ?? "未命名.md";

const editor = createEditor({
  parent: editorWrap,
  doc: initialDoc,
  host: vscodeHost,
  onChange: (doc, update) => {
    bridge?.handleLocalUpdate(doc, update);
    if (fileManager) fileManager.noteChange();
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      updateStat(doc);
      refreshOutline();
    }, 120);
  },
  onCursor: (line) => {
    currentLine = line;
    outline.setActiveLine(line);
    bridge?.setPersistedState({ cursor: view.state.selection.main.head });
  },
});

const view = editor.view;

// 独立模式初始光标放在第 2 行（空行），首屏保持干净的渲染态；
// VS Code 模式下光标由桥接在 init 时按上次状态/默认位置设置。
if (!vscodeApi) {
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

function setMode(mode: Mode) {
  editor.setMode(mode);
  modeLive.classList.toggle("active", mode === "live");
  modeSource.classList.toggle("active", mode === "source");
  bridge?.setPersistedState({ mode });
}

function resetToSample() {
  if (!fileManager) return;
  replaceDoc(SAMPLE);
  fileManager.setBaseline("未命名.md", SAMPLE);
  fileManager.clearDraft();
}

function saveCurrent() {
  if (fileManager) void fileManager.save();
  else bridge?.save();
}

function exportCurrent() {
  const text = view.state.doc.toString();
  if (fileManager) exportMarkdown(text, fileManager.currentName);
  else bridge?.exportMarkdown(text, currentFileName);
}

/* ---------------- 初始化 ---------------- */
updateStat();
refreshOutline();

if (vscodeApi && vscodeHost) {
  const api = vscodeApi;
  const host = vscodeHost;
  const vscodeBridge = new VsCodeBridge(api, view, host, {
    onFileName: (name) => {
      currentFileName = name;
      docName.textContent = name;
      docName.title = name;
    },
    onDirty: (dirty) => {
      dirtyDot.hidden = !dirty;
    },
    onStatus: showToast,
    onInit: () => {
      currentLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      updateStat();
      refreshOutline();
      outline.setActiveLine(currentLine);
      if (bridge?.getPersistedMode() === "source") setMode("source");
      view.focus();
    },
  });
  bridge = vscodeBridge;
  // 独立 Web 模式的文件入口在 VS Code 里由宿主接管（打开/保存/更多菜单）
  for (const id of ["btn-open", "btn-reset", "btn-settings"]) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }
}

if (!vscodeApi) {
  fileManager = new FileManager({
    view,
    getDoc: () => view.state.doc.toString(),
    applyDoc: (doc) => replaceDoc(doc),
    openInput: fileInput,
    initialName: draft?.name ?? "未命名.md",
    initialSaved: draft?.saved ?? SAMPLE,
    onState: (state) => {
      currentFileName = state.name;
      docName.textContent = state.name;
      docName.title = state.name;
      dirtyDot.hidden = !state.dirty;
      document.title = `${state.dirty ? "• " : ""}${state.name} — Markdown Live Preview`;
    },
    onStatus: showToast,
  });
  (window as unknown as { __fileManager: FileManager }).__fileManager = fileManager;
}

/* ---------------- 模式切换 ---------------- */
modeLive.addEventListener("click", () => setMode("live"));
modeSource.addEventListener("click", () => setMode("source"));

/* ---------------- 侧栏显隐 / 宽度拖拽 ---------------- */
outlineBtn.addEventListener("click", () => {
  const hidden = outlinePanel.classList.toggle("hidden");
  outlineBtn.classList.toggle("active", !hidden);
  outlineResizer.hidden = hidden;
  view.requestMeasure();
});

const OUTLINE_DEFAULT_WIDTH = 288;
const OUTLINE_MIN_WIDTH = 160;
const OUTLINE_MAX_WIDTH = 640;
/** 编辑区至少保留的宽度，避免窄窗口下大纲把正文挤没 */
const OUTLINE_RESERVED_EDITOR = 360;
const OUTLINE_STORAGE_KEY = "mdviewer.outlineWidth";

let outlineWidth = OUTLINE_DEFAULT_WIDTH;
/** 用户期望宽度（未按窗口约束裁剪）；窗口变化时据此重新裁剪 */
let preferredOutlineWidth = OUTLINE_DEFAULT_WIDTH;

function clampOutlineWidth(width: number): number {
  const available = mainEl.clientWidth - OUTLINE_RESERVED_EDITOR;
  const max = Math.max(OUTLINE_MIN_WIDTH, Math.min(OUTLINE_MAX_WIDTH, available));
  return Math.round(Math.min(max, Math.max(OUTLINE_MIN_WIDTH, width)));
}

function readSavedOutlineWidth(): number | null {
  let raw: unknown;
  if (vscodeApi) {
    const state = vscodeApi.getState();
    raw = state && typeof state === "object" ? (state as { outlineWidth?: unknown }).outlineWidth : undefined;
  } else {
    try {
      raw = localStorage.getItem(OUTLINE_STORAGE_KEY);
    } catch {
      raw = undefined;
    }
  }
  const value = typeof raw === "string" && raw !== "" ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function saveOutlineWidth(width: number) {
  if (vscodeApi) {
    if (bridge) bridge.setPersistedState({ outlineWidth: width });
    else {
      const state = vscodeApi.getState();
      vscodeApi.setState({ ...(state && typeof state === "object" ? state : {}), outlineWidth: width });
    }
    return;
  }
  try {
    localStorage.setItem(OUTLINE_STORAGE_KEY, String(width));
  } catch {
    /* 隐私模式等不可写场景：仅本次会话生效 */
  }
}

function renderOutlineWidth() {
  outlineWidth = clampOutlineWidth(preferredOutlineWidth);
  outlinePanel.style.width = `${outlineWidth}px`;
  outlineResizer.setAttribute("aria-valuenow", String(outlineWidth));
}

function setOutlineWidth(width: number, persist: boolean) {
  preferredOutlineWidth = width;
  renderOutlineWidth();
  if (persist) saveOutlineWidth(outlineWidth);
}

preferredOutlineWidth = readSavedOutlineWidth() ?? OUTLINE_DEFAULT_WIDTH;
renderOutlineWidth();

let resizePointerId: number | null = null;
let resizeStartX = 0;
let resizeStartWidth = 0;
let resizeRaf = 0;
let resizePending: number | null = null;

function flushPendingResize(persist: boolean) {
  if (resizeRaf) {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;
  }
  if (resizePending !== null) {
    const next = resizePending;
    resizePending = null;
    setOutlineWidth(next, persist);
  }
}

outlineResizer.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || outlinePanel.classList.contains("hidden")) return;
  e.preventDefault();
  resizePointerId = e.pointerId;
  resizeStartX = e.clientX;
  resizeStartWidth = outlineWidth;
  resizePending = null;
  outlineResizer.setPointerCapture(e.pointerId);
  outlineResizer.classList.add("dragging");
  document.body.classList.add("resizing-outline");
});

outlineResizer.addEventListener("pointermove", (e) => {
  if (resizePointerId !== e.pointerId) return;
  resizePending = resizeStartWidth + (e.clientX - resizeStartX);
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    if (resizePending === null) return;
    const next = resizePending;
    resizePending = null;
    // 拖动过程只改视觉宽度，不写持久化；松手时统一落盘
    setOutlineWidth(next, false);
  });
});

function finishOutlineResize(e: PointerEvent, commit: boolean) {
  if (resizePointerId !== e.pointerId) return;
  resizePointerId = null;
  if (commit) {
    const finalWidth = clampOutlineWidth(resizeStartWidth + (e.clientX - resizeStartX));
    resizePending = finalWidth;
  }
  flushPendingResize(commit);
  outlineResizer.classList.remove("dragging");
  document.body.classList.remove("resizing-outline");
  if (outlineResizer.hasPointerCapture(e.pointerId)) {
    outlineResizer.releasePointerCapture(e.pointerId);
  }
  window.getSelection()?.removeAllRanges();
  view.requestMeasure();
}

outlineResizer.addEventListener("pointerup", (e) => finishOutlineResize(e, true));
outlineResizer.addEventListener("pointercancel", (e) => finishOutlineResize(e, false));
outlineResizer.addEventListener("lostpointercapture", (e) => finishOutlineResize(e, false));

outlineResizer.addEventListener("dblclick", () => {
  resizePointerId = null;
  flushPendingResize(false);
  setOutlineWidth(OUTLINE_DEFAULT_WIDTH, true);
  view.requestMeasure();
});

outlineResizer.addEventListener("keydown", (e) => {
  const step = e.shiftKey ? 48 : 16;
  let next: number | null = null;
  if (e.key === "ArrowLeft") next = outlineWidth - step;
  else if (e.key === "ArrowRight") next = outlineWidth + step;
  else if (e.key === "Home") next = OUTLINE_DEFAULT_WIDTH;
  if (next === null) return;
  e.preventDefault();
  setOutlineWidth(next, true);
  view.requestMeasure();
});

window.addEventListener("resize", () => {
  if (resizePointerId !== null) return;
  renderOutlineWidth();
});

document.getElementById("btn-reset")!.addEventListener("click", () => resetToSample());
document.getElementById("btn-open")!.addEventListener("click", () => fileManager?.requestOpen());
document.getElementById("btn-save")!.addEventListener("click", () => saveCurrent());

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
document.getElementById("btn-export")!.addEventListener("click", () => exportCurrent());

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
  if (b.dataset.menu === "open") fileManager?.requestOpen();
  if (b.dataset.menu === "save") saveCurrent();
  if (b.dataset.menu === "reset") resetToSample();
  if (b.dataset.menu === "stress" && fileManager) {
    replaceDoc(stressDoc());
    fileManager.setBaseline("压力测试.md", "");
    showToast("已生成压力测试文档");
  }
  if (b.dataset.menu === "export") exportCurrent();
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

// 暴露到 window 方便调试 / 自动化验证
(window as unknown as { __editor: typeof editor; __vscodeBridge: VsCodeBridge | null }).__editor = editor;
(window as unknown as { __vscodeBridge: VsCodeBridge | null }).__vscodeBridge = bridge;
