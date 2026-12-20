import * as path from "node:path";

const IMAGE_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};
const IMAGE_EXT_ALLOWED = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg"]);
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** 粘贴图片默认保存子目录（对齐 Typora 的 assets 习惯；显式配置为空则保存到同级目录） */
export const DEFAULT_IMAGE_SUBDIR = "assets";

/** 根据 MIME 或原文件名推断图片扩展名；不支持的格式返回 null */
export function normalizeImageExtension(mimeType: string, fileName: string): string | null {
  const byMime = IMAGE_MIME_EXT[(mimeType || "").toLowerCase()];
  if (byMime) return byMime;
  const base = path.basename(fileName || "");
  const dot = base.lastIndexOf(".");
  const raw = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  if (!IMAGE_EXT_ALLOWED.has(raw)) return null;
  return raw === "jpeg" ? "jpg" : raw;
}

/** 图片保存子目录：只保留安全的相对路径片段（禁止绝对路径与 .. 逃逸） */
export function sanitizeImageSubdir(raw: string): string {
  return String(raw ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== "." && s !== "..")
    .join("/");
}

/** 图片文件名中的时间戳（yyyyMMdd-HHmmss） */
export function formatImageStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export interface DecodedImage {
  bytes: Buffer;
  ext: string;
}

/** 校验并解码 webview 传来的 base64 图片数据；非法输入抛出带用户提示的错误 */
export function decodeImagePayload(
  data: string,
  mimeType: string,
  fileName: string,
  maxBytes = MAX_IMAGE_BYTES,
): DecodedImage {
  if (typeof data !== "string" || data.length === 0) throw new Error("图片数据为空");
  const cleaned = data.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new Error("图片数据格式无效");
  }
  const bytes = Buffer.from(cleaned, "base64");
  if (bytes.length === 0) throw new Error("图片数据为空");
  if (bytes.length > maxBytes) throw new Error("图片过大（超过 25MB）");
  const ext = normalizeImageExtension(mimeType, fileName);
  if (!ext) throw new Error("不支持的图片格式");
  return { bytes, ext };
}
