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
    }
  | { type: "update"; text: string }
  | { type: "dirty"; dirty: boolean }
  | { type: "status"; message: string };

/** Webview → 扩展 */
export type WebviewToHostMessage =
  | { type: "ready" }
  | { type: "edit"; changes: WebviewEdit[]; text: string }
  | { type: "save" }
  | { type: "openLink"; url: string }
  | { type: "copyText"; text: string }
  | { type: "export"; text: string; suggestedName: string };

/** 仅允许安全的外链协议（http / https / mailto） */
export function isSafeExternalUrl(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url.trim());
}
