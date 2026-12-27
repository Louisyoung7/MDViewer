import { randomBytes } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  applyWebviewEdits,
  type HostToWebviewMessage,
  hostEolOf,
  isSafeExternalUrl,
  lfToHostOffset,
  toHostEol,
  toLf,
  type WebviewEdit,
  type WebviewToHostMessage,
} from "../../src/protocol";
import { readEditorSettings } from "./editorSettings";
import {
  DEFAULT_IMAGE_SUBDIR,
  decodeImagePayload,
  formatImageStamp,
  sanitizeImageSubdir,
} from "./imageStorage";
import { localResourceRoots, renderWebviewHtml, resourceUris } from "./webviewHtml";

export const VIEW_TYPE = "mdviewer.markdownEditor";

async function pathExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

interface Session {
  document: vscode.TextDocument;
  webview: vscode.Webview;
  /** 与 webview 当前文本一致的快照：既用于识别回声，也用于发现外部修改 */
  syncedText: string;
  /** 上次同步给 webview 的未保存状态，避免重复发送 dirty 消息 */
  lastDirty: boolean;
  ready: boolean;
  disposed: boolean;
  /** 当前编辑器面板是否处于激活（聚焦）状态，决定宿主撤销/重做转发给哪个 webview */
  active: boolean;
  post: (message: HostToWebviewMessage) => void;
  enqueueEdit: (task: () => Promise<void>) => void;
}

/** 同一文档的多个编辑器实例（并排视图）共享宿主事件处理所需的注册表 */
const sessionsByUri = new Map<string, Set<Session>>();
/** 同一次宿主撤销/重做事件只会分发给所有 session 的监听，保证只拦截处理一次 */
const handledHistoryEvents = new WeakSet<object>();

/** 宿主文档换行符：文本里出现 CRLF 或宿主声明为 CRLF 时用 CRLF */
function eolOf(document: vscode.TextDocument): string {
  return hostEolOf(document.getText()) === "\r\n" || document.eol === vscode.EndOfLine.CRLF
    ? "\r\n"
    : "\n";
}

function historyActionOf(
  reason: vscode.TextDocumentChangeReason | undefined,
): "undo" | "redo" | null {
  if (reason === undefined) return null;
  if (reason === (vscode.TextDocumentChangeReason?.Undo ?? 1)) return "undo";
  if (reason === (vscode.TextDocumentChangeReason?.Redo ?? 2)) return "redo";
  return null;
}

function activeSessionOf(uriKey: string): Session | undefined {
  const set = sessionsByUri.get(uriKey);
  if (!set) return undefined;
  for (const s of set) {
    if (!s.disposed && s.active) return s;
  }
  return undefined;
}

/**
 * 宿主原生撤销 / 重做（菜单、命令面板、宿主键位路由）拦截：
 * - 立即把文档恢复成撤销前的文本，让这次宿主栈操作不产生实际效果；
 * - 把 undo/redo 转发给活动的 webview，由 CodeMirror 单一历史栈执行并同步回来。
 * 这样宿主那条「每个 WorkspaceEdit 一步」的撤销栈被旁路，不再与 CM 历史分叉打架。
 */
function interceptHostHistory(active: Session, action: "undo" | "redo"): void {
  const key = active.document.uri.toString();
  const preUndoText = active.syncedText;
  const sessions = sessionsByUri.get(key);
  // 所有视图先把基线对齐到撤销前文本：恢复写回的 change 事件会被识别为回声
  if (sessions) {
    for (const s of sessions) s.syncedText = preUndoText;
  }
  const doc = active.document;
  active.enqueueEdit(async () => {
    if (active.disposed) return;
    const current = doc.getText();
    if (current !== preUndoText) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        doc.uri,
        new vscode.Range(doc.positionAt(0), doc.positionAt(current.length)),
        preUndoText,
      );
      const ok = await vscode.workspace.applyEdit(edit);
      if (!ok) {
        if (active.disposed) return;
        const fallback = doc.getText();
        if (sessions) {
          for (const s of sessions) s.syncedText = fallback;
        }
        active.post({ type: "update", text: toLf(fallback) });
        return;
      }
    }
    if (active.disposed) return;
    active.post({ type: "history", action });
  });
}

