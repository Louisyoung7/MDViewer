/**
 * Mermaid 图表渲染（```mermaid 围栏代码块）
 *
 * - 非编辑态由 mermaidField 以 block replace widget 渲染为 SVG；光标/选区进入代码块
 *   或点击图形时保留源码在上方（由 live-preview 的代码块界面接管），图形继续渲染在
 *   源码下方（块末尾挂 block widget），离开后按新源码重渲染。
 * - mermaid 与 DOMPurify 全部动态 import（独立 chunk），首屏不加载；加载失败回退源码。
 * - 主题变量来自宿主语义 CSS 变量（--bg / --code-bg / --fg / --accent / --border），
 *   VS Code webview 与独立 Web 亮暗切换时监听 DOM/媒体查询变化，失效缓存并重渲染。
 * - 渲染队列串行执行；缓存键 = 源码 hash + 主题签名 + 容器宽度档位；过期/移除的 widget
 *   丢弃结果。SVG 再经 DOMPurify 与 sanitizeSvg 严格校验，Shadow DOM 隔离，ID 前缀隔离。
 * - 语法或渲染失败回退「代码块 + 错误提示」，点击即可进入源码修改，不影响继续编辑。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  WidgetType,
} from "@codemirror/view";
import {
  peekActiveHeight,
  playEnterMotion,
  playExitMotion,
  rememberActiveBlock,
  takeActiveHeight,
} from "./block-motion";
import { parseCodeBlock } from "./code-block";
import { createPreviewButton, svgIntrinsicSize } from "./preview-window";
import { nextSvgPrefix, rewriteSvgIds, sanitizeSvg } from "./svg";

/* ---------------- 主题读取 ---------------- */

export interface MermaidTheme {
  /** 主题签名：颜色 / 亮暗 / 字体变化时改变，用于缓存键与 widget 更新判定 */
  key: string;
  mode: "dark" | "light";
  variables: Record<string, string>;
}

interface MermaidRenderResult {
  svg: string;
  width?: number;
  height?: number;
}

type MermaidRenderFn = (
  id: string,
  text: string,
  options?: { config?: Record<string, unknown>; availableWidth?: number },
) => Promise<MermaidRenderResult>;

function resolveCssColors(names: Array<[string, string]>): Record<string, string> {
  const host = document.body ?? document.documentElement;
  const probe = document.createElement("span");
  probe.style.cssText =
    "position:absolute;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;";
  host.appendChild(probe);
  const out: Record<string, string> = {};
  try {
    for (const [name, fallback] of names) {
      probe.style.color = `var(${name}, ${fallback})`;
      out[name] = getComputedStyle(probe).color || fallback;
    }
  } finally {
    probe.remove();
  }
  return out;
}

