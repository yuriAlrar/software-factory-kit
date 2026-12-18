#!/bin/bash
# gh pr create 実行前の共通ガード。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

command="${1:-}"
re_create='(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$)'
[[ $command =~ $re_create ]] || exit 0
# 最初の gh pr create より後ろ（gh pr create 自身の引数が始まるところ）
create_args=${command#*"${BASH_REMATCH[0]}"}

# ---- gh pr create の引数を語に分ける（eval は使わない） ----
# 引用符の外の ; | & 改行で終わる。引用符を外して連結した値を SFK_ARGV_VAL に、
# 元の書き方（変数名のまま）を SFK_ARGV_RAW に入れる。
# 展開するもの: $NAME / ${NAME}（引用符の外と "..." の中。値はフックの環境から）、語の先頭の ~（引用符の外）。
# $( ) は実行せず、そのままの文字として残す。'...' の中は何も展開しない。
# リダイレクト（< > とその行き先）は引数に入れない。
SFK_ARGV_VAL=()
SFK_ARGV_RAW=()
_sfk_w_val=''
_sfk_w_raw=''
_sfk_w_on=0
_sfk_w_skip=0
_sfk_re_brace='^\$\{([A-Za-z_][A-Za-z0-9_]*)\}'
_sfk_re_plain='^\$([A-Za-z_][A-Za-z0-9_]*)'

_sfk_flush() {
  if [ "$_sfk_w_on" = 1 ]; then
    if [ "$_sfk_w_skip" = 1 ]; then
      _sfk_w_skip=0
    else
      SFK_ARGV_VAL+=("$_sfk_w_val")
      SFK_ARGV_RAW+=("$_sfk_w_raw")
    fi
  fi
  _sfk_w_val=''
  _sfk_w_raw=''
  _sfk_w_on=0
}

# 長い本文でも遅くならないよう、1 文字ずつではなく「特別な文字が出るまでのまとまり」ごとに読み進める。
# 読み残しは _sfk_s に入れて、先頭から削っていく。
_sfk_re_urun=$'^[^ \t\n;|&<>\'"\\\\$~]+'
_sfk_re_drun=$'^[^"\\\\$]+'
_sfk_re_prun='^[^()]+'

_sfk_add() {
  _sfk_w_val="${_sfk_w_val}$1"
  _sfk_w_raw="${_sfk_w_raw}$2"
}

# _sfk_s の先頭の $ を読む。$NAME / ${NAME} は展開し、$( ... ) は実行せず文字のまま足す
_sfk_dollar() {
  local name depth=0 chunk
  if [[ $_sfk_s =~ $_sfk_re_brace ]] || [[ $_sfk_s =~ $_sfk_re_plain ]]; then
    name=${BASH_REMATCH[1]}
    _sfk_add "${!name-}" "${BASH_REMATCH[0]}"
    _sfk_s=${_sfk_s:${#BASH_REMATCH[0]}}
    return 0
  fi
  if [ "${_sfk_s:0:2}" = '$(' ]; then
    _sfk_add '$' '$'
    _sfk_s=${_sfk_s:1}
    while [ -n "$_sfk_s" ]; do
      if [[ $_sfk_s =~ $_sfk_re_prun ]]; then
        chunk=${BASH_REMATCH[0]}
      else
        chunk=${_sfk_s:0:1}
        if [ "$chunk" = '(' ]; then
          depth=$((depth + 1))
        else
          depth=$((depth - 1))
        fi
      fi
      _sfk_add "$chunk" "$chunk"
      _sfk_s=${_sfk_s:${#chunk}}
      [ "$depth" -le 0 ] && [ "$chunk" = ')' ] && break
    done
    return 0
  fi
  _sfk_add '$' '$'
  _sfk_s=${_sfk_s:1}
}

sfk_split_args() {
  local c nx seg
  _sfk_s="${1:-}"
  SFK_ARGV_VAL=()
  SFK_ARGV_RAW=()
  _sfk_w_val=''
  _sfk_w_raw=''
  _sfk_w_on=0
  _sfk_w_skip=0
  while [ -n "$_sfk_s" ]; do
    if [[ $_sfk_s =~ $_sfk_re_urun ]]; then
      _sfk_w_on=1
      _sfk_add "${BASH_REMATCH[0]}" "${BASH_REMATCH[0]}"
      _sfk_s=${_sfk_s:${#BASH_REMATCH[0]}}
      continue
    fi
    c=${_sfk_s:0:1}
    case "$c" in
      ' '|$'\t')
        _sfk_flush
        _sfk_s=${_sfk_s:1}
        ;;
      ';'|'|'|'&'|$'\n')
        break
        ;;
      '<'|'>')
        _sfk_flush
        while [ -n "$_sfk_s" ]; do
          case "${_sfk_s:0:1}" in
            '<'|'>'|'&') _sfk_s=${_sfk_s:1} ;;
            *) break ;;
          esac
        done
        _sfk_w_skip=1
        ;;
      "'")
        _sfk_w_on=1
        _sfk_s=${_sfk_s:1}
        if [[ $_sfk_s == *"'"* ]]; then
          seg=${_sfk_s%%"'"*}
          _sfk_s=${_sfk_s:$((${#seg} + 1))}
        else
          seg=$_sfk_s
          _sfk_s=''
        fi
        _sfk_add "$seg" "'${seg}'"
        ;;
      '"')
        _sfk_w_on=1
        _sfk_w_raw="${_sfk_w_raw}\""
        _sfk_s=${_sfk_s:1}
        while [ -n "$_sfk_s" ]; do
          if [[ $_sfk_s =~ $_sfk_re_drun ]]; then
            _sfk_add "${BASH_REMATCH[0]}" "${BASH_REMATCH[0]}"
            _sfk_s=${_sfk_s:${#BASH_REMATCH[0]}}
            continue
          fi
          c=${_sfk_s:0:1}
          if [ "$c" = '"' ]; then
            _sfk_w_raw="${_sfk_w_raw}\""
            _sfk_s=${_sfk_s:1}
            break
          elif [ "$c" = '\' ]; then
            nx=${_sfk_s:1:1}
            case "$nx" in
              '$'|'`'|'"'|'\')
                _sfk_add "$nx" "\\${nx}"
                _sfk_s=${_sfk_s:2}
                ;;
              $'\n')
                _sfk_s=${_sfk_s:2}
                ;;
              *)
                _sfk_add '\' '\'
                _sfk_s=${_sfk_s:1}
                ;;
            esac
          else
            _sfk_dollar
          fi
        done
        ;;
      '\')
        nx=${_sfk_s:1:1}
        if [ -n "$nx" ] && [ "$nx" != $'\n' ]; then
          _sfk_w_on=1
          _sfk_add "$nx" "\\${nx}"
        fi
        _sfk_s=${_sfk_s:2}
        ;;
      '$')
        _sfk_w_on=1
        _sfk_dollar
        ;;
      '~')
        nx=${_sfk_s:1:1}
        if [ "$_sfk_w_on" = 0 ] && case "$nx" in ''|'/'|' '|$'\t'|';'|'|'|'&'|$'\n'|'<'|'>') true ;; *) false ;; esac; then
          _sfk_add "${HOME:-}" '~'
        else
          _sfk_add '~' '~'
        fi
        _sfk_w_on=1
        _sfk_s=${_sfk_s:1}
        ;;
    esac
  done
  _sfk_flush
}

# ---- オプションを読む（gh と同じく、同じオプションが重なったら後ろの値を使う） ----
sfk_split_args "$create_args"
head_arg=''
base_arg=''
body_file_set=0
body_file=''
body_file_raw=''
argc=${#SFK_ARGV_VAL[@]}
k=0
while [ "$k" -lt "$argc" ]; do
  w=${SFK_ARGV_VAL[$k]}
  next_val=''
  next_raw=''
  if [ $((k + 1)) -lt "$argc" ]; then
    next_val=${SFK_ARGV_VAL[$((k + 1))]}
    next_raw=${SFK_ARGV_RAW[$((k + 1))]}
  fi
  case "$w" in
    --)
      break
      ;;
    --body-file=*|-F=*)
      body_file_set=1
      body_file=${w#*=}
      body_file_raw=${SFK_ARGV_RAW[$k]}
      ;;
    --body-file|-F)
      body_file_set=1
      body_file=$next_val
      body_file_raw=$next_raw
      k=$((k + 1))
      ;;
    --head=*|-H=*) head_arg=${w#*=} ;;
    --head|-H)
      head_arg=$next_val
      k=$((k + 1))
      ;;
    --base=*|-B=*) base_arg=${w#*=} ;;
    --base|-B)
      base_arg=$next_val
      k=$((k + 1))
      ;;
    # 値を取るほかのオプション: 値の語をオプションとして読まない
    --assignee|-a|--body|-b|--label|-l|--milestone|-m|--project|-p|--reviewer|-r|--title|-t|--template|-T|--repo|-R|--recover)
      k=$((k + 1))
      ;;
  esac
  k=$((k + 1))