export class MarkdownEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = VIEW_TYPE;

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): void {
    const webview = webviewPanel.webview;
    const webviewRoot = vscode.Uri.joinPath(this.context.extensionUri, "media", "webview");

    webview.options = {
      enableScripts: true,
      localResourceRoots: localResourceRoots(this.context.extensionUri, document.uri),
    };
    webview.html = renderWebviewHtml(webview, webviewRoot);

    const uriKey = document.uri.toString();
    const session: Session = {
      document,
      webview,
      syncedText: document.getText(),
      lastDirty: !!document.isDirty,
      ready: false,
      disposed: false,
      active: true,
      post: () => {},
      enqueueEdit: () => {},
    };
    const disposables: vscode.Disposable[] = [];
    const post = (message: HostToWebviewMessage): void => {
      if (!session.disposed) void webview.postMessage(message);
    };
    session.post = post;
    /** 宿主文本 → webview：统一到 LF 空间（webview 侧偏移按 LF 计算） */
    const postText = (text: string): void => {
      post({ type: "update", text: toLf(text) });
    };
    let sessions = sessionsByUri.get(uriKey);
    if (!sessions) {
      sessions = new Set();
      sessionsByUri.set(uriKey, sessions);
    }
    sessions.add(session);
    session.active = (webviewPanel as vscode.WebviewPanel & { active?: boolean }).active !== false;
    webviewPanel.onDidChangeViewState?.((event) => {
      session.active = event.webviewPanel.active;
    });
    const fileName = (): string => path.basename(document.uri.fsPath || document.uri.path);

    /* ---------------- 宿主 → Webview ---------------- */
    const sendInit = (): void => {
      const text = document.getText();
      session.syncedText = text;
      session.lastDirty = !!document.isDirty;
      const { resourceBase, resourceRoot } = resourceUris(webview, document);
      post({
        type: "init",
        text: toLf(text),
        fileName: fileName(),
        resourceBase,
        resourceRoot,
        dirty: session.lastDirty,
        settings: readEditorSettings(document),
      });
    };

    const postDirty = (dirty: boolean): void => {
      if (session.lastDirty === dirty) return;
      session.lastDirty = dirty;
      post({ type: "dirty", dirty });
    };

    // 外部修改（其他编辑器、原生撤销/重做、磁盘文件被改写后的重载）→ 下发给 webview。
    // VS Code 对「仅 dirty 状态变化」和「整体重载文档」都会发出 contentChanges 为空数组的事件，
    // 因此不能靠 contentChanges 判断是否要同步：统一用文本比对，文本没变就是回声 / 纯 dirty 事件。
    disposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() !== uriKey) return;
        postDirty(!!event.document.isDirty);
        const text = event.document.getText();
        if (text === session.syncedText) return; // 自己应用编辑的回声，或仅 dirty 变化
        const historyAction = historyActionOf(event.reason);
        if (historyAction) {
          if (handledHistoryEvents.has(event)) return;
          const active = activeSessionOf(uriKey);
          if (active) {
            handledHistoryEvents.add(event);
            interceptHostHistory(active, historyAction);
            return;
          }
        }
        session.syncedText = text;
        if (session.ready) postText(text);
      }),
    );

    // 保存（Ctrl+S / 宿主保存命令）→ dirty 置回干净
    disposables.push(
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved.uri.toString() === document.uri.toString()) postDirty(!!saved.isDirty);
      }),
    );

    // 磁盘外部改写兜底：AI 助手等程序直接写盘后，VS Code 不一定重载文本文档
    // （也就不会触发 onDidChangeTextDocument）。直接监听文件本身，把磁盘内容对齐进文档与预览。
    if (document.uri.scheme === "file") {
      let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
      let reconciling = false;
      const reconcileFromDisk = async (): Promise<void> => {
        if (session.disposed || reconciling) return;
        reconciling = true;
        try {
          let bytes: Uint8Array;
          try {
            bytes = await vscode.workspace.fs.readFile(document.uri);
          } catch {
            return; // 文件被删除 / 不可读：交给 VS Code 的删除与冲突流程
          }
          if (session.disposed) return;
          const diskText = Buffer.from(bytes).toString("utf8");
          const current = document.getText();
          // 内容按 LF 空间比较：只是换行符不同不算外部改写，不动用户的文件
          if (toLf(diskText) === toLf(current)) {
            // 文档模型已是最新，只补发 webview 可能漏掉的更新
            if (session.syncedText !== current) {
              session.syncedText = current;
              if (session.ready) postText(current);
            }
            return;
          }
          if (document.isDirty) return; // 文档里有未保存修改：保持 VS Code 的冲突语义
          const edit = new vscode.WorkspaceEdit();
          edit.replace(
            document.uri,
            new vscode.Range(document.positionAt(0), document.positionAt(current.length)),
            // 用文档自身的 EOL 写回，避免把磁盘的换行符混进模型
            toHostEol(toLf(diskText), eolOf(document)),
          );
          const ok = await vscode.workspace.applyEdit(edit);
          if (!ok || session.disposed) return;
          // 整篇替换让文档进入 dirty 态；内容与磁盘一致，保存一次只清脏标记
          if (document.isDirty) await document.save();
        } catch {
          // 读写竞态：忽略本次，等待下一次文件事件再对齐
        } finally {
          reconciling = false;
        }
      };
      const scheduleReconcile = (): void => {
        if (reconcileTimer) clearTimeout(reconcileTimer);
        reconcileTimer = setTimeout(() => {
          reconcileTimer = undefined;
          void reconcileFromDisk();
        }, 60);
      };
      const fsPath = document.uri.fsPath;
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(path.dirname(fsPath)), path.basename(fsPath)),
      );
      disposables.push(watcher);
      disposables.push(watcher.onDidChange(scheduleReconcile));
      disposables.push(watcher.onDidCreate(scheduleReconcile));
      disposables.push({
        dispose() {
          if (reconcileTimer) clearTimeout(reconcileTimer);
        },
      });
    }

    // 编辑器排版 / 扩展配置变更 → 实时下发给 webview（主题颜色由 VS Code 直接注入 CSS 变量，无需消息）
    disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        const affectedEditor =
          event.affectsConfiguration("editor", {
            uri: document.uri,
            languageId: document.languageId,
          }) || event.affectsConfiguration("editor", document.uri);
        const affectedViewer = event.affectsConfiguration("mdviewer", document.uri);
        if (!affectedEditor && !affectedViewer) return;
        if (session.ready) post({ type: "settings", settings: readEditorSettings(document) });
      }),
    );

    // 未保存状态兜底（标签页圆点变化）→ 同步给顶栏的 dirty 圆点
    disposables.push(
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        for (const tab of [...event.changed, ...event.opened]) {
          const input = tab.input;
          if (
            input instanceof vscode.TabInputCustom &&
            input.uri.toString() === document.uri.toString()
          ) {
            postDirty(!!tab.isDirty);
          }
        }
      }),
    );

    /* ---------------- Webview → 宿主 ---------------- */
    /**
     * 应用来自 webview 的增量编辑：
     * - 串行队列保证快速连续输入/粘贴时，前一条 WorkspaceEdit 落盘后下一条才校验基线
     * - webview 侧偏移按 LF 文档计算，宿主文本按文档 EOL 拼接：先换算到宿主空间再校验
     * - 先校验 `syncedText + changes === text`，增量基于过期内容时丢弃并回发宿主真值
     * - 应用前更新快照，onDidChangeTextDocument 中 `text === syncedText` 即识别为回声
     */
    const applyWebviewEditsToDocument = async (
      edits: WebviewEdit[],
      text: string,
    ): Promise<void> => {
      if (session.disposed) return;
      try {
        const doc = session.document;
        const current = doc.getText();
        // 宿主与 webview 不同步（例如外部修改还没送达）时丢弃增量，改为让 webview 对齐宿主
        if (current !== session.syncedText) {
          session.syncedText = current;
          postText(current);
          return;
        }
        // webview 的偏移基于 LF 文档，宿主文本按文档 EOL 拼接：先把增量换算到宿主空间
        const eol = eolOf(doc);
        const hostEdits = edits.map((change) => ({
          from: lfToHostOffset(current, change.from),
          to: lfToHostOffset(current, change.to),
          insert: toHostEol(change.insert, eol),
        }));
        const expected = applyWebviewEdits(current, hostEdits);
        // 校验在 LF 空间进行：webview 自称的最终文本始终是 LF
        if (expected === null || toLf(expected) !== text) {
          // 增量与自称的最终文本对不上（过期基线 / 越界 / 重叠）：不应用，要求 webview 对齐宿主
          postText(current);
          return;
        }
        if (edits.length === 0) return;

        const edit = new vscode.WorkspaceEdit();
        const docLength = current.length;
        for (const change of [...hostEdits].sort((a, b) => a.from - b.from)) {
          const from = Math.max(0, Math.min(change.from, docLength));
          const to = Math.max(from, Math.min(change.to, docLength));
          edit.replace(
            doc.uri,
            new vscode.Range(doc.positionAt(from), doc.positionAt(to)),
            change.insert,
          );
        }
        // 先更新快照，applyEdit 触发的 onDidChangeTextDocument 才会被识别为回声
        session.syncedText = expected;
        const ok = await vscode.workspace.applyEdit(edit);
        if (session.disposed) return;
        if (!ok) {
          const fallback = doc.getText();
          session.syncedText = fallback;
          // 宿主文档已经等于目标文本（例如宿主侧同时完成了同一操作）：无需回退
          if (toLf(fallback) !== text) {
            // 并发修改导致 WorkspaceEdit 被拒绝（如宿主撤销 / 其它编辑器同时落盘）：
            // 静默以宿主真值为准，让 webview 回放对齐；不弹错误提示
            postText(fallback);
          }
          return;
        }
        if (toLf(doc.getText()) !== text) {
          session.syncedText = doc.getText();
          postText(session.syncedText);
        }
      } catch (err) {
        const fallback = session.document.getText();
        session.syncedText = fallback;
        postText(fallback);
        post({
          type: "status",
          message: `同步失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    };

    let editQueue: Promise<void> = Promise.resolve();
    const enqueueEdit = (task: () => Promise<void>): void => {
      editQueue = editQueue.then(task, task).catch(() => {
        /* 任务内部已兜底并回发宿主真值 */
      });
    };
    session.enqueueEdit = enqueueEdit;

    const saveDocument = async (): Promise<void> => {
      try {
        const ok = await document.save();
        if (ok) {
          postDirty(!!document.isDirty);
          post({ type: "status", message: `已保存 ${fileName()}` });
        }
      } catch (err) {
        post({
          type: "status",
          message: `保存失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    };

    const openExternal = (url: string): void => {
      if (!isSafeExternalUrl(url)) {
        post({ type: "status", message: "已拦截不安全的链接" });
        return;
      }
      void vscode.env.openExternal(vscode.Uri.parse(url));
    };

    const exportDocument = async (text: string, suggestedName: string): Promise<void> => {
      try {
        const base = path.basename(suggestedName || "未命名.md");
        const defaultUri = vscode.Uri.joinPath(document.uri, "..", base);
        const target = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { Markdown: ["md", "markdown"] },
          saveLabel: "导出",
        });
        if (!target) return;
        // webview 文本是 LF 形态：按文档 EOL 还原后再写盘
        await vscode.workspace.fs.writeFile(
          target,
          Buffer.from(toHostEol(text, eolOf(document)), "utf8"),
        );
        post({ type: "status", message: `已导出 ${path.basename(target.fsPath || target.path)}` });
      } catch (err) {
        post({
          type: "status",
          message: `导出失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    };

    const saveImageToDisk = async (
      requestId: string,
      data: string,
      mimeType: string,
      fileName: string,
    ): Promise<void> => {
      try {
        if (session.disposed) return;
        if (document.uri.scheme !== "file") {
          throw new Error("当前文档不是本地文件，请先保存 Markdown 后再插入图片");
        }
        const { bytes, ext } = decodeImagePayload(data, mimeType, fileName);

        const configured = vscode.workspace
          .getConfiguration("mdviewer", document.uri)
          .get<string>("imageSaveDir", DEFAULT_IMAGE_SUBDIR);
        const subdir = sanitizeImageSubdir(configured);
        const baseDir = vscode.Uri.joinPath(document.uri, "..");
        const segments = subdir ? subdir.split("/") : [];
        const dirUri = segments.length > 0 ? vscode.Uri.joinPath(baseDir, ...segments) : baseDir;
        await vscode.workspace.fs.createDirectory(dirUri);

        const baseName = `image-${formatImageStamp()}-${randomBytes(4).toString("hex")}`;
        let target: vscode.Uri | null = null;
        let name = "";
        for (let i = 0; i < 100; i++) {
          name = i === 0 ? `${baseName}.${ext}` : `${baseName}-${i}.${ext}`;
          const candidate = vscode.Uri.joinPath(dirUri, name);
          if (!(await pathExists(candidate))) {
            target = candidate;
            break;
          }
        }
        if (!target) throw new Error("无法生成不冲突的文件名");
        await vscode.workspace.fs.writeFile(target, bytes);
        const relativePath = segments.length > 0 ? `${segments.join("/")}/${name}` : name;
        post({ type: "imageSaved", requestId, relativePath });
      } catch (err) {
        post({
          type: "imageError",
          requestId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    };

    disposables.push(
      webview.onDidReceiveMessage((raw: unknown) => {
        const msg = raw as WebviewToHostMessage | undefined;
        if (!msg || typeof msg !== "object" || session.disposed) return;
        switch (msg.type) {
          case "ready":
            session.ready = true;
            sendInit();
            break;
          case "edit":
            enqueueEdit(() => applyWebviewEditsToDocument(msg.changes, msg.text));
            break;
          case "save":
            // 保存必须等已排队的增量编辑全部落到文档后再执行，避免保存到旧内容
            void editQueue.then(() => saveDocument());
            break;
          case "openLink":
            openExternal(msg.url);
            break;
          case "copyText":
            void vscode.env.clipboard.writeText(msg.text);
            break;
          case "export":
            void exportDocument(msg.text, msg.suggestedName);
            break;
          case "saveImage":
            void saveImageToDisk(msg.requestId, msg.data, msg.mimeType, msg.fileName);
            break;
        }
      }),
    );

    webviewPanel.onDidDispose(() => {
      session.disposed = true;
      sessions.delete(session);
      if (sessions.size === 0) sessionsByUri.delete(uriKey);
      for (const d of disposables) d.dispose();
      disposables.length = 0;
    });
  }
}
