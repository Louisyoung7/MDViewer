/**
 * 图形独立预览窗口（SVG 内联图形 / 引用 SVG 图片 / Mermaid 图表共用）
 *
 * - 点击图形右上角的「放大」按钮，在编辑器上方弹出一个独立预览窗口；
 * - 支持缩放（工具栏按钮、Ctrl+滚轮 / 滚轮缩放、双击切换适应窗口与实际大小）、
 *   拖拽平移、适应窗口、重置 100%、Esc / 遮罩点击关闭；
 * - 直接克隆已渲染好的 SVG / 图片挂进预览窗口自己的 Shadow DOM，不重新解析源码、
 *   不额外发起渲染；SVG 内的作者样式（含 `:host` 重写后的规则）与当前配色保持一致；
 * - 不使用 window.open / window.open 类弹窗，VS Code webview 与独立 Web 行为一致。
 */

export interface PreviewPayload {
  kind: "svg" | "mermaid" | "image";
  title: string;
  subtitle?: string;
  /** 已渲染好的图形元素（SVG / img），会被克隆后放进预览窗口 */
  graphic: SVGElement | HTMLImageElement;
  /** 图形自然尺寸（px），用于计算适应窗口比例与缩放基准 */
  width: number;
  height: number;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
const FIT_PADDING = 32;

const ICON_MAXIMIZE =
  '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">' +
  '<path d="M9.5 2.5h4v4M13.5 2.5l-5 5M6.5 13.5h-4v-4M2.5 13.5l5-5" ' +
  'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** 计算 SVG 的自然像素尺寸（width/height 属性 → viewBox → 已渲染尺寸） */
export function svgIntrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  const rawW = svg.getAttribute("width");
  const rawH = svg.getAttribute("height");
  const parseDim = (raw: string | null): number => {
    if (!raw) return 0;
    const value = raw.trim();
    if (/%\s*$/.test(value)) return 0;
    const n = Number.parseFloat(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const width = parseDim(rawW);
  const height = parseDim(rawH);
  const vb = svg.viewBox?.baseVal;
  const vbW = vb && vb.width > 0 ? vb.width : 0;
  const vbH = vb && vb.height > 0 ? vb.height : 0;
  if (width > 0 && height > 0) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  if (vbW > 0 && vbH > 0) {
    if (width > 0) return { width: Math.round(width), height: Math.round((width * vbH) / vbW) };
    if (height > 0) return { width: Math.round((height * vbW) / vbH), height: Math.round(height) };
    return { width: Math.round(vbW), height: Math.round(vbH) };
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    return { width: Math.round(rect.width), height: Math.round(rect.height) };
  }
  return { width: 800, height: 600 };
}

/** 图形右上角的「放大」按钮：点击打开独立预览窗口 */
export function createPreviewButton(getPayload: () => PreviewPayload | null): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cm-md-preview-btn";
  btn.dataset.previewTrigger = "true";
  btn.title = "在新窗口中放大预览";
  btn.setAttribute("aria-label", "放大预览");
  btn.innerHTML = `${ICON_MAXIMIZE}<span>放大</span>`;
  // 阻止事件传到 CodeMirror：点击按钮只开预览窗口，不改光标、不切换到源码编辑态
  const stop = (event: Event) => {
    event.stopPropagation();
  };
  btn.addEventListener("pointerdown", stop);
  btn.addEventListener("mousedown", (event) => {
    event.stopPropagation();
    event.preventDefault();
  });
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    const payload = getPayload();
    if (payload) openPreviewWindow(payload);
  });
  return btn;
}

let activeClose: (() => void) | null = null;

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  startTx: number;
  startTy: number;
}

