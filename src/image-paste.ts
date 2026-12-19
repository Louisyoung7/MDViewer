/**
 * 粘贴 / 拖入图片。
 *
 * - VS Code 模式：经 host.saveImage 交给扩展写入文档相对目录，扩展返回相对路径后
 *   以普通 Markdown 文本 `![](path)` 插入（可撤销、参与同步）。
 * - 独立 Web 模式：退化为 Blob URL，仅当前会话有效并给出提示。
 *
 * 只拦截含图片文件的 paste / drop；普通文字粘贴与非图片文件拖拽不受影响。
 */
import type { EditorView } from "@codemirror/view";
import type { EditorHost } from "./host";

export interface ImagePasteOptions {
  host: EditorHost;
  onStatus?: (message: string) => void;
}

const IMAGE_EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml",
};

function extensionOf(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith("image/")) return true;
  return extensionOf(file.name) in IMAGE_EXT_MIME;
}

function mimeOf(file: File): string {
  if (file.type) return file.type;
  const ext = extensionOf(file.name);
  return IMAGE_EXT_MIME[ext] ?? "image/png";
}

function imageFilesFromClipboard(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const files: File[] = [];
  const seen = new Set<string>();
  const push = (file: File | null) => {
    if (!file || !isImageFile(file)) return;
    const key = `${file.name}|${file.size}|${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === "file") push(item.getAsFile());
  }
  for (const file of Array.from(dt.files ?? [])) push(file);
  return files;
}

function imageFilesFromDrop(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const files = Array.from(dt.files ?? []).filter(isImageFile);
  if (files.length > 0) return files;
  // 某些环境 dragover 阶段 files 不可读，只能看到 items 的 type
  return [];
}

function dragHasImages(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  for (const file of Array.from(dt.files ?? [])) {
    if (isImageFile(file)) return true;
  }
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) return true;
  }
  return false;
}

function markdownForImage(relativePath: string): string {
  if (/[\s()<>]/.test(relativePath)) {
    return `![](<${relativePath.replace(/>/g, "%3E")}>)`;
  }
  return `![](${relativePath})`;
}

export function attachImagePaste(view: EditorView, opts: ImagePasteOptions): () => void {
  const { host, onStatus } = opts;
  const dom = view.dom;

  const insertImages = async (files: File[], from: number, to: number): Promise<void> => {
    if (files.length === 0) return;
    const markdowns: string[] = [];
    let usedStandalone = false;
    for (const file of files) {
      try {
        let target: string;
        if (host.saveImage) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          target = await host.saveImage({
            bytes,
            mimeType: mimeOf(file),
            suggestedName: file.name || "image.png",
          });
        } else {
          target = URL.createObjectURL(file);
          usedStandalone = true;
        }
        markdowns.push(markdownForImage(target));
      } catch (err) {
        onStatus?.(`图片保存失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (markdowns.length === 0) return;

    const docLen = view.state.doc.length;
    const insertFrom = Math.max(0, Math.min(from, docLen));
    const insertTo = Math.max(insertFrom, Math.min(to, docLen));
    const insert = markdowns.join("\n");
    view.dispatch({
      changes: { from: insertFrom, to: insertTo, insert },
      selection: { anchor: insertFrom + insert.length },
      scrollIntoView: true,
    });
    if (usedStandalone) {
      onStatus?.("已插入图片（独立 Web 模式仅本次会话有效，不会写入磁盘）");
    }
  };

  const onPaste = (event: ClipboardEvent) => {
    const files = imageFilesFromClipboard(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const main = view.state.selection.main;
    void insertImages(files, main.from, main.to);
  };

  const onDragOver = (event: DragEvent) => {
    if (!dragHasImages(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  const onDragEnter = (event: DragEvent) => {
    if (!dragHasImages(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onDrop = (event: DragEvent) => {
    const files = imageFilesFromDrop(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const pos =
      view.posAtCoords({ x: event.clientX, y: event.clientY }, false) ??
      view.state.selection.main.head;
    void insertImages(files, pos, pos);
  };

  dom.addEventListener("paste", onPaste, true);
  dom.addEventListener("dragenter", onDragEnter, true);
  dom.addEventListener("dragover", onDragOver, true);
  dom.addEventListener("drop", onDrop, true);

  return () => {
    dom.removeEventListener("paste", onPaste, true);
    dom.removeEventListener("dragenter", onDragEnter, true);
    dom.removeEventListener("dragover", onDragOver, true);
    dom.removeEventListener("drop", onDrop, true);
  };
}
