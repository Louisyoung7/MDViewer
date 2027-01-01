/**
 * 块级内容（多行公式 / Mermaid）在「渲染态 ↔ 编辑态」之间切换时的高度平滑。
 *
 * 约束：块级 widget 的高度由 CodeMirror 量高进入高度图，直接对 CM 管理的行 / widget
 * 做 height 过渡会让高度图与真实 DOM 脱节（滚动跳动、点击错位）。
 *
 * 做法：高度差统一由块级 widget 自己的 `margin-top` 承担，动画结束后回到 0：
 * - 进入编辑态：下方渲染卡片先以负 margin-top 叠在源码区域上方（遮住源码），再回 0，
 *   卡片下滑、源码自上而下露出，块总高度从「旧卡片高度」平滑长到「源码 + 卡片」；
 * - 退出编辑态：新建的渲染卡片先以正 margin-top 停在原渲染位置，再回 0，
 *   源码区域收起、卡片上滑，块总高度平滑收回。
 * 动画期间不改任何由 CM 测量的元素高度；结束时调用 view.requestMeasure() 重新对齐高度图。
 */
import type { EditorView } from "@codemirror/view";

const DURATION_MS = 180;
const EASING = "cubic-bezier(0.2, 0, 0, 1)";
/** 退出动画要用的「旧编辑态总高度」只在一次切换内有效，超时视为过期 */
const RECORD_TTL_MS = 400;

interface HeightRecord {
  height: number;
  at: number;
}

const activeHeights = new Map<string, HeightRecord>();

export function motionEnabled(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 从块级 widget 向前收集它前面的源码行（公式 / Mermaid 激活态源码与源码色 span） */
function sourceLinesOf(widgetEl: HTMLElement): HTMLElement[] {
  const lines: HTMLElement[] = [];
  let prev = widgetEl.previousElementSibling as HTMLElement | null;
  while (prev && prev.classList.contains("cm-line")) {
    const isSource =
      prev.querySelector(".cm-md-source") !== null || prev.classList.contains("cm-md-code-tail");
    if (!isSource) break;
    lines.unshift(prev);
    prev = prev.previousElementSibling as HTMLElement | null;
  }
  return lines;
}

/**
 * 下方卡片所在源码区域的顶边：
 * - 块级 widget（公式 / Mermaid / HTML / SVG）：向前收集它的源码行，取首行顶部；
 * - 行内 widget + CSS block（图片）：源码与下方卡片同在 `.cm-line` 内，取所在行顶部。
 */
function sourceTopOf(widgetEl: HTMLElement): number | null {
  const lines = sourceLinesOf(widgetEl);
  if (lines.length) return lines[0].getBoundingClientRect().top;
  const parent = widgetEl.parentElement;
  if (parent?.classList.contains("cm-line")) return parent.getBoundingClientRect().top;
  return null;
}

/** 编辑态块总高度：首行源码顶部到下方渲染卡片底部（扣掉当前动画中的 margin-top） */
export function rememberActiveBlock(key: string, belowEl: HTMLElement): void {
  if (typeof performance === "undefined" || typeof getComputedStyle !== "function") return;
  const rendered = belowEl.getBoundingClientRect();
  if (rendered.height <= 0) return;
  const top = sourceTopOf(belowEl) ?? rendered.top;
  const marginTop = Number.parseFloat(getComputedStyle(belowEl).marginTop) || 0;
  const height = rendered.bottom - top - marginTop;
  if (!Number.isFinite(height) || height <= 0) return;
  activeHeights.set(key, { height, at: performance.now() });
}

function freshHeight(key: string): number | null {
  const rec = activeHeights.get(key);
  if (!rec) return null;
  if (performance.now() - rec.at > RECORD_TTL_MS) {
    activeHeights.delete(key);
    return null;
  }
  return rec.height;
}

/** 预览是否有可用的旧编辑态高度（不消费），用于决定是否安装退出动画的触发点 */
export function peekActiveHeight(key: string): number | null {
  if (typeof performance === "undefined") return null;
  return freshHeight(key);
}

/** 消费旧编辑态高度：同一次退出只允许一个 widget 使用 */
export function takeActiveHeight(key: string): number | null {
  if (typeof performance === "undefined") return null;
  const height = freshHeight(key);
  activeHeights.delete(key);
  return height;
}

function settle(view: EditorView, el: HTMLElement, anim: Animation): void {
  const done = () => {
    if (el.isConnected) view.requestMeasure();
  };
  anim.finished.then(done, done);
}

/**
 * 行内 widget 的负/正 margin 会直接撑高或压扁它所在的 `.cm-line`，若在 CodeMirror 本轮测量前
 * 启动动画，中间高度会被写进高度图（后续点击坐标错位）。延后到下一帧再开始，让 CM 先量到最终高度。
 */
function startAfterMeasure(el: HTMLElement, start: () => void): void {
  const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
  if (!raf) {
    start();
    return;
  }
  raf(() =>
    raf(() => {
      if (el.isConnected) start();
    }),
  );
}

/**
 * 进入编辑态：下方卡片以负 margin-top 盖在源码上，再滑回原位，把源码逐行让出来。
 * 需在 widget 已挂进 DOM 后的微任务 / 回调里调用（此时源码行已是它的前兄弟节点）。
 */
export function playEnterMotion(el: HTMLElement, view: EditorView): void {
  if (!motionEnabled() || typeof el.animate !== "function") return;
  const lines = sourceLinesOf(el);
  const run = () => {
    if (!el.isConnected) return;
    const top = sourceTopOf(el);
    if (top == null) return;
    const offset = el.getBoundingClientRect().top - top;
    if (!Number.isFinite(offset) || offset <= 0.5) return;
    const anim = el.animate([{ marginTop: `${-offset}px` }, { marginTop: "0px" }], {
      duration: DURATION_MS,
      easing: EASING,
    });
    settle(view, el, anim);
  };
  // 行内 widget（图片）：等 CM 量完这一轮再启动，避免中间高度进高度图
  if (lines.length === 0) startAfterMeasure(el, run);
  else run();
}

/**
 * 退出编辑态：新卡片从旧编辑态总高度开始，通过正 margin-top 让出上方空间，再上滑归位。
 * `fromHeight` 来自旧编辑态卡片销毁时记录的总高度。
 */
export function playExitMotion(el: HTMLElement, view: EditorView, fromHeight: number): void {
  if (!motionEnabled() || typeof el.animate !== "function") return;
  const lines = sourceLinesOf(el);
  const run = () => {
    if (!el.isConnected) return;
    const natural = el.getBoundingClientRect().height;
    if (!Number.isFinite(natural) || natural <= 0) return;
    const extra = fromHeight - natural;
    if (extra <= 1) return;
    const anim = el.animate([{ marginTop: `${extra}px` }, { marginTop: "0px" }], {
      duration: DURATION_MS,
      easing: EASING,
    });
    settle(view, el, anim);
  };
  if (lines.length === 0) startAfterMeasure(el, run);
  else run();
}
