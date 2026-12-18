#!/bin/bash
# gh pr create 実行前の共通ガード。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1。
# 許可だが警告があるとき（PR の本文に版の行が無い。#73）: 警告の文言（SFK_VERSION_LINE_WARNING）だけを stdout に出力して exit 0。
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

command="${1:-}"
printf '%s' "$command" | grep -Eq '(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)' || exit 0

orig_cwd="${SFK_HOOK_CWD:-${SFK_PROJECT_ROOT:-.}}"
target_root=$(sfk_resolve_command_dir "$command" "$orig_cwd")
cd "$target_root" || exit 0
export SFK_PROJECT_ROOT="$target_root"

# --head / -H が明示されていれば最優先でブランチ名を使う（owner:branch 形式も対応）
head_arg=$(printf '%s' "$command" | sed -nE 's/.*(^|[[:space:]])(--head|-H)[[:space:]=]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:];|&]+)).*/\4\5\6/p' | head -1)
if [ -n "$head_arg" ]; then
  branch="${head_arg#*:}"
else
  branch=$(git symbolic-ref --short -q HEAD 2>/dev/null || true)
fi

# 本文は、コマンドの中（--body やヒアドキュメント）か、--body-file / -F のファイルにある
text="$command"
body_readable=1
body_file=$(printf '%s' "$command" | sed -nE 's/.*(--body-file|-F)[[:space:]=]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:]]+)).*/\3\4\5/p' | head -1)
if [ -n "$body_file" ]; then
  if [ -f "$body_file" ]; then
    text="$text
$(cat "$body_file")"
  elif [ -f "${orig_cwd}/${body_file}" ]; then
    text="$text
$(cat "${orig_cwd}/${body_file}")"
  else
    body_readable=0
  fi
fi

# 本文に版の行（行の頭が「sfk:」で、あとに空白でない文字が続く行）が無いとき、警告を出す（止めない）。本文を読めないときは出さない。
warn_if_no_version_line() {
  [ "$body_readable" -eq 1 ] || return 0
  # 本文が引用符の直後から始まる（--body "sfk: …"）形も行頭として扱うため、--body / -b の引用符の直後で改行する
  if ! printf '%s' "$text" | sed -E "s/(--body|-b)([[:space:]]+|=)\\\$?[\"']/&\\
/" | sed 's/\\n/\
/g' | grep -Eq '^[[:space:]]*sfk:[[:space:]]*[^[:space:]]'; then
    printf '%s' "$SFK_VERSION_LINE_WARNING"
  fi
  return 0
}

issue=$(sfk_extract_issue_number "$branch")
if [ -z "$issue" ]; then
  warn_if_no_version_line
  exit 0
fi

if ! printf '%s' "$text" | grep -Eq "(^|[^0-9A-Za-z_&])#${issue}([^0-9]|$)"; then
  printf '%s' "PR の本文が issue #${issue} を指していません。本文に「issue: #${issue}」の行を書いてから作り直す。"
  exit 1
fi

# 保守する仕様書が変わっていたら、本文に「## 仕様の変更点」が要る
default_base=$(sfk_config_get '.git.defaultBaseBranch' 'main')
base=$(printf '%s' "$command" | sed -nE 's/.*(--base|-B)[[:space:]=]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:];|&]+)).*/\3\4\5/p' | head -1)
base=${base:-$default_base}

if ! sfk_ensure_node; then
  warn_if_no_version_line
  exit 0
fi
specs_script="${SFK_KIT_DIR}/scripts/policy/specs.mjs"
if [ ! -f "$specs_script" ]; then
  warn_if_no_version_line
  exit 0
fi

section=$(SFK_PROJECT_ROOT="$target_root" node "$specs_script" changes --base "origin/${base}" 2>/dev/null || true)
if [ -z "$section" ]; then
  warn_if_no_version_line
  exit 0
fi

if printf '%s\n' "$text" | grep -Eq '^[[:space:]]*## 仕様の変更点[[:space:]]*$'; then
  warn_if_no_version_line
  exit 0
fi

printf '保守する仕様書が変わっているのに、PR の本文に「## 仕様の変更点」の節がありません。次の一覧（.sfk/sfk spec-changes の出力）を本文に貼ってから作り直す。\n%s' "$section"
exit 1
