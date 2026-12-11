#!/bin/bash
# Antigravity (AGY) PreToolUse (run_command) アダプタ: git commit ガード + gh pr create ガード
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)

input=$(cat)
if ! command -v jq >/dev/null 2>&1; then
  printf '{"decision":"allow"}\n'
  exit 0
fi

workdir=$(printf '%s' "$input" | jq -r '.cwd // .workspacePaths[0] // ""' 2>/dev/null || true)
if [ -n "$workdir" ] && [ -d "$workdir" ]; then
  export SFK_PROJECT_ROOT="$workdir"
fi

pass() {
  printf '{"decision":"allow"}\n'
  exit 0
}

deny() {
  jq -n --arg reason "$1" '{decision: "deny", reason: $reason}'
  exit 0
}

command=$(printf '%s' "$input" | jq -r '.toolCall.args.CommandLine // ""' 2>/dev/null || true)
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
