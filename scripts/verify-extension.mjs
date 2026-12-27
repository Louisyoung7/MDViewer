import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createChecks } from "./lib/harness.mjs";

/**
 * 扩展宿主侧验证：用 mock 的 `vscode` 模块加载构建产物 extension/dist/extension.js，
 * 走一遍 CustomTextEditorProvider 的完整消息协议（ready/init、增量编辑、防回声、
 * 外部修改下发、保存、外链白名单、剪贴板、导出、dirty、dispose）以及 HTML 改写。
 * 另外覆盖：宿主设置（主题排版 / 默认模式 / 默认布局）与热更新、命令注册与执行、
 * 编辑串行队列、失效增量回退、保存等待队列、多编辑器同文档广播、撤销/重做增量回放。
 */
const require = createRequire(import.meta.url);
const Module = require("node:module");
const root = process.cwd();
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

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
class RelativePattern {
  constructor(base, pattern) {
    this.base = base;
    this.pattern = pattern;
  }
}
const ViewColumn = {
  Active: -1,
  Beside: -2,
  One: 1,
  Two: 2,
};
const EndOfLine = { LF: 1, CRLF: 2 };

class FakeDocument {
  constructor(uri, text) {
    this.uri = uri;
    this.text = text;
    this.isDirty = false;
    this.languageId = "markdown";
    this.saveCalls = 0;
    // 文档的 EOL：CRLF 文档的 getText() 按 "\r\n" 拼接
    this.eol = text.includes("\r\n") ? EndOfLine.CRLF : EndOfLine.LF;
  }
  getText() {
    return this.text;
  }
  /** 行尾的 "\r" 属于换行符，不计入字符列 */
  get eolLength() {
    return this.eol === EndOfLine.CRLF ? 2 : 1;
  }
  positionAt(offset) {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    const before = this.text.slice(0, clamped);
    const lines = before.split("\n");
    const last = lines[lines.length - 1];
    const visible = last.endsWith("\r") ? last.slice(0, -1) : last;
    return new Position(lines.length - 1, visible.length);
  }
  offsetAt(pos) {
    const lines = this.text.split("\n");
    let off = 0;
    for (let i = 0; i < pos.line; i++) {
      const raw = lines[i];
      const visible = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      off += visible.length + this.eolLength;
    }
    return off + pos.character;
  }
  async save() {
    this.saveCalls++;
    state.savedSnapshots.push(this.text);
    this.isDirty = false;
    return true;
  }
}

function makeConfig(section) {
  const prefix = section ? `${section}.` : "";
  return {
    get(key, defaultValue) {
      const full = `${prefix}${key}`;
      return full in state.settings ? state.settings[full] : defaultValue;
    },
    async update(key, value) {
      const full = `${prefix}${key}`;
      state.configUpdates.push({ key: full, value });
      state.settings[full] = value;
      return true;
    },
  };
}

const state = {
  listeners: { change: [], tabs: [], config: [], save: [] },
  watchers: [],
  diskFiles: new Map(),
  registered: null,
  written: [],
  opened: [],
  clipboard: null,
  exportTarget: null,
  dialogCalls: 0,
  doc: null,
  savedSnapshots: [],
  configUpdates: [],
  infoMessages: [],
  commands: {},
  executed: [],
  applyEditMode: null,
  createdDirs: [],
  existingPaths: new Set(),
  statCalls: [],
  forceConflictOnce: false,
  settings: {
    "editor.fontFamily": "'Mock Mono', monospace",
    "editor.fontSize": 15,
    "editor.lineHeight": 0,
    "editor.tabSize": 2,
    "editor.wordWrap": "off",
    "mdviewer.defaultMode": "source",
    "mdviewer.defaultWidthMode": "fixed",
    "mdviewer.editorWidth": 720,
    "mdviewer.editorAlign": "right",
    "mdviewer.codeLineNumbers": true,
  },
};

const workspace = {
  workspaceFolders: [{ uri: Uri.file("/home/louis/proj") }],
  getWorkspaceFolder(uri) {
    return uri.fsPath.startsWith("/home/louis/proj/") ? workspace.workspaceFolders[0] : undefined;
  },
  getConfiguration(section) {
    return makeConfig(section);
  },
  onDidChangeTextDocument(cb) {
    state.listeners.change.push(cb);
    return {
      dispose() {
        state.listeners.change = state.listeners.change.filter((f) => f !== cb);
      },
    };
  },
  onDidChangeConfiguration(cb) {
    state.listeners.config.push(cb);
    return {
      dispose() {
        state.listeners.config = state.listeners.config.filter((f) => f !== cb);
      },
    };
  },
  onDidSaveTextDocument(cb) {
    state.listeners.save.push(cb);
    return {
      dispose() {
        state.listeners.save = state.listeners.save.filter((f) => f !== cb);
      },
    };
  },
  createFileSystemWatcher(pattern) {
    const watcher = {
      pattern,
      disposed: false,
      changeCbs: [],
      createCbs: [],
      onDidChange(cb) {
        watcher.changeCbs.push(cb);
        return {
          dispose() {
            watcher.changeCbs = watcher.changeCbs.filter((f) => f !== cb);
          },
        };
      },
      onDidCreate(cb) {
        watcher.createCbs.push(cb);
        return {
          dispose() {
            watcher.createCbs = watcher.createCbs.filter((f) => f !== cb);
          },
        };
      },
      onDidDelete() {
        return { dispose() {} };
      },
      dispose() {
        watcher.disposed = true;
      },
    };
    state.watchers.push(watcher);
    return watcher;
  },
  // 模拟真实宿主：applyEdit 是异步落盘（有延迟），用来暴露快速连续编辑的竞态
  async applyEdit(edit) {
    await tick(12);
    const mode = state.applyEditMode;
    state.applyEditMode = null;
    if (mode === "fail-unchanged") return false;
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
    return mode !== "fail-already-applied";
  },
  fs: {
    async writeFile(uri, data) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      state.written.push({
        path: uri.fsPath,
        content: buf.toString("utf8"),
        bytes: buf,
      });
      state.existingPaths.add(uri.fsPath);
    },
    async createDirectory(uri) {
      state.createdDirs.push(uri.fsPath);
    },
    async stat(uri) {
      state.statCalls.push(uri.fsPath);
      if (state.forceConflictOnce) {
        state.forceConflictOnce = false;
        return { type: 1 };
      }
      if (state.existingPaths.has(uri.fsPath)) return { type: 1 };
      throw new Error("FileNotFound");
    },
    async readFile(uri) {
      if (!state.diskFiles.has(uri.fsPath)) throw new Error("FileNotFound");
      return Buffer.from(state.diskFiles.get(uri.fsPath), "utf8");
    },
  },
};

