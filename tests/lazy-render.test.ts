import { describe, expect, it, vi } from "vitest";
import { LazyRenderer } from "../src/lazy-render";

describe("LazyRenderer", () => {
  it("按需加载一次资源、按 key 缓存结果，并提供 peek", async () => {
    const load = vi.fn(async () => ({ prefix: "[" }));
    const render = vi.fn((res: { prefix: string }, input: string) => `${res.prefix}${input}]`);
    const lazy = new LazyRenderer({
      load,
      key: (input: string) => input,
      render,
    });
    const a = document.createElement("div");
    const b = document.createElement("div");
    const onSuccess = vi.fn();

    await expect(lazy.render("x", a, { onSuccess })).resolves.toBe(true);
    expect(a.innerHTML).toBe("[x]");
    expect(lazy.peek("x")).toBe("[x]");
    await expect(lazy.render("x", b)).resolves.toBe(true);
    expect(b.innerHTML).toBe("[x]");
    expect(load).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("加载或渲染失败时调用 onError 并返回 false，加载失败可重试", async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("load failed"))
      .mockResolvedValueOnce("ok");
    const render = vi.fn(() => {
      throw new Error("render failed");
    });
    const lazy = new LazyRenderer({ load, key: (i: string) => i, render });
    const container = document.createElement("div");
    const onError = vi.fn();

    await expect(lazy.render("k", container, { onError })).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith(new Error("load failed"));
    await expect(lazy.render("k", container, { onError })).resolves.toBe(false);
    expect(onError).toHaveBeenLastCalledWith(new Error("render failed"));
    expect(load).toHaveBeenCalledTimes(2);
    expect(container.innerHTML).toBe("");
  });

  it("invalidate 清空缓存并丢弃进行中的过期结果", async () => {
    let resolveLoad: (value: string) => void = () => {};
    const load = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const lazy = new LazyRenderer({
      load,
      key: (i: string) => i,
      render: (_res: string, input: string) => `done:${input}`,
    });
    const container = document.createElement("div");
    const pending = lazy.render("k", container);
    lazy.invalidate();
    resolveLoad("resource");

    await expect(pending).resolves.toBe(false);
    expect(container.innerHTML).toBe("");
    expect(lazy.peek("k")).toBeUndefined();
  });
});
