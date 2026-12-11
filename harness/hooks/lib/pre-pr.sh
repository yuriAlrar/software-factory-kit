#!/bin/bash
# gh pr create 実行前の共通ガード。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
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

issue=$(sfk_extract_issue_number "$branch")
[ -z "$issue" ] && exit 0

# 本文は、コマンドの中（--body やヒアドキュメント）か、--body-file / -F のファイルにある
text="$command"
body_file=$(printf '%s' "$command" | sed -nE 's/.*(--body-file|-F)[[:space:]=]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:]]+)).*/\3\4\5/p' | head -1)
if [ -n "$body_file" ]; then
  if [ -f "$body_file" ]; then
    text="$text
$(cat "$body_file")"
  elif [ -f "${orig_cwd}/${body_file}" ]; then
    text="$text
$(cat "${orig_cwd}/${body_file}")"
  fi
fi

if ! printf '%s' "$text" | grep -Eq "(^|[^0-9A-Za-z_&])#${issue}([^0-9]|$)"; then
  printf '%s' "PR の本文が issue #${issue} を指していません。本文に「issue: #${issue}」の行を書いてから作り直す。"
  exit 1
fi

# 保守する仕様書が変わっていたら、本文に「## 仕様の変更点」が要る
default_base=$(sfk_config_get '.git.defaultBaseBranch' 'main')
base=$(printf '%s' "$command" | sed -nE 's/.*(--base|-B)[[:space:]=]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:];|&]+)).*/\3\4\5/p' | head -1)
base=${base:-$default_base}

sfk_ensure_node || exit 0
specs_script="${SFK_KIT_DIR}/scripts/policy/specs.mjs"
[ -f "$specs_script" ] || exit 0

section=$(SFK_PROJECT_ROOT="$target_root" node "$specs_script" changes --base "origin/${base}" 2>/dev/null || true)
[ -z "$section" ] && exit 0

if printf '%s\n' "$text" | grep -Eq '^[[:space:]]*## 仕様の変更点[[:space:]]*$'; then
  exit 0
fi

printf '保守する仕様書が変わっているのに、PR の本文に「## 仕様の変更点」の節がありません。次の一覧（.sfk/sfk spec-changes の出力）を本文に貼ってから作り直す。\n%s' "$section"
exit 1
