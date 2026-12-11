#!/bin/bash
# Claude Code PreToolUse (Bash) アダプタ: git commit ガード + gh pr create ガード
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)

input=$(cat)
command -v jq >/dev/null 2>&1 || exit 0

export SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-${CLAUDE_PROJECT_DIR:-.}}"
command=$(printf '%s' "$input" | jq -r '.tool_input.command // ""' 2>/dev/null || true)
[ -z "$command" ] && exit 0

deny() {
  jq -n --arg reason "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}'
  exit 0
}

if ! reason=$(bash "$LIB_DIR/guard-sfk-command.sh" "$command"); then
  [ -n "$reason" ] && deny "$reason"
fi

if ! reason=$(bash "$LIB_DIR/guard-git-commit.sh" "$command"); then
  [ -n "$reason" ] && deny "$reason"
fi

if ! reason=$(bash "$LIB_DIR/pre-pr.sh" "$command"); then
  [ -n "$reason" ] && deny "$reason"
fi

exit 0
