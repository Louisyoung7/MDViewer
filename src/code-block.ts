/**
 * 代码块支持层（Live Preview 与后续 Mermaid 共用）
 *
 * - parseCodeBlock：把 Lezer 的 FencedCode 节点解析成稳定的块模型
 *   （语言 / meta / 代码正文 / CodeInfo 改写区间），不依赖视图层。
 * - 语言注册表：基于 @codemirror/language-data 精确匹配别名（不做模糊匹配），
 *   未识别语言与 text / plaintext 等显式纯文本一律返回 null → 不高亮、不报错。
 * - 语言徽章 + 语言选择菜单：只改写围栏行的 CodeInfo 区间，文档仍是合法 Markdown。
 * - 行号：全局默认由宿主配置 mdviewer.codeLineNumbers 下发（StateField 热更新），
 *   单个代码块用围栏 meta 的 `linenos` / `nolinenos` 覆盖。
 */

import { type Language, type LanguageDescription, syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { copyTextToClipboard, type EditorHost } from "./host";

/* ---------------- 全局行号配置 ---------------- */

export interface CodeBlockSettings {
  /** 全局默认是否给代码块显示行号；围栏 meta 的 linenos / nolinenos 可逐块覆盖 */
  lineNumbers: boolean;
}

export const setCodeBlockSettings = StateEffect.define<Partial<CodeBlockSettings>>();

export const codeBlockSettingsField = StateField.define<CodeBlockSettings>({
  create: () => ({ lineNumbers: false }),
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(setCodeBlockSettings)) next = { ...next, ...effect.value };
    }
    return next;
  },
});

export function codeBlockSettingsOf(state: EditorState): CodeBlockSettings {
  return state.field(codeBlockSettingsField, false) ?? { lineNumbers: false };
}

/* ---------------- 语言注册表 ---------------- */

export interface CommonLanguage {
  /** 写入围栏 info 的语言 id（CodeMirror 别名表里能精确命中的短名） */
  id: string;
  /** 菜单展示名 */
  label: string;
}

/** 常用语言列表：顺序即菜单顺序 */
export const COMMON_LANGUAGES: CommonLanguage[] = [
  { id: "ts", label: "TypeScript" },
  { id: "js", label: "JavaScript" },
  { id: "tsx", label: "TSX" },
  { id: "jsx", label: "JSX" },
  { id: "python", label: "Python" },
  { id: "cpp", label: "C++" },
  { id: "c", label: "C" },
  { id: "java", label: "Java" },
  { id: "go", label: "Go" },
  { id: "rust", label: "Rust" },
  { id: "sh", label: "Shell" },
  { id: "json", label: "JSON" },
  { id: "yaml", label: "YAML" },
  { id: "toml", label: "TOML" },
  { id: "html", label: "HTML" },
  { id: "css", label: "CSS" },
  { id: "sql", label: "SQL" },
  { id: "xml", label: "XML" },
  { id: "markdown", label: "Markdown" },
  { id: "diff", label: "Diff" },
  { id: "dockerfile", label: "Dockerfile" },
  { id: "lua", label: "Lua" },
  { id: "mermaid", label: "Mermaid" },
];

/** 这些写法都表示「纯文本」：不高亮，围栏里也不必保留语言名 */
const PLAIN_TEXT_TOKENS = new Set(["text", "txt", "plain", "plaintext", "none"]);

const aliasMap = new Map<string, LanguageDescription>();
for (const desc of languages) {
  for (const name of [desc.name, ...desc.alias]) {
    const key = name.toLowerCase();
    if (!aliasMap.has(key)) aliasMap.set(key, desc);
  }
}

function isPlainToken(token: string): boolean {
  const t = token.trim().toLowerCase();
  return t === "" || PLAIN_TEXT_TOKENS.has(t);
}

export function isPlainLanguage(lang: string): boolean {
  return isPlainToken(lang);
}

