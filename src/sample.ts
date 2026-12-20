export const SAMPLE = `# Live Preview 演示

这是 **纯 Markdown 文本**，但你看到的是渲染态。把光标点进任意一行，
该行的语法标记就会露出来 —— 这就是 Obsidian / Typora 那种手感，
但底层没有任何 AST↔文本 的转换。

## 试试这些

直接[跳到「为什么这样更快」](#为什么这样更快)，或点击任意标题右侧悬停出现的链接图标复制锚点。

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

点击代码块右下角的语言标签可以切换语言或开关行号（语言后加 \`linenos\` 会显示行号）；未识别的语言按纯文本显示，不会报错。

\`\`\`json linenos
{
  "direction": ["ROS2", "C++"],
  "stage": 2
}
\`\`\`

### SVG 图形

引用图片（Markdown 图片与独立 HTML \`<img>\`，包括 SVG 与普通位图）仍按图片加载（浏览器不会执行 SVG 中的脚本），点击后源码显示在图片上方并可编辑，图片继续显示：

![SVG 图片](/md-demo.svg)

<img src="/md-demo.svg" alt="HTML 图片">

内联 SVG 在非编辑态渲染为图形，点击图形后原始源码显示在图形上方并可编辑，图形继续渲染；相同 id 的渐变会按实例隔离，不会串用；含脚本或外链的 SVG 会被拦截并回退显示源码：

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 140" width="520" height="140" role="img" aria-label="内联 SVG 渐变与裁剪示例">
  <defs>
    <linearGradient id="demo-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#61afef"/>
      <stop offset="1" stop-color="#c678dd"/>
    </linearGradient>
    <clipPath id="demo-clip"><rect width="240" height="120" rx="16"/></clipPath>
  </defs>
  <rect width="240" height="120" fill="url(#demo-grad)" clip-path="url(#demo-clip)"/>
  <text x="260" y="48" fill="currentColor" font-size="18">内联 SVG</text>
  <text x="260" y="76" fill="currentColor" font-size="13" opacity="0.72">渐变 / clipPath / currentColor</text>
  <circle cx="300" cy="108" r="12" fill="url(#demo-grad)"/>
</svg>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 96" width="520" height="96" role="img" aria-label="第二张同 id 渐变">
  <defs>
    <linearGradient id="demo-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#98c379"/>
      <stop offset="1" stop-color="#e5c07b"/>
    </linearGradient>
  </defs>
  <rect width="240" height="72" rx="12" fill="url(#demo-grad)"/>
  <text x="260" y="44" fill="currentColor" font-size="15">第二张同 id 渐变，不应串用</text>
</svg>

<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60" onload="window.__mdSvgXss = 1">
  <script>window.__mdSvgXss = 99;</script>
  <rect width="200" height="60" fill="#e06c75"/>
</svg>

### Mermaid 图表

\`\`\`mermaid\`\`\` 代码块在非编辑态直接渲染为图形；点击图形（或光标进入）时源码显示在上方可编辑，图形继续渲染在下方，离开后按新源码重新渲染；悬停右上角点击「放大」可在独立窗口中缩放、拖拽查看；主题跟随亮/暗切换，语法错误会回退显示源码和错误信息，不会影响继续编辑：

\`\`\`mermaid
flowchart LR
  A[Markdown 源码] --> B{解析围栏}
  B -->|mermaid| C[懒加载 Mermaid]
  B -->|其他语言| D[语法高亮]
  C --> E[清洗并渲染 SVG]
  E --> F[Shadow DOM 隔离]
\`\`\`

时序图：

\`\`\`mermaid
sequenceDiagram
  participant U as 用户
  participant E as 编辑器
  participant M as Mermaid
  U->>E: 输入图表源码
  E->>M: 串行队列渲染
  M-->>E: SVG 结果
  E-->>U: 显示图形
\`\`\`

语法错误时回退为源码并提示原因：

\`\`\`mermaid
flowchart LR
  A --> --> B
\`\`\`

### 公式

行内公式：质能方程 $E = mc^2$，圆的面积 $S = \\pi r^2$；货币写法 $5 和 $10、行内代码 \`$x$\` 都不会被误判。点击块级公式时源码显示在上方可编辑，公式继续渲染在下方；行内公式保持原样，仅露出源码。

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

$$\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}$$

| 语言 | 定位 | 熟练度 |
| :--- | :--- | ---: |
| C++ | 机器人底软 / 系统 | L3 |
| ROS2 | 中间件 | 学习中 |
| Python | 工具脚本 | L2 |

### 表格增强

单元格支持粗体、斜体、行内代码、删除线与链接；悬停表头或行左侧附近出现的握柄，点击可直接打开该列 / 该行的操作菜单（插入、删除、对齐）；光标落在表格内按 Tab / Shift+Tab 在单元格间跳转，右上角「⋯」仍可打开整表操作。

| 特性 | 内联格式 | 说明 |
| :--- | :---: | ---: |
| 粗体 / 斜体 | **粗体** 与 *斜体* | 样式渲染 |
| 代码 / 删除线 | \`const x = 1\` 与 ~~旧方案~~ | 样式渲染 |
| 链接 | [文档](https://example.com) | 安全外链 |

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
