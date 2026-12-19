#!/bin/bash
# sfk フック統一ディスパッチャ本体（.sfk/kit/sync/run-hook.sh — 自動同期で最新化）
# 導入先 PJ の極小スタブ .sfk/run-hook.sh から呼ばれる。
# 使い方: run-hook.sh <claude|agy|git> <event> [args...]
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
KIT_DIR=$(cd "$SCRIPT_DIR/.." && pwd -P)

if [ -n "${SFK_PROJECT_ROOT:-}" ] && [ -d "${SFK_PROJECT_ROOT}" ]; then
  PROJECT_ROOT=$(cd "$SFK_PROJECT_ROOT" && pwd -P)
else
  PROJECT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
fi
export SFK_PROJECT_ROOT="$PROJECT_ROOT"
export SFK_KIT_DIR="$KIT_DIR"

TOOL="${1:-}"
EVENT="${2:-}"
shift 2 2>/dev/null || true

notices=()

# SessionStart 時は stdin を消費しないよう </dev/null で同期＆テンプレート更新チェックを実行
if [ "$EVENT" = "session-start" ]; then
  if [ -f "${PROJECT_ROOT}/.sfk/sync.sh" ]; then
    # macOS の mktemp は「mktemp」「mktemp -t <接頭辞>」では TMPDIR を見ない。テンプレートを明示して TMPDIR の下に作る (#90)
    status_file=$(mktemp "${TMPDIR:-/tmp}/sfk-status.XXXXXXXXXX" 2>/dev/null) || status_file=""
    bash "${PROJECT_ROOT}/.sfk/sync.sh" --quiet --no-upgrade-check --status-file "$status_file" </dev/null 2>/dev/null || true
    if [ -f "$status_file" ]; then
      sync_state=$(sed -n 's/^state=//p' "$status_file" | head -1)
      sync_detail=$(sed -n 's/^detail=//p' "$status_file" | head -1)
      rm -f "$status_file"
      case "$sync_state" in
        updated)
          if [ "$TOOL" = "claude" ]; then
            notices+=("[sfk] キットを更新しました（${sync_detail}）。エージェント定義・.claude/CLAUDE.md の変更は次回セッションから反映されます。")
          else
            notices+=("[sfk] キットを更新しました（${sync_detail}）。")
          fi
          ;;
        deployed)
          notices+=("[sfk] キットを展開しました（${sync_detail}）。")
          ;;
      esac
    fi
  fi

  # Git 管理テンプレート（.claude/settings.json 等）に未反映の更新があれば 1 行アナウンス
  upgrade_script="${KIT_DIR}/scripts/upgrade-templates.mjs"
  if [ -f "$upgrade_script" ] && command -v node >/dev/null 2>&1; then
    pending=$(SFK_PROJECT_ROOT="$PROJECT_ROOT" SFK_KIT_DIR="$KIT_DIR" node "$upgrade_script" --check --brief 2>/dev/null || true)
    if [ -n "$pending" ]; then
      notices+=("[sfk] シム/設定テンプレートの更新があります（${pending}）。反映するには \`./.sfk/sfk update\` を実行してください。")
    fi
  fi
fi

if [ "${#notices[@]}" -gt 0 ]; then
  SFK_SYNC_NOTICE=$(printf '%s\n' "${notices[@]}" | sed '$s/\n$//')
  export SFK_SYNC_NOTICE
fi

DISPATCH="${KIT_DIR}/harness/hooks/dispatch.sh"
if [ -f "$DISPATCH" ]; then
  exec bash "$DISPATCH" "$TOOL" "$EVENT" "$@"
fi

case "$TOOL:$EVENT" in
  agy:session-start) printf '{}\n' ;;
  agy:pre-*)         printf '{"decision":"allow"}\n' ;;
esac
exit 0
