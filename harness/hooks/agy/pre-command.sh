#!/bin/bash
# Antigravity (AGY) PreToolUse (run_command) アダプタ: sfk 管理保護 + git commit ガード + gh pr create ガード
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)
# shellcheck source=../lib/common.sh
. "$LIB_DIR/common.sh"

input=$(cat)
if ! command -v jq >/dev/null 2>&1; then
  printf '{"decision":"allow"}\n'
  exit 0
fi

workdir=$(printf '%s' "$input" | jq -r '.cwd // .workspacePaths[0] // ""' 2>/dev/null || true)
[ -n "$workdir" ] && export SFK_HOOK_CWD="$workdir"
SFK_PROJECT_ROOT=$(sfk_resolve_hook_root "$workdir")
export SFK_PROJECT_ROOT

pass() {
  printf '{"decision":"allow"}\n'
  exit 0
}

deny() {
  jq -n --arg reason "$1" '{decision: "deny", reason: $reason}'
  exit 0
}

command=$(printf '%s' "$input" | jq -r '(.toolCall.args.CommandLine // "") | if type == "string" then . else "" end' 2>/dev/null || true)
[ -z "$command" ] && pass

if ! reason=$(bash "$LIB_DIR/guard-sfk-command.sh" "$command"); then
  [ -n "$reason" ] && deny "$reason"
fi

if ! reason=$(bash "$LIB_DIR/guard-git-commit.sh" "$command"); then
  [ -n "$reason" ] && deny "$reason"
fi

if ! reason=$(bash "$LIB_DIR/pre-pr.sh" "$command"); then
  [ -n "$reason" ] && deny "$reason"
fi

pass
