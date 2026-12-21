import * as vscode from "vscode";
import type {
  EditorAlign,
  EditorSettings,
  EditorViewMode,
  EditorWidthMode,
} from "../../src/protocol";

/**
 * 按 VS Code 语义换算 `editor.lineHeight`：
 * - 0：自动（交给 webview 使用默认行高）
 * - 0 < v < 8：字号倍数，`v × fontSize`
 * - v >= 8：像素值
 * 结果四舍五入并保证下限 8px；上限 150（与 VS Code 配置范围一致）。
 */
function resolveLineHeight(value: unknown, fontSize: number): number {
  const raw =
    typeof value === "number" && Number.isFinite(value) ? Math.min(150, Math.max(0, value)) : 0;
  if (raw === 0) return 0;
  const px = raw < 8 ? raw * fontSize : raw;
  return Math.max(8, Math.round(px));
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
  const fontSizeRaw = editorConfig.get<number>("fontSize", 14);
  const fontSize = Number.isFinite(fontSizeRaw) ? fontSizeRaw : 14;
  const defaultMode = mdConfig.get<string>("defaultMode", "live");
  const widthMode = mdConfig.get<string>("defaultWidthMode", "auto");
  const align = mdConfig.get<string>("editorAlign", "center");
  const widthRaw = mdConfig.get<number>("editorWidth", 860);
  const codeLineNumbers = mdConfig.get<boolean>("codeLineNumbers", false);

  return {
    typography: {
      fontFamily: typeof fontFamily === "string" ? fontFamily : "",
      fontSize,
      lineHeight: resolveLineHeight(editorConfig.get("lineHeight", 0), fontSize),
      tabSize: Math.min(12, Math.max(1, Math.round(editorConfig.get<number>("tabSize", 4) || 4))),
      wordWrap: wordWrap !== "off",
    },
    defaultMode: (defaultMode === "source" ? "source" : "live") satisfies EditorViewMode,
    showBlockHandle: mdConfig.get<boolean>("showBlockHandle", true),
    codeLineNumbers: codeLineNumbers === true,
    darkInvertSvg: mdConfig.get<boolean>("darkInvertSvg", true) !== false,
    layout: {
      widthMode: (widthMode === "fixed" ? "fixed" : "auto") satisfies EditorWidthMode,
      width: Math.min(2000, Math.max(360, Math.round(Number.isFinite(widthRaw) ? widthRaw : 860))),
      align: (align === "left" || align === "right" ? align : "center") satisfies EditorAlign,
    },
  };
}
