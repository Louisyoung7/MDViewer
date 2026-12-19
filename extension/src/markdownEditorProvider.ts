import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  isSafeExternalUrl,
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

interface Session {
  document: vscode.TextDocument;
  webview: vscode.Webview;
  /** 与 webview 当前文本一致的快照：既用于识别回声，也用于发现外部修改 */
  syncedText: string;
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
      const { resourceBase, resourceRoot } = resourceUris(webview, document);
      post({
        type: "init",
        text,
        fileName: fileName(),
        resourceBase,
        resourceRoot,
        dirty: document.isDirty,
      });
    };

    // 外部修改（其他编辑器、撤销/重做命令、文件重载等）→ 下发给 webview
    disposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length === 0) return;
        if (event.document.uri.toString() !== document.uri.toString()) return;
        const text = event.document.getText();
        if (text === session.syncedText) return; // 自己应用编辑的回声
        session.syncedText = text;
        if (session.ready) post({ type: "update", text });
      }),
    );

    // 未保存状态（标签页上的小圆点）→ 同步给顶栏的 dirty 圆点
    disposables.push(
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        for (const tab of [...event.changed, ...event.opened]) {
          const input = tab.input;
          if (
            input instanceof vscode.TabInputCustom &&
            input.uri.toString() === document.uri.toString()
          ) {
            post({ type: "dirty", dirty: tab.isDirty });
          }
        }
      }),
    );

    /* ---------------- Webview → 宿主 ---------------- */
    const applyWebviewEdits = async (edits: WebviewEdit[], text: string): Promise<void> => {
      const doc = session.document;
      const current = doc.getText();
      // 宿主与 webview 不同步（例如外部修改还没送达）时丢弃增量，改为让 webview 对齐宿主
      if (current !== session.syncedText) {
        session.syncedText = current;
        post({ type: "update", text: current });
        return;
      }
      if (edits.length === 0) {
        session.syncedText = text;
        return;
      }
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
      if (!ok) {
        const fallback = doc.getText();
        session.syncedText = fallback;
        post({ type: "update", text: fallback });
        post({ type: "status", message: "应用编辑失败，已重新同步文档" });
        return;
      }
      if (doc.getText() !== text) {
        session.syncedText = doc.getText();
        post({ type: "update", text: session.syncedText });
      }
    };

    const saveDocument = async (): Promise<void> => {
      try {
        const ok = await document.save();
        if (ok) post({ type: "status", message: `已保存 ${fileName()}` });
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

    disposables.push(
      webview.onDidReceiveMessage((raw: unknown) => {
        const msg = raw as WebviewToHostMessage | undefined;
        if (!msg || typeof msg !== "object") return;
        switch (msg.type) {
          case "ready":
            session.ready = true;
            sendInit();
            break;
          case "edit":
            void applyWebviewEdits(msg.changes, msg.text);
            break;
          case "save":
            void saveDocument();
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
