import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * 扩展宿主侧验证：用 mock 的 `vscode` 模块加载构建产物 extension/dist/extension.js，
 * 走一遍 CustomTextEditorProvider 的完整消息协议（ready/init、增量编辑、防回声、
 * 外部修改下发、保存、外链白名单、剪贴板、导出、dirty、dispose）以及 HTML 改写。
 */
const require = createRequire(import.meta.url);
const Module = require("node:module");
const root = process.cwd();

/* ================= mock vscode ================= */
class Uri {
  constructor(scheme, uriPath, raw) {
    this.scheme = scheme;
    this.path = uriPath;
    this.fsPath = uriPath;
    this._raw = raw;
  }
  toString() {
    if (this._raw) return this._raw;
    return this.scheme === "file" ? `file://${this.path}` : `${this.scheme}:${this.path}`;
  }
  static file(p) {
    return new Uri("file", p);
  }
  static parse(value) {
    const idx = value.indexOf(":");
    return new Uri(value.slice(0, idx), value.slice(idx + 1), value);
  }
  static joinPath(base, ...segments) {
    const p = path.posix.normalize(path.posix.join(base.path, ...segments));
    return new Uri(base.scheme, p);
  }
}
class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}
class WorkspaceEdit {
  constructor() {
    this.edits = [];
  }
  replace(uri, range, newText) {
    this.edits.push({ uri, range, newText });
  }
}
class TabInputCustom {
  constructor(uri) {
    this.uri = uri;
  }
}

class FakeDocument {
  constructor(uri, text) {
    this.uri = uri;
    this.text = text;
    this.isDirty = false;
    this.saveCalls = 0;
  }
  getText() {
    return this.text;
  }
  positionAt(offset) {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    const before = this.text.slice(0, clamped);
    const lines = before.split("\n");
    return new Position(lines.length - 1, lines[lines.length - 1].length);
  }
  offsetAt(pos) {
    const lines = this.text.split("\n");
    let off = 0;
    for (let i = 0; i < pos.line; i++) off += lines[i].length + 1;
    return off + pos.character;
  }
  async save() {
    this.saveCalls++;
    this.isDirty = false;
    return true;
  }
}

const state = {
  listeners: { change: [], tabs: [] },
  registered: null,
  written: [],
  opened: [],
  clipboard: null,
  exportTarget: null,
  dialogCalls: 0,
  doc: null,
};

const workspace = {
  workspaceFolders: [{ uri: Uri.file("/home/louis/proj") }],
  getWorkspaceFolder(uri) {
    return uri.fsPath.startsWith("/home/louis/proj/") ? workspace.workspaceFolders[0] : undefined;
  },
  onDidChangeTextDocument(cb) {
    state.listeners.change.push(cb);
    return {
      dispose() {
        state.listeners.change = state.listeners.change.filter((f) => f !== cb);
      },
    };
  },
  async applyEdit(edit) {
    const doc = state.doc;
    const sorted = [...edit.edits].sort(
      (a, b) => doc.offsetAt(b.range.start) - doc.offsetAt(a.range.start),
    );
    for (const ch of sorted) {
      const from = doc.offsetAt(ch.range.start);
      const to = doc.offsetAt(ch.range.end);
      doc.text = doc.text.slice(0, from) + ch.newText + doc.text.slice(to);
      doc.isDirty = true;
    }
    for (const cb of [...state.listeners.change]) {
      cb({
        document: doc,
        contentChanges: edit.edits.map(() => ({})),
      });
    }
    return true;
  },
  fs: {
    async writeFile(uri, data) {
      state.written.push({ path: uri.fsPath, content: Buffer.from(data).toString("utf8") });
    },
  },
};

const vscode = {
  Uri,
  Position,
  Range,
  WorkspaceEdit,
  TabInputCustom,
  workspace,
  env: {
    opened: state.opened,
    clipboard: {
      async writeText(text) {
        state.clipboard = text;
      },
    },
    async openExternal(uri) {
      state.opened.push(uri.toString());
      return true;
    },
  },
  window: {
    registerCustomEditorProvider(viewType, provider, options) {
      state.registered = { viewType, provider, options };
      return { dispose() {} };
    },
    tabGroups: {
      all: [],
      onDidChangeTabs(cb) {
        state.listeners.tabs.push(cb);
        return {
          dispose() {
            state.listeners.tabs = state.listeners.tabs.filter((f) => f !== cb);
          },
        };
      },
    },
    async showSaveDialog() {
      state.dialogCalls++;
      return state.exportTarget;
    },
  },
};