const vscode = {
  Uri,
  Position,
  Range,
  RelativePattern,
  WorkspaceEdit,
  TabInputCustom,
  ViewColumn,
  EndOfLine,
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  workspace,
  commands: {
    registerCommand(id, cb) {
      state.commands[id] = cb;
      return {
        dispose() {
          delete state.commands[id];
        },
      };
    },
    async executeCommand(id, ...args) {
      state.executed.push({ id, args });
      if (id === "vscode.openWith") return;
      const fn = state.commands[id];
      if (fn) return fn(...args);
    },
  },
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
    activeTextEditor: undefined,
    registerCustomEditorProvider(viewType, provider, options) {
      state.registered = { viewType, provider, options };
      return { dispose() {} };
    },
    async showInformationMessage(message) {
      state.infoMessages.push(message);
      return undefined;
    },
    tabGroups: {
      all: [],
      activeTabGroup: { activeTab: undefined },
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

function fireConfigChange(changedKey) {
  for (const cb of [...state.listeners.config]) {
    cb({
      affectsConfiguration(section) {
        return changedKey === section || changedKey.startsWith(section + ".");
      },
    });
  }
}

/* ================= 加载构建产物 ================= */
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "vscode") return vscode;
  return origLoad.call(this, request, parent, isMain);
};
const extPath = path.join(root, "extension/dist/extension.js");
if (!existsSync(extPath)) {
  console.error("extension/dist/extension.js 不存在，请先运行 npm run build:all");
  process.exit(1);
}
const ext = require(extPath);
Module._load = origLoad;

/** 归一化路径分隔符：Windows 下 path.join 产出反斜杠，而 mock 的 Uri.joinPath 产出正斜杠 */
const normFsPath = (p) => String(p).replace(/\\/g, "/");

const report = {};
const context = {
  extensionUri: Uri.file(path.join(root, "extension")),
  subscriptions: [],
};
ext.activate(context);

report.manifest = (() => {
  const pkg = JSON.parse(readFileSync(path.join(root, "extension/package.json"), "utf8"));
  return {
    name: pkg.name,
    publisher: pkg.publisher,
    version: pkg.version,
    license: pkg.license,
    icon: pkg.icon,
    iconExists: existsSync(path.join(root, "extension", pkg.icon || "")),
    readmeExists: existsSync(path.join(root, "extension/README.md")),
    licenseFileExists: existsSync(path.join(root, "extension/LICENSE")),
    viewType: pkg.contributes.customEditors[0].viewType,
    commands: pkg.contributes.commands.map((c) => c.command),
    configKeys: Object.keys(pkg.contributes.configuration.properties),
    explorerMenu: pkg.contributes.menus["explorer/context"].map((m) => m.command),
    editorTitleMenu: pkg.contributes.menus["editor/title"].map((m) => ({
      command: m.command,
      when: m.when,
      group: m.group,
    })),
    openSourceIcon: pkg.contributes.commands.find((c) => c.command === "mdviewer.openSource")?.icon,
  };
})();

report.registration = {
  viewType: state.registered?.viewType ?? null,
  contributesViewType: JSON.parse(readFileSync(path.join(root, "extension/package.json"), "utf8"))
    .contributes.customEditors[0].viewType,
  retainContext: state.registered?.options?.webviewOptions?.retainContextWhenHidden === true,
  multipleEditors: state.registered?.options?.supportsMultipleEditorsPerDocument === true,
  registeredCommands: Object.keys(state.commands).sort(),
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
  assetsRewritten:
    !webview.html.includes('"./assets/') && webview.html.includes("https://res.test"),
  rootsIncludeWorkspace: webview.options?.localResourceRoots?.some(
    (u) => normFsPath(u.fsPath) === "/home/louis/proj",
  ),
  rootsIncludeExtension: webview.options?.localResourceRoots?.some((u) =>
    normFsPath(u.fsPath).endsWith("/extension/media"),
  ),
  rootsIncludeDocDir: webview.options?.localResourceRoots?.some(
    (u) => normFsPath(u.fsPath) === "/home/louis/proj",
  ),
};

/* ---------- ready → init（含宿主设置） ---------- */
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
  settings: init?.settings,
};