/** 精确查询语言描述（只认名称 / 别名完全相等；不会把 text 误匹配到 LaTeX） */
export function languageDescription(lang: string): LanguageDescription | null {
  const t = lang.trim().toLowerCase();
  if (!t || PLAIN_TEXT_TOKENS.has(t)) return null;
  return aliasMap.get(t) ?? null;
}

/** 是否为 Mermaid 图表围栏语言（mermaid 由独立渲染管线接管，不进语言高亮表） */
export function isMermaidLanguage(lang: string): boolean {
  return lang.trim().toLowerCase() === "mermaid";
}

/** 是否为可识别语言（含纯文本写法）；未知语言返回 false，用于徽章提示 */
export function isKnownLanguage(lang: string): boolean {
  return isPlainLanguage(lang) || isMermaidLanguage(lang) || languageDescription(lang) !== null;
}

/**
 * 给 markdown({ codeLanguages }) 用的解析器：
 * 未知语言 / 纯文本返回 null → 代码块按纯文本处理，不高亮也不抛错。
 */
export function resolveCodeLanguage(info: string): Language | LanguageDescription | null {
  const token = /\S+/.exec(info.trim())?.[0] ?? "";
  return languageDescription(token);
}

/** 菜单里展示的徽章文案：空语言与 text/plaintext 统一显示「纯文本」 */
export function badgeLabelFor(lang: string): string {
  return isPlainLanguage(lang) ? "纯文本" : lang.trim();
}

export function languageTitle(lang: string): string {
  if (isPlainLanguage(lang)) return "纯文本（点击选择语言）";
  if (isMermaidLanguage(lang)) return "Mermaid 图表（点击切换语言）";
  const desc = languageDescription(lang);
  if (!desc) return `未识别语言「${lang.trim()}」，按纯文本显示（点击选择语言）`;
  return `${desc.name}（点击切换语言）`;
}

/**
 * 规范化用户在菜单输入框里写的语言名：
 * - 空串 / 纯文本别名 → ""（表示清除语言）
 * - 含空白或反引号 → null（非法）
 * - 能匹配到已知语言时，尽量收敛到常用列表里的短 id（如 typescript → ts）
 * - 未知语言保留小写原文（后续仍按纯文本渲染）
 */
