import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  applyWebviewEdits,
  isSafeExternalUrl,
  type EditorAlign,
  type EditorSettings,
  type EditorViewMode,
  type EditorWidthMode,
  type HostToWebviewMessage,
  type WebviewEdit,
  type WebviewToHostMessage,
} from "../../src/protocol";

export const VIEW_TYPE = "mdviewer.markdownEditor";

/** 给 Vite 产出的 index.html 注入 CSP/nonce，并把 ./assets/... 改写成 webview 资源 URI */
export function renderWebviewHtml(
  webview: vscode.Webview,
  webviewRoot: vscode.Uri,
  template?: string,
): string {
  const html = template ?? readFileSync(path.join(webviewRoot.fsPath, "index.html"), "utf8");
  const nonce = randomBytes(16).toString("base64");
  const asset = (rel: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(webviewRoot, rel)).toString();

  let out = html.replace(
    /\b(src|href)="\.\/([^"]+)"/g,
    (_match, attr: string, rel: string) => `${attr}="${asset(rel)}"`,
  );
  // 给所有 <script> 加 nonce（含 Vite 可能生成的内联脚本）
  out = out.replace(/<script\b(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`);

  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} https: data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `media-src ${webview.cspSource}`,
    // cspSource 用于加载 Vite 的动态 chunk（language-data 按语言懒加载高亮器）
    `script-src ${webview.cspSource} 'nonce-${nonce}'`,
  ].join("; ");
  out = out.replace(/<head(\s[^>]*)?>/i, (head) => `${head}\n    <meta http-equiv="Content-Security-Policy" content="${csp}">`);
  return out;
}

/** webview 可读取的本地资源根：扩展自身（含 media/webview）、工作区、文档所在目录 */
function localResourceRoots(extensionUri: vscode.Uri, documentUri: vscode.Uri): vscode.Uri[] {
  const roots: vscode.Uri[] = [extensionUri, vscode.Uri.joinPath(extensionUri, "media")];
  for (const folder of vscode.workspace.workspaceFolders ?? []) roots.push(folder.uri);
  if (documentUri.scheme === "file") roots.push(vscode.Uri.joinPath(documentUri, ".."));
  return roots;
}

/** 文档目录 / 工作区根对应的 webview 资源前缀（带结尾 /），供 webview 解析图片相对路径 */
function resourceUris(
  webview: vscode.Webview,
  document: vscode.TextDocument,
): { resourceBase: string; resourceRoot: string | null } {
  const withSlash = (u: string) => (u.endsWith("/") ? u : `${u}/`);
  let resourceBase = "";
  if (document.uri.scheme === "file") {
    resourceBase = withSlash(webview.asWebviewUri(vscode.Uri.joinPath(document.uri, "..")).toString());
  }
  const folder =
    vscode.workspace.getWorkspaceFolder(document.uri) ??
    (vscode.workspace.workspaceFolders?.length ? vscode.workspace.workspaceFolders[0] : undefined);
  const resourceRoot = folder ? withSlash(webview.asWebviewUri(folder.uri).toString()) : null;
  return { resourceBase, resourceRoot };
}

/**
 * 读取宿主设置：
 * - 编辑器排版来自 `editor.*`（含 `[markdown]` 语言覆盖）
 * - 扩展行为来自 `mdviewer.*`
 */
export function readEditorSettings(document: vscode.TextDocument): EditorSettings {
  const editorScope = { uri: document.uri, languageId: document.languageId };
  const editorConfig = vscode.workspace.getConfiguration("editor", editorScope);
  const mdConfig = vscode.workspace.getConfiguration("mdviewer", document.uri);

  const fontFamily = editorConfig.get<string>("fontFamily", "");
  const wordWrap = editorConfig.get<string>("wordWrap", "off");
  const defaultMode = mdConfig.get<string>("defaultMode", "live");
  const widthMode = mdConfig.get<string>("defaultWidthMode", "auto");
  const align = mdConfig.get<string>("editorAlign", "center");
  const widthRaw = mdConfig.get<number>("editorWidth", 860);
  const codeLineNumbers = mdConfig.get<boolean>("codeLineNumbers", false);

  return {
    typography: {
      fontFamily: typeof fontFamily === "string" ? fontFamily : "",
      fontSize: Number.isFinite(editorConfig.get<number>("fontSize", 14))
        ? editorConfig.get<number>("fontSize", 14)
        : 14,
      lineHeight: Number.isFinite(editorConfig.get<number>("lineHeight", 0))
        ? editorConfig.get<number>("lineHeight", 0)
        : 0,
      tabSize: Math.min(12, Math.max(1, Math.round(editorConfig.get<number>("tabSize", 4) || 4))),
      wordWrap: wordWrap !== "off",
    },
    defaultMode: (defaultMode === "source" ? "source" : "live") satisfies EditorViewMode,
    showBlockHandle: mdConfig.get<boolean>("showBlockHandle", true),
    codeLineNumbers: codeLineNumbers === true,
    layout: {
      widthMode: (widthMode === "fixed" ? "fixed" : "auto") satisfies EditorWidthMode,
      width: Math.min(2000, Math.max(360, Math.round(Number.isFinite(widthRaw) ? widthRaw : 860))),
      align: (align === "left" || align === "right" ? align : "center") satisfies EditorAlign,
    },
  };
}

const IMAGE_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};
const IMAGE_EXT_ALLOWED = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg"]);
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** 根据 MIME 或原文件名推断图片扩展名；不支持的格式返回 null */
export function normalizeImageExtension(mimeType: string, fileName: string): string | null {
  const byMime = IMAGE_MIME_EXT[(mimeType || "").toLowerCase()];
  if (byMime) return byMime;
  const base = path.basename(fileName || "");
  const dot = base.lastIndexOf(".");
  const raw = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  if (!IMAGE_EXT_ALLOWED.has(raw)) return null;
  return raw === "jpeg" ? "jpg" : raw;
}

/** 图片保存子目录：只保留安全的相对路径片段（禁止绝对路径与 .. 逃逸） */
/** 粘贴图片默认保存子目录（对齐 Typora 的 assets 习惯；显式配置为空则保存到同级目录） */
export const DEFAULT_IMAGE_SUBDIR = "assets";

export function sanitizeImageSubdir(raw: string): string {
  return String(raw ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== "." && s !== "..")
    .join("/");
}

function formatImageStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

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

    const session: Session = {
      document,
      webview,
      syncedText: document.getText(),
      lastDirty: !!document.isDirty,
      ready: false,
      disposed: false,
    };
    const disposables: vscode.Disposable[] = [];
    const post = (message: HostToWebviewMessage): void => {
      if (!session.disposed) void webview.postMessage(message);
    };
    const fileName = (): string => path.basename(document.uri.fsPath || document.uri.path);

    /* ---------------- 宿主 → Webview ---------------- */
    const sendInit = (): void => {
      const text = document.getText();
      session.syncedText = text;
      session.lastDirty = !!document.isDirty;
      const { resourceBase, resourceRoot } = resourceUris(webview, document);
      post({
        type: "init",
        text,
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

    // 外部修改（其他编辑器、撤销/重做命令、文件重载等）→ 下发给 webview；同时同步 dirty 状态
    disposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() !== document.uri.toString()) return;
        if (event.contentChanges.length > 0) postDirty(!!event.document.isDirty);
        if (event.contentChanges.length === 0) return;
        const text = event.document.getText();
        if (text === session.syncedText) return; // 自己应用编辑的回声
        session.syncedText = text;
        if (session.ready) post({ type: "update", text });
      }),
    );

    // 保存（Ctrl+S / 宿主保存命令）→ dirty 置回干净
    disposables.push(
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved.uri.toString() === document.uri.toString()) postDirty(!!saved.isDirty);
      }),
    );

    // 编辑器排版 / 扩展配置变更 → 实时下发给 webview（主题颜色由 VS Code 直接注入 CSS 变量，无需消息）
    disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        const affectedEditor =
          event.affectsConfiguration("editor", { uri: document.uri, languageId: document.languageId }) ||
          event.affectsConfiguration("editor", document.uri);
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
     * - 先校验 `syncedText + changes === text`，增量基于过期内容时丢弃并回发宿主真值
     * - 应用前更新快照，onDidChangeTextDocument 中 `text === syncedText` 即识别为回声
     */
    const applyWebviewEditsToDocument = async (edits: WebviewEdit[], text: string): Promise<void> => {
      if (session.disposed) return;
      try {
        const doc = session.document;
        const current = doc.getText();
        // 宿主与 webview 不同步（例如外部修改还没送达）时丢弃增量，改为让 webview 对齐宿主
        if (current !== session.syncedText) {
          session.syncedText = current;
          post({ type: "update", text: current });
          return;
        }
        const expected = applyWebviewEdits(current, edits);
        if (expected !== text) {
          // 增量与自称的最终文本对不上（过期基线 / 越界 / 重叠）：不应用，要求 webview 对齐宿主
          post({ type: "update", text: current });
          return;
        }
        if (edits.length === 0) return;

        const edit = new vscode.WorkspaceEdit();
        const docLength = current.length;
        for (const change of [...edits].sort((a, b) => a.from - b.from)) {
          const from = Math.max(0, Math.min(change.from, docLength));
          const to = Math.max(from, Math.min(change.to, docLength));
          edit.replace(doc.uri, new vscode.Range(doc.positionAt(from), doc.positionAt(to)), change.insert);
        }
        // 先更新快照，applyEdit 触发的 onDidChangeTextDocument 才会被识别为回声
        session.syncedText = text;
        const ok = await vscode.workspace.applyEdit(edit);
        if (session.disposed) return;
        if (!ok) {
          const fallback = doc.getText();
          session.syncedText = fallback;
          // 宿主文档已经等于目标文本（例如宿主侧同时完成了同一操作）：无需回退
          if (fallback !== text) {
            // 并发修改导致 WorkspaceEdit 被拒绝（如宿主撤销 / 其它编辑器同时落盘）：
            // 静默以宿主真值为准，让 webview 回放对齐；不弹错误提示
            post({ type: "update", text: fallback });
          }
          return;
        }
        if (doc.getText() !== text) {
          session.syncedText = doc.getText();
          post({ type: "update", text: session.syncedText });
        }
      } catch (err) {
        const fallback = session.document.getText();
        session.syncedText = fallback;
        post({ type: "update", text: fallback });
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

    const saveDocument = async (): Promise<void> => {
      try {
        const ok = await document.save();
        if (ok) {
          postDirty(!!document.isDirty);
          post({ type: "status", message: `已保存 ${fileName()}` });
        }
      } catch (err) {
        post({ type: "status", message: `保存失败：${err instanceof Error ? err.message : String(err)}` });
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
        await vscode.workspace.fs.writeFile(target, Buffer.from(text, "utf8"));
        post({ type: "status", message: `已导出 ${path.basename(target.fsPath || target.path)}` });
      } catch (err) {
        post({ type: "status", message: `导出失败：${err instanceof Error ? err.message : String(err)}` });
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
        if (typeof data !== "string" || data.length === 0) throw new Error("图片数据为空");
        const cleaned = data.replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
          throw new Error("图片数据格式无效");
        }
        const bytes = Buffer.from(cleaned, "base64");
        if (bytes.length === 0) throw new Error("图片数据为空");
        if (bytes.length > MAX_IMAGE_BYTES) throw new Error("图片过大（超过 25MB）");
        const ext = normalizeImageExtension(mimeType, fileName);
        if (!ext) throw new Error("不支持的图片格式");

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
      for (const d of disposables) d.dispose();
      disposables.length = 0;
    });
  }
}