/* ---------- webview 增量编辑 → WorkspaceEdit，且不回传 update ---------- */
webview.emit({
  type: "edit",
  changes: [{ from: 0, to: 1, insert: "##" }],
  text: "## 标题\n\n正文\n",
});
await tick(40);
report.editSingle = {
  docText: doc.text,
  applied: doc.text === "## 标题\n\n正文\n",
  dirty: doc.isDirty,
  echoUpdates: webview.posted.filter((m) => m.type === "update").length,
  dirtyMessages: webview.posted.filter((m) => m.type === "dirty").map((m) => m.dirty),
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
await tick(40);
report.editMulti = {
  docText: doc.text,
  applied: doc.text === "标题\n\n**正文**\n",
  echoUpdates: webview.posted.filter((m) => m.type === "update").length,
};

/* ---------- 外部修改 → 下发 update ---------- */
const updatesBeforeExternal = webview.posted.filter((m) => m.type === "update").length;
doc.text = "标题\n\n**正文**\n外部修改\n";
doc.isDirty = true;
for (const cb of [...state.listeners.change]) {
  cb({ document: doc, contentChanges: [{ text: "外部修改" }] });
}
await tick();
report.externalUpdate = {
  lastUpdate: webview.posted.filter((m) => m.type === "update").at(-1)?.text,
  matches: webview.posted.filter((m) => m.type === "update").at(-1)?.text === doc.text,
  newUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeExternal,
  dirtyLast: webview.posted.filter((m) => m.type === "dirty").at(-1)?.dirty,
};

/* ---------- 磁盘文件被外部改写 → VS Code 重载（contentChanges 为空）也下发 update ---------- */
const updatesBeforeDiskReload = webview.posted.filter((m) => m.type === "update").length;
doc.text = "标题\n\n**正文**\n磁盘外部改写\n";
doc.isDirty = false;
for (const cb of [...state.listeners.change]) {
  cb({ document: doc, contentChanges: [] });
}
await tick();
report.diskReloadUpdate = {
  lastUpdate: webview.posted.filter((m) => m.type === "update").at(-1)?.text,
  matches: webview.posted.filter((m) => m.type === "update").at(-1)?.text === doc.text,
  newUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeDiskReload,
  dirtyLast: webview.posted.filter((m) => m.type === "dirty").at(-1)?.dirty,
};

/* ---------- 磁盘外部改写但没有文档事件（AI 助手直接写盘）→ 文件监听兜底对齐 ---------- */
{
  const diskText = "标题\n\n**正文**\nAI 外部改写\n";
  state.diskFiles.set(doc.uri.fsPath, diskText);
  const savesBeforeWatcher = doc.saveCalls;
  const updatesBeforeWatcher = webview.posted.filter((m) => m.type === "update").length;
  for (const w of state.watchers) {
    if (w.disposed) continue;
    for (const cb of [...w.changeCbs]) cb(doc.uri);
  }
  await tick(160);
  report.watcherReconcile = {
    docText: doc.text,
    matchesDisk: doc.text === diskText,
    dirtyAfter: doc.isDirty,
    saveDelta: doc.saveCalls - savesBeforeWatcher,
    lastUpdate: webview.posted.filter((m) => m.type === "update").at(-1)?.text,
    newUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeWatcher,
  };

  // 文档有未保存修改时不覆盖（保持冲突语义）
  doc.isDirty = true;
  const dirtyText = doc.text;
  state.diskFiles.set(doc.uri.fsPath, "标题\n\n磁盘又被改写\n");
  for (const w of state.watchers) {
    if (w.disposed) continue;
    for (const cb of [...w.changeCbs]) cb(doc.uri);
  }
  await tick(160);
  report.watcherReconcile.dirtyGuardKept = doc.text === dirtyText;
  doc.isDirty = false;
  state.diskFiles.set(doc.uri.fsPath, dirtyText);
}

/* ---------- 不同步保护：丢弃增量，回发宿主真值 ---------- */
doc.text = "宿主被别人改了";
webview.emit({ type: "edit", changes: [{ from: 0, to: 0, insert: "Z" }], text: "Z宿主被别人改了" });
await tick(40);
report.desync = {
  docUnchanged: doc.text === "宿主被别人改了",
  resyncSent: webview.posted.filter((m) => m.type === "update").at(-1)?.text === "宿主被别人改了",
};
// 重新对齐后再编辑应正常
webview.emit({ type: "edit", changes: [{ from: 0, to: 0, insert: "Z" }], text: "Z宿主被别人改了" });
await tick(40);
report.afterResyncEdit = doc.text;

/* ---------- 失效增量（自称文本与增量结果不一致 / 越界）→ 不应用，回发宿主真值 ---------- */
const baseForInvalid = doc.text;
const updatesBeforeInvalid = webview.posted.filter((m) => m.type === "update").length;
webview.emit({
  type: "edit",
  changes: [{ from: 0, to: 0, insert: "Q" }],
  text: "完全对不上的文本",
});
webview.emit({
  type: "edit",
  changes: [{ from: 0, to: 999999, insert: "Q" }],
  text: "越界",
});
await tick(80);
report.invalidEdits = {
  docUnchanged: doc.text === baseForInvalid,
  resyncUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeInvalid,
  lastUpdateMatches:
    webview.posted.filter((m) => m.type === "update").at(-1)?.text === baseForInvalid,
};

/* ---------- 串行队列：连续两条增量（第二条基线依赖第一条） ---------- */
const baseForQueue = doc.text;
const updatesBeforeQueue = webview.posted.filter((m) => m.type === "update").length;
webview.emit({
  type: "edit",
  changes: [{ from: baseForQueue.length, to: baseForQueue.length, insert: "A" }],
  text: baseForQueue + "A",
});
webview.emit({
  type: "edit",
  changes: [{ from: baseForQueue.length + 1, to: baseForQueue.length + 1, insert: "B" }],
  text: baseForQueue + "AB",
});
await tick(80);
report.queuedEdits = {
  docText: doc.text,
  expected: baseForQueue + "AB",
  applied: doc.text === baseForQueue + "AB",
  echoUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeQueue,
};

/* ---------- 保存等待队列：先发编辑再立刻保存，保存快照必须包含未落盘的编辑 ---------- */
const baseBeforeSave = doc.text;
const savesBefore = doc.saveCalls;
webview.emit({
  type: "edit",
  changes: [{ from: baseBeforeSave.length, to: baseBeforeSave.length, insert: "C" }],
  text: baseBeforeSave + "C",
});
webview.emit({ type: "save" });
await tick(80);
report.save = {
  saveCalls: doc.saveCalls - savesBefore,
  savedLatest: state.savedSnapshots.at(-1),
  includesPendingEdit: state.savedSnapshots.at(-1) === baseBeforeSave + "C",
  status: webview.posted.filter((m) => m.type === "status").at(-1)?.message,
  dirtyAfterSave: webview.posted.filter((m) => m.type === "dirty").at(-1)?.dirty,
};

/* ---------- 撤销/重做：Webview 发出的反向增量同样经队列写回宿主 ---------- */
const beforeUndo = doc.text;
const updatesBeforeUndo = webview.posted.filter((m) => m.type === "update").length;
webview.emit({
  type: "edit",
  changes: [{ from: beforeUndo.length, to: beforeUndo.length, insert: "D" }],
  text: beforeUndo + "D",
});
await tick(40);
const afterD = doc.text;
// webview 按下 Ctrl+Z：CM 历史生成反向增量（删除末尾 D）并附带最终文本
webview.emit({
  type: "edit",
  changes: [{ from: beforeUndo.length, to: afterD.length, insert: "" }],
  text: beforeUndo,
});
await tick(40);
const afterUndo = doc.text;
// webview 按下 Ctrl+Y：重做，重新插入 D
webview.emit({
  type: "edit",
  changes: [{ from: beforeUndo.length, to: beforeUndo.length, insert: "D" }],
  text: beforeUndo + "D",
});
await tick(40);
report.undoRedo = {
  afterD,
  afterUndoMatches: afterUndo === beforeUndo,
  afterRedoMatches: doc.text === beforeUndo + "D",
  echoUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeUndo,
};

/* ---------- applyEdit 失败兜底：静默对齐（不再弹「应用编辑失败」）---------- */
const beforeFail = doc.text;
const statusCountBeforeFail = webview.posted.filter((m) => m.type === "status").length;
const updatesBeforeFail = webview.posted.filter((m) => m.type === "update").length;
state.applyEditMode = "fail-unchanged";
webview.emit({
  type: "edit",
  changes: [{ from: doc.text.length, to: doc.text.length, insert: "F" }],
  text: doc.text + "F",
});
await tick(60);
const failUnchanged = {
  docUnchanged: doc.text === beforeFail,
  resyncUpdate: webview.posted.filter((m) => m.type === "update").at(-1)?.text === beforeFail,
  newUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeFail,
  statusDelta: webview.posted.filter((m) => m.type === "status").length - statusCountBeforeFail,
};
// applyEdit 报告失败但宿主文档其实已到达目标文本：静默接受，不再回发 update
const updatesBeforeAlready = webview.posted.filter((m) => m.type === "update").length;
state.applyEditMode = "fail-already-applied";
webview.emit({
  type: "edit",
  changes: [{ from: doc.text.length, to: doc.text.length, insert: "G" }],
  text: doc.text + "G",
});
await tick(60);
const failAlready = {
  docApplied: doc.text === beforeFail + "G",
  newUpdates: webview.posted.filter((m) => m.type === "update").length - updatesBeforeAlready,
  statusDelta: webview.posted.filter((m) => m.type === "status").length - statusCountBeforeFail,
};
webview.emit({
  type: "edit",
  changes: [{ from: doc.text.length, to: doc.text.length, insert: "H" }],
  text: doc.text + "H",
});
await tick(60);
report.applyEditFailure = {
  failUnchanged,
  failAlready,
  afterRecover: doc.text,
};

/* ---------- 宿主原生撤销（外部修改事件）→ webview update 回放 ---------- */
doc.text = beforeUndo;
for (const cb of [...state.listeners.change]) {
  cb({ document: doc, contentChanges: [{ text: "native undo" }] });
}
await tick();
report.nativeUndo = {
  lastUpdate: webview.posted.filter((m) => m.type === "update").at(-1)?.text,
  matches: webview.posted.filter((m) => m.type === "update").at(-1)?.text === doc.text,
};

/* ---------- 宿主原生撤销/重做拦截：恢复原文 + 转发 history 给 webview，由 CM 单一历史栈执行 ---------- */
{
  const preUndo = doc.text;
  const updatesBeforeHostUndo = webview.posted.filter((m) => m.type === "update").length;
  // 模拟 VS Code 菜单 Undo：宿主栈把文档回退成旧版本（reason = Undo）
  doc.text = preUndo.slice(0, -1);
  for (const cb of [...state.listeners.change]) {
    cb({ document: doc, contentChanges: [{ text: "host undo" }], reason: 1 });
  }
  await tick(70);
  const restored = doc.text;
  const historyMsg = webview.posted.filter((m) => m.type === "history").at(-1);
  const updatesDuringHostUndo =
    webview.posted.filter((m) => m.type === "update").length - updatesBeforeHostUndo;
  // webview 收到 history 后按 CM 历史撤销，回传反向增量
  webview.emit({
    type: "edit",
    changes: [{ from: preUndo.length - 1, to: preUndo.length, insert: "" }],
    text: preUndo.slice(0, -1),
  });
  await tick(60);
  const afterUndoEdit = doc.text;
  // 宿主菜单 Redo：同样先恢复再转发，由 webview 回传重做增量
  const beforeRedo = doc.text;
  doc.text = preUndo;
  for (const cb of [...state.listeners.change]) {
    cb({ document: doc, contentChanges: [{ text: "host redo" }], reason: 2 });
  }
  await tick(70);
  const restoredRedo = doc.text;
  const redoMsg = webview.posted.filter((m) => m.type === "history").at(-1);
  webview.emit({
    type: "edit",
    changes: [{ from: beforeRedo.length, to: beforeRedo.length, insert: "C" }],
    text: beforeRedo + "C",
  });
  await tick(60);
  report.hostHistory = {
    preUndo,
    restored,
    historyMsg,
    updatesDuringHostUndo,
    afterUndoEdit,
    restoredRedo,
    redoMsg,
    afterRedoEdit: doc.text,
  };
}

/* ---------- 设置热更新：editor.* 变更 → settings 消息（排版） ---------- */
state.settings["editor.fontSize"] = 20;
state.settings["editor.wordWrap"] = "on";
state.settings["editor.lineHeight"] = 28;
fireConfigChange("editor.fontSize");
await tick();
const settingsAfterEditor = webview.posted.filter((m) => m.type === "settings").at(-1)?.settings;
report.settingsHotUpdate = {
  fontSize: settingsAfterEditor?.typography.fontSize,
  wordWrap: settingsAfterEditor?.typography.wordWrap,
  lineHeight: settingsAfterEditor?.typography.lineHeight,
  defaultModeUnchanged: settingsAfterEditor?.defaultMode,
};

// mdviewer.* 变更 → settings 消息（扩展行为）
state.settings["mdviewer.defaultMode"] = "live";
state.settings["mdviewer.defaultWidthMode"] = "auto";
state.settings["mdviewer.editorWidth"] = 900;
state.settings["mdviewer.editorAlign"] = "center";
state.settings["mdviewer.codeLineNumbers"] = false;
fireConfigChange("mdviewer.defaultMode");
await tick();
const settingsAfterViewer = webview.posted.filter((m) => m.type === "settings").at(-1)?.settings;
report.settingsHotUpdate.viewer = {
  defaultMode: settingsAfterViewer?.defaultMode,
  codeLineNumbers: settingsAfterViewer?.codeLineNumbers,
  layout: settingsAfterViewer?.layout,
};
// 无关配置变更不应发 settings
const settingsCountBeforeNoise = webview.posted.filter((m) => m.type === "settings").length;
fireConfigChange("workbench.editorAssociations");
await tick();
report.settingsHotUpdate.unrelatedIgnored =
  webview.posted.filter((m) => m.type === "settings").length === settingsCountBeforeNoise;

/* ---------- dirty 标签页事件 ---------- */
doc.isDirty = true;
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

/* ---------- 粘贴/拖入图片：保存到 assets/ 或同目录、重名不覆盖、异常回退 ---------- */
{
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgQIAHwQ2WQAAAABJRU5ErkJggg==";
  const pngBytes = Buffer.from(pngBase64, "base64");

  // 默认（未显式配置 imageSaveDir）应保存到同级 assets/ 目录
  delete state.settings["mdviewer.imageSaveDir"];
  const writesBeforeAssets = state.written.length;
  webview.emit({
    type: "saveImage",
    requestId: "img-assets",
    data: pngBase64,
    mimeType: "image/png",
    fileName: "shot.png",
  });
  await tick(60);
  const savedAssets = webview.posted
    .filter((m) => m.type === "imageSaved" && m.requestId === "img-assets")
    .at(-1);
  const assetWrite = state.written.at(-1);

  // 显式配置为空 → 保存到 Markdown 同目录
  state.settings["mdviewer.imageSaveDir"] = "";
  webview.emit({
    type: "saveImage",
    requestId: "img-same-dir",
    data: pngBase64,
    mimeType: "image/png",
    fileName: "shot.png",
  });
  await tick(60);
  const savedSameDir = webview.posted
    .filter((m) => m.type === "imageSaved" && m.requestId === "img-same-dir")
    .at(-1);

  // 强制第一次 stat 报告已存在 → 文件名追加 -1，不覆盖已有文件
  state.settings["mdviewer.imageSaveDir"] = "assets";
  state.forceConflictOnce = true;
  const statBeforeConflict = state.statCalls.length;
  webview.emit({
    type: "saveImage",
    requestId: "img-conflict",
    data: pngBase64,
    mimeType: "image/png",
    fileName: "shot.png",
  });
  await tick(60);
  const savedConflict = webview.posted
    .filter((m) => m.type === "imageSaved" && m.requestId === "img-conflict")
    .at(-1);

  // 非法 base64 / 不支持的格式 → imageError
  webview.emit({
    type: "saveImage",
    requestId: "img-bad-data",
    data: "!!!not-base64!!!",
    mimeType: "image/png",
    fileName: "bad.png",
  });
  webview.emit({
    type: "saveImage",
    requestId: "img-bad-type",
    data: pngBase64,
    mimeType: "application/octet-stream",
    fileName: "evil.exe",
  });
  await tick(60);
  const imgErrors = webview.posted.filter((m) => m.type === "imageError");

  report.pasteImage = {
    assetsPath: savedAssets?.relativePath,
    assetsPathOk: /^assets\/image-\d{8}-\d{6}-[0-9a-f]{8}\.png$/.test(
      savedAssets?.relativePath ?? "",
    ),
    assetsFsPath: assetWrite?.path,
    assetsFsPathOk: assetWrite?.path === `/home/louis/proj/${savedAssets?.relativePath}`,
    assetsBytesMatch: assetWrite?.bytes?.equals(pngBytes) === true,
    newWrites: state.written.length - writesBeforeAssets,
    createdAssetsDir: state.createdDirs.includes("/home/louis/proj/assets"),
    sameDirPath: savedSameDir?.relativePath,
    sameDirOk: /^image-\d{8}-\d{6}-[0-9a-f]{8}\.png$/.test(savedSameDir?.relativePath ?? ""),
    conflictPath: savedConflict?.relativePath,
    conflictSuffixed: /-1\.png$/.test(savedConflict?.relativePath ?? ""),
    conflictStatCalls: state.statCalls.length - statBeforeConflict,
    errors: imgErrors.map((m) => ({ requestId: m.requestId, message: m.message })),
    badDataRejected: imgErrors.some((m) => m.requestId === "img-bad-data"),
    badTypeRejected: imgErrors.some((m) => m.requestId === "img-bad-type"),
  };
}

/* ---------- 命令：Open with MDViewer / Set as Default / Restore ---------- */
{
  const target = Uri.file("/home/louis/proj/docs/guide.md");
  await state.commands["mdviewer.openWith"](target);
  report.commandOpenWith = state.executed.at(-1);

  // 无参数且没有活动编辑器 → 提示
  await state.commands["mdviewer.openWith"]();
  report.commandOpenWithNoTarget = state.infoMessages.at(-1);

  // 在新标签页用默认文本编辑器打开源码
  await state.commands["mdviewer.openSource"](target);
  report.commandOpenSource = state.executed.at(-1);
  await state.commands["mdviewer.openSource"]();
  report.commandOpenSourceNoTarget = state.infoMessages.at(-1);

  // 设为默认：保留已有其它关联，只写入 *.md / *.markdown
  state.settings["workbench.editorAssociations"] = { "*.txt": "default" };
  await state.commands["mdviewer.setAsDefault"]();
  report.commandSetDefault = {
    updated: state.configUpdates.at(-1),
    message: state.infoMessages.at(-1),
  };

  // 恢复默认：只移除指向 mdviewer 的关联
  state.settings["workbench.editorAssociations"] = {
    "*.txt": "default",
    "*.md": "mdviewer.markdownEditor",
    "*.markdown": "mdviewer.markdownEditor",
  };
  await state.commands["mdviewer.restoreDefaultEditor"]();
  report.commandRestoreDefault = {
    updated: state.configUpdates.at(-1),
    message: state.infoMessages.at(-1),
  };
}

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
  listenersCleared:
    state.listeners.change.length === 0 &&
    state.listeners.tabs.length === 0 &&
    state.listeners.config.length === 0 &&
    state.listeners.save.length === 0,
};

