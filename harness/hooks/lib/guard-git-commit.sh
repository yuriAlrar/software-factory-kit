#!/bin/bash
# git commit 実行前の共通ガード。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

command="${1:-}"
printf '%s' "$command" | grep -Eq '(^|[^[:alnum:]_-])git([[:space:]]+-[^[:space:]]+([[:space:]]+[^-][^[:space:]]*)?)*[[:space:]]+commit([[:space:]]|$)' || exit 0

target_root=$(sfk_resolve_command_dir "$command" "${SFK_HOOK_CWD:-${SFK_PROJECT_ROOT:-.}}")
cd "$target_root" || exit 0
export SFK_PROJECT_ROOT="$target_root"

# メッセージの中の語に当たらないよう、git commit のある最初の行の、引用とヒアドキュメントを除いた commit より後ろのオプションだけを見る
line=$(printf '%s\n' "$command" | grep -E 'git.*[[:space:]]commit([[:space:]]|$)' | head -1 | sed -E "s/'[^']*'//g; s/\"[^\"]*\"//g; s/<<.*//")
options=$(printf '%s' "$line" | sed -nE 's/.*[[:space:]]commit([[:space:]]|$)(.*)/\2/p')

if printf '%s' "$options" | grep -Eq '(^|[[:space:]])(--no-verify|-[[:alpha:]]*n[[:alpha:]]*)([[:space:]]|$)'; then
  printf '%s' "git commit のフックを飛ばすオプション（--no-verify・-n）は使わない。コミットの決まりに当たったときは、出た理由に沿って直すか、例外の印（No-Issue: / Spec-Unchanged: と理由）をメッセージに書く。"
  exit 1
fi

if printf '%s' "$command" | grep -Eq 'core\.hooksPath'; then
  printf '%s' "git の core.hooksPath を変えてコミットしない。コミットの決まりの確かめ（.githooks/commit-msg）を通す。"
  exit 1
fi

hooks_path=$(git config --get core.hooksPath 2>/dev/null || true)
if [ "$hooks_path" != ".sfk/.githooks" ] && [ "$hooks_path" != ".githooks" ]; then
  printf '%s' "git の core.hooksPath が .sfk/.githooks（または .githooks）になっていないため、コミットの決まりを確かめられません（今: ${hooks_path:-未設定}）。./.sfk/sfk update または git config core.hooksPath .sfk/.githooks を実行してからコミットし直す。"
  exit 1
fi

exit 0
