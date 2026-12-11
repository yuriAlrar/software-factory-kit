#!/bin/bash
# sfk 統一フックディスパッチャ
# 使い方: dispatch.sh <claude|agy|git> <event> [args...]
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
export SFK_KIT_DIR="${SFK_KIT_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd -P)}"

TOOL="${1:-}"
EVENT="${2:-}"
shift 2 2>/dev/null || true

case "$TOOL:$EVENT" in
  claude:session-start) exec bash "$SCRIPT_DIR/claude/session-start.sh" "$@" ;;
  claude:pre-bash)      exec bash "$SCRIPT_DIR/claude/pre-bash.sh" "$@" ;;
  claude:pre-write)     exec bash "$SCRIPT_DIR/claude/pre-write.sh" "$@" ;;
  agy:session-start)    exec bash "$SCRIPT_DIR/agy/session-start.sh" "$@" ;;
  agy:pre-command)      exec bash "$SCRIPT_DIR/agy/pre-command.sh" "$@" ;;
  agy:pre-write)        exec bash "$SCRIPT_DIR/agy/pre-write.sh" "$@" ;;
  git:commit-msg)       exec bash "$SCRIPT_DIR/git/commit-msg.sh" "$@" ;;
  git:pre-commit)       exec bash "$SCRIPT_DIR/git/pre-commit.sh" "$@" ;;
  git:post-checkout)    exec bash "$SCRIPT_DIR/git/post-checkout.sh" "$@" ;;
  *)
    # 未知のイベントはフェイルオープン
    exit 0
    ;;
esac