/* ---------- 多编辑器同文档：广播 + 过期基线校验 ---------- */
{
  const shared = new FakeDocument(Uri.file("/home/louis/proj/shared.md"), "共享\n");
  state.doc = shared;
  const viewA = makeWebview();
  const viewB = makeWebview();
  const panelA = makePanel(viewA);
  const panelB = makePanel(viewB);
  state.registered.provider.resolveCustomTextEditor(shared, panelA, {});
  state.registered.provider.resolveCustomTextEditor(shared, panelB, {});
  viewA.emit({ type: "ready" });
  viewB.emit({ type: "ready" });
  await tick();
  const initA = viewA.posted.find((m) => m.type === "init");
  const initB = viewB.posted.find((m) => m.type === "init");

  // A 追加 "A" → 宿主文档更新，B 收到 update，A 不收到回声
  viewA.emit({
    type: "edit",
    changes: [{ from: 3, to: 3, insert: "A" }],
    text: "共享\nA",
  });
  await tick(50);
  const afterA = {
    doc: shared.text,
    aUpdates: viewA.posted.filter((m) => m.type === "update").length,
    bLastUpdate: viewB.posted.filter((m) => m.type === "update").at(-1)?.text,
  };

  // B 基于新基线追加 "B" → A 收到 update
  viewB.emit({
    type: "edit",
    changes: [{ from: 4, to: 4, insert: "B" }],
    text: "共享\nAB",
  });
  await tick(50);
  const afterB = {
    doc: shared.text,
    bUpdates: viewB.posted.filter((m) => m.type === "update").length,
    aLastUpdate: viewA.posted.filter((m) => m.type === "update").at(-1)?.text,
  };

  // B 基于过期基线（"共享\n"）发增量 → 丢弃并让其对齐宿主真值 "共享\nAB"
  viewB.emit({
    type: "edit",
    changes: [{ from: 3, to: 3, insert: "X" }],
    text: "共享\nX",
  });
  await tick(50);
  const afterStale = {
    doc: shared.text,
    bLastUpdate: viewB.posted.filter((m) => m.type === "update").at(-1)?.text,
  };

  report.multiEditor = {
    initAOk: initA?.text === "共享\n",
    initBOk: initB?.text === "共享\n",
    afterA,
    afterB,
    afterStale,
  };

  panelA.dispose();
  panelB.dispose();
}