export function normalizeLanguageInput(raw: string): string | null {
  const value = raw.trim().replace(/^`+|`+$/g, "");
  if (value === "") return "";
  if (!/^[^\s`]+$/.test(value)) return null;
  const lower = value.toLowerCase();
  if (PLAIN_TEXT_TOKENS.has(lower)) return "";
  const desc = aliasMap.get(lower);
  if (!desc) return lower;
  const common = COMMON_LANGUAGES.find((c) => aliasMap.get(c.id.toLowerCase()) === desc);
  return common ? common.id : lower;
}

/* ---------------- 围栏代码块模型 ---------------- */

export interface ParsedCodeInfo {
  /** 语言（围栏 info 第一个 token；linenos/nolinenos 开头的 info 视为无语言） */
  lang: string;
  /** 语言之后的 meta token（已规范化空白） */
  meta: string;
  /** 围栏 meta 的行号覆盖：true=linenos，false=nolinenos，null=跟随全局 */
  lineNumbers: boolean | null;
}

function isLineNumberFlag(token: string): boolean {
  return token === "linenos" || token === "nolinenos";
}

export function parseCodeInfo(infoText: string): ParsedCodeInfo {
  const trimmed = infoText.trim().replace(/\s+/g, " ");
  if (!trimmed) return { lang: "", meta: "", lineNumbers: null };
  const tokens = trimmed.split(" ");
  let lang = "";
  let metaTokens = tokens;
  // 没有语言、只写 linenos/nolinenos 时，不把 flag 误当语言
  if (!isLineNumberFlag(tokens[0])) {
    lang = tokens[0];
    metaTokens = tokens.slice(1);
  }
  let lineNumbers: boolean | null = null;
  for (const token of metaTokens) {
    if (token === "linenos") lineNumbers = true;
    else if (token === "nolinenos") lineNumbers = false;
  }
  return { lang, meta: metaTokens.join(" "), lineNumbers };
}

/** 根据现有 info 文本与补丁生成新的 info 文本（保留其他未知 meta token） */
export function buildCodeInfo(
  infoText: string,
  patch: { lang?: string; lineNumbers?: boolean | null },
): string {
  const parsed = parseCodeInfo(infoText);
  let lang = patch.lang !== undefined ? patch.lang.trim() : parsed.lang;
  // 选择「纯文本」/输入 text、plaintext 时清除语言 token，围栏保持干净
  if (patch.lang !== undefined && isPlainLanguage(lang)) lang = "";
  let meta = parsed.meta;
  if (patch.lineNumbers !== undefined) {
    const tokens = meta ? meta.split(" ").filter((t) => !isLineNumberFlag(t)) : [];
    if (patch.lineNumbers === true) tokens.push("linenos");
    else if (patch.lineNumbers === false) tokens.push("nolinenos");
    meta = tokens.join(" ");
  }
  return [lang, meta].filter(Boolean).join(" ");
}

export interface CodeBlock {
  from: number;
  to: number;
  firstLine: number;
  lastLine: number;
  /** 起始围栏 CodeMark 的结束位置（没有 CodeInfo 节点时的 info 插入点） */
  openFenceEnd: number;
  /** 结束围栏 CodeMark 的范围；未闭合围栏为 null */
  closeFenceFrom: number | null;
  closeFenceTo: number | null;
  /** 结束围栏所在行号；未闭合围栏为 null */
  closeFenceLine: number | null;
  infoFrom: number;
  infoTo: number;
  infoText: string;
  hasInfoNode: boolean;
  /** 起始围栏与 info 之间是否已有空白（用于无语言但保留 meta 时保持 "``` linenos" 写法） */
  spaceBeforeInfo: boolean;
  lang: string;
  meta: string;
  lineNumbers: boolean | null;
  code: string;
  codeFrom: number;
  codeTo: number;
  hasCode: boolean;
}

/** 把 FencedCode 语法节点解析为代码块模型（纯函数，可复用于 Mermaid 等） */
export function parseCodeBlock(state: EditorState, node: SyntaxNode): CodeBlock {
  const doc = state.doc;
  let openFenceEnd = node.from;
  let sawOpenFence = false;
  let closeFenceFrom: number | null = null;
  let closeFenceTo: number | null = null;
  let infoNode: SyntaxNode | null = null;
  let codeNode: SyntaxNode | null = null;
  for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
    if (ch.name === "CodeMark") {
      if (!sawOpenFence) {
        openFenceEnd = ch.to;
        sawOpenFence = true;
      } else if (closeFenceFrom === null) {
        closeFenceFrom = ch.from;
        closeFenceTo = ch.to;
      }
    } else if (ch.name === "CodeInfo") {
      infoNode = ch;
    } else if (ch.name === "CodeText") {
      codeNode = ch;
    }
  }
  const infoFrom = infoNode ? infoNode.from : openFenceEnd;
  const infoTo = infoNode ? infoNode.to : openFenceEnd;
  const infoText = infoNode ? state.sliceDoc(infoNode.from, infoNode.to) : "";
  const spaceBeforeInfo =
    infoNode !== null && infoFrom > node.from && /\s/.test(state.sliceDoc(infoFrom - 1, infoFrom));
  const parsed = parseCodeInfo(infoText);
  const codeFrom = codeNode ? codeNode.from : infoTo;
  const codeTo = codeNode ? codeNode.to : infoTo;
  return {
    from: node.from,
    to: node.to,
    firstLine: doc.lineAt(node.from).number,
    lastLine: doc.lineAt(Math.max(node.from, node.to - 1)).number,
    openFenceEnd,
    closeFenceFrom,
    closeFenceTo,
    closeFenceLine: closeFenceFrom !== null ? doc.lineAt(closeFenceFrom).number : null,
    infoFrom,
    infoTo,
    infoText,
    hasInfoNode: infoNode !== null,
    spaceBeforeInfo,
    lang: parsed.lang,
    meta: parsed.meta,
    lineNumbers: parsed.lineNumbers,
    code: codeNode ? state.sliceDoc(codeNode.from, codeNode.to) : "",
    codeFrom,
    codeTo,
    hasCode: codeNode !== null,
  };
}

/** 代码正文可选区范围：去掉 CodeText 末尾自带的换行，避免选区碰到隐藏的结束围栏行 */
export function codeContentRange(block: CodeBlock): { from: number; to: number } {
  const from = block.codeFrom;
  const trailing = /\r?\n$/.exec(block.code);
  const to = trailing ? block.codeTo - trailing[0].length : block.codeTo;
  return { from, to: Math.max(from, to) };
}

/** 查找包含指定文档位置的围栏代码块（光标 / 选区位于围栏行时也能命中父节点） */
export function findCodeBlockAt(
  state: EditorState,
  pos: number,
): { node: SyntaxNode; block: CodeBlock } | null {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(clamped, -1);
  for (; node; node = node.parent) {
    if (node.name === "FencedCode") return { node, block: parseCodeBlock(state, node) };
    if (node.name === "Document") break;
  }
  return null;
}

export interface CodeInfoChange {
  from: number;
  to: number;
  insert: string;
}

/** 计算改写围栏 info 的文档变更；内容无变化返回 null */
export function codeInfoChange(
  block: CodeBlock,
  patch: { lang?: string; lineNumbers?: boolean | null },
): CodeInfoChange | null {
  const next = buildCodeInfo(block.infoText, patch);
  const current = block.infoText.trim().replace(/\s+/g, " ");
  if (next === current) return null;
  if (block.hasInfoNode) {
    if (next === block.infoText) return null;
    // 清掉语言但仍保留 linenos/nolinenos：紧贴围栏时补一个空格，写成 "``` linenos" 而不是 "```linenos"
    const needsSpace =
      next !== "" && !block.spaceBeforeInfo && isLineNumberFlag(next.split(" ")[0]);
    return { from: block.infoFrom, to: block.infoTo, insert: needsSpace ? ` ${next}` : next };
  }
  if (!next) return null;
  // 没有 CodeInfo 节点（``` 后直接换行）：语言直接紧跟围栏（```ts）；
  // 只有行号 flag 时补空格（``` linenos），避免被看成语言名
  const prefix = isLineNumberFlag(next.split(" ")[0]) ? " " : "";
  return { from: block.openFenceEnd, to: block.openFenceEnd, insert: `${prefix}${next}` };
}

/** 应用补丁到当前视图；先校验代码块位置仍与快照一致，避免过期 widget 改错位置 */
export function applyCodeInfoPatch(
  view: EditorView,
  block: CodeBlock,
  patch: { lang?: string; lineNumbers?: boolean | null },
): boolean {
  const doc = view.state.doc;
  if (block.infoTo > doc.length) return false;
  const currentInfo = doc.sliceString(block.infoFrom, block.infoTo);
  if (currentInfo !== block.infoText) return false;
  const change = codeInfoChange(block, patch);
  if (!change) return true;
  view.dispatch({ changes: change, userEvent: "input" });
  return true;
}

/* ---------------- 语言选择菜单 ---------------- */

interface MenuContext {
  view: EditorView;
  block: CodeBlock;
  effectiveLineNumbers: boolean;
  host: EditorHost;
  anchorEl: HTMLElement;
}

interface ActiveMenu {
  el: HTMLElement;
  anchorEl: HTMLElement;
  cleanup: () => void;
}

let activeMenu: ActiveMenu | null = null;

export function closeLanguageMenu(): void {
  if (!activeMenu) return;
  const menu = activeMenu;
  activeMenu = null;
  menu.cleanup();
  menu.el.remove();
}

export function openLanguageMenu(ctx: MenuContext): void {
  if (activeMenu) {
    const sameAnchor = activeMenu.anchorEl === ctx.anchorEl;
    closeLanguageMenu();
    if (sameAnchor) return;
  }
  const { view, block, host } = ctx;
  const el = document.createElement("div");
  el.className = "cm-md-lang-menu";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "选择代码语言");

  const input = document.createElement("input");
  input.type = "text";
  input.className = "cm-md-lang-input";
  input.placeholder = "搜索或输入语言…";
  input.setAttribute("aria-label", "搜索或输入代码语言");
  input.autocomplete = "off";
  input.spellcheck = false;
  el.appendChild(input);

  const list = document.createElement("div");
  list.className = "cm-md-lang-list";
  list.setAttribute("role", "listbox");
  el.appendChild(list);

  const error = document.createElement("div");
  error.className = "cm-md-lang-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  el.appendChild(error);

  const rawCurrent = block.lang.trim().toLowerCase();
  const currentId = isPlainLanguage(rawCurrent)
    ? ""
    : (normalizeLanguageInput(rawCurrent) ?? rawCurrent);

  const entries: Array<{ id: string; label: string; button: HTMLButtonElement }> = [];
  for (const item of [{ id: "", label: "纯文本" }, ...COMMON_LANGUAGES]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-md-lang-item";
    button.dataset.lang = item.id;
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", item.id === currentId ? "true" : "false");
    button.textContent = item.label;
    if (item.id === currentId) button.classList.add("current");
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyLanguage(item.id);
    });
    list.appendChild(button);
    entries.push({ ...item, button });
  }

  // 行号开关：按当前生效值勾选，切换后写入 linenos / nolinenos 覆盖 meta
  const lineRow = document.createElement("label");
  lineRow.className = "cm-md-lang-linenos";
  const lineCheck = document.createElement("input");
  lineCheck.type = "checkbox";
  lineCheck.checked = ctx.effectiveLineNumbers;
  const lineText = document.createElement("span");
  lineText.textContent = "显示行号";
  lineRow.append(lineCheck, lineText);
  el.appendChild(lineRow);

  let visibleButtons: HTMLButtonElement[] = entries.map((e) => e.button);
  let focusedIndex = -1;

  const setFocused = (index: number) => {
    focusedIndex = index;
    for (const entry of entries) entry.button.classList.remove("focused");
    if (index >= 0 && visibleButtons[index]) {
      visibleButtons[index].classList.add("focused");
      visibleButtons[index].scrollIntoView({ block: "nearest" });
    }
  };

  const showError = (message: string) => {
    error.textContent = message;
    error.hidden = message === "";
  };

  const closeAndFocus = () => {
    closeLanguageMenu();
    view.focus();
  };

  const finish = (patch: { lang?: string; lineNumbers?: boolean | null }) => {
    const ok = applyCodeInfoPatch(view, block, patch);
    if (!ok) host.notify?.("代码块已变化，请重试");
    closeAndFocus();
  };

  function applyLanguage(id: string): void {
    finish({ lang: id });
  }

  const commitInput = () => {
    const normalized = normalizeLanguageInput(input.value);
    if (normalized === null) {
      showError("语言名不能包含空格或反引号");
      return;
    }
    finish({ lang: normalized });
  };

  const applyFilter = () => {
    const q = input.value.trim().toLowerCase();
    showError("");
    visibleButtons = [];
    for (const entry of entries) {
      const match =
        !q || entry.id.toLowerCase().includes(q) || entry.label.toLowerCase().includes(q);
      entry.button.hidden = !match;
      if (match) visibleButtons.push(entry.button);
    }
    setFocused(-1);
  };

  input.addEventListener("input", applyFilter);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAndFocus();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!visibleButtons.length) return;
      const dir = e.key === "ArrowDown" ? 1 : -1;
      const next =
        focusedIndex < 0
          ? dir > 0
            ? 0
            : visibleButtons.length - 1
          : (focusedIndex + dir + visibleButtons.length) % visibleButtons.length;
      setFocused(next);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (input.value.trim() !== "") {
        commitInput();
        return;
      }
      const target = focusedIndex >= 0 ? visibleButtons[focusedIndex] : null;
      if (target) applyLanguage(target.dataset.lang ?? "");
    }
  });

  lineCheck.addEventListener("change", () => {
    finish({ lineNumbers: lineCheck.checked });
  });

  // 挂到 body（不在缩放变换容器内），固定定位按视口坐标计算，缩放时也不会偏移或缩小
  document.body.appendChild(el);
  const anchorRect = ctx.anchorEl.getBoundingClientRect();
  const menuRect = el.getBoundingClientRect();
  const margin = 8;
  let left = anchorRect.left;
  if (left + menuRect.width > window.innerWidth - margin) {
    left = window.innerWidth - menuRect.width - margin;
  }
  left = Math.max(margin, left);
  let top = anchorRect.top - menuRect.height - 6;
  if (top < margin) {
    top = Math.min(window.innerHeight - menuRect.height - margin, anchorRect.bottom + 6);
  }
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  const onPointerDown = (e: PointerEvent) => {
    const target = e.target as Node | null;
    if (!target) return;
    if (el.contains(target)) return;
    // 点在触发徽章上时交给徽章自己的 click 处理（再次点击 = 关闭），避免关掉又立刻重开
    if (ctx.anchorEl === target || ctx.anchorEl.contains(target)) return;
    closeLanguageMenu();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeLanguageMenu();
      view.focus();
    }
  };
  const onScroll = () => closeLanguageMenu();
  const onResize = () => closeLanguageMenu();
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);

  activeMenu = {
    el,
    anchorEl: ctx.anchorEl,
    cleanup: () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      view.scrollDOM.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    },
  };

  input.focus();
}

