import { describe, expect, it } from "vitest";
import {
  decodeImagePayload,
  formatImageStamp,
  normalizeImageExtension,
  sanitizeImageSubdir,
} from "../src/imageStorage";

describe("normalizeImageExtension", () => {
  it("优先按 MIME 推断，其次按文件名后缀", () => {
    expect(normalizeImageExtension("image/png", "a.bin")).toBe("png");
    expect(normalizeImageExtension("IMAGE/JPEG", "a.bin")).toBe("jpg");
    expect(normalizeImageExtension("image/svg+xml", "a")).toBe("svg");
    expect(normalizeImageExtension("", "dir/pic.JPEG")).toBe("jpg");
    expect(normalizeImageExtension("application/octet-stream", "pic.webp")).toBe("webp");
  });

  it("不支持的格式返回 null", () => {
    expect(normalizeImageExtension("text/plain", "note.txt")).toBeNull();
    expect(normalizeImageExtension("", "noext")).toBeNull();
    expect(normalizeImageExtension("", ".png")).toBeNull();
  });
});

describe("sanitizeImageSubdir", () => {
  it("只保留安全的相对路径片段", () => {
    expect(sanitizeImageSubdir("assets/images")).toBe("assets/images");
    expect(sanitizeImageSubdir("  /etc/../passwd ")).toBe("etc/passwd");
    expect(sanitizeImageSubdir("a\\b\\..\\c")).toBe("a/b/c");
    expect(sanitizeImageSubdir("")).toBe("");
    expect(sanitizeImageSubdir("..")).toBe("");
  });
});

describe("formatImageStamp", () => {
  it("输出 yyyyMMdd-HHmmss", () => {
    const date = new Date(2026, 11, 20, 9, 5, 7);
    expect(formatImageStamp(date)).toBe("20261220-090507");
  });
});

describe("decodeImagePayload", () => {
  it("解码合法 base64 图片并返回扩展名", () => {
    const decoded = decodeImagePayload("aGk=", "image/png", "x");
    expect(decoded.ext).toBe("png");
    expect(decoded.bytes.toString("utf8")).toBe("hi");
  });

  it("拒绝空数据、非法 base64、超限与不支持格式", () => {
    expect(() => decodeImagePayload("", "image/png", "x.png")).toThrow("图片数据为空");
    expect(() => decodeImagePayload("!!!", "image/png", "x.png")).toThrow("图片数据格式无效");
    expect(() => decodeImagePayload("aGk", "image/png", "x.png")).toThrow("图片数据格式无效");
    expect(() => decodeImagePayload("aGk=", "image/png", "x.png", 1)).toThrow("图片过大");
    expect(() => decodeImagePayload("aGk=", "text/plain", "x.txt")).toThrow("不支持的图片格式");
  });
});