done

orig_cwd="${SFK_HOOK_CWD:-${SFK_PROJECT_ROOT:-.}}"
target_root=$(sfk_resolve_command_dir "$command" "$orig_cwd")
cd "$target_root" || exit 0
export SFK_PROJECT_ROOT="$target_root"

# --head / -H が明示されていれば最優先でブランチ名を使う（owner:branch 形式も対応）
if [ -n "$head_arg" ]; then
  branch="${head_arg#*:}"
else
  branch=$(git symbolic-ref --short -q HEAD 2>/dev/null || true)
fi

issue=$(sfk_extract_issue_number "$branch")
[ -z "$issue" ] && exit 0

# 本文は、コマンドの中（--body やヒアドキュメント）か、--body-file / -F のファイルにある
text="$command"
# 「-」は標準入力（ヒアドキュメントなど）なので、本文はコマンドの中にある
if [ "$body_file_set" = 1 ] && [ "$body_file" != "-" ]; then
  body_path=''
  if [ -n "$body_file" ] && [ -f "$body_file" ] && [ -r "$body_file" ]; then
    body_path="$body_file"
  elif [ -n "$body_file" ] && [ "${body_file#/}" = "$body_file" ] \
    && [ -f "${orig_cwd}/${body_file}" ] && [ -r "${orig_cwd}/${body_file}" ]; then
    body_path="${orig_cwd}/${body_file}"
  fi
  if [ -z "$body_path" ]; then
    # 展開した値（環境変数の中身）は出さず、コマンドに書かれたままのパスを示す
    printf '%s' "PR の本文のファイル ${body_file_raw:-（空）} を読めません。--body-file のパスにファイルがあるか確かめてから作り直す。"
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
base=${base_arg:-$default_base}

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
