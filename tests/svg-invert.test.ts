import { afterEach, describe, expect, it, vi } from "vitest";
import { isDarkTheme, syncSvgInvert } from "../src/svg-invert";

function setBodyClasses(...classes: string[]) {
  document.body.className = classes.join(" ");
}

function invertOn(): boolean {
  return document.documentElement?.getAttribute("data-svg-invert") === "on";
}

function mockPreferredScheme(scheme: "dark" | "light") {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("light") ? scheme === "light" : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  setBodyClasses();
});

describe("svg-invert", () => {
  it("VS Code 亮色主题不反转，暗色主题反转", () => {
    mockPreferredScheme("dark");
    setBodyClasses("vscode-light");
    expect(isDarkTheme()).toBe(false);
    expect(syncSvgInvert(true)).toBe(false);
    expect(invertOn()).toBe(false);

    setBodyClasses("vscode-dark");
    expect(isDarkTheme()).toBe(true);
    expect(syncSvgInvert(true)).toBe(true);
    expect(invertOn()).toBe(true);
  });

  it("独立 Web 跟随系统明暗偏好", () => {
    mockPreferredScheme("light");
    setBodyClasses();
    expect(isDarkTheme()).toBe(false);

    mockPreferredScheme("dark");
    expect(isDarkTheme()).toBe(true);
  });

  it("设置关闭时不反转，即便处于暗色主题", () => {
    mockPreferredScheme("dark");
    setBodyClasses("vscode-dark");
    expect(syncSvgInvert(false)).toBe(false);
    expect(invertOn()).toBe(false);
  });
});
