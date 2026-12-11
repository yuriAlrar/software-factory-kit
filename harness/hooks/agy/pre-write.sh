#!/bin/bash
# Antigravity (AGY) PreToolUse (write_file|edit_file) アダプタ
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

file=$(printf '%s' "$input" | jq -r '.toolCall.args.Path // ""' 2>/dev/null || true)
[ -z "$file" ] && pass

for guard in guard-sfk-write.sh guard-spec-write.sh; do
  if ! reason=$(bash "$LIB_DIR/$guard" "$file"); then
    if [ -n "$reason" ]; then
      jq -n --arg reason "$reason" '{decision: "deny", reason: $reason}'
      exit 0
    fi
  fi
done

pass