function parseRgb(value: string): [number, number, number] | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function mixColor(base: string, tint: string, ratio: number): string {
  const a = parseRgb(base);
  const b = parseRgb(tint);
  if (!a || !b) return base;
  const mix = (i: number) => Math.round(a[i] * (1 - ratio) + b[i] * ratio);
  return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

/** 读取当前宿主主题并映射为 Mermaid themeVariables */
export function readMermaidTheme(): MermaidTheme {
  const classes = document.body?.classList;
  let mode: "dark" | "light";
  if (classes?.contains("vscode-light") || classes?.contains("vscode-high-contrast-light")) {
    mode = "light";
  } else if (classes?.contains("vscode-dark") || classes?.contains("vscode-high-contrast")) {
    mode = "dark";
  } else {
    mode = window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  const c = resolveCssColors([
    ["--bg", "#282c34"],
    ["--code-bg", "#21252b"],
    ["--fg", "#abb2bf"],
    ["--fg-strong", "#d7dae0"],
    ["--fg-dim", "#7f848e"],
    ["--accent", "#61afef"],
    ["--table-border", "#3e4452"],
  ]);
  const bg = c["--bg"];
  const codeBg = c["--code-bg"];
  const fg = c["--fg"];
  const fgStrong = c["--fg-strong"];
  const fgDim = c["--fg-dim"];
  const accent = c["--accent"];
  const border = c["--table-border"];

  const fontSource =
    document.querySelector(".cm-scroller") ?? document.body ?? document.documentElement;
  const fontFamily = getComputedStyle(fontSource).fontFamily || "sans-serif";

  const primary = mode === "dark" ? mixColor(codeBg, accent, 0.26) : mixColor(codeBg, accent, 0.16);
  const secondary = mode === "dark" ? mixColor(bg, accent, 0.1) : mixColor(bg, accent, 0.08);
  const note = mode === "dark" ? mixColor(codeBg, accent, 0.18) : mixColor(codeBg, accent, 0.12);

  const variables: Record<string, string> = {
    darkMode: mode === "dark" ? "true" : "false",
    background: codeBg,
    primaryColor: primary,
    primaryBorderColor: accent,
    primaryTextColor: fgStrong,
    secondaryColor: secondary,
    secondaryBorderColor: border,
    secondaryTextColor: fg,
    tertiaryColor: codeBg,
    tertiaryBorderColor: border,
    tertiaryTextColor: fg,
    lineColor: accent,
    textColor: fg,
    mainBkg: primary,
    nodeBorder: accent,
    nodeTextColor: fgStrong,
    clusterBkg: secondary,
    clusterBorder: border,
    edgeLabelBackground: codeBg,
    actorBkg: primary,
    actorBorder: accent,
    actorTextColor: fgStrong,
    actorLineColor: border,
    signalColor: fg,
    signalTextColor: fg,
    labelBoxBkgColor: primary,
    labelBoxBorderColor: accent,
    labelTextColor: fgStrong,
    loopTextColor: fg,
    noteBkgColor: note,
    noteBorderColor: accent,
    noteTextColor: fgStrong,
    activationBkgColor: primary,
    activationBorderColor: accent,
    sequenceNumberColor: fgStrong,
    titleColor: fgStrong,
    fontFamily,
    fontSize: "14px",
  };

  const key = ["v1", mode, bg, codeBg, fg, fgStrong, fgDim, accent, border, fontFamily].join("|");
  return { key, mode, variables };
}

/* ---------------- 异步懒加载 + 渲染队列 + 缓存 ---------------- */

interface MermaidRuntime {
  render: MermaidRenderFn;
  purify: (svg: string) => string;
}

let runtimePromise: Promise<MermaidRuntime> | null = null;

function loadMermaidRuntime(): Promise<MermaidRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const [mermaidMod, purifyMod] = await Promise.all([import("mermaid"), import("dompurify")]);
      const mm = mermaidMod as unknown as {
        default?: { render?: MermaidRenderFn };
        render?: MermaidRenderFn;
      };
      const render = mm.default?.render ?? mm.render;
      if (typeof render !== "function") {
        throw new Error("Mermaid 模块缺少 render 方法");
      }
      const pm = purifyMod as unknown as {
        default?: { sanitize?: (dirty: string, config?: Record<string, unknown>) => string };
        sanitize?: (dirty: string, config?: Record<string, unknown>) => string;
      };
      const purifyObj = pm.default ?? pm;
      if (typeof purifyObj.sanitize !== "function") {
        throw new Error("DOMPurify 模块不可用");
      }
      return {
        render,
        purify: (svg: string) =>
          purifyObj.sanitize!(svg, {
            USE_PROFILES: { svg: true, svgFilters: true },
            FORBID_TAGS: [
              "foreignObject",
              "script",
              "iframe",
              "object",
              "embed",
              "form",
              "input",
              "button",
              "textarea",
              "select",
              "link",
              "meta",
              "base",
            ],
            FORBID_ATTR: [
              "onerror",
              "onload",
              "onclick",
              "onmouseover",
              "onfocus",
              "onmouseenter",
              "onmouseleave",
            ],
          }),
      };
    })().catch((err) => {
      // 允许后续重试
      runtimePromise = null;
      throw err;
    });
  }
  return runtimePromise;
}

