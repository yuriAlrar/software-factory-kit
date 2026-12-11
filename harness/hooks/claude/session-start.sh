#!/bin/bash
# Claude Code SessionStart アダプタ
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)

export SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-${CLAUDE_PROJECT_DIR:-.}}"

if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

msg=$(bash "$LIB_DIR/issue-context.sh" 2>/dev/null || true)
[ -z "$msg" ] && exit 0

jq -n --arg context "$msg" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $context}}'
exit 0
