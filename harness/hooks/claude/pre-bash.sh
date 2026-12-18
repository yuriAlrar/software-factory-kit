#!/bin/bash
# Claude Code PreToolUse (Bash) アダプタ: sfk 管理保護 + git commit ガード + gh pr create ガード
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

command=$(printf '%s' "$input" | jq -r '(.tool_input.command // "") | if type == "string" then . else "" end' 2>/dev/null || true)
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

# PR を作る前の確かめ。止めるときは理由が出る。許可で警告（PR の本文に版の行が無い）だけが出たときは、
# permissionDecision を付けずに additionalContext で警告を返す（許可の確認の流れは変えない）。
if reason=$(bash "$LIB_DIR/pre-pr.sh" "$command"); then
  if [ -n "$reason" ] && [ "$reason" = "$SFK_VERSION_LINE_WARNING" ]; then
    jq -n --arg ctx "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $ctx}}'
  fi
else
  [ -n "$reason" ] && deny "$reason"
fi

exit 0
