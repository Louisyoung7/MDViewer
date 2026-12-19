import { defineConfig } from "vite";

/**
 * VS Code webview 专用构建：
 * - 产物落在 extension/media/webview（随扩展一起分发）
 * - 不需要 public/ 下的演示资源（页面图片由宿主 resolveImageSrc 解析）
 */
export default defineConfig({
  base: "./",
  publicDir: false,
  build: {
    target: "es2022",
    outDir: "extension/media/webview",
    emptyOutDir: true,
  },
});
