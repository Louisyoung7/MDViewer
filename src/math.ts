/**
 * KaTeX 数学公式渲染
 *
 * - 行内 `$...$`：由 Live Preview 的 ViewPlugin 在可见行内扫描并替换为 widget；
 * - 块级 `$$...$$`：跨行块级替换必须走 StateField（mathField），光标进入露源码；
 * - KaTeX 的 JS 与 CSS 全部动态 import，首屏不加载公式资源；
 * - 解析失败回退显示原始源码，不抛异常影响其他块；
 * - 语法保守：货币 `$5`、空格贴边、转义 `\$`、行内代码 / 代码块 / URL 内的 `$` 都不误判。
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import {
  playEnterMotion,
  playExitMotion,
  rememberActiveBlock,
  takeActiveHeight,
} from "./block-motion";
import { LazyRenderer } from "./lazy-render";

type KatexModule = typeof import("katex");

interface MathInput {
  tex: string;
  display: boolean;
}

/**
 * 清洗从 PDF / 网页复制进来的肉眼不可见字符与异常空白，避免 KaTeX 莫名报错。
 * 只作用于送往 KaTeX 的 TeX；源码与错误回退仍保留原始文本，方便用户对照修改。
 */
export function normalizeTex(tex: string): string {
  return tex
    .replace(/[\u200b-\u200d\ufeff\u00ad]/g, "")
    .replace(/[\u00a0\u1680\u2002-\u200a\u202f\u205f\u3000]/g, " ");
}

/** 懒加载 KaTeX：CSS 与字体随动态 import 一起加载，不影响首屏 */
const katexRenderer = new LazyRenderer<MathInput, KatexModule>({
  load: async () => {
    await import("katex/dist/katex.min.css");
    const mod = await import("katex");
    return (mod.default ?? mod) as KatexModule;
  },
  key: ({ tex, display }) => `${display ? "B" : "I"}\u0000${tex}`,
  render: (katex, { tex, display }) =>
    katex.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      strict: "ignore",
      trust: false,
      output: "htmlAndMathml",
      // MathJax / wasysym 的 \circled{...}（圆周卷积、带圈数字等）在 DSP 笔记里很常见，
      // KaTeX 无此命令，补一个等价宏避免整条公式报错回退成源码。
      macros: { "\\circled": "\\textcircled{#1}" },
    }),
});

/** 把公式渲染进容器：先占位显示原文，成功替换为 KaTeX HTML，失败保留原文并标注 */
export function renderMathInto(
  container: HTMLElement,
  tex: string,
  display: boolean,
  raw: string,
): void {
  const input = { tex: normalizeTex(tex), display };
  // 命中缓存时同步写入：进入编辑态重建 widget 时不再先闪一下加载态 / 原始源码
  const cached = katexRenderer.peek(input);
  if (cached !== undefined) {
    container.innerHTML = cached;
    container.classList.remove("cm-md-math-loading", "cm-md-math-error");
    container.classList.add("cm-md-math-rendered");
    container.removeAttribute("title");
    container.removeAttribute("data-math-error");
    return;
  }
  container.classList.add("cm-md-math-loading");
  container.textContent = raw;
  void katexRenderer.render(input, container, {
    onSuccess: () => {
      container.classList.remove("cm-md-math-loading", "cm-md-math-error");
      container.classList.add("cm-md-math-rendered");
      container.removeAttribute("title");
      container.removeAttribute("data-math-error");
    },
    onError: (err) => {
      container.classList.remove("cm-md-math-loading", "cm-md-math-rendered");
      container.classList.add("cm-md-math-error");
      container.textContent = raw;
      const msg = err instanceof Error ? err.message : String(err);
      container.title = `公式渲染失败：${msg}`;
      // 除 title 外把原因直接显示在公式下方（见 theme.ts 的 ::after），不用悬停才能看到
      // KaTeX 会用组合下划线字符标出出错位置，直接显示成文本会有杂字符，清掉
      container.dataset.mathError = msg
        .replace(/^KaTeX parse error:\s*/, "")
        .replace(/\p{M}/gu, "");
    },
  });
}

