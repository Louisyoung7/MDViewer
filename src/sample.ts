export const SAMPLE = `# Live Preview 演示

这是 **纯 Markdown 文本**，但你看到的是渲染态。把光标点进任意一行，
该行的语法标记就会露出来 —— 这就是 Obsidian / Typora 那种手感，
但底层没有任何 AST↔文本 的转换。

## 试试这些

### 行内元素

正文里有 **粗体**、*斜体*、~~删除线~~、行内代码 \`const x = 1\`，
还有 H~2~O 和 x^2^ 这样的上下标，以及一个[链接](https://example.com)。

![Live Preview 示意图](/md-demo.svg "Live Preview 示意图")

### 引用与列表

> 引用块会把 \`>\` 藏起来，只留一条竖线。
> 光标进入这一行时才显示原文。

- 普通列表项
  - 嵌套列表项（缩进两个空格）
- [x] 已完成的任务
- [ ] 未完成的任务

1. 有序列表
2. 第二项

### 代码块与表格

\`\`\`ts
// 围栏代码块：光标进入时显示围栏标记和语言标记
function greet(name: string): string {
  return \`Hello, \${name}\`;
}
\`\`\`

### 公式

行内公式：质能方程 $E = mc^2$，圆的面积 $S = \\pi r^2$；货币写法 $5 和 $10、行内代码 \`$x$\` 都不会被误判。

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

$$\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}$$

| 语言 | 定位 | 熟练度 |
| :--- | :--- | ---: |
| C++ | 机器人底软 / 系统 | L3 |
| ROS2 | 中间件 | 学习中 |
| Python | 工具脚本 | L2 |

## 为什么这样更快

### 三条原则

1. **单一真值**：文档始终是字符串，没有双缓冲同步，保存的就是所见的源码。
2. **视口渲染**：只对屏幕上的行计算 decoration，10 万行的文档也不会卡。
3. **同帧切换**：点击露源码与光标移动在同一次 dispatch 内完成，无闪烁。

点右上角齿轮 ⚙ 里的「压力测试」生成 3000 行文档，再随便点几处，感受一下滚动和光标响应。
`;

export function stressDoc(): string {
  const parts: string[] = [SAMPLE, "\n\n# 压力测试文档\n"];
  for (let i = 1; i <= 3000; i++) {
    parts.push(
      `## 章节 ${i}\n\n这是第 ${i} 段，包含 **粗体**、*斜体* 和 \`inline\` 以及 [链接](https://example.com/${i})。\n`,
    );
  }
  return parts.join("\n");
}