interface CachedMermaid {
  svg: string;
  width: number;
  height: number;
}

const MERMAID_CACHE_LIMIT = 60;
const mermaidCache = new Map<string, CachedMermaid>();
let mermaidCacheGeneration = 0;

/** 主题切换等场景：清空缓存并让进行中的渲染结果不再写回 */
export function invalidateMermaidCache(): void {
  mermaidCache.clear();
  mermaidCacheGeneration += 1;
}

function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function mermaidCacheKey(code: string, bucket: number, theme: MermaidTheme): string {
  const source = code.replace(/\r\n/g, "\n").trim();
  return `${theme.key}|${bucket}|${hashText(source)}`;
}

let mermaidIdSeq = 0;
let mermaidQueue: Promise<unknown> = Promise.resolve();
const mermaidStats = { renders: 0, cacheHits: 0 };

/** 渲染统计（测试 / 基准用）：实际 render 次数与缓存命中次数 */
export function getMermaidRenderStats(): { renders: number; cacheHits: number } {
  return { ...mermaidStats };
}

export function resetMermaidRenderStats(): void {
  mermaidStats.renders = 0;
  mermaidStats.cacheHits = 0;
}

/** 串行渲染队列：避免 Mermaid 并发渲染相互干扰；队首任务结束（成功/失败）后继续下一项 */
function enqueueMermaid<T>(task: () => Promise<T>): Promise<T> {
  const run = mermaidQueue.then(task, task);
  mermaidQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function formatMermaidError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const text = raw.replace(/\r/g, "").trim() || "Mermaid 渲染失败";
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

type MermaidOutcome =
  | { ok: true; svg: string; width: number; height: number; cached: boolean }
  | { ok: false; error: string; disposed?: boolean };

async function renderMermaidSvg(
  code: string,
  width: number,
  theme: MermaidTheme,
  alive: () => boolean,
): Promise<MermaidOutcome> {
  const source = code.replace(/\r\n/g, "\n").trim();
  if (!source) return { ok: false, error: "Mermaid 内容为空" };

  const bucket = Math.max(160, Math.round(width / 8) * 8);
  const key = mermaidCacheKey(source, bucket, theme);
  const cached = mermaidCache.get(key);
  if (cached) {
    mermaidStats.cacheHits += 1;
    return { ok: true, ...cached, cached: true };
  }

  const generation = mermaidCacheGeneration;
  try {
    const item = await enqueueMermaid(async (): Promise<CachedMermaid | null> => {
      const hit = mermaidCache.get(key);
      if (hit) {
        mermaidStats.cacheHits += 1;
        return hit;
      }
      if (!alive()) return null;
      const runtime = await loadMermaidRuntime();
      if (!alive()) return null;
      mermaidStats.renders += 1;
      const rendered = await runtime.render(`md-mermaid-${++mermaidIdSeq}`, source, {
        config: {
          theme: "base",
          securityLevel: "strict",
          suppressErrorRendering: true,
          startOnLoad: false,
          fontFamily: theme.variables.fontFamily,
          themeVariables: theme.variables,
        },
        availableWidth: bucket,
      });
      if (!alive()) return null;
      const rawSvg = typeof rendered?.svg === "string" ? rendered.svg : "";
      if (!rawSvg) throw new Error("Mermaid 返回空 SVG");
      const purified = runtime.purify(rawSvg);
      const checked = sanitizeSvg(purified);
      if (!checked.ok) throw new Error(`SVG 安全检查失败：${checked.error}`);

      const naturalWidth =
        Number.isFinite(rendered.width) && (rendered.width ?? 0) > 0
          ? Math.round(rendered.width as number)
          : bucket;
      const naturalHeight =
        Number.isFinite(rendered.height) && (rendered.height ?? 0) > 0
          ? Math.round(rendered.height as number)
          : 0;
      const result: CachedMermaid = {
        svg: purified,
        width: naturalWidth,
        height: naturalHeight,
      };
      if (mermaidCacheGeneration === generation) {
        mermaidCache.set(key, result);
        if (mermaidCache.size > MERMAID_CACHE_LIMIT) {
          const oldest = mermaidCache.keys().next().value;
          if (oldest !== undefined) mermaidCache.delete(oldest);
        }
      }
      return result;
    });
    if (!item) return { ok: false, error: "渲染已取消", disposed: true };
    return { ok: true, ...item, cached: false };
  } catch (err) {
    if (!alive()) return { ok: false, error: "", disposed: true };
    return { ok: false, error: formatMermaidError(err) };
  }
}

/* ---------------- Shadow DOM 挂载（复用 SVG 清洗 / ID 隔离管线） ---------------- */

const MERMAID_SHADOW_CSS = `
:host { display: block; }
svg { display: block; margin: 0 auto; max-width: none; height: auto; }
`;

function mountMermaidSvg(
  canvas: HTMLElement,
  svgSource: string,
  width: number,
  height: number,
): boolean {
  const parsed = sanitizeSvg(svgSource);
  if (!parsed.ok) return false;
  const svg = document.importNode(parsed.element, true) as unknown as SVGSVGElement;
  rewriteSvgIds(svg, nextSvgPrefix());
  // Mermaid 默认 width="100%" + max-width；改为自然尺寸，窄容器交给外层横向滚动
  if (width > 0) svg.setAttribute("width", String(width));
  if (height > 0) svg.setAttribute("height", String(height));
  const shadow = canvas.shadowRoot ?? canvas.attachShadow({ mode: "open" });
  shadow.replaceChildren();
  const base = document.createElement("style");
  base.textContent = MERMAID_SHADOW_CSS;
  shadow.append(base, svg);
  return true;
}

/* ---------------- Widget ---------------- */

const widgetCleanups = new WeakMap<HTMLElement, () => void>();

/** 容器内容宽度（与 ResizeObserver 的 contentRect.width 口径一致，扣除卡片内边距） */
function measureContentWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const padL = Number.parseFloat(cs.paddingLeft) || 0;
  const padR = Number.parseFloat(cs.paddingRight) || 0;
  return Math.max(0, el.clientWidth - padL - padR);
}

class MermaidWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly theme: MermaidTheme,
    /** 编辑态：挂在源码块下方继续渲染的图形 */
    readonly below = false,
    /** 刚从非编辑态进入编辑态：仅这一次播放入场过渡，后续输入重建不重播 */
    readonly enter = false,
  ) {
    super();
  }
  private enterPlayed = false;
  private motionKey() {
    return `mermaid:${this.code}`;
  }
  eq(other: MermaidWidget) {
    return (
      other.code === this.code && other.theme.key === this.theme.key && other.below === this.below
    );
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = this.below
      ? "cm-md-mermaid cm-md-mermaid-block cm-md-mermaid-below"
      : "cm-md-mermaid cm-md-mermaid-block";
    wrap.dataset.mermaidState = "loading";
    wrap.dataset.mermaidTheme = this.theme.mode;
    if (this.below && this.enter && !this.enterPlayed) {
      // 进入编辑态：等源码块挂好后，让下方图形卡片从源码区顶部滑回原位（高度平滑展开）
      this.enterPlayed = true;
      queueMicrotask(() => {
        if (wrap.isConnected) playEnterMotion(wrap, view);
      });
    }

    const viewport = document.createElement("div");
    viewport.className = "cm-md-mermaid-viewport";
    viewport.hidden = true;
    const canvas = document.createElement("div");
    canvas.className = "cm-md-mermaid-canvas";
    viewport.appendChild(canvas);

    const status = document.createElement("div");
    status.className = "cm-md-mermaid-status";
    status.textContent = "Mermaid 图表加载中…";

    const fallback = document.createElement("div");
    fallback.className = "cm-md-mermaid-fallback";
    fallback.hidden = true;
    const head = document.createElement("div");
    head.className = "cm-md-mermaid-error-head";
    const badge = document.createElement("span");
    badge.className = "cm-md-mermaid-badge";
    badge.textContent = "mermaid";
    const tag = document.createElement("span");
    tag.className = "cm-md-mermaid-error-tag";
    tag.textContent = "渲染失败";
    head.append(badge, tag);
    const msg = document.createElement("div");
    msg.className = "cm-md-mermaid-error-msg";
    const codePre = document.createElement("pre");
    codePre.className = "cm-md-mermaid-error-code";
    const codeEl = document.createElement("code");
    codeEl.textContent = this.code;
    codePre.appendChild(codeEl);
    fallback.append(head, msg, codePre);

    // 右上角「放大」按钮：点击打开独立预览窗口（加载中 / 错误回退时由 CSS 隐藏）
    wrap.append(
      viewport,
      status,
      fallback,
      createPreviewButton(() => {
        if (wrap.dataset.mermaidState !== "rendered") return null;
        const svg = canvas.shadowRoot?.querySelector("svg");
        if (!svg) return null;
        const size = svgIntrinsicSize(svg);
        const firstLine =
          this.code
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean) ?? "";
        return {
          kind: "mermaid",
          title: "Mermaid 预览",
          subtitle: firstLine ? firstLine.slice(0, 60) : undefined,
          graphic: svg.cloneNode(true) as SVGSVGElement,
          width: size.width,
          height: size.height,
        };
      }),
    );

    let disposed = false;
    let generation = 0;
    let renderedBucket = 0;

    // 退出编辑态：等图形真正挂载后再量高，按旧编辑态总高度平滑收起
    let exitWatch = 0;
    let exitStarted = false;
    const motionKey = this.motionKey();
    const finishExitMotion = () => {
      if (this.below || exitStarted) return;
      if (exitWatch) {
        window.clearTimeout(exitWatch);
        exitWatch = 0;
      }
      const from = takeActiveHeight(motionKey);
      if (from == null) return;
      exitStarted = true;
      playExitMotion(wrap, view, from);
    };
    if (!this.below) {
      // 旧编辑态卡片在本次更新的 destroy() 里才记录高度，等微任务后再判断是否需要兜底超时
      queueMicrotask(() => {
        if (disposed || exitStarted || exitWatch) return;
        if (peekActiveHeight(motionKey) == null) return;
        // 缓存未命中 / 渲染过慢时放弃收起动画，避免在加载态上做高度过渡
        exitWatch = window.setTimeout(() => {
          exitWatch = 0;
          if (!exitStarted) {
            exitStarted = true;
            takeActiveHeight(motionKey);
          }
        }, 140);
      });
    }

    const showFallback = (error: string) => {
      if (disposed) return;
      generation++;
      wrap.classList.add("cm-md-mermaid-failed");
      wrap.dataset.mermaidState = "error";
      wrap.dataset.mermaidError = error;
      viewport.hidden = true;
      status.hidden = true;
      fallback.hidden = false;
      msg.textContent = error;
      msg.title = error;
      finishExitMotion();
    };

    const renderAt = (width: number) => {
      if (disposed || !wrap.isConnected) return;
      // 已回退错误界面：宽度变化无需重试解析，源码被修改时会创建新的 widget 实例重新渲染
      if (wrap.dataset.mermaidState === "error") return;
      const bucket = Math.max(160, Math.round(width / 8) * 8);
      if (bucket === renderedBucket) return;
      renderedBucket = bucket;
      const gen = ++generation;
      // 缓存同步命中（如点击图形进入编辑态后重建 widget）：立即挂载，避免闪现加载态
      const cached = mermaidCache.get(mermaidCacheKey(this.code, bucket, this.theme));
      if (cached) {
        mermaidStats.cacheHits += 1;
        if (mountMermaidSvg(canvas, cached.svg, cached.width, cached.height)) {
          wrap.classList.remove("cm-md-mermaid-failed");
          wrap.dataset.mermaidState = "rendered";
          delete wrap.dataset.mermaidError;
          viewport.hidden = false;
          status.hidden = true;
          fallback.hidden = true;
          finishExitMotion();
          return;
        }
      }
      const hadRendered = wrap.dataset.mermaidState === "rendered";
      wrap.dataset.mermaidState = hadRendered ? "rendering" : "loading";
      if (!hadRendered) {
        status.hidden = false;
        fallback.hidden = true;
        wrap.classList.remove("cm-md-mermaid-failed");
      }
      void renderMermaidSvg(
        this.code,
        bucket,
        this.theme,
        () => !disposed && gen === generation && wrap.isConnected,
      ).then((res) => {
        if (disposed || gen !== generation || !wrap.isConnected) return;
        if (!res.ok) {
          if (res.disposed) return;
          showFallback(res.error);
          return;
        }
        if (!mountMermaidSvg(canvas, res.svg, res.width, res.height)) {
          showFallback("SVG 安全检查失败");
          return;
        }
        wrap.classList.remove("cm-md-mermaid-failed");
        wrap.dataset.mermaidState = "rendered";
        delete wrap.dataset.mermaidError;
        viewport.hidden = false;
        status.hidden = true;
        fallback.hidden = true;
        finishExitMotion();
      });
    };

    let resizeTimer: number | undefined;
    let firstSize = true;
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            if (disposed) return;
            const width = Math.round(entries[0]?.contentRect.width ?? 0);
            if (width <= 0) return;
            const bucket = Math.max(160, Math.round(width / 8) * 8);
            if (bucket === renderedBucket) return;
            window.clearTimeout(resizeTimer);
            if (firstSize) {
              // ResizeObserver 首次回调即真实布局宽度：立即渲染，避免再经历一次 rAF 猜测宽度
              firstSize = false;
              if (!disposed && wrap.isConnected) renderAt(width);
              return;
            }
            resizeTimer = window.setTimeout(() => {
              if (disposed || !wrap.isConnected) return;
              renderAt(width);
            }, 120);
          })
        : null;
    if (ro) {
      ro.observe(wrap);
    } else {
      let raf = requestAnimationFrame(() => {
        raf = 0;
        if (disposed || !wrap.isConnected) return;
        renderAt(measureContentWidth(wrap) || view.contentDOM.clientWidth || 800);
      });
      widgetCleanups.set(wrap, () => {
        disposed = true;
        if (raf) cancelAnimationFrame(raf);
        window.clearTimeout(resizeTimer);
        window.clearTimeout(exitWatch);
      });
      return wrap;
    }

    widgetCleanups.set(wrap, () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      window.clearTimeout(exitWatch);
      ro?.disconnect();
    });
    return wrap;
  }
  destroy(dom: HTMLElement) {
    if (this.below) rememberActiveBlock(this.motionKey(), dom);
    const cleanup = widgetCleanups.get(dom);
    if (cleanup) {
      cleanup();
      widgetCleanups.delete(dom);
    }
  }
  /** 允许点击图形/错误回退进入源码编辑（mermaidClickHandler 负责把光标放到代码行） */
  ignoreEvent() {
    return false;
  }
}

