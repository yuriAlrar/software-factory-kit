#!/bin/bash
# Claude Code SessionStart アダプタ
# 更新・テンプレート差分通知（SFK_SYNC_NOTICE）がある場合は systemMessage としてユーザー画面にも表示する。
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)

export SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-${CLAUDE_PROJECT_DIR:-.}}"

if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

msg=$(bash "$LIB_DIR/issue-context.sh" 2>/dev/null || true)
[ -z "$msg" ] && exit 0

if [ -n "${SFK_SYNC_NOTICE:-}" ]; then
  jq -n --arg sys "$SFK_SYNC_NOTICE" --arg context "$msg" \
    '{systemMessage: $sys, hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $context}}'
else
  jq -n --arg context "$msg" \
    '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $context}}'
fi
exit 0