/** 公式 widget：行内是 span，块级是 div（配合 block replace decoration） */
export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly raw: string,
    /** 闭合 `$$` 后不属于 TeX 的正文（如句号），渲染在公式右侧，不吞掉用户内容 */
    readonly suffix = "",
    /** 编辑态：挂在源码块末尾、渲染在源码下方 */
    readonly below = false,
    /** 刚从非编辑态进入编辑态：仅这一次播放入场过渡，后续输入重建不重播 */
    readonly enter = false,
  ) {
    super();
  }
  eq(other: MathWidget) {
    return (
      other.tex === this.tex &&
      other.display === this.display &&
      other.raw === this.raw &&
      other.suffix === this.suffix &&
      other.below === this.below
    );
  }
  private enterPlayed = false;
  toDOM(view: EditorView) {
    const el = document.createElement(this.display ? "div" : "span");
    el.className = this.display ? "cm-md-math cm-md-math-block" : "cm-md-math cm-md-math-inline";
    if (this.below) el.classList.add("cm-md-math-below");
    if (this.suffix) {
      const mathEl = document.createElement("span");
      mathEl.className = "cm-md-math-content";
      renderMathInto(mathEl, this.tex, this.display, this.raw);
      el.appendChild(mathEl);
      const tailEl = document.createElement("span");
      tailEl.className = "cm-md-math-suffix";
      tailEl.textContent = this.suffix;
      el.appendChild(tailEl);
    } else {
      renderMathInto(el, this.tex, this.display, this.raw);
    }
    if (this.below) {
      // 进入编辑态：等源码行挂好后，让下方卡片从源码区顶部滑回原位（高度平滑展开）
      if (this.enter && !this.enterPlayed) {
        this.enterPlayed = true;
        queueMicrotask(() => {
          if (el.isConnected) playEnterMotion(el, view);
        });
      }
    } else {
      this.scheduleExitMotion(el, view);
    }
    return el;
  }
  /** 退出编辑态：从刚销毁的编辑态块总高度平滑收起（仅切换瞬间有记录才播放） */
  private scheduleExitMotion(el: HTMLElement, view: EditorView) {
    if (!this.display) return;
    const key = this.motionKey();
    // 旧编辑态卡片在本次更新的 destroy() 里才记录高度，因此放到微任务里再取
    queueMicrotask(() => {
      if (!el.isConnected) return;
      const from = takeActiveHeight(key);
      if (from == null) return;
      // 未命中 KaTeX 缓存时还在显示源码占位，高度之后还会变，不做收起动画
      const loading =
        el.classList.contains("cm-md-math-loading") ||
        el.querySelector(".cm-md-math-loading") !== null;
      if (loading) return;
      playExitMotion(el, view, from);
    });
  }
  private motionKey() {
    return `math:${this.display ? "B" : "I"}:${this.tex}`;
  }
  destroy(dom: HTMLElement) {
    if (this.below) rememberActiveBlock(this.motionKey(), dom);
  }
  /** 允许点击公式把光标放进源码（露出 $...$ / $$...$$） */
  ignoreEvent() {
    return false;
  }
}

/* ======================= 行内公式解析 ======================= */

