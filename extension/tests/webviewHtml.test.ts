import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class MockUri {
    constructor(
      public scheme: string,
      public path: string,
    ) {}
    static joinPath(base: MockUri, ...parts: string[]): MockUri {
      const resolved: string[] = [];
      for (const segment of [base.path, ...parts].join("/").split("/")) {
        if (segment === "..") resolved.pop();
        else if (segment && segment !== ".") resolved.push(segment);
      }
      return new MockUri(base.scheme, `/${resolved.join("/")}`);
    }
    toString(): string {
      return `${this.scheme}:${this.path}`;
    }
  }
  const workspace = {
    workspaceFolders: [] as MockUri[],
    getWorkspaceFolder: (_uri: unknown) => ({ uri: new MockUri("file", "/workspace") }),
  };
  return { MockUri, workspace };
});

vi.mock("vscode", () => ({ Uri: mocks.MockUri, workspace: mocks.workspace }));

import { localResourceRoots, renderWebviewHtml, resourceUris } from "../src/webviewHtml";

const { MockUri, workspace } = mocks;

const webviewRoot = new MockUri("file", "/ext/media/webview");
const fakeWebview = {
  cspSource: "vscode-webview://abc",
  asWebviewUri: (uri: InstanceType<typeof MockUri>) => new MockUri("webview", uri.path),
} as never;

describe("renderWebviewHtml", () => {
  it("改写资源路径、注入 nonce 与 CSP", () => {
    const template =
      '<html><head><link rel="stylesheet" href="./assets/app.css"><script>window.x=1</script><script type="module" src="./assets/app.js"></script></head><body></body></html>';
    const html = renderWebviewHtml(fakeWebview, webviewRoot as never, template);
    expect(html).toContain('href="webview:/ext/media/webview/assets/app.css"');
    expect(html).toContain('src="webview:/ext/media/webview/assets/app.js"');
    const nonces = [...html.matchAll(/<script nonce="([^"]+)"/g)].map((m) => m[1]);
    expect(nonces).toHaveLength(2);
    expect(new Set(nonces).size).toBe(1);
    expect(html).toContain(`script-src vscode-webview://abc 'nonce-${nonces[0]}'`);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("img-src vscode-webview://abc https: data: blob:");
    expect(html).toContain("media-src vscode-webview://abc https:");
  });

  it("不重复给已有 nonce 的 script 注入", () => {
    const template = '<html><head></head><body><script nonce="x">1</script></body></html>';
    const html = renderWebviewHtml(fakeWebview, webviewRoot as never, template);
    expect(html.match(/<script nonce=/g)).toHaveLength(1);
  });
});

describe("资源根与前缀", () => {
  beforeEach(() => {
    workspace.workspaceFolders = [{ uri: new MockUri("file", "/ws") }];
  });

  it("localResourceRoots 包含扩展、media、工作区与文件所在目录", () => {
    const roots = localResourceRoots(
      new MockUri("file", "/ext") as never,
      new MockUri("file", "/ws/docs/a.md") as never,
    );
    expect(roots.map((u) => u.toString())).toEqual([
      "file:/ext",
      "file:/ext/media",
      "file:/ws",
      "file:/ws/docs",
    ]);
  });

  it("resourceUris 返回带结尾斜杠的文档目录与工作区前缀", () => {
    const doc = { uri: new MockUri("file", "/ws/docs/a.md") };
    expect(resourceUris(fakeWebview, doc as never)).toEqual({
      resourceBase: "webview:/ws/docs/",
      resourceRoot: "webview:/workspace/",
    });
  });
});