/* ---------------- 块级扫描（StateField） ---------------- */

export interface MermaidBlock {
  /** 整行范围：首行行首到末行行尾 */
  from: number;
  to: number;
  firstLine: number;
  lastLine: number;
  hasCode: boolean;
  codeFrom: number;
  code: string;
}

function collectMermaidBlocks(state: EditorState): MermaidBlock[] {
  const doc = state.doc;
  const blocks: MermaidBlock[] = [];
  const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state);
  tree.iterate({
    enter(ref) {
      if (ref.name !== "FencedCode") return;
      const parsed = parseCodeBlock(state, ref.node);
      if (parsed.lang.trim().toLowerCase() !== "mermaid") return false;
      const from = doc.line(parsed.firstLine).from;
      const to = doc.line(parsed.lastLine).to;
      if (to <= from) return false;
      blocks.push({
        from,
        to,
        firstLine: parsed.firstLine,
        lastLine: parsed.lastLine,
        hasCode: parsed.hasCode,
        codeFrom: parsed.codeFrom,
        code: parsed.code.replace(/\r?\n$/, ""),
      });
      return false;
    },
  });
  return blocks;
}

export function isMermaidBlockActive(block: MermaidBlock, state: EditorState): boolean {
  const doc = state.doc;
  const from = Math.min(block.from, doc.length);
  const to = Math.min(block.to, doc.length);
  for (const r of state.selection.ranges) {
    if (r.empty) {
      if (r.from > from && r.from < to) return true;
    } else if (r.from < to && r.to > from) {
      return true;
    }
  }
  return false;
}

