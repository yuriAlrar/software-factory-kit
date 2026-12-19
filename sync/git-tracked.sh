#!/bin/bash
# git 管理下（git が追跡している）かの判定。sfk の判定はすべてこの 1 つの関数を通す（#69 R2）。
# 使い方:
#   source して   sfk_git_tracked <root> <path>...
#   直接実行して  git-tracked.sh <root> <path>...
#   <path> は <root> からの相対パス。ワイルドカードなどの特別な書き方は解釈しない（文字どおりに見る）。
#   ディレクトリを渡したときは、配下に追跡しているファイルが 1 つでもあれば管理下とみなす。空の <path> は無視する。
# 出力: 追跡しているファイルを stdout に 1 行ずつ出す（git ls-files の書き方のまま）。
# 終了コード:
#   0  1 つでも追跡している
#   1  追跡していない。git が無い・<root> が git リポジトリでない（中にも上にも .git が無い）ときもこれ（#66 の決まり）
#   2  判定できない: <root> は git リポジトリの中なのに git が失敗した（safe.directory・壊れた index など）。
#      消す・上書きする呼び出し元は、このとき残す側に倒す。
# 親プロセスの次の環境変数は見ない（<root> のリポジトリだけで、パスを文字どおりに見て決める）:
#   GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR
#   GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS

# <root> かその上に .git（ディレクトリ・ファイル）があるか。git を使わずに確かめる
sfk__inside_git_repo() {
  local d
  d=$(cd "$1" 2>/dev/null && pwd -P) || return 1
  while :; do
    [ -e "${d}/.git" ] && return 0
    [ -z "$d" ] || [ "$d" = "/" ] && return 1
    d="${d%/*}"
  done
}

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
  local out rc=0
  out=$(
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR \
      GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS
    git --literal-pathspecs -C "$root" ls-files -- "${paths[@]}" 2>/dev/null
  ) || rc=$?
  if [ "$rc" -ne 0 ]; then
    sfk__inside_git_repo "$root" && return 2
    return 1
  fi
  [ -n "$out" ] || return 1
  printf '%s\n' "$out"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  sfk_git_tracked "$@"
  exit $?
fi