/* ---------- CRLF 文档：webview 收到 LF 文本，增量按宿主偏移落盘 ---------- */
{
  const crlfDoc = new FakeDocument(Uri.file("/home/louis/proj/crlf.md"), "# 标题\r\n\r\n正文\r\n");
  state.doc = crlfDoc;
  const view = makeWebview();
  const panel = makePanel(view);
  state.registered.provider.resolveCustomTextEditor(crlfDoc, panel, {});
  view.emit({ type: "ready" });
  await tick();
  const init = view.posted.find((m) => m.type === "init");

  // webview 侧文档是 LF 形态：删掉第 3 行的"正"（LF 偏移 6..7）
  view.emit({
    type: "edit",
    changes: [{ from: 6, to: 7, insert: "" }],
    text: "# 标题\n\n文\n",
  });
  await tick(60);
  const afterDelete = {
    doc: crlfDoc.text,
    applied: crlfDoc.text === "# 标题\r\n\r\n文\r\n",
    echoUpdates: view.posted.filter((m) => m.type === "update").length,
  };

  // 在第 3 行行尾插入一个换行（LF 偏移 7）：宿主应落成 CRLF
  view.emit({
    type: "edit",
    changes: [{ from: 7, to: 7, insert: "\n新行" }],
    text: "# 标题\n\n文\n新行\n",
  });
  await tick(60);
  const afterInsert = {
    doc: crlfDoc.text,
    applied: crlfDoc.text === "# 标题\r\n\r\n文\r\n新行\r\n",
    echoUpdates: view.posted.filter((m) => m.type === "update").length,
  };

  report.crlf = {
    initText: init?.text,
    initIsLf: init?.text === "# 标题\n\n正文\n",
    afterDelete,
    afterInsert,
    // 全文换行都是 CRLF，没有混入孤立 LF
    onlyCrlf:
      (crlfDoc.text.match(/\n/g) || []).length === (crlfDoc.text.match(/\r\n/g) || []).length,
  };
  panel.dispose();
}