/* ---------------- 代码块工具 widget（语言徽章 + 复制按钮） ---------------- */

export interface CodeBlockToolsSpec {
  block: CodeBlock;
  showLineNumbers: boolean;
  host: EditorHost;
}

export class CodeBlockToolsWidget extends WidgetType {
  constructor(readonly spec: CodeBlockToolsSpec) {
    super();
  }
  eq(other: CodeBlockToolsWidget) {
    const a = this.spec.block;
    const b = other.spec.block;
    return (
      a.lang === b.lang &&
      a.meta === b.meta &&
      a.lineNumbers === b.lineNumbers &&
      a.code === b.code &&
      a.infoFrom === b.infoFrom &&
      a.infoTo === b.infoTo &&
      a.openFenceEnd === b.openFenceEnd &&
      a.hasInfoNode === b.hasInfoNode &&
      a.spaceBeforeInfo === b.spaceBeforeInfo &&
      this.spec.showLineNumbers === other.spec.showLineNumbers
    );
  }
  toDOM(view: EditorView) {
    const { block, host } = this.spec;
    const wrap = document.createElement("span");
    wrap.className = "cm-md-code-tools";

    const label = badgeLabelFor(block.lang);
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "cm-md-lang-badge";
    if (!isKnownLanguage(block.lang)) badge.classList.add("cm-md-lang-unknown");
    badge.dataset.lang = block.lang;
    badge.textContent = label;
    badge.title = languageTitle(block.lang);
    badge.setAttribute("aria-label", `切换代码语言，当前 ${label}`);
    badge.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    badge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openLanguageMenu({
        view,
        block,
        effectiveLineNumbers: this.spec.showLineNumbers,
        host,
        anchorEl: badge,
      });
    });
    wrap.appendChild(badge);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cm-md-copy-btn";
    btn.textContent = "复制";
    btn.title = "复制代码";
    btn.setAttribute("aria-label", "复制代码");
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ok = await copyTextToClipboard(block.code.replace(/\n$/, ""), host);
      btn.textContent = ok ? "已复制" : "复制失败";
      window.setTimeout(() => {
        if (btn.isConnected) btn.textContent = "复制";
      }, 1200);
    });
    wrap.appendChild(btn);
    return wrap;
  }
  destroy(dom: HTMLElement) {
    if (activeMenu && dom.contains(activeMenu.anchorEl)) closeLanguageMenu();
  }
  ignoreEvent() {
    return true;
  }
}
