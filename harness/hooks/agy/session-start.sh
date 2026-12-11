#!/bin/bash
# Antigravity (AGY) SessionStart アダプタ
# 更新・テンプレート差分通知（SFK_SYNC_NOTICE）がある場合は metadata.user_markdown 付きでチャット UI へ明示表示する。
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)

input=$(cat)
if ! command -v jq >/dev/null 2>&1; then
  printf '{}\n'
  exit 0
fi

workdir=$(printf '%s' "$input" | jq -r '.cwd // .workspacePaths[0] // ""' 2>/dev/null || true)
if [ -n "$workdir" ] && [ -d "$workdir" ]; then
  export SFK_PROJECT_ROOT="$workdir"
fi

notice="${SFK_SYNC_NOTICE:-}"
# issue-context 側では二重に付けないよう、通知ステップを独立して生成する
msg=$(SFK_SYNC_NOTICE="" bash "$LIB_DIR/issue-context.sh" 2>/dev/null || true)

if [ -n "$notice" ] && [ -n "$msg" ]; then
  jq -n --arg notice "$notice" --arg msg "$msg" \
    '{injectSteps: [{systemMessage: {systemMessage: $notice, metadata: {user_markdown: $notice}}}, {systemMessage: {systemMessage: $msg}}]}'
elif [ -n "$notice" ]; then
  jq -n --arg notice "$notice" \
    '{injectSteps: [{systemMessage: {systemMessage: $notice, metadata: {user_markdown: $notice}}}]}'
elif [ -n "$msg" ]; then
  jq -n --arg msg "$msg" \
    '{injectSteps: [{systemMessage: {systemMessage: $msg}}]}'
else
  printf '{}\n'
fi
exit 0
