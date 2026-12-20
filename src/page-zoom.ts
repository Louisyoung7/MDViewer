/**
 * 渲染页面缩放：Ctrl/Cmd + 滚轮缩放编辑区渲染内容（Live Preview / 源码页）。
 *
 * - 通过容器上的 CSS 变量驱动 `.cm-editor` 的 `transform: scale()` 与反比尺寸补偿，
 *   让正文、选区层、光标层、widget、图片、表格与代码块整体等比缩放且始终填满编辑区；
 *   工具栏与大纲不受影响。
 * - 使用标准 CSS transform（CodeMirror 原生支持缩放检测与编辑层/光标层对齐），
 *   不依赖各浏览器行为不一致的 CSS zoom，避免缩放后鼠标点击定位偏移。
 * - 以指针位置为锚点调整 scrollLeft / scrollTop，缩放后指针下的内容保持不动。
 * - 范围 0.5x–3x，滚轮步进沿用预览窗口的指数公式 `exp(-deltaY * 0.0015)`。
 */

export const DEFAULT_PAGE_ZOOM = 1;
export const MIN_PAGE_ZOOM = 0.5;
export const MAX_PAGE_ZOOM = 3;
const ZOOM_WHEEL_FACTOR = 0.0015;

export function clampPageZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PAGE_ZOOM;
  const clamped = Math.min(MAX_PAGE_ZOOM, Math.max(MIN_PAGE_ZOOM, value));
  return Math.round(clamped * 1000) / 1000;
}

function normalizeWheelDelta(event: WheelEvent): number {
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * window.innerHeight;
  return event.deltaY;
}

export interface PageZoomOptions {
  /** 缩放作用容器（挂载 CSS 变量） */
  container: HTMLElement;
  /** 滚动容器（`.cm-scroller`），用于指针锚点计算 */
  scroller: HTMLElement;
  /** 初始缩放比例（默认 1） */
  initial?: number;
  /** 用户滚轮改变缩放时触发（持久化 / 提示）；初始应用不触发 */
  onZoomChange?: (zoom: number) => void;
}

export interface PageZoomController {
  getZoom(): number;
  setZoom(next: number): void;
  destroy(): void;
}

export function attachPageZoom(options: PageZoomOptions): PageZoomController {
  const { container, scroller, onZoomChange } = options;
  let zoom = clampPageZoom(options.initial ?? DEFAULT_PAGE_ZOOM);

  const apply = () => {
    container.style.setProperty("--md-page-zoom", String(zoom));
    // 反比尺寸：transform 不改变布局占位，编辑器布局盒需缩小 1/zoom 再放大，才能正好填满容器
    container.style.setProperty("--md-page-zoom-size", `${100 / zoom}%`);
    container.dataset.pageZoom = String(zoom);
  };

  const setZoom = (next: number) => {
    const clamped = clampPageZoom(next);
    if (Math.abs(clamped - zoom) < 1e-6) return;
    zoom = clamped;
    apply();
  };

  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    // 拦截浏览器 / webview 自身缩放，避免整页 UI 与工具栏一起缩放
    event.preventDefault();
    event.stopPropagation();

    const delta = normalizeWheelDelta(event);
    if (delta === 0) return;
    const next = clampPageZoom(zoom * Math.exp(-delta * ZOOM_WHEEL_FACTOR));
    if (Math.abs(next - zoom) < 1e-6) return;

    // 指针相对滚动视口的位置；指针在视口外（合成事件无坐标）时以中心为锚点
    const rect = scroller.getBoundingClientRect();
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;
    const anchorX = offsetX >= 0 && offsetX <= rect.width ? offsetX : rect.width / 2;
    const anchorY = offsetY >= 0 && offsetY <= rect.height ? offsetY : rect.height / 2;

    // 滚动容器的 scrollLeft/scrollTop 处于 zoom 之前的本地坐标：
    // 缩放前指针下内容坐标 = scroll + offset / zoom；缩放后反向解出新滚动位置
    const contentX = scroller.scrollLeft + anchorX / zoom;
    const contentY = scroller.scrollTop + anchorY / zoom;

    zoom = next;
    apply();
    scroller.scrollLeft = contentX - anchorX / zoom;
    scroller.scrollTop = contentY - anchorY / zoom;
    onZoomChange?.(zoom);
  };

  apply();
  container.addEventListener("wheel", onWheel, { passive: false, capture: true });

  return {
    getZoom: () => zoom,
    setZoom,
    destroy: () => {
      container.removeEventListener("wheel", onWheel, { capture: true });
    },
  };
}
