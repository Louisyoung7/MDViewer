/**
 * VS Code webview 桥接层（Webview 侧）。
 *
 * - `acquireVsCodeApi` 只在 VS Code webview 中存在：存在则走宿主同步（不写草稿、不碰本地文件），
 *   不存在则纯浏览器独立模式，由 main.ts 走 FileManager。
 * - 文档同步：本地编辑把 CodeMirror changes 增量发给扩展；宿主侧修改以最小差异回放，
 *   并用 `applyingRemote` 标志避免回声。文档真值始终是纯 Markdown 字符串。
 */
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { EditorHost } from "./host";
import type { HostToWebviewMessage, WebviewEdit, WebviewToHostMessage } from "./protocol";

export interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

let cachedApi: VsCodeApi | null | undefined;

/** 仅在 VS Code webview 中可用；`acquireVsCodeApi` 只能调用一次，结果缓存 */
export function getVsCodeApi(): VsCodeApi | null {
  if (cachedApi !== undefined) return cachedApi;
  cachedApi = typeof window.acquireVsCodeApi === "function" ? window.acquireVsCodeApi() : null;
  return cachedApi;
}

export interface VsCodeHost extends EditorHost {
  /** 宿主在 init 消息里下发两个资源前缀（以 / 结尾） */
  setResourceBase(base: string, root: string | null): void;
}

/**
 * 图片地址解析：有协议（http/data/blob…）或协议相对的地址原样返回；
 * 相对路径与 / 开头的路径分别按文档目录 / 工作区根转成 webview 资源 URI。
 */
export function resolveImageSrcWithBase(src: string, base: string, root: string | null): string {
  const s = src.trim();
  if (!s) return s;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(s)) return s;
  if (!base) return s;
  try {
    if (s.startsWith("/")) {
      return root ? new URL(s.slice(1), root).toString() : new URL(s, base).toString();
    }
    return new URL(s, base).toString();
  } catch {
    return s;
  }
}

export function createVsCodeHost(api: VsCodeApi): VsCodeHost {
  let base = "";
  let root: string | null = null;
  return {
    setResourceBase(nextBase, nextRoot) {
      base = nextBase;
      root = nextRoot;
    },
    resolveImageSrc(src) {
      return resolveImageSrcWithBase(src, base, root);
    },
    openLink(url) {
      api.postMessage({ type: "openLink", url } satisfies WebviewToHostMessage);
    },
    copyText(text) {
      api.postMessage({ type: "copyText", text } satisfies WebviewToHostMessage);
    },
  };
}

interface PersistedState {
  cursor?: number;
  mode?: "live" | "source";
  outlineWidth?: number;
  editorWidthMode?: "auto" | "fixed";
  editorWidth?: number;
  editorAlign?: "left" | "center" | "right";
}

export interface BridgeCallbacks {
  onFileName(name: string): void;
  onDirty(dirty: boolean): void;
  onStatus(message: string): void;
  /** init 已应用（文档、文件名、光标就绪） */
  onInit(): void;
}

/** 旧文本 → 新文本的最小单区间差异：外部修改回放时保留光标与滚动位置 */
export function diffText(
  oldText: string,
  newText: string,
): { from: number; to: number; insert: string } {
  let start = 0;
  const maxStart = Math.min(oldText.length, newText.length);
  while (start < maxStart && oldText.charCodeAt(start) === newText.charCodeAt(start)) start++;
  let endOld = oldText.length;
  let endNew = newText.length;
  while (
    endOld > start &&
    endNew > start &&
    oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)
  ) {
    endOld--;
    endNew--;
  }
  return { from: start, to: endOld, insert: newText.slice(start, endNew) };
}

export class VsCodeBridge {
  private initialized = false;
  private appliedInit = false;
  private applyingRemote = false;
  private readonly persisted: PersistedState;

  constructor(
    private readonly api: VsCodeApi,
    private readonly view: EditorView,
    private readonly host: VsCodeHost,
    private readonly callbacks: BridgeCallbacks,
  ) {
    const raw = api.getState();
    this.persisted = raw && typeof raw === "object" ? { ...(raw as PersistedState) } : {};
    window.addEventListener("message", this.onMessage);
    window.addEventListener("keydown", this.onKeydown, true);
    api.postMessage({ type: "ready" } satisfies WebviewToHostMessage);
  }

  /** 本地编辑（非宿主回放）→ 增量发给扩展 */
  handleLocalUpdate(text: string, update: ViewUpdate): void {
    if (this.applyingRemote || !this.initialized) return;
    const changes: WebviewEdit[] = [];
    update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      changes.push({ from: fromA, to: toA, insert: inserted.toString() });
    });
    if (changes.length === 0) return;
    this.api.postMessage({ type: "edit", changes, text } satisfies WebviewToHostMessage);
  }

  save(): void {
    this.api.postMessage({ type: "save" } satisfies WebviewToHostMessage);
  }

  exportMarkdown(text: string, suggestedName: string): void {
    this.api.postMessage({ type: "export", text, suggestedName } satisfies WebviewToHostMessage);
  }

  setPersistedState(patch: Partial<PersistedState>): void {
    Object.assign(this.persisted, patch);
    this.api.setState(this.persisted);
  }

  getPersistedMode(): "live" | "source" | undefined {
    return this.persisted.mode;
  }

  private applyRemoteText(text: string, initial: boolean): void {
    const current = this.view.state.doc.toString();
    if (current === text) return;
    const change = diffText(current, text);

    let selection: { anchor: number } | undefined;
    if (initial) {
      const saved = this.persisted.cursor;
      let anchor: number;
      if (typeof saved === "number" && saved >= 0 && saved <= text.length) {
        anchor = saved;
      } else {
        // 与独立模式一致：默认停在第二行行首（空行），避免首屏露出 H1 的 #
        const nl = text.indexOf("\n");
        anchor = nl >= 0 && nl + 1 <= text.length ? nl + 1 : 0;
      }
      selection = { anchor };
    }

    this.applyingRemote = true;
    try {
      this.view.dispatch({
        changes: change,
        ...(selection ? { selection } : {}),
        scrollIntoView: initial,
      });
    } finally {
      this.applyingRemote = false;
    }
  }

  private readonly onMessage = (event: MessageEvent): void => {
    const msg = event.data as HostToWebviewMessage | undefined;
    if (!msg || typeof msg !== "object") return;
    switch (msg.type) {
      case "init": {
        this.initialized = true;
        this.host.setResourceBase(msg.resourceBase, msg.resourceRoot);
        this.callbacks.onFileName(msg.fileName);
        this.callbacks.onDirty(msg.dirty);
        const first = !this.appliedInit;
        this.appliedInit = true;
        this.applyRemoteText(msg.text, first);
        this.callbacks.onInit();
        break;
      }
      case "update":
        if (this.initialized) this.applyRemoteText(msg.text, false);
        break;
      case "dirty":
        this.callbacks.onDirty(msg.dirty);
        break;
      case "status":
        this.callbacks.onStatus(msg.message);
        break;
    }
  };

  private readonly onKeydown = (event: KeyboardEvent): void => {
    const mod = event.metaKey || event.ctrlKey;
    if (!mod || event.altKey || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    event.stopPropagation();
    this.save();
  };
}
