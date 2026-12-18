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
# 語の中身はまとまりごとに配列（_sfk_pv / _sfk_pr）へ積み、語の終わりで 1 度につなぐ
# （長い語に文字列を足し続けると、そのたびに全体を写して遅くなる）
_sfk_pv=()
_sfk_pr=()
_sfk_pc=0
_sfk_w_on=0
_sfk_w_skip=0
_sfk_re_brace='^\$\{([A-Za-z_][A-Za-z0-9_]*)\}'
_sfk_re_plain='^\$([A-Za-z_][A-Za-z0-9_]*)'

_sfk_flush() {
  if [ "$_sfk_w_on" = 1 ]; then
    if [ "$_sfk_w_skip" = 1 ]; then
      _sfk_w_skip=0
    else
      local IFS=''
      [ "$_sfk_pc" -gt 0 ] || _sfk_add '' ''
      SFK_ARGV_VAL+=("${_sfk_pv[*]}")
      SFK_ARGV_RAW+=("${_sfk_pr[*]}")
    fi
  fi
  _sfk_pv=()
  _sfk_pr=()
  _sfk_pc=0
  _sfk_w_on=0
}

# 長い本文でも遅くならないよう、文字列は削らずに読む位置（_sfk_i）を進め、
# 特別な文字が出るまでのまとまりごとに読む。正規表現は位置から先の決まった長さ（_sfk_win）だけにかける。
# 読むあいだはロケールを C にして 1 バイトを 1 文字として扱う（不正な UTF-8 のバイトでも必ず読み進める）。
_sfk_win=512
_sfk_bufsz=8192

