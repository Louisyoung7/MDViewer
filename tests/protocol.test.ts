import { describe, expect, it } from "vitest";
import { applyWebviewEdits, isSafeExternalUrl } from "../src/protocol";

describe("applyWebviewEdits", () => {
  it("应用单条替换并保持其余文本不变", () => {
    expect(applyWebviewEdits("abcdef", [{ from: 2, to: 4, insert: "XY" }])).toBe("abXYef");
  });

  it("多条基于同一基线的编辑按偏移计算", () => {
    const base = "hello world";
    const edits = [
      { from: 0, to: 5, insert: "hi" },
      { from: 6, to: 11, insert: "mdviewer" },
    ];
    expect(applyWebviewEdits(base, edits)).toBe("hi mdviewer");
    expect(applyWebviewEdits(base, [...edits].reverse())).toBe("hi mdviewer");
  });

  it("支持同一位置插入与空编辑列表", () => {
    expect(applyWebviewEdits("ab", [{ from: 1, to: 1, insert: "X" }])).toBe("aXb");
    expect(applyWebviewEdits("ab", [])).toBe("ab");
  });

  it("非法偏移、重叠区间与非整数返回 null", () => {
    expect(applyWebviewEdits("abc", [{ from: -1, to: 1, insert: "" }])).toBeNull();
    expect(applyWebviewEdits("abc", [{ from: 2, to: 1, insert: "" }])).toBeNull();
    expect(applyWebviewEdits("abc", [{ from: 0, to: 4, insert: "" }])).toBeNull();
    expect(applyWebviewEdits("abc", [{ from: 1.5, to: 2, insert: "" }])).toBeNull();
    expect(
      applyWebviewEdits("abcd", [
        { from: 1, to: 3, insert: "X" },
        { from: 2, to: 4, insert: "Y" },
      ]),
    ).toBeNull();
  });
});

describe("isSafeExternalUrl", () => {
  it("仅允许 http / https / mailto", () => {
    expect(isSafeExternalUrl("https://example.com/a")).toBe(true);
    expect(isSafeExternalUrl(" HTTP://example.com ")).toBe(true);
    expect(isSafeExternalUrl("mailto:a@b.com")).toBe(true);
  });

  it("拒绝 javascript / file / 相对路径等协议", () => {
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>")).toBe(false);
    expect(isSafeExternalUrl("/relative")).toBe(false);
    expect(isSafeExternalUrl("httpx://example.com")).toBe(false);
  });
});
