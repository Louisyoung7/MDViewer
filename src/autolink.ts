/**
 * Markdown 自动链接的统一识别与归一化。
 *
 * 覆盖两类来源：
 * - CommonMark 尖括号自动链接：`<https://example.com>`、`<user@example.com>`
 * - GFM 自动链接字面量（Lezer 直接给出 URL 节点）：裸 URL、`www.` 域名、裸邮箱
 *
 * 行内 HTML 扫描（html-inline）、Live Preview（live-preview）与 DOM 行内渲染
 * （inline-render）必须共用这里的规则，否则同一个 `<https://...>` 在不同渲染路径
 * 会被分别当成 HTML 标签、被隐藏的链接目标或普通文本。
 */

const ANGLE_URI_RE = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*)>$/;
const ANGLE_EMAIL_RE =
  /^<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>$/;
const EMAIL_LITERAL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

export interface ParsedAutolink {
  /** 原始尖括号写法（含 `<` `>`），仅尖括号自动链接有 */
  raw: string;
  /** 渲染出来的可见文字（不含尖括号，也不含自动补的 `mailto:` / `http://`） */
  text: string;
  /** 归一化后可交给链接安全校验的地址 */
  href: string;
}

/** 解析一个完整的尖括号自动链接；不是自动链接返回 null */
export function parseAngleAutolink(raw: string): ParsedAutolink | null {
  const source = raw.trim();
  if (!source.startsWith("<") || !source.endsWith(">")) return null;
  const uri = ANGLE_URI_RE.exec(source);
  if (uri) return { raw: source, text: uri[1], href: uri[1] };
  const email = ANGLE_EMAIL_RE.exec(source);
  if (email) return { raw: source, text: email[1], href: `mailto:${email[1]}` };
  return null;
}

/** 从 source[start] 位置起匹配尖括号自动链接；返回结束偏移（`>` 之后） */
export function matchAngleAutolinkAt(
  source: string,
  start: number,
): { end: number; autolink: ParsedAutolink } | null {
  if (source[start] !== "<") return null;
  const close = source.indexOf(">", start + 1);
  if (close === -1) return null;
  const autolink = parseAngleAutolink(source.slice(start, close + 1));
  if (!autolink) return null;
  return { end: close + 1, autolink };
}

/**
 * 把自动链接的可见文字归一化为真实跳转地址：
 * 显式协议保持原样；裸邮箱补 `mailto:`；GFM `www.` 字面量补 `http://`。
 * 返回 null 表示看起来不像可用的自动链接，调用方应保持源码显示。
 */
export function resolveAutolinkHref(visibleText: string): string | null {
  const text = visibleText.trim();
  if (!text) return null;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(text)) return text;
  if (text.includes("@")) return EMAIL_LITERAL_RE.test(text) ? `mailto:${text}` : null;
  if (/^www\.\S+$/i.test(text)) return `http://${text}`;
  return null;
}
