import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { htmlHeadingsOf } from "./html-heading";
import { findInlineMathInLine, isMathBlockHeading, mathBlocksOf, renderMathInto } from "./math";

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

interface OutlineRecord {
  key: string;
  line: number;
  text: string;
  wrap: HTMLElement;
  row: HTMLElement;
  chev: HTMLButtonElement;
  childrenEl: HTMLElement | null;
  childRecords: OutlineRecord[];
}

const CHEVRON_SVG = '<svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>';

/** 从语法树提取所有标题 —— 只遍历标题节点，开销与文档大小线性但极轻 */
export function extractHeadings(state: EditorState): Heading[] {
  const out: Heading[] = [];
  // 超长文档的后台解析可能尚未覆盖全文，这里强制补全到文档末尾，避免漏掉尾部标题
  const mathBlocks = mathBlocksOf(state);
  const tree = ensureSyntaxTree(state, state.doc.length, 100) ?? syntaxTree(state);
  tree.iterate({
    enter(ref) {
      const m = /^(ATXHeading|SetextHeading)([1-6])$/.exec(ref.name);
      if (!m) return;
      // 公式块里的 "=" 行被当成 setext 下划线，产生的假标题不进大纲
      if (isMathBlockHeading(state, mathBlocks, ref.from, ref.to)) return;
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
  // HTML 块内的 <h1>–<h6> 同样进大纲（点击跳到标题标签所在行）
  for (const h of htmlHeadingsOf(state)) {
    out.push({ level: h.level, text: h.text || "(无标题)", from: h.from, line: h.line });
  }
  return out.sort((a, b) => a.from - b.from || a.level - b.level);
}

/** 把扁平的标题列表按级别组装成树（h1 为根，h2 挂在 h1 下，依此类推） */
function buildForest(headings: Heading[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const stack: TreeNode[] = [];
  const seen = new Map<string, number>();
  for (const h of headings) {
    const base = `${h.level}|${h.text}`;
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    const node: TreeNode = {
      ...h,
      // 同名同级标题按出现次数区分，避免折叠一个节点时误折叠其他同名节点
      key: `${base}#${occurrence}`,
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

/** 显示标题文本：含 `$...$` 行内公式时拆分为文本 + KaTeX 渲染节点 */
function renderHeadingLabel(label: HTMLElement, text: string): void {
  const matches = findInlineMathInLine(text, 0, []);
  if (matches.length === 0) {
    label.textContent = text;
    return;
  }
  let cursor = 0;
  for (const match of matches) {
    if (match.from > cursor) {
      label.appendChild(document.createTextNode(text.slice(cursor, match.from)));
    }
    const math = document.createElement("span");
    math.className = "otree-math";
    renderMathInto(math, match.tex, false, text.slice(match.from, match.to));
    label.appendChild(math);
    cursor = match.to;
  }
  if (cursor < text.length) {
    label.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

/** 左侧可折叠大纲树，支持搜索过滤、全部折叠 / 展开，并跟随光标高亮当前章节 */
export class Outline {
  /** 正常状态下的折叠集合 */
  private collapsed = new Set<string>();
  /** 搜索过滤期间的临时折叠集合，清空搜索后不影响原有折叠状态 */
  private queryCollapsed = new Set<string>();
  private query = "";
  private items: OutlineRecord[] = [];
  private rootRecords: OutlineRecord[] = [];
  private noMatchEl: HTMLElement | null = null;
  private activeEl: HTMLElement | null = null;
  private currentLine = 1;
  private allCollapsed = false;

  constructor(
    private container: HTMLElement,
    private onJump: (line: number) => void,
    private onCollapseStateChange?: (allCollapsed: boolean) => void,
  ) {}

  render(headings: Heading[]) {
    this.container.replaceChildren();
    this.items = [];
    this.rootRecords = [];
    this.noMatchEl = null;
    this.activeEl = null;

    if (headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "otree-empty";
      empty.textContent = "（无标题）";
      this.container.appendChild(empty);
      return;
    }

    const forest = buildForest(headings);
    const frag = document.createDocumentFragment();
    for (const root of forest) {
      const record = this.renderNode(root);
      frag.appendChild(record.wrap);
    }
    this.noMatchEl = document.createElement("div");
    this.noMatchEl.className = "otree-empty";
    this.noMatchEl.textContent = "（无匹配标题）";
    this.noMatchEl.hidden = true;
    frag.appendChild(this.noMatchEl);
    this.container.appendChild(frag);
    this.applyFilter();
    this.setActiveLine(this.currentLine);
  }

  /** 搜索过滤：大小写不敏感，匹配标题及其祖先；空查询恢复全部与原有折叠状态 */
  setFilter(query: string) {
    const next = query.trim().toLowerCase();
    if (next === this.query) return;
    this.query = next;
    this.queryCollapsed.clear();
    this.applyFilter();
  }

  /** 全部折叠：只操作有子节点的标题 */
  collapseAll() {
    const target = this.currentCollapseSet();
    target.clear();
    for (const item of this.items) {
      if (item.childRecords.length > 0) target.add(item.key);
    }
    this.applyFilter();
  }

  /** 全部展开 */
  expandAll() {
    this.currentCollapseSet().clear();
    this.applyFilter();
  }

  /** 当前所有可折叠节点是否都已折叠（没有可折叠节点时视为 false） */
  isAllCollapsed(): boolean {
    const collapseSet = this.currentCollapseSet();
    let hasCollapsible = false;
    for (const item of this.items) {
      if (item.childRecords.length === 0) continue;
      hasCollapsible = true;
      if (!collapseSet.has(item.key)) return false;
    }
    return hasCollapsible;
  }

  /** 单按钮切换：当前全部折叠则全部展开，否则全部折叠 */
  toggleAll() {
    if (this.isAllCollapsed()) this.expandAll();
    else this.collapseAll();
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
    const next = best >= 0 ? items[best].row : null;
    if (next !== this.activeEl) {
      this.activeEl?.classList.remove("active");
      next?.classList.add("active");
      this.activeEl = next;
      if (next) this.revealActive(next);
    }
  }

  /** 高亮项落在侧边栏可视区之外时，用最小滚动量把它带入视野 */
  private revealActive(row: HTMLElement) {
    const box = this.container.getBoundingClientRect();
    // 隐藏节点（处于折叠子树）或未布局时 offsetTop/矩形无效，跳过
    if (box.height <= 0 || row.offsetParent === null) return;
    const rect = row.getBoundingClientRect();
    const margin = 24;
    if (rect.top < box.top + margin) {
      this.container.scrollTop -= box.top + margin - rect.top;
    } else if (rect.bottom > box.bottom - margin) {
      this.container.scrollTop += rect.bottom - (box.bottom - margin);
    }
  }

  private currentCollapseSet(): Set<string> {
    return this.query ? this.queryCollapsed : this.collapsed;
  }

  private applyFilter() {
    const q = this.query;
    const collapseSet = this.currentCollapseSet();
    let anyVisible = false;

    const visit = (record: OutlineRecord): boolean => {
      let childMatch = false;
      for (const child of record.childRecords) {
        if (visit(child)) childMatch = true;
      }
      const visible = q === "" || record.text.toLowerCase().includes(q) || childMatch;
      record.wrap.hidden = !visible;
      if (record.childrenEl) {
        const collapsed = collapseSet.has(record.key);
        record.childrenEl.hidden = collapsed;
        record.chev.classList.toggle("collapsed", collapsed);
      }
      if (q !== "" && visible) anyVisible = true;
      return visible;
    };

    for (const root of this.rootRecords) visit(root);
    if (this.noMatchEl) this.noMatchEl.hidden = q === "" || anyVisible;
    this.notifyCollapseState();
  }

  private notifyCollapseState() {
    const next = this.isAllCollapsed();
    if (next === this.allCollapsed) return;
    this.allCollapsed = next;
    this.onCollapseStateChange?.(next);
  }

  private renderNode(node: TreeNode): OutlineRecord {
    const wrap = document.createElement("div");
    wrap.className = "otree-node";

    const row = document.createElement("div");
    row.className = `otree-row depth-${Math.min(node.depth, 2)}`;
    row.style.paddingLeft = `${8 + node.depth * 16}px`;

    const chev = document.createElement("button");
    chev.className = "otree-chevron" + (node.children.length ? "" : " empty");
    chev.innerHTML = CHEVRON_SVG;
    chev.title = node.children.length ? "折叠 / 展开" : "";

    const label = document.createElement("button");
    label.className = "otree-label";
    renderHeadingLabel(label, node.text);
    label.title = `第 ${node.line} 行`;
    label.setAttribute("aria-label", node.text);

    const record: OutlineRecord = {
      key: node.key,
      line: node.line,
      text: node.text,
      wrap,
      row,
      chev,
      childrenEl: null,
      childRecords: [],
    };

    chev.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!record.childRecords.length) return;
      const collapseSet = this.currentCollapseSet();
      const collapsed = !collapseSet.has(node.key);
      if (collapsed) collapseSet.add(node.key);
      else collapseSet.delete(node.key);
      chev.classList.toggle("collapsed", collapsed);
      if (record.childrenEl) record.childrenEl.hidden = collapsed;
      this.notifyCollapseState();
    });

    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".otree-chevron")) return;
      this.onJump(node.line);
    });

    row.appendChild(chev);
    row.appendChild(label);
    wrap.appendChild(row);

    // 先序登记（父节点在子节点之前），保证 items 顺序与文档行号递增一致
    this.items.push(record);

    if (node.children.length) {
      const childrenEl = document.createElement("div");
      childrenEl.className = "otree-children";
      record.childrenEl = childrenEl;
      for (const child of node.children) {
        const childRecord = this.renderNode(child);
        record.childRecords.push(childRecord);
        childrenEl.appendChild(childRecord.wrap);
      }
      wrap.appendChild(childrenEl);
    }

    if (node.depth === 0) this.rootRecords.push(record);
    return record;
  }
}
