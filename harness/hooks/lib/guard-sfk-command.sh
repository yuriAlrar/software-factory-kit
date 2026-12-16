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

# 高速パス: 既定の保護パスの断片がコマンドに無く、かつ policy.protectedPaths の追加分も無いときだけ Node 起動をスキップする。
# 追加分があるときは、判定本体が正規化（//・/./・引用符連結など）して拒否しうるコマンドを取りこぼさないよう、必ず本体を走らせる。
DEFAULT_HINT_RE='(\.sfk|\.claude|\.agents|\.githooks|\.worktreeinclude|orca\.yaml|\.vscode/tasks\.json|\.github/workflows/sfk-policy\.yml)'
if ! printf '%s' "$command" | grep -Eq "$DEFAULT_HINT_RE"; then
  [ -n "$(sfk_config_list '.policy.protectedPaths')" ] || exit 0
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
