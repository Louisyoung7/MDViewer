/**
 * 轻量 Markdown 渲染：用于 HTML 容器（`<details>` / `<div>`）内嵌的 Markdown 正文。
 *
 * 这些容器跨空行时，Markdown 源码不再由 Lezer 解析，而是作为 HTML 容器的文本内容交给这里。
 * 只创建 DOM 节点（绝不 innerHTML），只支持文档里常见的一组块级 / 内联语法：
 * 标题、段落、列表、引用、代码块、分割线、强调、删除线、行内代码、链接、图片、行内公式。
 */
import { matchAngleAutolinkAt } from "./autolink";
import type { EditorHost } from "./host";
import { renderInlineMarkdown } from "./inline-render";

export interface MarkdownMiniOptions {
  host?: EditorHost;
}

/**
 * 行内 Markdown 统一交给 inline-render.ts（与表单元格共用同一套 Lezer 行内解析与渲染）。
 * `allowInlineHtml: false`：HTML 容器内的真实标签已由 DOMParser 建成 DOM，
 * 文本节点里剩下的尖括号只可能来自实体转义或自动链接，不应再按 HTML 标签解释。
 */
export function appendMarkdownInline(
  parent: Node,
  text: string,
  host?: EditorHost,
  _depth = 0,
): void {
  renderInlineMarkdown(parent, text, {
    host,
    linkClass: "cm-md-html-link",
    imageClass: "cm-md-html-img",
    allowInlineHtml: false,
  });
}

function appendInline(
  parent: Node,
  text: string,
  host: EditorHost | undefined,
  depth: number,
): void {
  appendMarkdownInline(parent, text, host, depth);
}

const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([\w-]*)\s*$/;

function isBlockStart(line: string): boolean {
  return (
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    FENCE_RE.test(line) ||
    /^\s{0,3}>\s?/.test(line) ||
    LIST_ITEM_RE.test(line)
  );
}

