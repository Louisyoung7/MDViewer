/**
 * 重型渲染基础设施（KaTeX，后续 Mermaid 共用）：
 * - 资源懒加载：首次真正需要时才 import()，且只加载一次（失败允许重试）
 * - 结果缓存：按 key 缓存 HTML，重复公式 / 图表不重复渲染
 * - 过期丢弃：invalidate() 后旧请求结果不再写回（主题切换等场景）
 * - 失败回退：加载或渲染抛错交给 onError，不阻塞其他块
 */
export interface LazyRendererConfig<I, R> {
  load: () => Promise<R>;
  key: (input: I) => string;
  render: (resource: R, input: I) => string;
}

export interface LazyRenderHooks {
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
}

export class LazyRenderer<I, R> {
  private loading: Promise<R> | null = null;
  private cache = new Map<string, string>();
  private generation = 0;

  constructor(private readonly config: LazyRendererConfig<I, R>) {}

  private resource(): Promise<R> {
    if (!this.loading) {
      this.loading = this.config.load().catch((err) => {
        // 加载失败时清空，后续还能重试
        this.loading = null;
        throw err;
      });
    }
    return this.loading;
  }

  /** 同步读缓存（仅用于 UI 预判，不触发加载） */
  peek(input: I): string | undefined {
    return this.cache.get(this.config.key(input));
  }

  /**
   * 渲染到指定容器。
   * 成功返回 true（容器内容已写入）；加载 / 渲染失败调用 hooks.onError 并返回 false，不会 reject。
   */
  async render(input: I, container: HTMLElement, hooks?: LazyRenderHooks): Promise<boolean> {
    const key = this.config.key(input);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      container.innerHTML = cached;
      hooks?.onSuccess?.();
      return true;
    }

    const generation = this.generation;
    let resource: R;
    try {
      resource = await this.resource();
    } catch (err) {
      hooks?.onError?.(err);
      return false;
    }

    let html: string;
    try {
      html = this.config.render(resource, input);
    } catch (err) {
      hooks?.onError?.(err);
      return false;
    }

    // 期间发生过 invalidate（如主题切换）：旧结果不写回，但可安全入缓存
    if (generation !== this.generation) return false;

    this.cache.set(key, html);
    container.innerHTML = html;
    hooks?.onSuccess?.();
    return true;
  }

  /** 清空缓存并让进行中的请求过期 */
  invalidate(): void {
    this.cache.clear();
    this.generation++;
  }
}
