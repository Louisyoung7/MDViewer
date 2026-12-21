import "./style.css";
import { redo, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { createEditor, type Mode } from "./editor";
import { FileManager, readDraft } from "./file";
import {
  cycleHeading,
  exportMarkdown,
  insertBlock,
  insertLink,
  insertTable,
  toggleInline,
  toggleLinePrefix,
} from "./format";
import { attachImagePaste } from "./image-paste";
import { getMermaidRenderStats, resetMermaidRenderStats } from "./mermaid";
import { extractHeadings, Outline } from "./outline";
import {
  attachPageZoom,
  clampPageZoom,
  DEFAULT_PAGE_ZOOM,
  type PageZoomController,
} from "./page-zoom";
import type { EditorSettings } from "./protocol";
import { SAMPLE, stressDoc } from "./sample";
import { syncSvgInvert, watchSvgInvertTheme } from "./svg-invert";
import { commitActiveTableCell, configureTableCommands, openTableMenu } from "./table";
import { createVsCodeHost, getVsCodeApi, VsCodeBridge } from "./vscode-bridge";

const editorWrap = document.getElementById("editor")!;
const outlineBody = document.getElementById("outline-body")!;
const outlinePanel = document.getElementById("outline")!;
const outlineResizer = document.getElementById("outline-resizer")!;
const outlineBtn = document.getElementById("btn-outline")!;
const outlineSearch = document.getElementById("outline-search") as HTMLInputElement;
const outlineSearchClear = document.getElementById("outline-search-clear")!;
const outlineToggleAllBtn = document.getElementById("outline-toggle-all")!;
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
const toolbarEl = document.querySelector<HTMLElement>(".toolbar")!;
const layoutBtn = document.getElementById("btn-layout")!;
const layoutMenu = document.getElementById("layout-menu")!;
const widthInput = document.getElementById("width-input") as HTMLInputElement;
const widthHint = document.getElementById("width-hint")!;

/** 在 VS Code webview 中：走宿主同步；否则：独立 Web 模式（本地文件闭环 + 草稿） */
const vscodeApi = getVsCodeApi();
const vscodeHost = vscodeApi ? createVsCodeHost(vscodeApi) : undefined;
/** 编辑器宿主：在 VS Code 桥接之上补一层统一轻提示（独立 Web 同样生效） */
const editorHost = { ...(vscodeHost ?? {}), notify: (message: string) => showToast(message) };
configureTableCommands(editorHost);

let currentLine = 1;
let debounce: number | undefined;
let toastTimer: number | undefined;
let bridge: VsCodeBridge | null = null;
let fileManager: FileManager | undefined;
let currentFileName = "未命名.md";
/** VS Code 宿主下发的设置（排版、默认模式、块手柄、默认宽度/对齐） */
let hostSettings: EditorSettings | null = null;
let showBlockHandle = true;
let hasPersistedEditorLayout = false;
/** 暗色主题下是否反转引用的 SVG 图片（独立 Web 无宿主设置时默认开启） */
let darkInvertSvg = true;

function showToast(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 1800);
}

const outline = new Outline(outlineBody, (line) => jumpToLine(line), syncOutlineToggleButton);

const draft = vscodeApi ? null : readDraft();
const initialDoc = vscodeApi ? "" : (draft?.content ?? SAMPLE);
currentFileName = draft?.name ?? "未命名.md";

