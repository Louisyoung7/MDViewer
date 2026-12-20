import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";

const ls = markdown({ extensions: [GFM] });
const p = ls.language.parser;

const sample = `- 无序一
- 无序二

1. 有序一
2. 有序二

- [ ] 待办
- [x] 完成

\`\`\`ts
const x = 1;
\`\`\`

| A | B |
| - | - |
| 1 | 2 |
`;

const tree = p.parse(sample);
function walk(node, depth) {
  const name = node.name;
  const text = sample.slice(node.from, node.to).replace(/\n/g, "\\n");
  console.log("  ".repeat(depth) + name.padEnd(20) + JSON.stringify(text.slice(0, 30)));
  let ch = node.firstChild;
  while (ch) {
    walk(ch, depth + 1);
    ch = ch.nextSibling;
  }
}
walk(tree.topNode, 0);
