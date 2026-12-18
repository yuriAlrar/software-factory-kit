#!/bin/bash
# コミットのコマンド実行前の共通ガード（#62）。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
#
# 前処理したコマンドに「git の語」と「commit を含む語」の両方があれば、決まった形の
# `.sfk/sfk commit -F <ファイル>` のほかは止める。git commit の引数は読み分けない。
# フックを通すことは `.sfk/sfk commit` の中で確かめる。
set -u

export LC_ALL=C

command="${1:-}"

# 照合の前処理（2 つの形で見る。どちらかで「git の語 + commit を含む語」がそろえば、コミットのコマンド）
#   形 A: 行の継続（バックスラッシュ + 改行）を除き、残りのバックスラッシュ・'・" を除く
#   形 B: 行の継続を除かず、バックスラッシュ・'・" だけを除く（改行は語の区切りのまま残る）
# bash は `echo x\\⏎git commit` や `# dir\⏎git commit` の改行を継続と読まない。形 A だけでは `xgit`・`dirgit` と読んで通るため、形 B でも見る。
# 入力の長さに対して線形に済むよう、bash の全置換ではなく sed と tr の各 1 回で行う（hook の制限時間内に収めるため）。
pre_a=$(printf '%s' "$command" | sed -e ':a' -e '/\\$/{$!N;s/\\\n//;ta' -e '}' | tr -d "\\\\'\"")
pre_b=$(printf '%s' "$command" | tr -d "\\\\'\"")

# git の語: すぐ前が英数字・_・.・- でなく、すぐ後が英数字・_・. でない（大文字小文字を問わない）
# commit を含む語: commit の並び（前後の文字は問わない）
git_re='(^|[^A-Za-z0-9_.-])git([^A-Za-z0-9_.]|$)'
pre=""
if grep -Eiq "$git_re" <<<"$pre_a" && grep -Eiq 'commit' <<<"$pre_a"; then
  pre="$pre_a"
elif grep -Eiq "$git_re" <<<"$pre_b" && grep -Eiq 'commit' <<<"$pre_b"; then
  pre="$pre_b"
else
  exit 0
fi

# 決まった形: 前後の空白を除いた全体が許可文字だけで、半角空白で分けるとちょうど 4 語。
# 決まった形は短いので、長いコマンドは形を確かめず止める側に倒す（入力の長さに時間を左右されないため）。
if [ "${#command}" -le 4096 ]; then
  trimmed="$command"
  while :; do
    case "$trimmed" in
      ' '* | $'\t'* | $'\n'*) trimmed="${trimmed#?}" ;;
      *) break ;;
    esac
  done
  while :; do
    case "$trimmed" in
      *' ' | *$'\t' | *$'\n') trimmed="${trimmed%?}" ;;
      *) break ;;
    esac
  done

  allowed_re='^[-A-Za-z0-9_./=:,@%+ ]+$'
  if [[ "$trimmed" =~ $allowed_re ]]; then
    IFS=' ' read -r -a words <<<"$trimmed"
    if [ "${#words[@]}" -eq 4 ] \
      && { [ "${words[0]}" = ".sfk/sfk" ] || [ "${words[0]}" = "./.sfk/sfk" ]; } \
      && [ "${words[1]}" = "commit" ] \
      && [ "${words[2]}" = "-F" ] \
      && [ "${words[3]:0:1}" != "-" ]; then
      exit 0
    fi
  fi
fi

# 当たった語: 前処理したコマンドを空白・タブ・改行・CR で分けた語のうち、最初に commit を含む語（外部コマンド 2 回で取り出す）
hit=$(printf '%s' "$pre" | tr ' \t\r' '\n\n\n' | grep -i -m1 'commit')

printf '%s\n' "このコマンドは \`git\` と \`${hit}\` を含むため止めた。"
printf '%s\n' "- コミットは \`.sfk/sfk commit -F <ファイル>\` を単独で流す。メッセージはファイルに書き（Write ツールなど）、\`git add\` などの前後のコマンドは別に流す。"
printf '%s\n' "- worktree では、その worktree の中で \`.sfk/sfk commit -F <ファイル>\` を流す（\`git -C\` は使わない）。"
printf '%s\n' "- このコマンド全体を流していない。前の手順も流し直す。"
printf '%s\n' "- コードや文書の中の文字列を探すときは、Grep ツール（AGY は検索ツール）を使う。git の履歴を語で探すときは、語に commit を含めない。"
printf '%s\n' "- 名前やパスに commit を含むファイルを git のコマンドに渡すときは、上のディレクトリを指定する。"
printf '%s' "- issue・PR の題やコマンドの引数に \`git\` と commit の語を並べない。本文はファイルに書いて \`--body-file\` で渡す。"
exit 1
