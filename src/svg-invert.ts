/**
 * 引用 SVG 图片的暗色反转开关。
 *
 * 引用的 SVG 通过 <img src="*.svg"> 加载，浏览器把它当独立文档，
 * 编辑器的 CSS/JS 都无法改写其内部颜色。对黑线白底的技术图，
 * 暗色主题下会融进背景，因此用 CSS filter 整图反转保证可读。
 *
 * 这里只负责按「当前是否暗色主题」+「设置是否开启」切换 body 上的
 * dark-invert-svg class，具体滤镜由 style.css 的 --svg-invert 完成。
 */

/** 判断当前是否为暗色主题：VS Code 宿主优先，独立 Web 回退到系统偏好 */
export function isDarkTheme(): boolean {
  const cls = document.body?.classList;
  if (cls?.contains("vscode-light") || cls?.contains("vscode-high-contrast-light")) return false;
  if (cls?.contains("vscode-dark") || cls?.contains("vscode-high-contrast")) return true;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches !== true;
}

/**
 * 按设置与当前主题同步反转开关；返回是否处于反转状态。
 * 开关放在 html 的 data 属性上，与 body class（主题来源）解耦：
 * 若写 body class 会被下面的 MutationObserver 观察到，造成自激循环。
 */
export function syncSvgInvert(enabled: boolean): boolean {
  const on = enabled && isDarkTheme();
  document.documentElement?.setAttribute("data-svg-invert", on ? "on" : "off");
  return on;
}

/**
 * 监听主题变化（VS Code 切换主题 / 系统切换明暗），在变化时重新同步。
 * 与 Mermaid 的主题监听各自独立，避免互相触发重渲染。
 */
export function watchSvgInvertTheme(getEnabled: () => boolean): () => void {
  let timer: number | undefined;
  let stopped = false;
  const schedule = () => {
    if (stopped) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!stopped) syncSvgInvert(getEnabled());
    }, 40);
  };
  const observer = new MutationObserver(schedule);
  if (document.body) {
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "data-vscode-theme-kind", "data-theme"],
    });
  }
  const media = window.matchMedia?.("(prefers-color-scheme: light)");
  media?.addEventListener?.("change", schedule);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    observer.disconnect();
    media?.removeEventListener?.("change", schedule);
  };
}