const editor = createEditor({
  parent: editorWrap,
  doc: initialDoc,
  host: editorHost,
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
attachImagePaste(view, { host: vscodeHost ?? {}, onStatus: showToast });

// 独立模式初始光标放在第 2 行（空行），首屏保持干净的渲染态；
// 文档以 HTML 区块开头时停在首行行首（区域边界不激活，保持 HTML 首屏渲染）；
// VS Code 模式下光标由桥接在 init 时按上次状态/默认位置设置。
if (!vscodeApi) {
  const first = view.state.doc.line(1);
  const line = view.state.doc.line(
    Math.min(/^\s*</.test(first.text) ? 1 : 2, view.state.doc.lines),
  );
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

/** 点击大纲跳转时，标题停在视口约 30% 高度处（上方约 30%，下方约 70% 显示正文） */
const OUTLINE_JUMP_TOP_RATIO = 0.3;

function jumpToLine(line: number) {
  const state = view.state;
  const target = state.doc.line(Math.min(line, state.doc.lines));
  const yMargin = Math.round(view.scrollDOM.clientHeight * OUTLINE_JUMP_TOP_RATIO);
  view.dispatch({
    selection: { anchor: target.from },
    effects: EditorView.scrollIntoView(target.from, { y: "start", yMargin }),
  });
  view.focus();
}

/**
 * 目录高亮跟随视口阅读位置，而不是停留在最后一次光标所在标题。
 * 滚轮滚动不会改变光标（selection），onCursor 不会触发，所以单独监听编辑区滚动。
 * 锚点取视口 30% 高度，与点击大纲跳转的落点一致：跳转后高亮稳定不跳动。
 */
let scrollSyncRaf = 0;
view.scrollDOM.addEventListener(
  "scroll",
  () => {
    if (scrollSyncRaf) return;
    scrollSyncRaf = requestAnimationFrame(() => {
      scrollSyncRaf = 0;
      const scroller = view.scrollDOM;
      const box = scroller.getBoundingClientRect();
      if (box.height <= 0 || box.width <= 0) return;
      const content = view.contentDOM.getBoundingClientRect();
      // x 落在正文内容区左缘（避开行号 gutter），y 取视口 30% 阅读锚点
      const x = content.left + Math.min(20, Math.max(1, content.width / 4));
      const y = box.top + box.height * OUTLINE_JUMP_TOP_RATIO;
      // precise=false：坐标落在渲染块/widget 上也返回最近的估算位置，保证 live 预览下可用
      const pos = view.posAtCoords({ x, y }, false);
      const line = view.state.doc.lineAt(Math.max(0, Math.min(pos, view.state.doc.length))).number;
      currentLine = line;
      outline.setActiveLine(line);
    });
  },
  { passive: true },
);

function replaceDoc(doc: string) {
  commitActiveTableCell(view);
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: doc },
    selection: { anchor: 0 },
  });
  currentLine = 1;
  updateStat(doc);
  refreshOutline();
  view.focus();
}

function setMode(mode: Mode, persist = true) {
  // 表格单元格就地编辑时，切模式前先把未提交文本写回源码
  commitActiveTableCell(view);
  editor.setMode(mode);
  modeLive.classList.toggle("active", mode === "live");
  modeSource.classList.toggle("active", mode === "source");
  if (persist) bridge?.setPersistedState({ mode });
}

function resetToSample() {
  if (!fileManager) return;
  replaceDoc(SAMPLE);
  fileManager.setBaseline("未命名.md", SAMPLE);
  fileManager.clearDraft();
}

function saveCurrent() {
  commitActiveTableCell(view);
  if (fileManager) void fileManager.save();
  else bridge?.save();
}

function exportCurrent() {
  const text = view.state.doc.toString();
  if (fileManager) exportMarkdown(text, fileManager.currentName);
  else bridge?.exportMarkdown(text, currentFileName);
}

/** 宿主设置应用：排版与块手柄实时生效；默认模式 / 默认布局只在首次且无持久化状态时套用 */
function applyHostSettings(settings: EditorSettings, initial: boolean) {
  hostSettings = settings;
  editor.setTypography(settings.typography);
  editor.setCodeBlockSettings({ lineNumbers: settings.codeLineNumbers === true });
  showBlockHandle = settings.showBlockHandle;
  if (!showBlockHandle) handle.hidden = true;
  darkInvertSvg = settings.darkInvertSvg !== false;
  syncSvgInvert(darkInvertSvg);
  if (initial && !hasPersistedEditorLayout) {
    setEditorLayout({ ...settings.layout }, false);
  }
}

