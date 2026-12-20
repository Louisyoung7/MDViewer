import * as vscode from "vscode";
import type {
  EditorAlign,
  EditorSettings,
  EditorViewMode,
  EditorWidthMode,
} from "../../src/protocol";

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
