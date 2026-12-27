/**
 * 宿主（VS Code 文档）与 webview（CodeMirror 文档）的换行符一致性回归测试。
 *
 * 背景：宿主 document.getText() 按文档 EOL 拼接（CRLF 文档返回 "\r\n"），
 * 而 CodeMirror 6 拆行时把 "\r\n" 当成一个换行符、doc.toString() 恒为 "\n"。
 * 两边偏移量因此不一致：宿主算出的增量与 webview 自称的文本对不上 → 增量被丢弃、
 * 宿主真值回灌，表现为"删不掉内容"；回灌时的最小差异从首个 "\r" 处开始，
 * 文档中部的光标被映射到该处 —— 即"跳到第一行末尾"。
 *
 * 修复：协议边界统一到 LF 空间（宿主 → webview 归一化，webview → 宿主换算偏移）。
 */
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  applyWebviewEdits,
  hostEolOf,
  lfToHostOffset,
  toHostEol,
  toLf,
  type WebviewEdit,
} from "../src/protocol";
import { diffText } from "../src/vscode-bridge";

/** 宿主文档文本（CRLF）：VS Code 按文档 EOL 拼接行 */
const HOST_CRLF = "# 标题\r\n\r\n第一段内容\r\n";
/** webview 侧 CodeMirror 文档：拆分 CRLF 后按 "\n" 拼接 */
const WEBVIEW_LF = "# 标题\n\n第一段内容\n";

/** 模拟扩展侧：把 webview（LF 空间）的增量换算到宿主空间后套用 */
function hostApply(hostText: string, edits: WebviewEdit[], webviewText: string): boolean {
  const eol = hostEolOf(hostText);
  const hostEdits = edits.map((change) => ({
    from: lfToHostOffset(hostText, change.from),
    to: lfToHostOffset(hostText, change.to),
    insert: toHostEol(change.insert, eol),
  }));
  const expected = applyWebviewEdits(hostText, hostEdits);
  return expected !== null && toLf(expected) === webviewText;
}

/**
 * 模拟一次完整往返：
 * 光标停在第 lineNo 行第 col 列 → 按 Backspace → 宿主校验增量 → 宿主回灌真值。
 */
function backspaceRoundTrip(hostText: string, lineNo: number, col: number) {
  const state = EditorState.create({ doc: hostText });
  const pos = state.doc.line(lineNo).from + col;
  // 光标就位后按 Backspace：删掉光标前一个字符
  const after = state.update({ selection: { anchor: pos } }).state.update({
    changes: { from: pos - 1, to: pos },
  }).state;

  // webview 发出的增量（偏移基于自己的 LF 文档）与自称的最终文本
  const changes: WebviewEdit[] = [{ from: pos - 1, to: pos, insert: "" }];
  const webviewText = after.doc.toString();

  // 宿主回灌真值：webview 收到的是 LF 形态的宿主文本
  const change = diffText(after.doc.toString(), toLf(hostText));
  const restored = after.update({ changes: change }).state;
  return {
    accepted: hostApply(hostText, changes, webviewText),
    diffFrom: change.from,
    cursor: restored.selection.main.head,
    line: restored.doc.lineAt(restored.selection.main.head).number,
    restored: restored.doc.toString(),
  };
}

describe("宿主 / webview 换行符一致性", () => {
  it("CodeMirror 文档恒为 LF，与宿主的 CRLF 文本偏移不一致", () => {
    const state = EditorState.create({ doc: HOST_CRLF });
    expect(state.doc.toString()).toBe(WEBVIEW_LF);
    expect(state.doc.toString()).not.toBe(HOST_CRLF);
  });

  it("toLf / hostEolOf 归一化换行符", () => {
    expect(toLf(HOST_CRLF)).toBe(WEBVIEW_LF);
    expect(toLf("a\rb")).toBe("a\nb");
    expect(hostEolOf(HOST_CRLF)).toBe("\r\n");
    expect(hostEolOf(WEBVIEW_LF)).toBe("\n");
  });

  it("lfToHostOffset / toHostEol 在两个空间之间往返换算", () => {
    // LF 位置 → 宿主位置：换行处宿主多一个 "\r"，位置对齐到对应字符块的起点
    expect(lfToHostOffset(HOST_CRLF, 4)).toBe(4); // 第 1 行行尾
    expect(lfToHostOffset(HOST_CRLF, 5)).toBe(6); // 第 2 行行首
    expect(lfToHostOffset(HOST_CRLF, 6)).toBe(8); // 第 3 行行首
    expect(lfToHostOffset(HOST_CRLF, 10)).toBe(12); // 第 3 行"容"字
    expect(lfToHostOffset(HOST_CRLF, 11)).toBe(13); // 第 3 行行尾
    expect(toHostEol("a\nb", "\r\n")).toBe("a\r\nb");
    expect(toHostEol("a\nb", "\n")).toBe("a\nb");
    // 换算后按宿主偏移取片段，归一化后与 LF 片段一致
    const from = lfToHostOffset(HOST_CRLF, 6);
    const to = lfToHostOffset(HOST_CRLF, 10);
    expect(HOST_CRLF.slice(from, to).replace(/\r\n/g, "\n")).toBe(WEBVIEW_LF.slice(6, 10));
    // 删除换行：LF 的 [4,5) 对应宿主的 "\r\n" [4,6)
    expect(HOST_CRLF.slice(lfToHostOffset(HOST_CRLF, 4), lfToHostOffset(HOST_CRLF, 5))).toBe(
      "\r\n",
    );
  });

  it("CRLF 宿主下 webview 的增量能被接受，删除不再被回滚", () => {
    const rt = backspaceRoundTrip(HOST_CRLF, 3, 4);
    expect(rt.accepted).toBe(true);
    expect(rt.restored).toContain("第一段内容");
  });

  it("CRLF 宿主回灌真值时差异不再从首行行尾开始，光标不跳", () => {
    const rt = backspaceRoundTrip(HOST_CRLF, 3, 4);
    expect(rt.diffFrom).not.toBe("# 标题".length);
    expect(rt.line).toBe(3);
  });

  it("LF 宿主下同一套流程正常：增量可应用、光标不跳", () => {
    const rt = backspaceRoundTrip(WEBVIEW_LF, 3, 4);
    expect(rt.accepted).toBe(true);
    expect(rt.line).toBe(3);
    expect(rt.restored).toBe(WEBVIEW_LF);
  });
});
