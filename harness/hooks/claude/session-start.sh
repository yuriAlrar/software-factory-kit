#!/bin/bash
# Claude Code SessionStart アダプタ
# フック入力の cwd（worktree を含む）を最優先で基準にし、メインチェックアウトのブランチ誤参照を防ぐ（#7）。
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)
# shellcheck source=../lib/common.sh
. "$LIB_DIR/common.sh"

input=$(cat)
if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

hook_cwd=$(printf '%s' "$input" | jq -r '.cwd // ""' 2>/dev/null || true)
[ -n "$hook_cwd" ] && export SFK_HOOK_CWD="$hook_cwd"
SFK_PROJECT_ROOT=$(sfk_resolve_hook_root "$hook_cwd")
export SFK_PROJECT_ROOT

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