interface MermaidState {
  blocks: MermaidBlock[];
  deco: DecorationSet;
  active: boolean[];
  theme: MermaidTheme;
}

function computeEntering(active: boolean[], previous: boolean[]): boolean[] {
  return active.map((a, i) => a && !previous[i]);
}

function buildMermaidDeco(
  blocks: MermaidBlock[],
  active: boolean[],
  theme: MermaidTheme,
  entering: boolean[] = [],
): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (active[i]) {
      // 编辑态：源码保留在上方（代码块界面）并按源码色显示，图形继续渲染在源码下方（块末尾挂块级 widget）
      out.push(Decoration.mark({ class: "cm-md-source" }).range(b.from, b.to));
      out.push(
        Decoration.widget({
          block: true,
          side: 1,
          widget: new MermaidWidget(b.code, theme, true, entering[i] === true),
        }).range(b.to),
      );
    } else {
      out.push(
        Decoration.replace({
          block: true,
          widget: new MermaidWidget(b.code, theme),
        }).range(b.from, b.to),
      );
    }
  }
  return Decoration.set(out, true);
}

function scanMermaid(state: EditorState, theme: MermaidTheme): MermaidState {
  const blocks = collectMermaidBlocks(state);
  const active = blocks.map((b) => isMermaidBlockActive(b, state));
  return {
    blocks,
    active,
    deco: buildMermaidDeco(blocks, active, theme),
    theme,
  };
}