# _sfk_i の位置から _sfk_win 文字を _sfk_w に入れる。
# 長い文字列から毎回切り出したり長さを数えたりすると遅いので、切り出しは手元の小さな写し（_sfk_buf）から行う
_sfk_peek() {
  local off=$((_sfk_i - _sfk_buf_at))
  if [ "$off" -lt 0 ] || { [ $((off + _sfk_win)) -gt "$_sfk_buf_n" ] && [ $((_sfk_buf_at + _sfk_buf_n)) -lt "$_sfk_n" ]; }; then
    _sfk_buf_at=$_sfk_i
    _sfk_buf=${_sfk_s:_sfk_i:_sfk_bufsz}
    _sfk_buf_n=${#_sfk_buf}
    off=0
  fi
  _sfk_w=${_sfk_buf:off:_sfk_win}
}
_sfk_re_urun=$'^[^ \t\n;|&<>\'"\\\\$~]+'
_sfk_re_drun=$'^[^"\\\\$]+'
_sfk_re_prun='^[^()]+'

_sfk_add() {
  _sfk_pv[_sfk_pc]=$1
  _sfk_pr[_sfk_pc]=$2
  _sfk_pc=$((_sfk_pc + 1))
}

# _sfk_i の位置の $ を読む。$NAME / ${NAME} は展開し、$( ... ) は実行せず文字のまま足す
_sfk_dollar() {
  local name depth=0 chunk w st
  _sfk_peek; w=$_sfk_w
  # 変数名が読む幅に収まらないときだけ、残り全体にかけ直す
  if [[ $w =~ $_sfk_re_plain ]] && [ "${#BASH_REMATCH[0]}" -ge "${#w}" ]; then
    w=${_sfk_s:_sfk_i}
  fi
  if [[ $w =~ $_sfk_re_brace ]] || [[ $w =~ $_sfk_re_plain ]]; then
    name=${BASH_REMATCH[1]}
    _sfk_add "${!name-}" "${BASH_REMATCH[0]}"
    _sfk_i=$((_sfk_i + ${#BASH_REMATCH[0]}))
    return 0
  fi
  if [ "${w:0:2}" = '$(' ]; then
    # 中身はまとめて最後に 1 度だけ足す（まとまりごとに足すと、長い本文で遅くなる）
    st=$_sfk_i
    _sfk_i=$((_sfk_i + 1))
    while [ "$_sfk_i" -lt "$_sfk_n" ]; do
      _sfk_peek; w=$_sfk_w
      if [[ $w =~ $_sfk_re_prun ]]; then
        chunk=${BASH_REMATCH[0]}
      else
        chunk=${w:0:1}
        if [ "$chunk" = '(' ]; then
          depth=$((depth + 1))
        elif [ "$chunk" = ')' ]; then
          depth=$((depth - 1))
        fi
      fi
      _sfk_i=$((_sfk_i + ${#chunk}))
      [ "$depth" -le 0 ] && [ "$chunk" = ')' ] && break
    done
    chunk=${_sfk_s:st:$((_sfk_i - st))}
    _sfk_add "$chunk" "$chunk"
    return 0
  fi
  _sfk_add '$' '$'
  _sfk_i=$((_sfk_i + 1))
}

# _sfk_i の位置から、次の ' の手前までを _sfk_seg に入れ、_sfk_i を ' の次へ進める（無ければ終わりまで）
_sfk_squote_seg() {
  local w part
  _sfk_seg=''
  while [ "$_sfk_i" -lt "$_sfk_n" ]; do
    _sfk_peek; w=$_sfk_w
    if [[ $w == *"'"* ]]; then
      part=${w%%"'"*}
      _sfk_seg="${_sfk_seg}${part}"
      _sfk_i=$((_sfk_i + ${#part} + 1))
      return 0
    fi
    _sfk_seg="${_sfk_seg}${w}"
    _sfk_i=$((_sfk_i + ${#w}))
  done
}

sfk_split_args() {
  local LC_ALL=C
  local c nx w start
  _sfk_s="${1:-}"
  _sfk_n=${#_sfk_s}
  _sfk_i=0
  _sfk_buf=''
  _sfk_buf_at=0
  _sfk_buf_n=0
  SFK_ARGV_VAL=()
  SFK_ARGV_RAW=()
  _sfk_pv=()
  _sfk_pr=()
  _sfk_pc=0
  _sfk_w_on=0
  _sfk_w_skip=0
  while [ "$_sfk_i" -lt "$_sfk_n" ]; do
    start=$_sfk_i
    _sfk_peek; w=$_sfk_w
    if [[ $w =~ $_sfk_re_urun ]]; then
      _sfk_w_on=1
      _sfk_add "${BASH_REMATCH[0]}" "${BASH_REMATCH[0]}"
      _sfk_i=$((_sfk_i + ${#BASH_REMATCH[0]}))
      continue
    fi
    c=${w:0:1}
    nx=${w:1:1}
    case "$c" in
      ' '|$'\t')
        _sfk_flush
        _sfk_i=$((_sfk_i + 1))
        ;;
      ';'|'|'|'&'|$'\n')
        break
        ;;
      '<'|'>')
        _sfk_flush
        while [ "$_sfk_i" -lt "$_sfk_n" ]; do
          _sfk_peek
          case "${_sfk_w:0:1}" in
            '<'|'>'|'&') _sfk_i=$((_sfk_i + 1)) ;;
            *) break ;;
          esac
        done
        _sfk_w_skip=1
        ;;
      "'")
        _sfk_w_on=1
        _sfk_i=$((_sfk_i + 1))
        _sfk_squote_seg
        _sfk_add "$_sfk_seg" "'${_sfk_seg}'"
        ;;
      '"')
        _sfk_w_on=1
        _sfk_add '' '"'
        _sfk_i=$((_sfk_i + 1))
        while [ "$_sfk_i" -lt "$_sfk_n" ]; do
          _sfk_peek; w=$_sfk_w
          if [[ $w =~ $_sfk_re_drun ]]; then
            _sfk_add "${BASH_REMATCH[0]}" "${BASH_REMATCH[0]}"
            _sfk_i=$((_sfk_i + ${#BASH_REMATCH[0]}))
            continue
          fi
          c=${w:0:1}
          if [ "$c" = '"' ]; then
            _sfk_add '' '"'
            _sfk_i=$((_sfk_i + 1))
            break
          elif [ "$c" = '\' ]; then
            nx=${w:1:1}
            case "$nx" in
              '$'|'`'|'"'|'\')
                _sfk_add "$nx" "\\${nx}"
                _sfk_i=$((_sfk_i + 2))
                ;;
              $'\n')
                _sfk_i=$((_sfk_i + 2))
                ;;
              *)
                _sfk_add '\' '\'
                _sfk_i=$((_sfk_i + 1))
                ;;
            esac
          elif [ "$c" = '$' ]; then
            _sfk_dollar
          else
            # どのまとまりにも当たらない文字は、そのまま 1 文字足して進める
            _sfk_add "$c" "$c"
            _sfk_i=$((_sfk_i + 1))
          fi
        done
        ;;
      '\')
        if [ -n "$nx" ] && [ "$nx" != $'\n' ]; then
          _sfk_w_on=1
          _sfk_add "$nx" "\\${nx}"
        fi
        _sfk_i=$((_sfk_i + 2))
        ;;
      '$')
        _sfk_w_on=1
        _sfk_dollar
        ;;
      '~')
        if [ "$_sfk_w_on" = 0 ] && case "$nx" in ''|'/'|' '|$'\t'|';'|'|'|'&'|$'\n'|'<'|'>') true ;; *) false ;; esac; then
          _sfk_add "${HOME:-}" '~'
        else
          _sfk_add '~' '~'
        fi
        _sfk_w_on=1
        _sfk_i=$((_sfk_i + 1))
        ;;
      *)
        # どの分岐にも当たらない文字は、1 文字を語に足して読み進める
        _sfk_w_on=1
        _sfk_add "$c" "$c"
        _sfk_i=$((_sfk_i + 1))
        ;;
    esac
    # 読む位置が進まなかったときは 1 文字進め、ループが必ず終わるようにする
    [ "$_sfk_i" -le "$start" ] && _sfk_i=$((start + 1))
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

# 本文は、コマンドの中（--body やヒアドキュメント）か、--body-file / -F のファイルにある
text="$command"
# 本文を読めないときはここで止めるので、版の行の警告まで進むのは本文を読めたとき（または標準入力）だけ
body_readable=1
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
base=${base_arg:-$default_base}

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
