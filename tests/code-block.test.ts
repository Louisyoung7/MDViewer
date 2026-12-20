import { describe, expect, it } from "vitest";
import {
  badgeLabelFor,
  buildCodeInfo,
  isKnownLanguage,
  isMermaidLanguage,
  isPlainLanguage,
  normalizeLanguageInput,
  parseCodeInfo,
} from "../src/code-block";

describe("parseCodeInfo / buildCodeInfo", () => {
  it("解析语言、meta 与行号开关", () => {
    expect(parseCodeInfo("")).toEqual({ lang: "", meta: "", lineNumbers: null });
    expect(parseCodeInfo("ts  linenos  title=x")).toEqual({
      lang: "ts",
      meta: "linenos title=x",
      lineNumbers: true,
    });
    expect(parseCodeInfo("linenos")).toEqual({ lang: "", meta: "linenos", lineNumbers: true });
    expect(parseCodeInfo("js nolinenos")).toMatchObject({ lang: "js", lineNumbers: false });
  });

  it("补丁保留未知 meta，并可切换/清除行号与语言", () => {
    expect(buildCodeInfo("ts title=x linenos", { lineNumbers: false })).toBe(
      "ts title=x nolinenos",
    );
    expect(buildCodeInfo("ts title=x nolinenos", { lineNumbers: null })).toBe("ts title=x");
    expect(buildCodeInfo("ts linenos", { lineNumbers: true })).toBe("ts linenos");
    expect(buildCodeInfo("ts", { lang: "text" })).toBe("");
    expect(buildCodeInfo("plaintext", { lang: "js" })).toBe("js");
    expect(buildCodeInfo("", { lang: "mermaid", lineNumbers: false })).toBe("mermaid nolinenos");
  });
});

describe("语言规范化与查询", () => {
  it("识别纯文本与 Mermaid", () => {
    expect(isPlainLanguage("")).toBe(true);
    expect(isPlainLanguage("text")).toBe(true);
    expect(isPlainLanguage("plaintext")).toBe(true);
    expect(badgeLabelFor("text")).toBe("纯文本");
    expect(isMermaidLanguage("Mermaid")).toBe(true);
  });

  it("常用语言收敛到短 id，未知语言保留小写，非法输入返回 null", () => {
    expect(normalizeLanguageInput("  TypeScript ")).toBe("ts");
    expect(normalizeLanguageInput("`JavaScript`")).toBe("js");
    expect(normalizeLanguageInput("text")).toBe("");
    expect(normalizeLanguageInput("MyLang")).toBe("mylang");
    expect(normalizeLanguageInput("a b")).toBeNull();
    expect(normalizeLanguageInput("a`b")).toBeNull();
  });

  it("isKnownLanguage 区分已知、未知与纯文本", () => {
    expect(isKnownLanguage("ts")).toBe(true);
    expect(isKnownLanguage("text")).toBe(true);
    expect(isKnownLanguage("mermaid")).toBe(true);
    expect(isKnownLanguage("definitely-not-a-language")).toBe(false);
  });
});