function makeWebview() {
  const handlers = [];
  const webview = {
    cspSource: "https://webview.csp.test",
    options: null,
    html: "",
    posted: [],
    emit(msg) {
      for (const cb of [...handlers]) cb(msg);
    },
    onDidReceiveMessage(cb) {
      handlers.push(cb);
      return {
        dispose() {
          const i = handlers.indexOf(cb);
          if (i >= 0) handlers.splice(i, 1);
        },
      };
    },
    postMessage(msg) {
      webview.posted.push(msg);
      return Promise.resolve(true);
    },
    asWebviewUri(uri) {
      const u = new Uri("https", uri.fsPath, "https://res.test" + uri.fsPath);
      return u;
    },
  };
  return webview;
}

function makePanel(webview) {
  const disposeHandlers = [];
  return {
    webview,
    onDidDispose(cb) {
      disposeHandlers.push(cb);
      return { dispose() {} };
    },
    dispose() {
      for (const cb of disposeHandlers) cb();
    },
  };
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/* ================= 加载构建产物 ================= */
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "vscode") return vscode;
  return origLoad.apply(this, arguments);
};
const extPath = path.join(root, "extension/dist/extension.js");
if (!existsSync(extPath)) {
  console.error("extension/dist/extension.js 不存在，请先运行 npm run build:all");
  process.exit(1);
}
const ext = require(extPath);
Module._load = origLoad;

const report = {};
const context = {
  extensionUri: Uri.file(path.join(root, "extension")),
  subscriptions: [],
};
ext.activate(context);

report.registration = {
  viewType: state.registered?.viewType ?? null,
  contributesViewType: JSON.parse(
    readFileSync(path.join(root, "extension/package.json"), "utf8"),
  ).contributes.customEditors[0].viewType,
  retainContext: state.registered?.options?.webviewOptions?.retainContextWhenHidden === true,
  multipleEditors: state.registered?.options?.supportsMultipleEditorsPerDocument === true,
};

const doc = new FakeDocument(Uri.file("/home/louis/proj/README.md"), "# 标题\n\n正文\n");
state.doc = doc;
const webview = makeWebview();
const panel = makePanel(webview);
state.registered.provider.resolveCustomTextEditor(doc, panel, {});

/* ---------- HTML / CSP / 资源改写 ---------- */
report.html = {
  enableScripts: webview.options?.enableScripts === true,
  hasCsp: webview.html.includes("Content-Security-Policy"),
  hasNonce: /<script[^>]*nonce="[^"]+"/.test(webview.html),
  assetsRewritten: !webview.html.includes('"./assets/') && webview.html.includes("https://res.test"),
  rootsIncludeWorkspace: webview.options?.localResourceRoots?.some(
    (u) => u.fsPath === "/home/louis/proj",
  ),
  rootsIncludeExtension: webview.options?.localResourceRoots?.some(
    (u) => u.fsPath.endsWith("/extension/media"),
  ),
  rootsIncludeDocDir: webview.options?.localResourceRoots?.some(
    (u) => u.fsPath === "/home/louis/proj",
  ),
};

/* ---------- ready → init ---------- */
webview.emit({ type: "ready" });
await tick();
const init = webview.posted.find((m) => m.type === "init");
report.init = {
  posted: !!init,
  fileName: init?.fileName,
  textMatches: init?.text === "# 标题\n\n正文\n",
  resourceBase: init?.resourceBase,
  resourceRoot: init?.resourceRoot,
  dirty: init?.dirty,
};

/* ---------- webview 增量编辑 → WorkspaceEdit，且不回传 update ---------- */
webview.emit({
  type: "edit",
  changes: [{ from: 0, to: 1, insert: "##" }],
  text: "## 标题\n\n正文\n",
});
await tick();
report.editSingle = {
  docText: doc.text,
  applied: doc.text === "## 标题\n\n正文\n",
  dirty: doc.isDirty,
  echoUpdates: webview.posted.filter((m) => m.type === "update").length,
};

