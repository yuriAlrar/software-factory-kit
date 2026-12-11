#!/bin/bash
# sfk フック統一ディスパッチャシム（導入先プロジェクトにコミット）
# Claude Code / Antigravity / Git のフックから呼ばれ、必要に応じて同期したうえで .sfk/kit 側の実体へ委譲する。
# 使い方: .sfk/run-hook.sh <claude|agy|git> <event> [args...]
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
PROJECT_ROOT=$(cd "$SCRIPT_DIR/.." && pwd -P)
export SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-$PROJECT_ROOT}"

TOOL="${1:-}"
EVENT="${2:-}"
shift 2 2>/dev/null || true

# SessionStart 時は stdin を消費しないよう </dev/null で同期を先に実行する
if [ "$EVENT" = "session-start" ] && [ -f "${SCRIPT_DIR}/sync.sh" ]; then
  status_file=$(mktemp 2>/dev/null || mktemp -t sfk-status)
  bash "${SCRIPT_DIR}/sync.sh" --quiet --status-file "$status_file" </dev/null 2>/dev/null || true
  if [ -f "$status_file" ]; then
    sync_state=$(sed -n 's/^state=//p' "$status_file" | head -1)
    sync_detail=$(sed -n 's/^detail=//p' "$status_file" | head -1)
    rm -f "$status_file"
    case "$sync_state" in
      updated)
        if [ "$TOOL" = "claude" ]; then
          export SFK_SYNC_NOTICE="[sfk] キットを更新しました（${sync_detail}）。エージェント定義・.claude/CLAUDE.md の変更は次回セッションから反映されます。"
        else
          export SFK_SYNC_NOTICE="[sfk] キットを更新しました（${sync_detail}）。"
        fi
        ;;
      deployed)
        export SFK_SYNC_NOTICE="[sfk] キットを展開しました（${sync_detail}）。"
        ;;
    esac
  fi
fi

DISPATCH="${SCRIPT_DIR}/kit/harness/hooks/dispatch.sh"
if [ ! -f "$DISPATCH" ] && [ -f "${SCRIPT_DIR}/sync.sh" ]; then
  bash "${SCRIPT_DIR}/sync.sh" --quiet </dev/null 2>/dev/null || true
fi

if [ -f "$DISPATCH" ]; then
  export SFK_KIT_DIR="${SCRIPT_DIR}/kit"
  exec bash "$DISPATCH" "$TOOL" "$EVENT" "$@"
fi

# キット未展開・オフライン時はフェイルオープン（AGY は厳密な JSON を返す）
case "$TOOL:$EVENT" in
  agy:session-start) printf '{}\n' ;;
  agy:pre-*)         printf '{"decision":"allow"}\n' ;;
esac
exit 0
