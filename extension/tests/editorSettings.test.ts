import type { TextDocument } from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const values: { editor: Record<string, unknown>; mdviewer: Record<string, unknown> } = {
    editor: {},
    mdviewer: {},
  };
  return {
    values,
    workspace: {
      getConfiguration: (section: "editor" | "mdviewer") => ({
        get: (key: string, fallback: unknown) =>
          key in values[section] ? values[section][key] : fallback,
      }),
    },
  };
});

vi.mock("vscode", () => ({ workspace: mocks.workspace }));

import { readEditorSettings } from "../src/editorSettings";

const document = {
  uri: { fsPath: "/tmp/doc.md" },
  languageId: "markdown",
} as unknown as TextDocument;

describe("readEditorSettings", () => {
  beforeEach(() => {
    mocks.values.editor = {};
    mocks.values.mdviewer = {};
  });

  it("无配置时返回默认值", () => {
    expect(readEditorSettings(document)).toEqual({
      typography: {
        fontFamily: "",
        fontSize: 14,
        lineHeight: 0,
        tabSize: 4,
        wordWrap: false,
      },
      defaultMode: "live",
      showBlockHandle: true,
      codeLineNumbers: false,
      layout: { widthMode: "auto", width: 860, align: "center" },
    });
  });

  it("读取配置并做范围钳制与非法值回退", () => {
    mocks.values.editor = {
      fontFamily: "Fira Code",
      fontSize: 18,
      lineHeight: 1.6,
      tabSize: 99,
      wordWrap: "on",
    };
    mocks.values.mdviewer = {
      defaultMode: "source",
      defaultWidthMode: "fixed",
      editorWidth: 99999,
      editorAlign: "right",
      showBlockHandle: false,
      codeLineNumbers: true,
    };
    expect(readEditorSettings(document)).toEqual({
      typography: {
        fontFamily: "Fira Code",
        fontSize: 18,
        lineHeight: 1.6,
        tabSize: 12,
        wordWrap: true,
      },
      defaultMode: "source",
      showBlockHandle: false,
      codeLineNumbers: true,
      layout: { widthMode: "fixed", width: 2000, align: "right" },
    });
  });

  it("非法枚举与 NaN 数值回退到默认", () => {
    mocks.values.editor = { fontSize: Number.NaN, lineHeight: Number.NaN, tabSize: 0 };
    mocks.values.mdviewer = {
      defaultMode: "bogus",
      defaultWidthMode: "bogus",
      editorWidth: Number.NaN,
      editorAlign: "bogus",
    };
    const settings = readEditorSettings(document);
    expect(settings.typography).toMatchObject({ fontSize: 14, lineHeight: 0, tabSize: 4 });
    expect(settings.defaultMode).toBe("live");
    expect(settings.layout).toEqual({ widthMode: "auto", width: 860, align: "center" });
  });
});
