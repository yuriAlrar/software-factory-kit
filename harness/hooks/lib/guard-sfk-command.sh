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

# 高速パス: 次のどれにも当たらないときだけ Node の判定本体を省く（判定本体の正規化より狭くしない）。
#   - 既定の保護パスの断片がコマンドにある（生の文字列と、引用符・バックスラッシュを外した形の両方で見る）
#   - policy.protectedPaths の追加分がある（判定本体が // や /./・引用符連結を正規化して拒否しうるため必ず通す）
#   - コマンドに cd / pushd / popd が語として含まれる（引用符・バックスラッシュを外した形で見る。作業ディレクトリの移動を判定本体が解決するため）
#   - 始まりの作業ディレクトリ（フック入力の cwd）がリポジトリのルートでない
DEFAULT_HINT_RE='(\.sfk|\.claude|\.agents|\.githooks|\.git|\.worktreeinclude|orca\.yaml|\.vscode/tasks\.json|\.github/workflows/sfk-policy\.yml)'
MOVE_RE='(^|[^[:alnum:]_])(cd|pushd|popd)([^[:alnum:]_]|$)'
needs_guard=0
if printf '%s' "$command" | grep -Eq "$DEFAULT_HINT_RE"; then
  needs_guard=1
elif printf '%s' "$command" | tr -d '\\\047\042' | grep -Eq "$DEFAULT_HINT_RE"; then
  needs_guard=1
elif [ -n "$(sfk_config_list '.policy.protectedPaths')" ]; then
  needs_guard=1
elif printf '%s' "$command" | tr -d '\\\047\042' | grep -Eq "$MOVE_RE"; then
  needs_guard=1
elif [ -n "${SFK_HOOK_CWD:-}" ]; then
  hook_cwd_phys=$(cd "$SFK_HOOK_CWD" 2>/dev/null && pwd -P || true)
  [ "$hook_cwd_phys" = "$(pwd -P)" ] || needs_guard=1
fi
[ "$needs_guard" -eq 1 ] || exit 0

sfk_ensure_node || exit 0
guard_script="${SFK_KIT_DIR}/scripts/policy/guard-command.mjs"
[ -f "$guard_script" ] || exit 0

reason=$(SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-$(pwd -P)}" SFK_HOOK_CWD="${SFK_HOOK_CWD:-}" node "$guard_script" "$command" 2>/dev/null)
status=$?
if [ "$status" -ne 0 ] && [ -n "$reason" ]; then
  printf '%s' "$reason"
  exit 1
fi

exit 0