// 多变更（顶栏格式化会生成多段删除/插入），偏移量均基于变更前的文档
webview.emit({
  type: "edit",
  changes: [
    { from: 0, to: 3, insert: "" },
    { from: 7, to: 9, insert: "**正文**" },
  ],
  text: "标题\n\n**正文**\n",
});
await tick();
report.editMulti = {
  docText: doc.text,
  applied: doc.text === "标题\n\n**正文**\n",
  echoUpdates: webview.posted.filter((m) => m.type === "update").length,
};

/* ---------- 外部修改 → 下发 update ---------- */
doc.text = "标题\n\n**正文**\n外部修改\n";
doc.isDirty = true;
for (const cb of [...state.listeners.change]) {
  cb({ document: doc, contentChanges: [{ text: "外部修改" }] });
}
await tick();
report.externalUpdate = {
  lastUpdate: webview.posted.filter((m) => m.type === "update").at(-1)?.text,
  matches: webview.posted.filter((m) => m.type === "update").at(-1)?.text === doc.text,
};

/* ---------- 不同步保护：丢弃增量，回发宿主真值 ---------- */
doc.text = "宿主被别人改了";
webview.emit({ type: "edit", changes: [{ from: 0, to: 0, insert: "Z" }], text: "Z宿主被别人改了" });
await tick();
report.desync = {
  docUnchanged: doc.text === "宿主被别人改了",
  resyncSent: webview.posted.filter((m) => m.type === "update").at(-1)?.text === "宿主被别人改了",
};
// 重新对齐后再编辑应正常
webview.emit({ type: "edit", changes: [{ from: 0, to: 0, insert: "Z" }], text: "Z宿主被别人改了" });
await tick();
report.afterResyncEdit = doc.text;

/* ---------- 保存 ---------- */
const beforeSave = doc.saveCalls;
webview.emit({ type: "save" });
await tick();
report.save = {
  saveCalls: doc.saveCalls - beforeSave,
  status: webview.posted.filter((m) => m.type === "status").at(-1)?.message,
};

/* ---------- dirty 标签页事件 ---------- */
for (const cb of [...state.listeners.tabs]) {
  cb({
    changed: [{ input: new TabInputCustom(doc.uri), isDirty: true }],
    opened: [],
  });
}
report.dirty = webview.posted.filter((m) => m.type === "dirty").at(-1);

/* ---------- 外链白名单 / 剪贴板 / 导出 ---------- */
const openedBefore = state.opened.length;
webview.emit({ type: "openLink", url: "https://example.com/a" });
webview.emit({ type: "openLink", url: "javascript:alert(1)" });
webview.emit({ type: "openLink", url: "file:///etc/passwd" });
webview.emit({ type: "copyText", text: "const a = 1;" });
state.exportTarget = Uri.file("/home/louis/proj/exported.md");
webview.emit({ type: "export", text: "# 导出内容\n", suggestedName: "README.md" });
await tick();
report.sideEffects = {
  openedSafe: state.opened.slice(openedBefore),
  blockedUnsafe: state.opened.length === openedBefore + 1,
  blockedMessage: webview.posted.some((m) => m.type === "status" && m.message.includes("拦截")),
  clipboard: state.clipboard,
  exported: state.written.at(-1),
  exportDialogCalls: state.dialogCalls,
  exportStatus: webview.posted.filter((m) => m.type === "status").at(-1)?.message,
};

/* ---------- dispose 后不再响应 ---------- */
panel.dispose();
const postedBeforeDispose = webview.posted.length;
doc.text = "销毁后又被改";
for (const cb of [...state.listeners.change]) {
  cb({ document: doc, contentChanges: [{ text: "x" }] });
}
webview.emit({ type: "ready" });
await tick();
report.dispose = {
  noMorePosts: webview.posted.length === postedBeforeDispose,
  listenersCleared: state.listeners.change.length === 0 && state.listeners.tabs.length === 0,
};

console.log(JSON.stringify(report, null, 2));
