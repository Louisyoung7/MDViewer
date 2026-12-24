/**
 * VS Code webview 桥接层（Webview 侧）。
 *
 * - `acquireVsCodeApi` 只在 VS Code webview 中存在：存在则走宿主同步（不写草稿、不碰本地文件），
 *   不存在则纯浏览器独立模式，由 main.ts 走 FileManager。
 * - 文档同步：本地编辑把 CodeMirror changes 增量发给扩展；宿主侧修改以最小差异回放，
 *   并用 `applyingRemote` 标志避免回声。文档真值始终是纯 Markdown 字符串。
 */
import { redo, undo } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { EditorHost, ImageSaveInput } from "./host";
import type {
  EditorSettings,
  HostToWebviewMessage,
  WebviewEdit,
  WebviewToHostMessage,
} from "./protocol";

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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function createVsCodeHost(api: VsCodeApi): VsCodeHost {
  let base = "";
  let root: string | null = null;
  let imageSeq = 0;
  const pendingImages = new Map<
    string,
    { resolve: (path: string) => void; reject: (err: Error) => void; timer: number }
  >();

  window.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data as HostToWebviewMessage | undefined;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "imageSaved") {
      const pending = pendingImages.get(msg.requestId);
      if (!pending) return;
      pendingImages.delete(msg.requestId);
      window.clearTimeout(pending.timer);
      pending.resolve(msg.relativePath);
    } else if (msg.type === "imageError") {
      const pending = pendingImages.get(msg.requestId);
      if (!pending) return;
      pendingImages.delete(msg.requestId);
      window.clearTimeout(pending.timer);
      pending.reject(new Error(msg.message));
    }
  });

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
    saveImage(input: ImageSaveInput): Promise<string> {
      const requestId = `img-${Date.now()}-${++imageSeq}`;
      return new Promise<string>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          pendingImages.delete(requestId);
          reject(new Error("保存图片超时"));
        }, 15000);
        pendingImages.set(requestId, { resolve, reject, timer });
        try {
          api.postMessage({
            type: "saveImage",
            requestId,
            data: bytesToBase64(input.bytes),
            mimeType: input.mimeType,
            fileName: input.suggestedName,
          } satisfies WebviewToHostMessage);
        } catch (err) {
          pendingImages.delete(requestId);
          window.clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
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
  pageZoom?: number;
}

export interface BridgeCallbacks {
  onFileName(name: string): void;
  /** 宿主排版 / 扩展设置；initial 表示首次（init）下发，之后为配置变更热更新 */
  onSettings(settings: EditorSettings, initial: boolean): void;
  onDirty(dirty: boolean): void;
  onStatus(message: string): void;
  /** init 已应用（文档、文件名、光标就绪） */
  onInit(): void;
  /** 宿主菜单 / 命令的撤销重做转发：统一交给 CodeMirror 历史栈 */
  onHistory?(action: "undo" | "redo"): void;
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
    // 必须在冒泡阶段的 document 上拦截：VS Code webview 预载脚本在 window 冒泡阶段
    // 把按键转发给宿主，委托到宿主后会把 Ctrl/Cmd+Z 路由到 CustomEditorInput 的撤销栈
    document.addEventListener("keydown", this.onUndoRedoKeydown);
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
        // 与独立模式一致：首行是标题时默认停在第二行行首（空行），避免首屏露出 H1 的 #；
        // 其他情况（例如以 $$ 公式块 / 代码块开头）停在文档开头，避免初始光标落进块内而直接显示源码
        const nl = text.indexOf("\n");
        const firstLine = nl >= 0 ? text.slice(0, nl) : text;
        anchor = nl >= 0 && /^#{1,6}\s/.test(firstLine.trimStart()) ? nl + 1 : 0;
      }
      selection = { anchor };
    }

    this.applyingRemote = true;
    try {
      this.view.dispatch({
        changes: change,
        ...(selection ? { selection } : {}),
        scrollIntoView: initial,
        // 宿主回放 / 初始加载不进入编辑器的撤销历史：Ctrl+Z 只撤销本地编辑，
        // 不会把远端同步 diff 当成一次可撤销操作再推回宿主
        annotations: Transaction.addToHistory.of(false),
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
        const first = !this.appliedInit;
        this.appliedInit = true;
        this.callbacks.onSettings(msg.settings, first);
        this.callbacks.onDirty(msg.dirty);
        this.applyRemoteText(msg.text, first);
        this.callbacks.onInit();
        break;
      }
      case "update":
        if (this.initialized) this.applyRemoteText(msg.text, false);
        break;
      case "settings":
        this.callbacks.onSettings(msg.settings, false);
        break;
      case "dirty":
        this.callbacks.onDirty(msg.dirty);
        break;
      case "status":
        this.callbacks.onStatus(msg.message);
        break;
      case "history":
        this.callbacks.onHistory?.(msg.action);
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

  /**
   * 撤销/重做按键只归 webview 自己处理，不冒泡到 window 交给 VS Code：
   * - VS Code 会把 webview 按键转发给工作台，Ctrl/Cmd+Z 被路由到当前 CustomEditorInput
   *   的撤销栈（每个 WorkspaceEdit 一步）；与此同时 CodeMirror 已执行本地撤销，
   *   两个撤销栈同时改文档，增量与回放互相打架 → applyEdit 失败、文本跳变。
   * - CodeMirror 内的撤销/重做由 CM 历史负责（分组更合理），结果经增量同步回宿主；
   *   再经宿主 update 回放进入 CM 的历史时 addToHistory 为 false、不会污染撤销栈。
   * - 搜索框 / 宽度输入等输入框保留浏览器原生撤销；焦点在其它元素时直接作用于编辑器。
   */
  private readonly onUndoRedoKeydown = (event: KeyboardEvent): void => {
    if (event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const isKeyZ = event.code === "KeyZ" || event.keyCode === 90;
    const isKeyY = event.code === "KeyY" || event.keyCode === 89;
    if (!isKeyZ && !isKeyY) return;
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== "function") return;

    const isRedo = event.shiftKey || isKeyY;
    if (target.closest(".cm-editor")) {
      // CM 已在 contentDOM 处理过（undo/redo 成功时已 preventDefault）；
      // 平台未绑定的组合（如 Windows 的 Ctrl+Shift+Z）/ 历史为空时由这里兜底，
      // 同时阻止浏览器对 contenteditable 的原生编辑撤销
      event.stopPropagation();
      if (!event.defaultPrevented) {
        event.preventDefault();
        if (isRedo) redo(this.view);
        else undo(this.view);
      }
      return;
    }
    if (target.closest("input, textarea, [contenteditable='true']")) {
      // webview 内输入框：保留浏览器原生撤销/重做，只阻止 VS Code 去撤销整个文档
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (isRedo) redo(this.view);
    else undo(this.view);
  };
}
