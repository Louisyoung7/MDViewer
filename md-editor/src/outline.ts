import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export interface Heading {
  level: number;
  text: string;
  from: number;
  line: number;
}

interface TreeNode extends Heading {
  key: string;
  depth: number;
  children: TreeNode[];
}

const CHEVRON_SVG =
  '<svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>';

/** 从语法树提取所有标题 —— 只遍历标题节点，开销与文档大小线性但极轻 */
export function extractHeadings(state: EditorState): Heading[] {
  const out: Heading[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      const m = /^(ATXHeading|SetextHeading)([1-6])$/.exec(ref.name);
      if (!m) return;
      const raw = state.sliceDoc(ref.from, ref.to);
      const text = raw
        .split("\n")[0]
        .replace(/^#{1,6}\s*/, "")
        .trim();
      out.push({
        level: Number(m[2]),
        text: text || "(无标题)",
        from: ref.from,
        line: state.doc.lineAt(ref.from).number,
      });
    },
  });
  return out;
}

/** 把扁平的标题列表按级别组装成树（h1 为根，h2 挂在 h1 下，依此类推） */
function buildForest(headings: Heading[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const stack: TreeNode[] = [];
  for (const h of headings) {
    const node: TreeNode = {
      ...h,
      key: `${h.level}|${h.text}`,
      depth: 0,
      children: [],
    };
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) {
      node.depth = parent.depth + 1;
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }
  return roots;
}

/** 左侧可折叠大纲树，并跟随光标高亮当前章节 */
export class Outline {
  private collapsed = new Set<string>();
  private items: { line: number; el: HTMLElement }[] = [];
  private activeEl: HTMLElement | null = null;
  private currentLine = 1;

  constructor(
    private container: HTMLElement,
    private onJump: (line: number) => void,
  ) {}

  render(headings: Heading[]) {
    this.container.replaceChildren();
    this.items = [];
    this.activeEl = null;

    if (headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "otree-empty";
      empty.textContent = "（无标题）";
      this.container.appendChild(empty);
      return;
    }

    const forest = buildForest(headings);
    for (const root of forest) {
      this.container.appendChild(this.renderNode(root));
    }
    this.setActiveLine(this.currentLine);
  }

  /**
   * 更新高亮：取行号不超过当前光标行的最后一个标题。
   * items 按行号递增，二分查找；3000 个标题的文档每次光标移动也是 O(log n)。
   */
  setActiveLine(line: number) {
    this.currentLine = line;
    const items = this.items;
    let lo = 0;
    let hi = items.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].line <= line) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const next = best >= 0 ? items[best].el : null;
    if (next !== this.activeEl) {
      this.activeEl?.classList.remove("active");
      next?.classList.add("active");
      this.activeEl = next;
    }
  }

  private renderNode(node: TreeNode): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "otree-node";

    const row = document.createElement("div");
    row.className = "otree-row";
    row.style.paddingLeft = `${8 + node.depth * 16}px`;

    const chev = document.createElement("button");
    chev.className = "otree-chevron" + (node.children.length ? "" : " empty");
    chev.innerHTML = CHEVRON_SVG;
    chev.title = node.children.length ? "折叠 / 展开" : "";
    chev.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!node.children.length) return;
      const collapsed = !this.collapsed.has(node.key);
      if (collapsed) this.collapsed.add(node.key);
      else this.collapsed.delete(node.key);
      chev.classList.toggle("collapsed", collapsed);
      if (childrenEl) childrenEl.hidden = collapsed;
    });

    const label = document.createElement("button");
    label.className = "otree-label";
    label.textContent = node.text;
    label.title = `第 ${node.line} 行`;

    const jump = () => this.onJump(node.line);
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".otree-chevron")) return;
      jump();
    });

    row.appendChild(chev);
    row.appendChild(label);
    wrap.appendChild(row);

    // 先序登记（父节点在子节点之前），保证 items 顺序与文档行号递增一致
    this.items.push({ line: node.line, el: row });

    let childrenEl: HTMLElement | null = null;
    if (node.children.length) {
      childrenEl = document.createElement("div");
      childrenEl.className = "otree-children";
      for (const child of node.children) {
        childrenEl.appendChild(this.renderNode(child));
      }
      const collapsed = this.collapsed.has(node.key);
      chev.classList.toggle("collapsed", collapsed);
      childrenEl.hidden = collapsed;
      wrap.appendChild(childrenEl);
    }

    return wrap;
  }
}