/* ---------------- 初始化 ---------------- */
updateStat();
refreshOutline();
// 独立 Web 模式没有宿主下发设置，这里按默认开启同步一次；VS Code 模式随后由 applyHostSettings 覆盖
syncSvgInvert(darkInvertSvg);
// 主题切换（VS Code 换主题 / 系统换明暗）时重新判定反转状态
watchSvgInvertTheme(() => darkInvertSvg);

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
      // 持久化的模式优先；没有则用宿主配置 mdviewer.defaultMode
      setMode(bridge?.getPersistedMode() ?? hostSettings?.defaultMode ?? "live", false);
      view.focus();
    },
    onSettings: (settings, initial) => applyHostSettings(settings, initial),
  });
  bridge = vscodeBridge;
  (window as unknown as { __vscodeBridge: VsCodeBridge | null }).__vscodeBridge = bridge;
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

/* ---------------- 大纲搜索过滤 / 全部折叠展开 ---------------- */
function syncOutlineSearchUi() {
  outlineSearchClear.hidden = outlineSearch.value.trim() === "";
}

outlineSearch.addEventListener("input", () => {
  outline.setFilter(outlineSearch.value);
  syncOutlineSearchUi();
});

outlineSearch.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (outlineSearch.value) {
      outlineSearch.value = "";
      outline.setFilter("");
      syncOutlineSearchUi();
      e.stopPropagation();
    } else {
      outlineSearch.blur();
    }
    e.preventDefault();
  }
});

outlineSearchClear.addEventListener("click", () => {
  outlineSearch.value = "";
  outline.setFilter("");
  syncOutlineSearchUi();
  outlineSearch.focus();
});

outlineToggleAllBtn.addEventListener("click", () => outline.toggleAll());

function syncOutlineToggleButton(allCollapsed: boolean) {
  outlineToggleAllBtn.classList.toggle("all-collapsed", allCollapsed);
  const label = allCollapsed ? "全部展开" : "全部折叠";
  outlineToggleAllBtn.title = label;
  outlineToggleAllBtn.setAttribute("aria-label", label);
}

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
    raw =
      state && typeof state === "object"
        ? (state as { outlineWidth?: unknown }).outlineWidth
        : undefined;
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
      vscodeApi.setState({
        ...(state && typeof state === "object" ? state : {}),
        outlineWidth: width,
      });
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
  // VS Code 侧边栏开合 / 窗口缩放后让 CodeMirror 重新测量视口与折行
  view.requestMeasure();
});

/* ---------------- 页面宽度与对齐（作用于整块编辑面） ---------------- */
type EditorWidthMode = "auto" | "fixed";
type EditorAlign = "left" | "center" | "right";
interface EditorLayout {
  widthMode: EditorWidthMode;
  width: number;
  align: EditorAlign;
}

const EDITOR_LAYOUT_STORAGE_KEY = "mdviewer.editorLayout";
const DEFAULT_EDITOR_WIDTH = 860;
const MIN_EDITOR_WIDTH = 360;
const MAX_EDITOR_WIDTH = 2000;

let editorLayout: EditorLayout = {
  widthMode: "auto",
  width: DEFAULT_EDITOR_WIDTH,
  align: "center",
};

const widthModeBtns = [...layoutMenu.querySelectorAll<HTMLButtonElement>("[data-width-mode]")];
const alignBtns = [...layoutMenu.querySelectorAll<HTMLButtonElement>("[data-align]")];

function clampEditorWidth(width: number): number {
  return Math.round(Math.min(MAX_EDITOR_WIDTH, Math.max(MIN_EDITOR_WIDTH, width)));
}

function readSavedEditorLayout(): Partial<EditorLayout> {
  let rawMode: unknown;
  let rawWidth: unknown;
  let rawAlign: unknown;
  if (vscodeApi) {
    const state = vscodeApi.getState();
    if (state && typeof state === "object") {
      const s = state as Record<string, unknown>;
      rawMode = s.editorWidthMode;
      rawWidth = s.editorWidth;
      rawAlign = s.editorAlign;
    }
  } else {
    try {
      const text = localStorage.getItem(EDITOR_LAYOUT_STORAGE_KEY);
      if (text) {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        rawMode = parsed.widthMode;
        rawWidth = parsed.width;
        rawAlign = parsed.align;
      }
    } catch {
      /* 草稿损坏 / 不可读：回退默认 */
    }
  }
  const out: Partial<EditorLayout> = {};
  if (rawMode === "auto" || rawMode === "fixed") out.widthMode = rawMode;
  const numericWidth =
    typeof rawWidth === "string" && rawWidth.trim() !== "" ? Number(rawWidth) : rawWidth;
  if (typeof numericWidth === "number" && Number.isFinite(numericWidth) && numericWidth > 0) {
    out.width = clampEditorWidth(numericWidth);
  }
  if (rawAlign === "left" || rawAlign === "center" || rawAlign === "right") out.align = rawAlign;
  return out;
}

