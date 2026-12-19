import type { EditorView } from "@codemirror/view";
import { exportMarkdown } from "./format";

const STORAGE_KEY = "mdviewer:draft:v1";

export interface Draft {
  name: string;
  content: string;
  saved: string;
}

export interface FileState {
  name: string;
  dirty: boolean;
}

interface WritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface SaveFileHandleLike {
  name: string;
  createWritable(): Promise<WritableLike>;
}

type SaveFilePicker = (options?: {
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}) => Promise<SaveFileHandleLike>;

/** 读取上一次会话的草稿（localStorage），无效则返回 null */
export function readDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Draft>;
    if (
      typeof parsed.name === "string" &&
      typeof parsed.content === "string" &&
      typeof parsed.saved === "string"
    ) {
      return { name: parsed.name, content: parsed.content, saved: parsed.saved };
    }
  } catch {
    // 草稿损坏时忽略
  }
  return null;
}

export interface FileManagerOptions {
  view: EditorView;
  getDoc: () => string;
  applyDoc: (doc: string) => void;
  /** 隐藏的 <input type=file>，用于打开文件与 Ctrl/Cmd+O */
  openInput: HTMLInputElement;
  initialName: string;
  initialSaved: string;
  onState?: (state: FileState) => void;
  onStatus?: (message: string) => void;
}

/**
 * 轻量文件闭环：打开 / 保存 / 拖拽 / 草稿恢复 / 未保存提示。
 * 仅服务独立 Web 预览；接回 VS Code 扩展后由宿主接管文件。
 */
export class FileManager {
  private name: string;
  private savedContent: string;
  private handle: SaveFileHandleLike | null = null;
  private draftTimer: number | undefined;
  private lastStateKey = "";

  constructor(private opts: FileManagerOptions) {
    this.name = opts.initialName;
    this.savedContent = opts.initialSaved;
    opts.openInput.addEventListener("change", () => {
      const file = opts.openInput.files?.[0];
      opts.openInput.value = "";
      if (file) void this.openFile(file);
    });
    this.attachKeyboard();
    this.attachDrop();
    this.emit();
  }

  get currentName(): string {
    return this.name;
  }

  isDirty(): boolean {
    return this.opts.getDoc() !== this.savedContent;
  }

  /** 编辑器内容变化时调用：更新未保存状态并安排草稿落盘 */
  noteChange(): void {
    this.emit();
    window.clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => this.persistDraft(), 250);
  }

  /** 程序化替换文档（重置示例 / 压力测试）后更新基线与草稿 */
  setBaseline(name: string, savedContent: string): void {
    this.name = name;
    this.savedContent = savedContent;
    this.handle = null;
    this.lastStateKey = "";
    window.clearTimeout(this.draftTimer);
    this.persistDraft();
    this.emit();
  }

  /** 清空当前文件的持久草稿并回到干净状态 */
  clearDraft(): void {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    window.clearTimeout(this.draftTimer);
  }

  /** 打开文件选择器前检查未保存修改 */
  requestOpen(): void {
    if (!this.confirmDiscard()) return;
    this.opts.openInput.click();
  }

  async openFile(file: File): Promise<void> {
    if (!this.confirmDiscard()) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name) && !/^text\//.test(file.type)) {
      this.opts.onStatus?.("仅支持 Markdown 文本文件");
      return;
    }
    try {
      const doc = await file.text();
      this.opts.applyDoc(doc);
      this.name = file.name || "未命名.md";
      this.savedContent = doc;
      this.handle = null;
      this.lastStateKey = "";
      this.persistDraft();
      this.emit();
      this.opts.onStatus?.(`已打开 ${this.name}`);
    } catch (err) {
      this.opts.onStatus?.(`打开失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** 保存到文件句柄；不支持 File System Access API 时回退为下载 .md */
  async save(): Promise<void> {
    const doc = this.opts.getDoc();
    try {
      let handle = this.handle;
      if (!handle) {
        const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker })
          .showSaveFilePicker;
        if (picker) {
          try {
            handle = await picker.call(window, {
              suggestedName: this.name,
              types: [
                {
                  description: "Markdown 文件",
                  accept: { "text/markdown": [".md", ".markdown"] },
                },
              ],
            });
          } catch (err) {
            if ((err as DOMException)?.name === "AbortError") return;
            throw err;
          }
        }
      }

      if (handle) {
        const writable = await handle.createWritable();
        await writable.write(doc);
        await writable.close();
        this.handle = handle;
        this.name = handle.name || this.name;
        this.finishSave(doc, `已保存 ${this.name}`);
        return;
      }

      exportMarkdown(doc, this.name);
      this.finishSave(doc, `已下载 ${this.name}`);
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return;
      this.opts.onStatus?.(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private finishSave(doc: string, message: string): void {
    this.savedContent = doc;
    this.lastStateKey = "";
    this.persistDraft();
    this.emit();
    this.opts.onStatus?.(message);
  }

  private confirmDiscard(): boolean {
    if (!this.isDirty()) return true;
    return window.confirm("当前文档有未保存的修改，确定放弃并继续吗？");
  }

  private emit(): void {
    const dirty = this.isDirty();
    const key = `${this.name}|${dirty}`;
    if (key === this.lastStateKey) return;
    this.lastStateKey = key;
    this.opts.onState?.({ name: this.name, dirty });
  }

  private persistDraft(): void {
    try {
      const content = this.opts.getDoc();
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ name: this.name, content, saved: this.savedContent } satisfies Draft),
      );
    } catch {
      // localStorage 不可用时静默忽略
    }
  }

  private attachKeyboard(): void {
    window.addEventListener(
      "keydown",
      (e) => {
        const mod = e.metaKey || e.ctrlKey;
        if (!mod || e.altKey) return;
        const k = e.key.toLowerCase();
        if (k === "s") {
          e.preventDefault();
          e.stopPropagation();
          void this.save();
        } else if (k === "o") {
          e.preventDefault();
          e.stopPropagation();
          this.requestOpen();
        }
      },
      true,
    );
    window.addEventListener("beforeunload", (e) => {
      window.clearTimeout(this.draftTimer);
      this.persistDraft();
      if (this.isDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  private attachDrop(): void {
    const container = this.opts.view.dom;
    let depth = 0;
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files");

    container.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      container.classList.add("drop-target");
    });
    container.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });
    container.addEventListener("dragleave", (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) container.classList.remove("drop-target");
    });
    container.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      container.classList.remove("drop-target");
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.openFile(file);
    });
  }
}
