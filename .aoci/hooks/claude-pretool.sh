#!/usr/bin/env bash
# aoci PreToolUse hook —— 判断逻辑全在 aoci 二进制内（可测），本脚本只负责定位与放行。
# Claude Code 经 stdin 传入 {"tool_name":...,"tool_input":{"file_path":...}}。
#
# 可移植性约定（换机器 / 换操作系统都不用改本文件）：
#   1. 不写死仓库路径：aoci 从当前工作目录向上自动定位仓库根；
#   2. 不写死二进制路径：优先用 PATH 上的 aoci，其次找标准安装位置；
#   3. 找不到 aoci 时放行（fail-open），避免环境没配好就锁死所有编辑。
if command -v aoci >/dev/null 2>&1; then
  exec aoci hook pretool --agent claude --stdin-json
fi

for candidate in \
  "${LOCALAPPDATA:-}/aoci/bin/aoci.exe" \
  "$HOME/.local/bin/aoci" \
  "$HOME/AppData/Local/aoci/bin/aoci.exe" \
  "/usr/local/bin/aoci"
do
  if [ -x "$candidate" ]; then
    exec "$candidate" hook pretool --agent claude --stdin-json
  fi
done

echo "aoci not found in PATH; skipping AOCI PreToolUse guard" >&2
exit 0