function sameActive(a: boolean[], b: boolean[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const setMermaidTheme = StateEffect.define<MermaidTheme>();

export const mermaidField = StateField.define<MermaidState>({
  create: (state) => scanMermaid(state, readMermaidTheme()),
  update(value, tr) {
    let theme = value.theme;
    for (const effect of tr.effects) {
      if (effect.is(setMermaidTheme)) theme = effect.value;
    }
    const themeChanged = theme.key !== value.theme.key;

    if (tr.docChanged) {
      let touched = false;
      let mayAdd = false;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        if (value.blocks.some((b) => fromA <= b.to && toA >= b.from)) touched = true;
        if (toB > fromB) {
          const text = tr.newDoc.sliceString(fromB, toB);
          if (text.includes("```") || /mermaid/i.test(text)) mayAdd = true;
        }
        const line = tr.newDoc.lineAt(Math.min(fromB, tr.newDoc.length));
        if (line.text.includes("```") || /mermaid/i.test(line.text)) mayAdd = true;
      });
      if (touched || mayAdd || themeChanged) return scanMermaid(tr.state, theme);

      const blocks = value.blocks
        .map((b) => ({
          ...b,
          from: tr.changes.mapPos(b.from, 1),
          to: tr.changes.mapPos(b.to, -1),
        }))
        .filter((b) => b.to > b.from);
      const active = blocks.map((b) => isMermaidBlockActive(b, tr.state));
      if (sameActive(active, value.active)) {
        return { blocks, deco: value.deco.map(tr.changes), active, theme };
      }
      return {
        blocks,
        deco: buildMermaidDeco(blocks, active, theme, computeEntering(active, value.active)),
        active,
        theme,
      };
    }

    if (themeChanged) {
      const active = value.blocks.map((b) => isMermaidBlockActive(b, tr.state));
      return {
        blocks: value.blocks,
        deco: buildMermaidDeco(value.blocks, active, theme),
        active,
        theme,
      };
    }

    const active = value.blocks.map((b) => isMermaidBlockActive(b, tr.state));
    if (sameActive(active, value.active)) return value;
    return {
      blocks: value.blocks,
      deco: buildMermaidDeco(value.blocks, active, theme, computeEntering(active, value.active)),
      active,
      theme,
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/** 供 Live Preview 判断/跳过 Mermaid 块（非编辑态由 mermaidField 整块替换） */
export function mermaidBlocksOf(state: EditorState): MermaidBlock[] {
  return state.field(mermaidField, false)?.blocks ?? [];
}

/* ---------------- 点击图形进入源码编辑 ---------------- */

export const mermaidClickHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const target = event.target as HTMLElement | null;
    // 放大预览按钮点击不切换编辑态
    if (target?.closest?.(".cm-md-preview-btn")) return false;
    const widgetEl = target?.closest?.(".cm-md-mermaid-block") as HTMLElement | null;
    if (!widgetEl) return false;
    let pos: number | null = null;
    try {
      const domPos = view.posAtDOM(widgetEl);
      if (typeof domPos === "number") pos = domPos;
    } catch {
      // 忽略映射失败，回退坐标
    }
    if (pos == null) pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos == null) return false;
    const blocks = mermaidBlocksOf(view.state);
    const block =
      blocks.find((b) => pos! >= b.from && pos! <= b.to) ??
      blocks.find((b) => pos! > b.to && pos! <= b.to + 1);
    if (!block) return false;
    event.preventDefault();
    if (block.hasCode) {
      const anchor = Math.min(block.codeFrom, view.state.doc.length);
      view.dispatch({ selection: { anchor } });
    } else {
      // 空 mermaid 代码块：补一行空行，让光标落在可见代码行内
      const openLine = view.state.doc.line(block.firstLine);
      const end = Math.min(openLine.to, view.state.doc.length);
      if (view.state.sliceDoc(end, end + 1) === "\n") {
        view.dispatch({
          changes: { from: end, insert: "\n" },
          selection: { anchor: end + 1 },
          userEvent: "input",
        });
      }
    }
    view.focus();
    return true;
  },
});

