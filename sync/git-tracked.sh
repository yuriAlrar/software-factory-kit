#!/bin/bash
# git 管理下（git が追跡している）かの判定。sfk の判定はすべてこの 1 つの関数を通す（#69 R2）。
# 使い方:
#   source して   sfk_git_tracked <root> <path>...
#   直接実行して  git-tracked.sh <root> <path>...
#   <path> は <root> からの相対パス。ワイルドカードなどの特別な書き方は解釈しない（文字どおりに見る）。
#   ディレクトリを渡したときは、配下に追跡しているファイルが 1 つでもあれば管理下とみなす。空の <path> は無視する。
# 出力: 追跡しているファイルを stdout に 1 行ずつ出す（git ls-files の書き方のまま）。
# 終了コード: 1 つでも追跡していれば 0、無ければ 1。
#   git が無い・<root> が git リポジトリでない・git が失敗したときは、追跡なしとして 1。
# 親プロセスの GIT_DIR などは見ない（<root> のリポジトリだけで決める）。

sfk_git_tracked() {
  local root="${1:-}"
  [ "$#" -ge 1 ] && shift
  [ -n "$root" ] || return 1
  local paths=() p
  for p in "$@"; do
    [ -n "$p" ] && paths+=("$p")
  done
  [ "${#paths[@]}" -gt 0 ] || return 1
  command -v git >/dev/null 2>&1 || return 1
  local out
  out=$(
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR
    git --literal-pathspecs -C "$root" ls-files -- "${paths[@]}" 2>/dev/null
  ) || return 1
  [ -n "$out" ] || return 1
  printf '%s\n' "$out"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  sfk_git_tracked "$@"
  exit $?
fi
