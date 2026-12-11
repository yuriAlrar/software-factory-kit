#!/bin/bash
# Claude Code PreToolUse (Write|Edit|MultiEdit|NotebookEdit) アダプタ
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)

input=$(cat)
command -v jq >/dev/null 2>&1 || exit 0

export SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-${CLAUDE_PROJECT_DIR:-.}}"
file=$(printf '%s' "$input" | jq -r '.tool_input.file_path // .tool_input.notebook_path // ""' 2>/dev/null || true)
[ -z "$file" ] && exit 0

for guard in guard-sfk-write.sh guard-spec-write.sh; do
  if ! reason=$(bash "$LIB_DIR/$guard" "$file"); then
    if [ -n "$reason" ]; then
      jq -n --arg reason "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}'
      exit 0
    fi
  fi
done

exit 0