/* ---------------- 主题变化监听（失效缓存 + 触发重渲染） ---------------- */

export function watchMermaidTheme(onChange: (theme: MermaidTheme) => void): () => void {
  let currentKey = readMermaidTheme().key;
  let timer: number | undefined;
  let stopped = false;

  const check = () => {
    if (stopped) return;
    const next = readMermaidTheme();
    if (next.key === currentKey) return;
    currentKey = next.key;
    onChange(next);
  };
  const schedule = () => {
    if (stopped) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(check, 40);
  };

  const observer = new MutationObserver(schedule);
  if (document.body) {
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "style", "data-vscode-theme-kind", "data-theme"],
    });
  }
  if (document.head) {
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  }
  const mq = window.matchMedia?.("(prefers-color-scheme: light)");
  mq?.addEventListener?.("change", schedule);
  // 有些主题切换只更新 body class 的瞬间 CSS 变量还没写入，下一帧再核对一次
  window.requestAnimationFrame(schedule);

  return () => {
    stopped = true;
    window.clearTimeout(timer);
    observer.disconnect();
    mq?.removeEventListener?.("change", schedule);
  };
}

export const mermaidThemePlugin = ViewPlugin.fromClass(
  class {
    private readonly stop: () => void;
    constructor(private readonly view: EditorView) {
      this.stop = watchMermaidTheme((theme) => {
        invalidateMermaidCache();
        this.view.dispatch({ effects: setMermaidTheme.of(theme) });
      });
    }
    destroy() {
      this.stop();
    }
  },
);
