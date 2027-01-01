import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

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
    // 放开 https：支持 HTML 块内的远程 video / audio（无脚本执行风险）
    `media-src ${webview.cspSource} https:`,
    // cspSource 用于加载 Vite 的动态 chunk（language-data 按语言懒加载高亮器）
    `script-src ${webview.cspSource} 'nonce-${nonce}'`,
  ].join("; ");
  out = out.replace(
    /<head(\s[^>]*)?>/i,
    (head) => `${head}\n    <meta http-equiv="Content-Security-Policy" content="${csp}">`,
  );
  return out;
}

/** webview 可读取的本地资源根：扩展自身（含 media/webview）、工作区、文档所在目录 */
export function localResourceRoots(
  extensionUri: vscode.Uri,
  documentUri: vscode.Uri,
): vscode.Uri[] {
  const roots: vscode.Uri[] = [extensionUri, vscode.Uri.joinPath(extensionUri, "media")];
  for (const folder of vscode.workspace.workspaceFolders ?? []) roots.push(folder.uri);
  if (documentUri.scheme === "file") roots.push(vscode.Uri.joinPath(documentUri, ".."));
  return roots;
}

/** 文档目录 / 工作区根对应的 webview 资源前缀（带结尾 /），供 webview 解析图片相对路径 */
export function resourceUris(
  webview: vscode.Webview,
  document: vscode.TextDocument,
): { resourceBase: string; resourceRoot: string | null } {
  const withSlash = (u: string) => (u.endsWith("/") ? u : `${u}/`);
  let resourceBase = "";
  if (document.uri.scheme === "file") {
    resourceBase = withSlash(
      webview.asWebviewUri(vscode.Uri.joinPath(document.uri, "..")).toString(),
    );
  }
  const folder =
    vscode.workspace.getWorkspaceFolder(document.uri) ??
    (vscode.workspace.workspaceFolders?.length ? vscode.workspace.workspaceFolders[0] : undefined);
  const resourceRoot = folder ? withSlash(webview.asWebviewUri(folder.uri).toString()) : null;
  return { resourceBase, resourceRoot };
}
