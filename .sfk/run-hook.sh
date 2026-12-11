#!/bin/bash
# sfk フック統一ディスパッチャ 極小スタブ（導入先プロジェクトにコミット）
# 実体（.sfk/kit/sync/run-hook.sh）へ委譲する。未展開時は自動同期する。
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
PROJECT_ROOT=$(cd "$SCRIPT_DIR/.." && pwd -P)
export SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-$PROJECT_ROOT}"

TOOL="${1:-}"
EVENT="${2:-}"

RUNNER="${SCRIPT_DIR}/kit/sync/run-hook.sh"
if [ ! -f "$RUNNER" ] && [ -f "${SCRIPT_DIR}/sync.sh" ]; then
  bash "${SCRIPT_DIR}/sync.sh" --quiet </dev/null 2>/dev/null || true
fi

if [ -f "$RUNNER" ]; then
  exec bash "$RUNNER" "$@"
fi

# キット未展開・完全オフライン時はフェイルオープン（AGY は厳密な JSON を返す）
case "$TOOL:$EVENT" in
  agy:session-start) printf '{}\n' ;;
  agy:pre-*)         printf '{"decision":"allow"}\n' ;;
esac
exit 0
