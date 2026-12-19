/**
 * 宿主能力注入点。
 * 独立 Web 预览使用默认实现；之后接 VS Code webview 时，
 * 只需在 createEditor({ host }) 里替换这些函数（例如 webview 资源 URI 转换、
 * vscode.env.openExternal），无需改动编辑器内核。
 */
import { isSafeExternalUrl } from "./protocol";

export { isSafeExternalUrl as isSafeLink };

export interface ImageSaveInput {
  bytes: Uint8Array;
  mimeType: string;
  /** 原始文件名（仅用于推断扩展名 / 调试，宿主可自行生成不冲突名称） */
  suggestedName: string;
}

export interface EditorHost {
  /** 把 Markdown 里的图片地址转换为宿主可加载的地址（VS Code webview 用） */
  resolveImageSrc?: (src: string) => string;
  /** 打开外部链接（宿主可接管；默认 window.open） */
  openLink?: (url: string) => void;
  /** 复制文本（宿主可接管；默认 navigator.clipboard） */
  copyText?: (text: string) => void | Promise<void>;
  /** 保存粘贴/拖入的图片，返回相对当前文档的路径；独立 Web 无此能力 */
  saveImage?: (input: ImageSaveInput) => Promise<string>;
  /** 向用户展示轻提示（锚点不存在、复制成功等）；未提供时静默忽略 */
  notify?: (message: string) => void;
}

export function openExternalLink(url: string, host: EditorHost): boolean {
  const clean = url.trim();
  if (!isSafeExternalUrl(clean)) return false;
  if (host.openLink) host.openLink(clean);
  else window.open(clean, "_blank", "noopener,noreferrer");
  return true;
}

export async function copyTextToClipboard(text: string, host: EditorHost): Promise<boolean> {
  try {
    if (host.copyText) {
      await host.copyText(text);
      return true;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续尝试旧的回退方案
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
