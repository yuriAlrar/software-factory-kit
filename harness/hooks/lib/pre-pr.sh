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

# 引数 $1: パスの文字列。$NAME / ${NAME} をフックの環境の値で置き換えて stdout に出す（eval は使わない）。
# 未設定の変数は空になる（シェルと同じ）。$( ) などほかの展開は行わない。
sfk_expand_path_vars() {
  local s="${1:-}" out='' name
  local re_brace='^\$\{([A-Za-z_][A-Za-z0-9_]*)\}(.*)$'
  local re_plain='^\$([A-Za-z_][A-Za-z0-9_]*)(.*)$'
  while [ -n "$s" ]; do
    if [ "${s:0:1}" = '$' ]; then
      if [[ $s =~ $re_brace ]] || [[ $s =~ $re_plain ]]; then
        name=${BASH_REMATCH[1]}
        out="${out}${!name-}"
        s=${BASH_REMATCH[2]}
        continue
      fi
    fi
    out="${out}${s:0:1}"
    s=${s:1}
  done
  printf '%s' "$out"
}

# 本文は、コマンドの中（--body やヒアドキュメント）か、--body-file / -F のファイルにある
text="$command"
# --body-file / -F は、gh pr create より後ろの最初のものを見る（前の別コマンドの -F や本文中の語を拾わない）
re_create='(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+create(.*)$'
re_body_file='(^|[[:space:]])(--body-file|-F)([[:space:]]+|=)("([^"]*)"|'"'"'([^'"'"']*)'"'"'|([^[:space:];|&<>()]+))'
body_file_raw=''
body_file=''
if [[ $command =~ $re_create ]]; then
  create_args=${BASH_REMATCH[2]}
  if [[ $create_args =~ $re_body_file ]]; then
    if [ -n "${BASH_REMATCH[5]}" ]; then
      # "..." の中: 変数は展開し、~ は展開しない（シェルと同じ）
      body_file_raw="\"${BASH_REMATCH[5]}\""
      body_file=$(sfk_expand_path_vars "${BASH_REMATCH[5]}")
    elif [ -n "${BASH_REMATCH[6]}" ]; then
      # '...' の中: 何も展開しない（シェルと同じ）
      body_file_raw="'${BASH_REMATCH[6]}'"
      body_file=${BASH_REMATCH[6]}
    else
      # 引用符なし: 先頭の ~ / ~/ と変数を展開する
      body_file_raw=${BASH_REMATCH[7]}
      body_file=$body_file_raw
      case "$body_file" in
        "~") body_file="${HOME:-}" ;;
        "~/"*) body_file="${HOME:-}/${body_file#\~/}" ;;
      esac
      body_file=$(sfk_expand_path_vars "$body_file")
    fi
  fi
fi

# 「-」は標準入力（ヒアドキュメントなど）なので、本文はコマンドの中にある
if [ -n "$body_file_raw" ] && [ "$body_file" != "-" ]; then
  body_path=''
  if [ -n "$body_file" ] && [ -f "$body_file" ] && [ -r "$body_file" ]; then
    body_path="$body_file"
  elif [ -n "$body_file" ] && [ "${body_file#/}" = "$body_file" ] \
    && [ -f "${orig_cwd}/${body_file}" ] && [ -r "${orig_cwd}/${body_file}" ]; then
    body_path="${orig_cwd}/${body_file}"
  fi
  if [ -z "$body_path" ]; then
    shown="$body_file_raw"
    [ "$body_file" != "$body_file_raw" ] && shown="${body_file_raw}（展開後: ${body_file}）"
    printf '%s' "PR の本文のファイル ${shown} を読めません。--body-file のパスにファイルがあるか確かめてから作り直す。"
    exit 1
  fi
  text="$text
$(cat "$body_path")"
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