export interface InlineMathMatch {
  from: number;
  to: number;
  tex: string;
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

/**
 * 在一行内查找 `$...$`：
 * - 开头 `$` 后不能是空白；结尾 `$` 前不能是空白，且后面不能紧跟数字（排除 `$5-$10`）
 * - 转义 `\$`、`$$` 不按行内解析
 * - 命中 skipRanges（代码、URL、块级公式等文档绝对区间）的 `$` 一律忽略
 */
export function findInlineMathInLine(
  text: string,
  lineFrom: number,
  skipRanges: Array<[number, number]>,
): InlineMathMatch[] {
  const out: InlineMathMatch[] = [];
  const inSkip = (docPos: number) => skipRanges.some(([a, b]) => docPos >= a && docPos < b);

  let i = 0;
  while (i < text.length) {
    if (text[i] !== "$" || isEscaped(text, i) || inSkip(lineFrom + i)) {
      i++;
      continue;
    }
    if (text[i + 1] === "$") {
      // `$$` 交给块级解析（同行 `$$...$$` 若不在行首也不做行内）
      i += 2;
      continue;
    }
    if (i + 1 >= text.length || /\s/.test(text[i + 1])) {
      i++;
      continue;
    }

    let closer = -1;
    let j = i + 1;
    while (j < text.length) {
      if (inSkip(lineFrom + j)) break;
      if (text[j] === "$" && !isEscaped(text, j)) {
        const prev = text[j - 1];
        const after = text[j + 1];
        const prevOk = prev !== undefined && !/\s/.test(prev) && prev !== "$";
        const afterOk = after === undefined || !/[0-9]/.test(after);
        if (prevOk && afterOk) {
          closer = j;
          break;
        }
      }
      j++;
    }
    if (closer === -1) {
      i++;
      continue;
    }

    const tex = text.slice(i + 1, closer);
    if (tex.trim()) {
      out.push({ from: lineFrom + i, to: lineFrom + closer + 1, tex });
    }
    i = closer + 1;
  }
  return out;
}

/* ======================= 块级公式 StateField ======================= */

export interface MathBlock {
  /** 整行范围：首行行首到末行行尾 */
  from: number;
  to: number;
  tex: string;
  raw: string;
  /** 闭合 `$$` 后紧跟的非 TeX 正文，保留在渲染结果中 */
  suffix?: string;
}

/** 去掉 Markdown 引用前缀（`>` / `>>`）后再按 TeX 解析，使引用块里的块级公式可用 */
function stripMathQuote(text: string): string {
  return text.replace(/^\s*(?:>\s?)+/, "").trim();
}

/** 查找行内最后一个未转义的 `$$`：闭合符可在行首、行尾或行中（后接 `\tag` 等） */
function lastDollarPair(text: string): number {
  for (let i = text.length - 2; i >= 0; i--) {
    if (text[i] === "$" && text[i + 1] === "$" && !isEscaped(text, i)) return i;
  }
  return -1;
}

/** 闭合 `$$` 之后只吸收 `\tag` / `\label` / `\nonumber` 等公式编号指令；句号、后续正文等不算 TeX */
function trailingTexDirective(text: string): string {
  return /^\s*\\(?:tag|label|nonumber|notag)\b/.test(text) ? text.trim() : "";
}

/** 行级扫描 `$$...$$` 块，跳过围栏 / 缩进代码块；允许少量空行，但不会吞掉后续章节 */
function parseMathBlocks(state: EditorState): MathBlock[] {
  const { doc } = state;
  const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state);
  const codeRanges: Array<[number, number]> = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "FencedCode" || ref.name === "CodeBlock" || ref.name === "HTMLBlock") {
        codeRanges.push([ref.from, ref.to]);
        return false;
      }
    },
  });
  const inCode = (pos: number) => codeRanges.some(([a, b]) => pos >= a && pos < b);

  const blocks: MathBlock[] = [];
  let n = 1;
  while (n <= doc.lines) {
    const line = doc.line(n);
    const trimmed = stripMathQuote(line.text);
    if (!trimmed.startsWith("$$") || inCode(line.from)) {
      n++;
      continue;
    }

    // 单行 `$$...$$`：闭合 `$$` 可在行尾，也可后跟 \tag 指令或句号/正文
    const singleClose = trimmed.length > 4 ? lastDollarPair(trimmed) : -1;
    if (singleClose >= 3) {
      const body = trimmed.slice(2, singleClose).trim();
      const tail = trimmed.slice(singleClose + 2).trim();
      const directive = trailingTexDirective(tail);
      const suffix = directive ? "" : tail;
      const tex = [body, directive].filter(Boolean).join(" ");
      if (tex) {
        blocks.push({
          from: line.from,
          to: line.to,
          tex,
          raw: trimmed,
          suffix: suffix || undefined,
        });
        n++;
        continue;
      }
    }

    // 多行 `$$` 开、`$$` 闭；闭合符可在行首或行尾，行内允许空行
    let close = -1;
    let blankRun = 0;
    for (let m = n + 1; m <= Math.min(doc.lines, n + 400); m++) {
      const lt = stripMathQuote(doc.line(m).text);
      if (!lt) {
        // 允许公式上下留白 / 分段，但连续空行过多就不再吞掉后文
        if (++blankRun > 2) break;
        continue;
      }
      blankRun = 0;
      // 未闭合的 `$$` 不应吃掉后续标题或代码围栏
      if (/^(```|~~~)/.test(lt) || /^#{1,6}\s/.test(lt)) break;
      if (lastDollarPair(lt) >= 0) {
        close = m;
        break;
      }
    }
    if (close === -1) {
      n++;
      continue;
    }

    const openRest = trimmed.slice(2);
    const closeLine = doc.line(close);
    const closeText = stripMathQuote(closeLine.text);
    const closeAt = lastDollarPair(closeText);
    const beforeClose = (closeAt >= 0 ? closeText.slice(0, closeAt) : closeText).trim();
    const closeTail = closeAt >= 0 ? closeText.slice(closeAt + 2).trim() : "";
    const directive = trailingTexDirective(closeTail);
    const suffix = directive ? "" : closeTail;
    const closeHead = [beforeClose, directive].filter(Boolean).join(" ");
    const parts: string[] = [];
    if (openRest.trim()) parts.push(openRest);
    for (let m = n + 1; m < close; m++) parts.push(stripMathQuote(doc.line(m).text));
    if (closeHead) parts.push(closeHead);
    const tex = parts.join("\n").trim();
    if (tex) {
      blocks.push({
        from: line.from,
        to: closeLine.to,
        tex,
        raw: state.sliceDoc(line.from, closeLine.to).trim(),
        suffix: suffix || undefined,
      });
      n = close + 1;
      continue;
    }
    n++;
  }
  return blocks;
}

interface MathState {
  blocks: MathBlock[];
  deco: DecorationSet;
  active: boolean[];
}

function isBlockActive(block: MathBlock, state: EditorState): boolean {
  for (const r of state.selection.ranges) {
    if (r.empty) {
      // 只有严格位于块内部的光标才视为编辑态：文档开头/末尾恰好与块边界重合时
      // （打开以公式开头的文件、点击末尾公式下方）不应把公式藏掉
      if (r.from > block.from && r.from < block.to) return true;
    } else if (r.from < block.to && r.to > block.from) {
      return true;
    }
  }
  return false;
}

function computeActive(blocks: MathBlock[], state: EditorState): boolean[] {
  return blocks.map((b) => isBlockActive(b, state));
}

function computeEntering(active: boolean[], previous: boolean[]): boolean[] {
  return active.map((a, i) => a && !previous[i]);
}

function buildMathDeco(
  blocks: MathBlock[],
  active: boolean[],
  entering: boolean[] = [],
): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (active[i]) {
      // 编辑态：源码保留在上方可编辑并按源码色显示，公式继续渲染在源码下方（块末尾挂块级 widget）
      out.push(Decoration.mark({ class: "cm-md-source" }).range(b.from, b.to));
      out.push(
        Decoration.widget({
          block: true,
          side: 1,
          widget: new MathWidget(b.tex, true, b.raw, b.suffix, true, entering[i] === true),
        }).range(b.to),
      );
    } else {
      out.push(
        Decoration.replace({
          block: true,
          widget: new MathWidget(b.tex, true, b.raw, b.suffix),
        }).range(b.from, b.to),
      );
    }
  }
  return Decoration.set(out, true);
}

function rebuildMath(
  blocks: MathBlock[],
  state: EditorState,
  active = computeActive(blocks, state),
  entering: boolean[] = [],
): MathState {
  return { blocks, deco: buildMathDeco(blocks, active, entering), active };
}

function sameActive(a: boolean[], b: boolean[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const mathField = StateField.define<MathState>({
  create: (state) => rebuildMath(parseMathBlocks(state), state),
  update(value, tr) {
    if (tr.docChanged) {
      let touched = false;
      let mayAdd = false;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        if (value.blocks.some((b) => fromA <= b.to && toA >= b.from)) touched = true;
        // 必须扫描完整插入区间：VS Code 打开长文档时整篇内容是一次性插入的，
        // 只截前 4000 字符会让 4000 字符之后的 $$ 公式块永远不被识别（无报错、纯源码）。
        if (toB > fromB && tr.newDoc.sliceString(fromB, toB).includes("$$")) mayAdd = true;
        // 删除 / 合并行可能把两侧 $ 拼成 $$，检查改动点所在行
        const line = tr.newDoc.lineAt(Math.min(fromB, tr.newDoc.length));
        if (line.text.includes("$$")) mayAdd = true;
      });
      if (touched || mayAdd) return rebuildMath(parseMathBlocks(tr.state), tr.state);

      const blocks = value.blocks
        .map((b) => ({
          ...b,
          from: tr.changes.mapPos(b.from, 1),
          to: tr.changes.mapPos(b.to, -1),
        }))
        .filter((b) => b.to > b.from);
      const active = computeActive(blocks, tr.state);
      if (sameActive(active, value.active)) {
        return { blocks, deco: value.deco.map(tr.changes), active };
      }
      return rebuildMath(blocks, tr.state, active, computeEntering(active, value.active));
    }

    const active = computeActive(value.blocks, tr.state);
    if (sameActive(active, value.active)) return value;
    return {
      blocks: value.blocks,
      deco: buildMathDeco(value.blocks, active, computeEntering(active, value.active)),
      active,
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/**
 * 供 Live Preview / 大纲 / 锚点读取块级公式范围（避免 markdown 行内修饰与块 widget 重叠）。
 * Live 模式取字段缓存；Source 模式公式字段随预览插件一起卸载，这里回退为扫描。
 */
export function mathBlocksOf(state: EditorState): MathBlock[] {
  const field = state.field(mathField, false);
  return field ? field.blocks : parseMathBlocks(state);
}

/**
 * 公式块里的 "=" / "---" 独占一行时会被 Markdown 当成 setext 标题下划线，
 * 于是在 `$$...$$` 块中凭空多出一个内容为 "$$" 的假标题（大纲、锚点、标题样式都会受影响）。
 *
 * 判定：标题节点的最后一行（setext 下划线所在行）落在公式块内 → 假标题。
 */
export function isMathBlockHeading(
  state: EditorState,
  blocks: MathBlock[],
  from: number,
  to: number,
): boolean {
  if (blocks.length === 0) return false;
  const lastLine = state.doc.lineAt(Math.max(from, Math.min(to, state.doc.length) - 1));
  return blocks.some((b) => lastLine.from < b.to && lastLine.to > b.from);
}

/** 点击块级公式 widget 时，把光标放到公式内容中的可编辑位置 */
function mathEditPos(state: EditorState, block: MathBlock): number {
  const firstLine = state.doc.lineAt(block.from).number;
  const lastLine = state.doc.lineAt(Math.max(block.from, block.to - 1)).number;
  if (lastLine > firstLine) {
    return state.doc.line(firstLine + 1).from;
  }
  return Math.min(block.from + 2, Math.max(block.from + 1, block.to - 1));
}

/**
 * 块级公式被替换成 widget 时，点击映射到的位置通常是块末尾 block.to；
 * 激活态只认严格内部光标，因此这里显式把选区放进源码内容里，保证点击即可编辑。
 */
export const mathClickHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const target = event.target as HTMLElement | null;
    const widgetEl = target?.closest?.(".cm-md-math-block") as HTMLElement | null;
    if (!widgetEl) return false;
    // 优先用 posAtDOM 定位 widget 自身：posAtCoords 在块级 widget 的视觉区域内
    // 往往映射到块后一行的行首（block.to + 1），会落在块范围外导致点击不生效
    let pos: number | null = null;
    try {
      const domPos = view.posAtDOM(widgetEl);
      if (typeof domPos === "number") pos = domPos;
    } catch {
      // 忽略 DOM 映射失败，回退坐标映射
    }
    if (pos == null) pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos == null) return false;
    const blocks = mathBlocksOf(view.state);
    const block =
      blocks.find((b) => pos >= b.from && pos <= b.to) ??
      blocks.find((b) => pos > b.to && pos <= b.to + 1);
    if (!block) return false;
    event.preventDefault();
    view.dispatch({ selection: { anchor: mathEditPos(view.state, block) } });
    view.focus();
    return true;
  },
});
