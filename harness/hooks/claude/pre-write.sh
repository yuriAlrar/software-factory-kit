#!/bin/bash
# Claude Code PreToolUse (Write|Edit|MultiEdit|NotebookEdit) アダプタ
# フック入力の cwd（worktree を含む）を最優先で基準にする（#7）。
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)
# shellcheck source=../lib/common.sh
. "$LIB_DIR/common.sh"

input=$(cat)
command -v jq >/dev/null 2>&1 || exit 0

hook_cwd=$(printf '%s' "$input" | jq -r '.cwd // ""' 2>/dev/null || true)
[ -n "$hook_cwd" ] && export SFK_HOOK_CWD="$hook_cwd"
SFK_PROJECT_ROOT=$(sfk_resolve_hook_root "$hook_cwd")
export SFK_PROJECT_ROOT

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
