/**
 * Webview ↔ VS Code 扩展宿主的消息协议（typed RPC）。
 * 两侧共用此类型定义：Webview 经 Vite 打包，扩展侧经 esbuild 打包。
 * 这里只放纯类型与纯函数，不依赖 DOM / node。
 */

/** 单条文本变更；偏移量基于变更前的文档，与 CodeMirror changes 一致 */
export interface WebviewEdit {
  from: number;
  to: number;
  insert: string;
}

/** 排版设置：来自 VS Code 的 editor.* 配置（独立 Web 模式不发送，沿用 CSS 默认） */
export interface EditorTypography {
  fontFamily: string;
  fontSize: number;
  /** 0 表示使用默认行高；>0 表示已换算好的像素值（由宿主侧按 VS Code 语义换算） */
  lineHeight: number;
  tabSize: number;
  wordWrap: boolean;
}

export type EditorViewMode = "live" | "source";
export type EditorWidthMode = "auto" | "fixed";
export type EditorAlign = "left" | "center" | "right";

/** 宿主配置（mdviewer.* 与 editor.*）：init 下发，配置变更时以 settings 消息热更新 */
export interface EditorSettings {
  typography: EditorTypography;
  /** 新文档默认视图模式；已有持久化状态时以持久化状态为准 */
  defaultMode: EditorViewMode;
  /** 代码块是否默认显示行号（围栏 meta 的 linenos / nolinenos 可逐块覆盖） */
  codeLineNumbers: boolean;
  /** 暗色主题下是否反转引用的 SVG 图片（黑线白底图在暗色背景不可见时有用） */
  darkInvertSvg: boolean;
  /** 新文档默认宽度 / 对齐；已有持久化状态时以持久化状态为准 */
  layout: {
    widthMode: EditorWidthMode;
    width: number;
    align: EditorAlign;
  };
}

/** 扩展 → Webview */
export type HostToWebviewMessage =
  | {
      type: "init";
      text: string;
      fileName: string;
      /** 文档所在目录的 webview 资源 URI（带结尾 /），用于解析相对图片路径 */
      resourceBase: string;
      /** 工作区根目录的 webview 资源 URI（带结尾 /），用于解析 / 开头的图片路径；没有则为 null */
      resourceRoot: string | null;
      dirty: boolean;
      settings: EditorSettings;
    }
  | { type: "update"; text: string }
  | { type: "settings"; settings: EditorSettings }
  /** 宿主菜单 / 命令触发的撤销重做：交给 webview 内 CodeMirror 统一历史栈执行 */
  | { type: "history"; action: "undo" | "redo" }
  | { type: "dirty"; dirty: boolean }
  | { type: "status"; message: string }
  | { type: "imageSaved"; requestId: string; relativePath: string }
  | { type: "imageError"; requestId: string; message: string };

/** Webview → 扩展 */
export type WebviewToHostMessage =
  | { type: "ready" }
  | { type: "edit"; changes: WebviewEdit[]; text: string }
  | { type: "save" }
  | { type: "openLink"; url: string }
  | { type: "copyText"; text: string }
  | { type: "export"; text: string; suggestedName: string }
  | {
      type: "saveImage";
      requestId: string;
      /** 图片二进制原始字节的 base64（不含 data: 前缀） */
      data: string;
      mimeType: string;
      fileName: string;
    };

/** 仅允许安全的外链协议（http / https / mailto） */
export function isSafeExternalUrl(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url.trim());
}

/**
 * 把一组基于同一基线文本的增量编辑（偏移均相对 base）应用到 base 上。
 * 偏移越界 / 重叠时返回 null，调用方据此判断增量已过期或非法并回退到宿主真值。
 */
export function applyWebviewEdits(base: string, edits: WebviewEdit[]): string | null {
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
  let cursor = 0;
  let out = "";
  for (const edit of sorted) {
    const from = edit.from;
    const to = edit.to;
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < cursor ||
      to < from ||
      to > base.length
    ) {
      return null;
    }
    out += base.slice(cursor, from) + edit.insert;
    cursor = to;
  }
  return out + base.slice(cursor);
}
