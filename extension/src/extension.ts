import * as vscode from "vscode";
import { MarkdownEditorProvider, VIEW_TYPE } from "./markdownEditorProvider";

/** 取命令参数里的资源 URI，或当前活动编辑器对应的文件 URI */
function resolveTargetUri(resource?: unknown): vscode.Uri | undefined {
  const candidate = Array.isArray(resource) ? resource[0] : resource;
  if (candidate instanceof vscode.Uri) return candidate;
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) return active;
  const tabInput = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  if (tabInput instanceof vscode.TabInputCustom) return tabInput.uri;
  return undefined;
}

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

  // 用 MDViewer 打开指定 / 当前 Markdown 文件（资源管理器右键、命令面板）
  context.subscriptions.push(
    vscode.commands.registerCommand("mdviewer.openWith", async (resource?: unknown) => {
      const uri = resolveTargetUri(resource);
      if (!uri) {
        void vscode.window.showInformationMessage("没有可打开的 Markdown 文件");
        return;
      }
      await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
    }),
  );

  // 编辑器标题栏铅笔按钮：在新标签页用默认文本编辑器打开当前文档源码
  context.subscriptions.push(
    vscode.commands.registerCommand("mdviewer.openSource", async (resource?: unknown) => {
      const uri = resolveTargetUri(resource);
      if (!uri) {
        void vscode.window.showInformationMessage("没有可打开的 Markdown 文件");
        return;
      }
      await vscode.commands.executeCommand("vscode.openWith", uri, "default", {
        viewColumn: vscode.ViewColumn.Active,
        preview: false,
      });
    }),
  );

  // 把 MDViewer 设为 .md / .markdown 的默认编辑器（写入用户级 workbench.editorAssociations）
  context.subscriptions.push(
    vscode.commands.registerCommand("mdviewer.setAsDefault", async () => {
      const config = vscode.workspace.getConfiguration();
      const current = config.get<Record<string, string>>("workbench.editorAssociations");
      const associations: Record<string, string> = {
        ...(current && typeof current === "object" ? current : {}),
        "*.md": VIEW_TYPE,
        "*.markdown": VIEW_TYPE,
      };
      await config.update(
        "workbench.editorAssociations",
        associations,
        vscode.ConfigurationTarget.Global,
      );
      void vscode.window.showInformationMessage(
        "已将 MDViewer 设为 Markdown 默认编辑器，重新打开 .md / .markdown 文件后生效。",
      );
    }),
  );

  // 恢复 VS Code 对 Markdown 的默认文本编辑器（移除本扩展写入的关联）
  context.subscriptions.push(
    vscode.commands.registerCommand("mdviewer.restoreDefaultEditor", async () => {
      const config = vscode.workspace.getConfiguration();
      const current = config.get<Record<string, string>>("workbench.editorAssociations");
      const next: Record<string, string> = {
        ...(current && typeof current === "object" ? current : {}),
      };
      let changed = false;
      for (const pattern of ["*.md", "*.markdown"]) {
        if (next[pattern] === VIEW_TYPE) {
          delete next[pattern];
          changed = true;
        }
      }
      if (changed) {
        await config.update(
          "workbench.editorAssociations",
          next,
          vscode.ConfigurationTarget.Global,
        );
      }
      void vscode.window.showInformationMessage(
        changed
          ? "已恢复 VS Code 默认 Markdown 编辑器，重新打开文件后生效。"
          : "MDViewer 当前不是 Markdown 的默认编辑器。",
      );
    }),
  );
}

export function deactivate(): void {
  // 无需清理：所有监听都挂在 webviewPanel / context.subscriptions 的 dispose 上
}
