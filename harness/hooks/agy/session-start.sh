#!/bin/bash
# Antigravity (AGY) SessionStart アダプタ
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

msg=$(bash "$LIB_DIR/issue-context.sh" 2>/dev/null || true)
if [ -z "$msg" ]; then
  printf '{}\n'
  exit 0
fi

jq -n --arg msg "$msg" '{injectSteps: [{systemMessage: {systemMessage: $msg}}]}'
exit 0