/** 打开独立预览窗口；已有预览窗口时先关闭旧的 */
export function openPreviewWindow(payload: PreviewPayload): void {
  activeClose?.();

  const naturalWidth = Math.max(1, Math.round(payload.width));
  const naturalHeight = Math.max(1, Math.round(payload.height));

  const root = document.createElement("div");
  root.className = "md-preview-backdrop";
  root.dataset.previewRoot = "true";
  root.dataset.previewKind = payload.kind;

  const win = document.createElement("div");
  win.className = "md-preview-window";
  win.setAttribute("role", "dialog");
  win.setAttribute("aria-modal", "true");
  win.setAttribute("aria-label", `${payload.title}，放大预览`);
  win.tabIndex = -1;

  const head = document.createElement("div");
  head.className = "md-preview-head";

  const titleWrap = document.createElement("div");
  titleWrap.className = "md-preview-title-wrap";
  const titleEl = document.createElement("span");
  titleEl.className = "md-preview-title";
  titleEl.textContent = payload.title;
  titleWrap.appendChild(titleEl);
  if (payload.subtitle) {
    const sub = document.createElement("span");
    sub.className = "md-preview-subtitle";
    sub.textContent = payload.subtitle;
    sub.title = payload.subtitle;
    titleWrap.appendChild(sub);
  }

  const tools = document.createElement("div");
  tools.className = "md-preview-tools";
  const makeBtn = (
    action: string,
    label: string,
    title: string,
    className = "md-preview-tool-btn",
  ): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.dataset.previewAction = action;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.textContent = label;
    return b;
  };
  const zoomOutBtn = makeBtn("zoom-out", "−", "缩小（-）");
  const zoomLabel = document.createElement("span");
  zoomLabel.className = "md-preview-zoom";
  zoomLabel.dataset.previewZoom = "true";
  zoomLabel.title = "当前缩放比例";
  const zoomInBtn = makeBtn("zoom-in", "+", "放大（+）");
  const fitBtn = makeBtn("fit", "适应窗口", "适应窗口（F）");
  const actualBtn = makeBtn("actual", "100%", "实际大小 100%（0）");
  const closeBtn = makeBtn("close", "✕", "关闭（Esc）", "md-preview-tool-btn md-preview-close");
  tools.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, actualBtn, closeBtn);
  head.append(titleWrap, tools);

  const body = document.createElement("div");
  body.className = "md-preview-body";
  body.dataset.previewBody = "true";

  const stage = document.createElement("div");
  stage.className = "md-preview-stage";
  stage.dataset.previewStage = "true";
  stage.style.width = `${naturalWidth}px`;
  stage.style.height = `${naturalHeight}px`;

  const graphicHost = document.createElement("div");
  graphicHost.className = "md-preview-graphic";
  graphicHost.dataset.previewGraphic = "true";

  // 图形放进预览窗口自己的 Shadow DOM：隔离宿主页面样式，SVG 内部 <style>（含 :host）继续生效
  const shadow = graphicHost.attachShadow({ mode: "open" });
  const shadowStyle = document.createElement("style");
  shadowStyle.textContent = `
:host { display: block; width: 100%; height: 100%; color: var(--fg); }
svg, img { display: block; width: 100%; height: 100%; max-width: none; margin: 0; }
img.cm-md-image-svg { filter: var(--svg-invert, none); }
`;
  const graphic = payload.graphic.cloneNode(true) as SVGElement | HTMLImageElement;
  if (graphic instanceof SVGElement) {
    graphic.style.width = "100%";
    graphic.style.height = "100%";
    graphic.style.maxWidth = "none";
  } else {
    graphic.style.width = "100%";
    graphic.style.height = "100%";
  }
  shadow.append(shadowStyle, graphic);
  stage.appendChild(graphicHost);
  body.appendChild(stage);
  win.append(head, body);
  root.appendChild(win);
  document.body.appendChild(root);

  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let fitMode = true;
  let closed = false;
  let drag: DragState | null = null;

  const clampScale = (v: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, v));

  const applyTransform = () => {
    stage.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  };

  const fit = () => {
    const rect = body.getBoundingClientRect();
    const availW = Math.max(80, rect.width - FIT_PADDING);
    const availH = Math.max(80, rect.height - FIT_PADDING);
    // 适应窗口：大图等比缩小；小图最多放大到 3 倍，避免极小图标被拉满整个窗口
    const raw = Math.min(availW / naturalWidth, availH / naturalHeight, 3);
    scale = clampScale(raw);
    tx = 0;
    ty = 0;
    fitMode = true;
    applyTransform();
  };

  /** 以 body 中心为原点、偏移 (ax, ay) 的点为锚点缩放到 next */
  const zoomTo = (next: number, ax = 0, ay = 0) => {
    const clamped = clampScale(next);
    if (Math.abs(clamped - scale) < 1e-6) return;
    const factor = clamped / scale;
    tx = ax * (1 - factor) + tx * factor;
    ty = ay * (1 - factor) + ty * factor;
    scale = clamped;
    fitMode = false;
    applyTransform();
  };

  const resetToActual = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    fitMode = false;
    applyTransform();
  };

  const zoomAnchorFromEvent = (clientX: number, clientY: number) => {
    const rect = body.getBoundingClientRect();
    return {
      ax: clientX - (rect.left + rect.width / 2),
      ay: clientY - (rect.top + rect.height / 2),
    };
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const { ax, ay } = zoomAnchorFromEvent(event.clientX, event.clientY);
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const factor = Math.exp(-delta * 0.0015);
    zoomTo(scale * factor, ax, ay);
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest?.("button")) return;
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTx: tx,
      startTy: ty,
    };
    body.classList.add("is-panning");
    try {
      body.setPointerCapture(event.pointerId);
    } catch {
      // 忽略指针捕获失败
    }
    event.preventDefault();
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    tx = drag.startTx + (event.clientX - drag.startX);
    ty = drag.startTy + (event.clientY - drag.startY);
    fitMode = false;
    applyTransform();
  };

  const endDrag = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    body.classList.remove("is-panning");
    try {
      if (body.hasPointerCapture(event.pointerId)) body.releasePointerCapture(event.pointerId);
    } catch {
      // 忽略
    }
  };

  const onDoubleClick = (event: MouseEvent) => {
    if ((event.target as HTMLElement | null)?.closest?.("button")) return;
    // 双击在「适应窗口」与「实际大小 100%」之间切换
    if (fitMode) resetToActual();
    else fit();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (closed) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      event.stopPropagation();
      zoomTo(scale * 1.25);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      event.stopPropagation();
      zoomTo(scale / 1.25);
    } else if (event.key === "0") {
      event.preventDefault();
      event.stopPropagation();
      resetToActual();
    } else if (event.key === "f" || event.key === "F") {
      event.preventDefault();
      event.stopPropagation();
      fit();
    }
  };

  const onResize = () => {
    if (fitMode) fit();
  };

  const onBackdropDown = (event: MouseEvent) => {
    if (event.target === root) close();
  };

  const onZoomIn = () => zoomTo(scale * 1.25);
  const onZoomOut = () => zoomTo(scale / 1.25);
  const onFit = () => fit();
  const onActual = () => resetToActual();

  zoomInBtn.addEventListener("click", onZoomIn);
  zoomOutBtn.addEventListener("click", onZoomOut);
  fitBtn.addEventListener("click", onFit);
  actualBtn.addEventListener("click", onActual);
  closeBtn.addEventListener("click", close);
  root.addEventListener("mousedown", onBackdropDown);
  body.addEventListener("wheel", onWheel, { passive: false });
  body.addEventListener("pointerdown", onPointerDown);
  body.addEventListener("pointermove", onPointerMove);
  body.addEventListener("pointerup", endDrag);
  body.addEventListener("pointercancel", endDrag);
  body.addEventListener("dblclick", onDoubleClick);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onResize);

  function close(): void {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    root.remove();
    document.body.style.overflow = previousOverflow;
    if (activeClose === close) activeClose = null;
    if (previousFocus && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
  }
  activeClose = close;

  fit();
  win.focus({ preventScroll: true });
}
