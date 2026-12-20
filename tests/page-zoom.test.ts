import { describe, expect, it, vi } from "vitest";
import {
  attachPageZoom,
  clampPageZoom,
  DEFAULT_PAGE_ZOOM,
  MAX_PAGE_ZOOM,
  MIN_PAGE_ZOOM,
} from "../src/page-zoom";

function makeWheel(init: WheelEventInit): WheelEvent {
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    deltaMode: 0,
    ...init,
  });
  // happy-dom 当前版本的 WheelEvent 构造器不会写入鼠标修饰键与坐标
  for (const key of ["ctrlKey", "metaKey", "clientX", "clientY"] as const) {
    if (init[key] !== undefined) {
      Object.defineProperty(event, key, { value: init[key] });
    }
  }
  return event;
}

describe("page-zoom", () => {
  it("clamps and rounds zoom values", () => {
    expect(clampPageZoom(Number.NaN)).toBe(DEFAULT_PAGE_ZOOM);
    expect(clampPageZoom(0.1)).toBe(MIN_PAGE_ZOOM);
    expect(clampPageZoom(9)).toBe(MAX_PAGE_ZOOM);
    expect(clampPageZoom(1.23456)).toBe(1.235);
  });

  it("applies initial zoom and ignores plain wheel events", () => {
    const container = document.createElement("div");
    const scroller = document.createElement("div");
    const onChange = vi.fn();
    const controller = attachPageZoom({
      container,
      scroller,
      initial: 1.5,
      onZoomChange: onChange,
    });

    expect(container.style.getPropertyValue("--md-page-zoom")).toBe("1.5");
    expect(container.style.getPropertyValue("--md-page-zoom-size")).toBe(`${100 / 1.5}%`);
    expect(container.dataset.pageZoom).toBe("1.5");

    const plain = makeWheel({ deltaY: -100 });
    container.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    expect(controller.getZoom()).toBe(1.5);
    expect(onChange).not.toHaveBeenCalled();
    controller.destroy();
  });

  it("zooms with Ctrl/Cmd + wheel and prevents default", () => {
    vi.stubGlobal("innerHeight", 900);
    const container = document.createElement("div");
    const scroller = document.createElement("div");
    scroller.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 400,
        height: 300,
        right: 400,
        bottom: 300,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const onChange = vi.fn();
    const controller = attachPageZoom({ container, scroller, onZoomChange: onChange });

    const up = makeWheel({ ctrlKey: true, deltaY: -100 });
    container.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(controller.getZoom()).toBeGreaterThan(1);
    expect(container.style.getPropertyValue("--md-page-zoom")).toBe(String(controller.getZoom()));
    expect(container.dataset.pageZoom).toBe(String(controller.getZoom()));
    expect(onChange).toHaveBeenLastCalledWith(controller.getZoom());

    const zoomedIn = controller.getZoom();
    const down = makeWheel({ metaKey: true, deltaY: 100 });
    container.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(controller.getZoom()).toBeLessThan(zoomedIn);

    controller.setZoom(1);
    for (let i = 0; i < 100; i++)
      container.dispatchEvent(makeWheel({ ctrlKey: true, deltaY: -200 }));
    expect(controller.getZoom()).toBe(MAX_PAGE_ZOOM);
    for (let i = 0; i < 300; i++)
      container.dispatchEvent(makeWheel({ ctrlKey: true, deltaY: 200 }));
    expect(controller.getZoom()).toBe(MIN_PAGE_ZOOM);

    controller.destroy();
    vi.unstubAllGlobals();
  });

  it("keeps the content under the pointer anchored while zooming", () => {
    const container = document.createElement("div");
    const scroller = document.createElement("div");
    scroller.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 50,
        width: 400,
        height: 300,
        right: 500,
        bottom: 350,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      }) as DOMRect;
    Object.defineProperty(scroller, "scrollLeft", { value: 80, writable: true });
    Object.defineProperty(scroller, "scrollTop", { value: 200, writable: true });

    const controller = attachPageZoom({ container, scroller });
    const anchorX = 200; // 相对滚动容器左侧 100px
    const anchorY = 150; // 相对滚动容器顶部 100px
    const contentX = scroller.scrollLeft + anchorX / controller.getZoom();
    const contentY = scroller.scrollTop + anchorY / controller.getZoom();

    container.dispatchEvent(
      makeWheel({ ctrlKey: true, deltaY: -100, clientX: 100 + anchorX, clientY: 50 + anchorY }),
    );
    const zoom = controller.getZoom();
    expect(zoom).toBeGreaterThan(1);
    expect(scroller.scrollLeft + anchorX / zoom).toBeCloseTo(contentX, 5);
    expect(scroller.scrollTop + anchorY / zoom).toBeCloseTo(contentY, 5);
    controller.destroy();
  });
});