function saveEditorLayout() {
  const fields = {
    editorWidthMode: editorLayout.widthMode,
    editorWidth: editorLayout.width,
    editorAlign: editorLayout.align,
  };
  if (vscodeApi) {
    if (bridge) bridge.setPersistedState(fields);
    else {
      const state = vscodeApi.getState();
      vscodeApi.setState({ ...(state && typeof state === "object" ? state : {}), ...fields });
    }
    return;
  }
  try {
    localStorage.setItem(
      EDITOR_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        widthMode: editorLayout.widthMode,
        width: editorLayout.width,
        align: editorLayout.align,
      }),
    );
  } catch {
    /* 隐私模式等不可写场景：仅本次会话生效 */
  }
}

function syncEditorLayoutUi() {
  editorWrap.dataset.widthMode = editorLayout.widthMode;
  editorWrap.dataset.align = editorLayout.align;
  editorWrap.style.setProperty("--md-editor-width", `${editorLayout.width}px`);
  for (const b of widthModeBtns) {
    b.classList.toggle("active", b.dataset.widthMode === editorLayout.widthMode);
  }
  for (const b of alignBtns) {
    b.classList.toggle("active", b.dataset.align === editorLayout.align);
  }
  widthInput.value = String(editorLayout.width);
  widthHint.textContent =
    editorLayout.widthMode === "auto"
      ? "自适应：铺满编辑区可用宽度，随窗口与右侧边栏开合自动伸缩。"
      : "固定宽度超出可用区域时会自动收缩，不会被右侧遮挡。";
}

function setEditorLayout(patch: Partial<EditorLayout>, persist = true) {
  const next: EditorLayout = { ...editorLayout, ...patch };
  if (patch.width !== undefined) next.width = clampEditorWidth(patch.width);
  const changed =
    next.widthMode !== editorLayout.widthMode ||
    next.width !== editorLayout.width ||
    next.align !== editorLayout.align;
  editorLayout = next;
  syncEditorLayoutUi();
  if (!changed) return;
  view.requestMeasure();
  if (persist) saveEditorLayout();
}

const savedEditorLayout = readSavedEditorLayout();
hasPersistedEditorLayout = Object.keys(savedEditorLayout).length > 0;
editorLayout = { ...editorLayout, ...savedEditorLayout };
syncEditorLayoutUi();

layoutBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  settingsMenu.hidden = true;
  layoutMenu.hidden = !layoutMenu.hidden;
  if (!layoutMenu.hidden) {
    const toolbarRect = toolbarEl.getBoundingClientRect();
    const btnRect = layoutBtn.getBoundingClientRect();
    layoutMenu.style.right = `${Math.max(8, Math.round(toolbarRect.right - btnRect.right))}px`;
  }
});

for (const b of widthModeBtns) {
  b.addEventListener("click", () => {
    const mode = b.dataset.widthMode as EditorWidthMode;
    setEditorLayout({ widthMode: mode });
  });
}

for (const b of alignBtns) {
  b.addEventListener("click", () => {
    const align = b.dataset.align as EditorAlign;
    // 自适应铺满时对齐看不出效果：点击对齐自动切到固定宽度，让操作立即生效
    setEditorLayout(editorLayout.widthMode === "auto" ? { align, widthMode: "fixed" } : { align });
  });
}