console.log(JSON.stringify(report, null, 2));

/* ================= 断言 ================= */
const { check, eq, deepEq, finish } = createChecks();
const extPkg = JSON.parse(readFileSync(path.join(root, "extension/package.json"), "utf8"));

// manifest 与注册
eq("manifest.name", report.manifest.name, "mdviewer");
eq("manifest.publisher", report.manifest.publisher, "louisyoung7");
eq("manifest.version 与 package.json 一致", report.manifest.version, extPkg.version);
eq("manifest.license", report.manifest.license, "MIT");
check(
  "图标 / README / LICENSE 存在",
  report.manifest.iconExists && report.manifest.readmeExists && report.manifest.licenseFileExists,
);
eq("manifest.viewType", report.manifest.viewType, "mdviewer.markdownEditor");
deepEq("manifest.commands", report.manifest.commands, [
  "mdviewer.openWith",
  "mdviewer.openSource",
  "mdviewer.setAsDefault",
  "mdviewer.restoreDefaultEditor",
]);
deepEq("manifest.configKeys", report.manifest.configKeys, [
  "mdviewer.defaultMode",
  "mdviewer.defaultWidthMode",
  "mdviewer.editorWidth",
  "mdviewer.editorAlign",
  "mdviewer.imageSaveDir",
  "mdviewer.codeLineNumbers",
  "mdviewer.darkInvertSvg",
]);
deepEq("manifest.explorerMenu", report.manifest.explorerMenu, ["mdviewer.openWith"]);
deepEq("manifest.editorTitleMenu", report.manifest.editorTitleMenu, [
  {
    command: "mdviewer.openSource",
    when: "activeCustomEditorId == mdviewer.markdownEditor",
    group: "navigation@1",
  },
]);
eq("manifest.openSourceIcon", report.manifest.openSourceIcon, "$(edit)");
eq("registration.viewType", report.registration.viewType, report.registration.contributesViewType);
check("registration.retainContext", report.registration.retainContext);
check("registration.multipleEditors", report.registration.multipleEditors);
deepEq("registration.registeredCommands", report.registration.registeredCommands, [
  "mdviewer.openSource",
  "mdviewer.openWith",
  "mdviewer.restoreDefaultEditor",
  "mdviewer.setAsDefault",
]);

