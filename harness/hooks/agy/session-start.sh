#!/bin/bash
# Antigravity (AGY) SessionStart アダプタ
# フック入力の cwd（worktree サブディレクトリ含む）からリポジトリルートを解決する（#7）。
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)
# shellcheck source=../lib/common.sh
. "$LIB_DIR/common.sh"

input=$(cat)
if ! command -v jq >/dev/null 2>&1; then
  printf '{}\n'
  exit 0
fi

workdir=$(printf '%s' "$input" | jq -r '.cwd // .workspacePaths[0] // ""' 2>/dev/null || true)
[ -n "$workdir" ] && export SFK_HOOK_CWD="$workdir"
SFK_PROJECT_ROOT=$(sfk_resolve_hook_root "$workdir")
export SFK_PROJECT_ROOT

notice="${SFK_SYNC_NOTICE:-}"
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
