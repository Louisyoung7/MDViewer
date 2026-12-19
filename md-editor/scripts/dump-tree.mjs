// 用与编辑器完全相同的 parser 配置 dump 语法树节点名
import { markdown } from "@codemirror/lang-markdown";
import { GFM, Subscript, Superscript } from "@lezer/markdown";

const ls = markdown({ extensions: [GFM, Subscript, Superscript] });
const p = ls.language.parser;

const sample = `# Heading one
## Heading *two*

A paragraph with **bold**, *italic*, ~~strike~~, \`inline code\`,
a [link](https://example.com), an ![image](a.png), and H~2~O/x^2^.

> a quote
> second line

- item one
- [ ] todo item
1. ordered

---

\`\`\`js
const x = 1;
\`\`\`

| A | B |
| - | - |
| 1 | 2 |

Setext
======
`;

const tree = p.parse(sample);
const seen = new Set();
tree.iterate({
  enter(node) {
    const name = node.name;
    if (seen.has(name)) return;
    seen.add(name);
    const text = sample.slice(node.from, node.to).replace(/\n/g, "\\n");
    console.log(name.padEnd(22), JSON.stringify(text.slice(0, 44)));
  },
});