// HTML / 初始化
check("HTML enableScripts", report.html.enableScripts);
check("HTML CSP", report.html.hasCsp);
check("HTML nonce", report.html.hasNonce);
check("HTML 资源路径改写", report.html.assetsRewritten);
check(
  "HTML localResourceRoots 包含工作区/扩展/文档目录",
  report.html.rootsIncludeWorkspace &&
    report.html.rootsIncludeExtension &&
    report.html.rootsIncludeDocDir,
);
check(
  "init 已发送且文本一致",
  report.init.posted && report.init.textMatches && report.init.fileName === "README.md",
);
eq("init.resourceBase", report.init.resourceBase, "https://res.test/home/louis/proj/");
eq("init.resourceRoot", report.init.resourceRoot, "https://res.test/home/louis/proj/");
eq("init.dirty", report.init.dirty, false);
deepEq("init.settings", report.init.settings, {
  typography: {
    fontFamily: "'Mock Mono', monospace",
    fontSize: 15,
    lineHeight: 0,
    tabSize: 2,
    wordWrap: false,
  },
  defaultMode: "source",
  codeLineNumbers: true,
  darkInvertSvg: true,
  layout: { widthMode: "fixed", width: 720, align: "right" },
});

// 增量编辑与同步
eq("editSingle.docText", report.editSingle.docText, "## 标题\n\n正文\n");
check(
  "editSingle 已应用且无回声",
  report.editSingle.applied && report.editSingle.echoUpdates === 0,
);
check(
  "editSingle dirty 状态",
  report.editSingle.dirty === true && report.editSingle.dirtyMessages.join() === "true",
);
eq("editMulti.docText", report.editMulti.docText, "标题\n\n**正文**\n");
check("editMulti 已应用且无回声", report.editMulti.applied && report.editMulti.echoUpdates === 0);
eq("externalUpdate.lastUpdate", report.externalUpdate.lastUpdate, "标题\n\n**正文**\n外部修改\n");
check(
  "externalUpdate 下发与 dirty",
  report.externalUpdate.matches &&
    report.externalUpdate.newUpdates === 1 &&
    report.externalUpdate.dirtyLast === true,
);
eq(
  "diskReloadUpdate.lastUpdate",
  report.diskReloadUpdate.lastUpdate,
  "标题\n\n**正文**\n磁盘外部改写\n",
);
check(
  "磁盘重载（contentChanges 为空）下发 update 且同步 dirty",
  report.diskReloadUpdate.matches &&
    report.diskReloadUpdate.newUpdates === 1 &&
    report.diskReloadUpdate.dirtyLast === false,
);
eq(
  "watcherReconcile.lastUpdate",
  report.watcherReconcile.lastUpdate,
  "标题\n\n**正文**\nAI 外部改写\n",
);
check(
  "文件监听兜底：无文档事件也把磁盘内容对齐进文档与预览",
  report.watcherReconcile.matchesDisk &&
    report.watcherReconcile.dirtyAfter === false &&
    report.watcherReconcile.saveDelta === 1 &&
    report.watcherReconcile.newUpdates === 1,
);
check("文件监听兜底：文档 dirty 时不覆盖", report.watcherReconcile.dirtyGuardKept === true);
check("desync 丢弃增量并回发宿主真值", report.desync.docUnchanged && report.desync.resyncSent);
eq("afterResyncEdit", report.afterResyncEdit, "Z宿主被别人改了");
check(
  "invalidEdits 全部拒绝并对齐",
  report.invalidEdits.docUnchanged &&
    report.invalidEdits.resyncUpdates === 2 &&
    report.invalidEdits.lastUpdateMatches,
);
eq("queuedEdits.docText", report.queuedEdits.docText, report.queuedEdits.expected);
check(
  "queuedEdits 串行应用且无回声",
  report.queuedEdits.applied && report.queuedEdits.echoUpdates === 0,
);
eq("save.saveCalls", report.save.saveCalls, 1);
eq("save.savedLatest", report.save.savedLatest, "Z宿主被别人改了ABC");
check(
  "save 等待队列并复位 dirty",
  report.save.includesPendingEdit &&
    report.save.status === "已保存 README.md" &&
    report.save.dirtyAfterSave === false,
);
eq("undoRedo.afterD", report.undoRedo.afterD, "Z宿主被别人改了ABCD");
check(
  "undoRedo 撤销/重做一致且无回声",
  report.undoRedo.afterUndoMatches &&
    report.undoRedo.afterRedoMatches &&
    report.undoRedo.echoUpdates === 0,
);

// 应用编辑失败与原生撤销
check(
  "applyEditFailure fail-unchanged 回发宿主真值",
  report.applyEditFailure.failUnchanged.docUnchanged &&
    report.applyEditFailure.failUnchanged.resyncUpdate &&
    report.applyEditFailure.failUnchanged.newUpdates === 1 &&
    report.applyEditFailure.failUnchanged.statusDelta === 0,
);
check(
  "applyEditFailure fail-already-applied 不重复下发",
  report.applyEditFailure.failAlready.docApplied &&
    report.applyEditFailure.failAlready.newUpdates === 0 &&
    report.applyEditFailure.failAlready.statusDelta === 0,
);
eq("applyEditFailure.afterRecover", report.applyEditFailure.afterRecover, "Z宿主被别人改了ABCDGH");
check(
  "nativeUndo 回放一致",
  report.nativeUndo.matches && report.nativeUndo.lastUpdate === "Z宿主被别人改了ABC",
);
check(
  "宿主撤销/重做拦截并转发 CM 历史",
  report.hostHistory.restored === report.hostHistory.preUndo &&
    report.hostHistory.historyMsg?.type === "history" &&
    report.hostHistory.historyMsg?.action === "undo" &&
    report.hostHistory.updatesDuringHostUndo === 0 &&
    report.hostHistory.afterUndoEdit === report.hostHistory.preUndo.slice(0, -1) &&
    report.hostHistory.restoredRedo === report.hostHistory.afterUndoEdit &&
    report.hostHistory.redoMsg?.type === "history" &&
    report.hostHistory.redoMsg?.action === "redo" &&
    report.hostHistory.afterRedoEdit === report.hostHistory.preUndo,
  JSON.stringify(report.hostHistory),
);