function commitWidthInput() {
  const raw = widthInput.value.trim();
  const parsed = Number(raw);
  if (raw === "" || !Number.isFinite(parsed)) {
    syncEditorLayoutUi();
    return;
  }
  const clamped = clampEditorWidth(parsed);
  widthInput.value = String(clamped);
  setEditorLayout({ widthMode: "fixed", width: clamped });
}

widthInput.addEventListener("change", commitWidthInput);
widthInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    commitWidthInput();
    widthInput.blur();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !layoutMenu.hidden) layoutMenu.hidden = true;
});

/* ---------------- 渲染页面缩放（Ctrl/Cmd + 滚轮） ---------------- */
const PAGE_ZOOM_STORAGE_KEY = "mdviewer.pageZoom";

function readSavedPageZoom(): number {
  let raw: unknown;
  if (vscodeApi) {
    const state = vscodeApi.getState();
    raw =
      state && typeof state === "object" ? (state as { pageZoom?: unknown }).pageZoom : undefined;
  } else {
    try {
      raw = localStorage.getItem(PAGE_ZOOM_STORAGE_KEY);
    } catch {
      raw = undefined;
    }
  }
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? clampPageZoom(value)
    : DEFAULT_PAGE_ZOOM;
}

function savePageZoom(zoom: number) {
  if (vscodeApi) {
    if (bridge) bridge.setPersistedState({ pageZoom: zoom });
    else {
      const state = vscodeApi.getState();
      vscodeApi.setState({
        ...(state && typeof state === "object" ? state : {}),
        pageZoom: zoom,
      });
    }
    return;
  }
  try {
    localStorage.setItem(PAGE_ZOOM_STORAGE_KEY, String(zoom));
  } catch {
    /* 隐私模式等不可写场景：仅本次会话生效 */
  }
}

const pageZoom: PageZoomController = attachPageZoom({
  container: editorWrap,
  scroller: view.scrollDOM,
  initial: readSavedPageZoom(),
  onZoomChange: (zoom) => {
    savePageZoom(zoom);
    showToast(`页面缩放 ${Math.round(zoom * 100)}%`);
  },
});
(window as unknown as { __pageZoom: PageZoomController }).__pageZoom = pageZoom;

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
    commitActiveTableCell(view);
    formatActions[btn.dataset.format ?? ""]?.();
  });
});
// 表格操作菜单（行/列/对齐）：命令本身由 src/table.ts 统一实现
document.getElementById("btn-table-menu")!.addEventListener("click", (e) => {
  e.stopPropagation();
  openTableMenu(view, e.currentTarget as HTMLElement);
});

/* ---------------- 搜索 / 导出 / 更多菜单 ---------------- */
document.getElementById("btn-search")!.addEventListener("click", () => {
  openSearchPanel(view);
});
document.getElementById("btn-export")!.addEventListener("click", () => exportCurrent());

settingsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  layoutMenu.hidden = true;
  settingsMenu.hidden = !settingsMenu.hidden;
});
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("#settings-menu") && !t.closest("#btn-settings")) {
    settingsMenu.hidden = true;
  }
  if (!t.closest("#layout-menu") && !t.closest("#btn-layout")) {
    layoutMenu.hidden = true;
  }
});
// 点击编辑区（CodeMirror 不冒泡 DOM click）也要能收起弹出面板
document.addEventListener(
  "pointerdown",
  (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest("#layout-menu") && !t.closest("#btn-layout")) layoutMenu.hidden = true;
    if (!t.closest("#settings-menu") && !t.closest("#btn-settings")) settingsMenu.hidden = true;
  },
  true,
);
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
  if (!showBlockHandle) return;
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
(window as unknown as { __editor: typeof editor; __vscodeBridge: VsCodeBridge | null }).__editor =
  editor;
(window as unknown as { __vscodeBridge: VsCodeBridge | null }).__vscodeBridge = bridge;
(
  window as unknown as {
    __mdMermaidStats: typeof getMermaidRenderStats;
    __mdMermaidReset: typeof resetMermaidRenderStats;
  }
).__mdMermaidStats = getMermaidRenderStats;
(window as unknown as { __mdMermaidReset: typeof resetMermaidRenderStats }).__mdMermaidReset =
  resetMermaidRenderStats;
