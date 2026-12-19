/**
 * 宿主能力注入点。
 * 独立 Web 预览使用默认实现；之后接 VS Code webview 时，
 * 只需在 createEditor({ host }) 里替换这些函数（例如 webview 资源 URI 转换、
 * vscode.env.openExternal），无需改动编辑器内核。
 */
export interface EditorHost {
  /** 把 Markdown 里的图片地址转换为宿主可加载的地址（VS Code webview 用） */
  resolveImageSrc?: (src: string) => string;
  /** 打开外部链接（宿主可接管；默认 window.open） */
  openLink?: (url: string) => void;
  /** 复制文本（宿主可接管；默认 navigator.clipboard） */
  copyText?: (text: string) => void | Promise<void>;
}

/** 仅允许安全的外链协议 */
export function isSafeLink(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url.trim());
}

export function openExternalLink(url: string, host: EditorHost): boolean {
  const clean = url.trim();
  if (!isSafeLink(clean)) return false;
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
