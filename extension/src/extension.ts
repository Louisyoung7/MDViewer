import * as vscode from "vscode";
import { MarkdownEditorProvider } from "./markdownEditorProvider";

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      MarkdownEditorProvider.viewType,
      new MarkdownEditorProvider(context),
      {
        // 保留 webview 上下文（撤销历史、光标、滚动位置），切换标签页回来不重建编辑器
        webviewOptions: { retainContextWhenHidden: true },
        // 允许同一文档并排打开多个编辑器；同步层会互相广播外部修改
        supportsMultipleEditorsPerDocument: true,
      },
    ),
  );
}

export function deactivate(): void {
  // 无需清理：所有监听都挂在 webviewPanel 的 dispose 上
}
