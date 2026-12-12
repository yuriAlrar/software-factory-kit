#!/bin/bash
# Bash / run_command 実行前の sfk 管理ファイル改ざん防止ガード（#1・#21）。
# 判定本体は scripts/policy/guard-command.mjs（.sfk/config.json の protectedPaths / protectedPathsAllow と連動）。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

command="${1:-}"
[ -z "$command" ] && exit 0

cd "${SFK_PROJECT_ROOT:-.}" || exit 0

# policy.protectedPaths が明示的に空配列ならガード無効（高速パス）
has_custom=0
if sfk_config_has '.policy.protectedPaths'; then
  has_custom=1
  protected=$(sfk_config_list '.policy.protectedPaths')
  [ -z "$protected" ] && exit 0
fi

# 既定保護パスの場合、保護パス名の断片もリダイレクト/変更系語も無ければ Node 起動をスキップする高速パス
if [ "$has_custom" -eq 0 ]; then
  DEFAULT_HINT_RE='(\.sfk|\.claude|\.agents|\.githooks|\.worktreeinclude|orca\.yaml|\.vscode/tasks\.json|\.github/workflows/sfk-policy\.yml)'
  printf '%s' "$command" | grep -Eq "$DEFAULT_HINT_RE" || exit 0
fi

sfk_ensure_node || exit 0
guard_script="${SFK_KIT_DIR}/scripts/policy/guard-command.mjs"
[ -f "$guard_script" ] || exit 0

reason=$(SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-$(pwd -P)}" node "$guard_script" "$command" 2>/dev/null)
status=$?
if [ "$status" -ne 0 ] && [ -n "$reason" ]; then
  printf '%s' "$reason"
  exit 1
fi

exit 0
