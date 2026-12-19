#!/bin/bash
# セッション開始時の issue コンテキスト文字列を生成して標準出力に返す。
# 環境変数 SFK_SYNC_NOTICE が設定されていれば先頭に付加する。
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

cd "${SFK_PROJECT_ROOT:-.}" || exit 0

prefix=""
if [ -n "${SFK_SYNC_NOTICE:-}" ]; then
  prefix="${SFK_SYNC_NOTICE}
"
fi

# 依存ディレクトリが未インストール（初期化が未了）なら 1 行で知らせる（#35）。
# 検知と通知のみを行い、インストールやリンクの実行はしない。
KIT_DIR="${SFK_KIT_DIR:-$(cd "$LIB_DIR/../../.." 2>/dev/null && pwd -P || true)}"
if [ -n "$KIT_DIR" ] && [ -f "${KIT_DIR}/scripts/doctor-deps.mjs" ] && sfk_ensure_node; then
  deps_notice=$(node "${KIT_DIR}/scripts/doctor-deps.mjs" --brief 2>/dev/null || true)
  if [ -n "$deps_notice" ]; then
    prefix="${prefix}${deps_notice}
"
  fi
fi

# 保護パスに未コミットの差分が残っていれば 1 行で知らせる（#88）。止めずに案内だけ行う。
dirty_notice=$(sfk_protected_dirty_notice "$(pwd -P)")
if [ -n "$dirty_notice" ]; then
  prefix="${prefix}${dirty_notice}
"
fi

branch=$(git symbolic-ref --short -q HEAD 2>/dev/null || true)
issue=$(sfk_extract_issue_number "$branch")
branch_from=$(sfk_config_get '.git.branchFrom' 'origin/main')

if [ -z "$issue" ]; then
  printf '%sissue 駆動（IDD）: 今のブランチ（%s）は issue のブランチではない。コードを直す作業は、issue を決め（無ければ立てる）、%s から feature/issue<N> を切ってから始める。質問への回答・調査だけなら、このままでよい。' \
    "$prefix" "${branch:-ブランチなし}" "$branch_from"
  exit 0
fi

if ! command -v gh >/dev/null 2>&1; then
  printf '%sissue 駆動: このブランチは issue #%s の作業。gh が無いので本文を読めなかった。作業の前に issue #%s の本文（目的・要件・受け入れ条件・対象外）を読む。' \
    "$prefix" "$issue" "$issue"
  exit 0
fi

data=$(gh issue view "$issue" --json number,title,state,body 2>/dev/null || true)
if [ -z "$data" ]; then
  printf '%sissue 駆動: このブランチは issue #%s の作業。issue を読めなかった（gh の認証かネットワーク）。作業の前に gh issue view %s で本文を読む。' \
    "$prefix" "$issue" "$issue"
  exit 0
fi

title=$(printf '%s' "$data" | jq -r '.title')
state=$(printf '%s' "$data" | jq -r '.state')
body=$(printf '%s' "$data" | jq -r '.body' | head -c 6000)

printf '%sissue 駆動: このブランチは issue #%s「%s」（%s）の作業。機能の仕様はこの issue の本文にある。本文が途中で切れているときや、コメントも要るときは gh issue view %s --comments で読む。\n--- issue #%s の本文 ---\n%s' \
  "$prefix" "$issue" "$title" "$state" "$issue" "$issue" "$body"
exit 0