/** 渲染列表块（支持按缩进嵌套的简单列表） */
function renderList(lines: string[], parent: HTMLElement, host?: EditorHost): void {
  interface StackItem {
    indent: number;
    ordered: boolean;
    list: HTMLElement;
    lastLi: HTMLElement | null;
  }
  const stack: StackItem[] = [];
  const ensureList = (indent: number, ordered: boolean): StackItem => {
    while (stack.length > 0 && indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];
    if (!top) {
      const list = document.createElement(ordered ? "ol" : "ul");
      parent.appendChild(list);
      top = { indent, ordered, list, lastLi: null };
      stack.push(top);
      return top;
    }
    if (indent > top.indent) {
      const list = document.createElement(ordered ? "ol" : "ul");
      if (top.lastLi) top.lastLi.appendChild(list);
      else top.list.appendChild(list);
      top = { indent, ordered, list, lastLi: null };
      stack.push(top);
      return top;
    }
    if (top.ordered !== ordered) {
      const list = document.createElement(ordered ? "ol" : "ul");
      parent.appendChild(list);
      top = { indent, ordered, list, lastLi: null };
      stack.push(top);
    }
    return top;
  };

  let lastLi: HTMLElement | null = null;
  for (const line of lines) {
    const item = LIST_ITEM_RE.exec(line);
    if (item) {
      const indent = item[1].replace(/\t/g, "    ").length;
      const marker = item[2];
      const ordered = /\d/.test(marker);
      const top = ensureList(indent, ordered);
      const li = document.createElement("li");
      const content = item[3];
      const task = /^\[([ xX])\]\s+(.*)$/.exec(content);
      if (task) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.disabled = true;
        box.checked = task[1].toLowerCase() === "x";
        li.appendChild(box);
        li.appendChild(document.createTextNode(" "));
        appendInline(li, task[2], host, 0);
      } else {
        appendInline(li, content, host, 0);
      }
      top.list.appendChild(li);
      top.lastLi = li;
      lastLi = li;
      continue;
    }
    if (!line.trim()) continue;
    // 续行：合并到上一项末尾
    if (lastLi) {
      lastLi.appendChild(document.createTextNode(" "));
      appendInline(lastLi, line.trim(), host, 0);
    }
  }
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 转义一行里的行内代码片段（反引号内），跳过 HTML 标签本身 */
function maskInlineCode(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "<") {
      // Markdown 尖括号自动链接先转成实体，避免 DOMParser 把 <https://...> 当成 HTML 标签；
      // 实体在 DOMParser 文本节点里还原为原文，再由统一行内渲染层识别为链接
      const autolink = matchAngleAutolinkAt(line, i);
      if (autolink) {
        out += `&lt;${escapeText(autolink.autolink.text)}&gt;`;
        i = autolink.end;
        continue;
      }
      // 跳过 HTML 标签（引号内的 > 不算结束）
      let j = i + 1;
      let quote = "";
      while (j < line.length) {
        const c = line[j];
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === ">") {
          break;
        }
        j++;
      }
      if (j < line.length) {
        out += line.slice(i, j + 1);
        i = j + 1;
        continue;
      }
    }
    if (ch === "`") {
      let ticks = 1;
      while (line[i + ticks] === "`") ticks++;
      const marker = "`".repeat(ticks);
      const close = line.indexOf(marker, i + ticks);
      if (close !== -1) {
        out += marker + escapeText(line.slice(i + ticks, close)) + marker;
        i = close + ticks;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * 在交给 DOMParser 做 HTML 解析前，把 Markdown 围栏代码块与行内代码里的 `<` / `>` / `&`
 * 转成实体，避免代码示例里的 `</details>`、`<div>` 被 HTML 解析器提前闭合容器或拆成元素；
 * 尖括号自动链接（`<https://...>` / `<user@example.com>`）同样转成实体，防止被当作未知标签。
 * DOMParser 解码实体后，Markdown 渲染器拿到的仍是原始文本。
 */
export function maskMarkdownCode(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (const line of lines) {
    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) {
        out.push(line);
        fence = null;
      } else {
        out.push(escapeText(line));
      }
      continue;
    }
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = { ch: open[1][0], len: open[1].length };
      out.push(line);
      continue;
    }
    out.push(maskInlineCode(line));
  }
  return out.join("\n");
}

/** 把 Markdown 源码渲染为 DOM 节点并追加到 container */
export function renderMarkdownInto(
  container: HTMLElement,
  source: string,
  options: MarkdownMiniOptions = {},
): void {
  const host = options.host;
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  const nextNonBlank = (from: number): number => {
    let j = from;
    while (j < lines.length && !lines[j].trim()) j++;
    return j;
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1];
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const close = FENCE_RE.exec(lines[i]);
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = codeLines.join("\n");
      if (fence[2]) code.className = `language-${fence[2]}`;
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const h = document.createElement(`h${heading[1].length}`);
      appendInline(h, heading[2], host, 0);
      container.appendChild(h);
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      container.appendChild(document.createElement("hr"));
      i++;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
        i++;
      }
      const quote = document.createElement("blockquote");
      renderMarkdownInto(quote, quoteLines.join("\n"), options);
      container.appendChild(quote);
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      const listLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur.trim()) {
          // 空行后若仍是列表项 / 缩进续行则继续
          const j = nextNonBlank(i);
          if (j < lines.length && (LIST_ITEM_RE.test(lines[j]) || /^\s{2,}\S/.test(lines[j]))) {
            listLines.push("");
            i++;
            continue;
          }
          break;
        }
        if (LIST_ITEM_RE.test(cur) || /^\s+\S/.test(cur)) {
          listLines.push(cur);
          i++;
          continue;
        }
        break;
      }
      renderList(listLines, container, host);
      continue;
    }

    // 段落：连续非空、且不是其它块起始的行
    const paraLines: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paraLines.push(lines[i].trim());
      i++;
    }
    const p = document.createElement("p");
    appendInline(p, paraLines.join(" "), host, 0);
    container.appendChild(p);
  }
}