// 设置热更新与 dirty
check(
  "settingsHotUpdate 排版热更新",
  report.settingsHotUpdate.fontSize === 20 &&
    report.settingsHotUpdate.wordWrap === true &&
    report.settingsHotUpdate.lineHeight === 28,
);
check(
  "settingsHotUpdate 不改变已打开文档模式",
  report.settingsHotUpdate.defaultModeUnchanged === "source",
);
deepEq("settingsHotUpdate.viewer", report.settingsHotUpdate.viewer, {
  defaultMode: "live",
  codeLineNumbers: false,
  layout: { widthMode: "auto", width: 900, align: "center" },
});
check("settingsHotUpdate 忽略无关事件", report.settingsHotUpdate.unrelatedIgnored === true);
deepEq("dirty 消息", report.dirty, { type: "dirty", dirty: true });

// 外链 / 剪贴板 / 导出
deepEq("sideEffects.openedSafe", report.sideEffects.openedSafe, ["https://example.com/a"]);
check(
  "sideEffects 拦截不安全链接",
  report.sideEffects.blockedUnsafe && report.sideEffects.blockedMessage,
);
eq("sideEffects.clipboard", report.sideEffects.clipboard, "const a = 1;");
eq("sideEffects.exported.path", report.sideEffects.exported.path, "/home/louis/proj/exported.md");
eq("sideEffects.exported.content", report.sideEffects.exported.content, "# 导出内容\n");
check(
  "sideEffects 导出状态",
  report.sideEffects.exportDialogCalls === 1 &&
    report.sideEffects.exportStatus === "已导出 exported.md",
);

// 粘贴图片
check(
  "pasteImage 默认保存到 assets",
  /^assets\/image-\d{8}-\d{6}-[0-9a-f]{8}\.png$/.test(report.pasteImage.assetsPath) &&
    report.pasteImage.assetsPathOk &&
    report.pasteImage.assetsFsPathOk,
);
check(
  "pasteImage 字节与目录写入",
  report.pasteImage.assetsBytesMatch && report.pasteImage.createdAssetsDir,
);
check(
  "pasteImage 同目录与重名后缀",
  /^image-\d{8}-\d{6}-[0-9a-f]{8}\.png$/.test(report.pasteImage.sameDirPath) &&
    report.pasteImage.sameDirOk &&
    report.pasteImage.conflictSuffixed,
);
deepEq(
  "pasteImage 错误",
  report.pasteImage.errors.map((e) => e.message),
  ["图片数据格式无效", "不支持的图片格式"],
);
check(
  "pasteImage 错误已回传",
  report.pasteImage.badDataRejected && report.pasteImage.badTypeRejected,
);

// 命令
deepEq("commandOpenWith", report.commandOpenWith, {
  id: "vscode.openWith",
  args: [
    {
      scheme: "file",
      path: "/home/louis/proj/docs/guide.md",
      fsPath: "/home/louis/proj/docs/guide.md",
    },
    "mdviewer.markdownEditor",
  ],
});
eq("commandOpenWithNoTarget", report.commandOpenWithNoTarget, "没有可打开的 Markdown 文件");
deepEq("commandOpenSource", report.commandOpenSource, {
  id: "vscode.openWith",
  args: [
    {
      scheme: "file",
      path: "/home/louis/proj/docs/guide.md",
      fsPath: "/home/louis/proj/docs/guide.md",
    },
    "default",
    { viewColumn: -1, preview: false },
  ],
});
eq("commandOpenSourceNoTarget", report.commandOpenSourceNoTarget, "没有可打开的 Markdown 文件");
deepEq("commandSetDefault", report.commandSetDefault.updated, {
  key: "workbench.editorAssociations",
  value: {
    "*.txt": "default",
    "*.md": "mdviewer.markdownEditor",
    "*.markdown": "mdviewer.markdownEditor",
  },
});
deepEq("commandRestoreDefault", report.commandRestoreDefault.updated, {
  key: "workbench.editorAssociations",
  value: { "*.txt": "default" },
});

// dispose 与多编辑器
check("dispose 清理", report.dispose.noMorePosts && report.dispose.listenersCleared);
check("multiEditor 初始化", report.multiEditor.initAOk && report.multiEditor.initBOk);

// CRLF 文档
check("CRLF 文档：init 下发 LF 文本", report.crlf.initIsLf);
check(
  "CRLF 文档：删除按宿主偏移落盘且不回灌",
  report.crlf.afterDelete.applied && report.crlf.afterDelete.echoUpdates === 0,
  JSON.stringify(report.crlf.afterDelete),
);
check(
  "CRLF 文档：插入换行落成 CRLF",
  report.crlf.afterInsert.applied &&
    report.crlf.afterInsert.echoUpdates === 0 &&
    report.crlf.onlyCrlf,
  JSON.stringify(report.crlf.afterInsert),
);
deepEq("multiEditor.afterA", report.multiEditor.afterA, {
  doc: "共享\nA",
  aUpdates: 0,
  bLastUpdate: "共享\nA",
});
deepEq("multiEditor.afterB", report.multiEditor.afterB, {
  doc: "共享\nAB",
  bUpdates: 1,
  aLastUpdate: "共享\nAB",
});
deepEq("multiEditor.afterStale", report.multiEditor.afterStale, {
  doc: "共享\nAB",
  bLastUpdate: "共享\nAB",
});

finish();
