#!/bin/bash
# エージェント向けのコミット（.sfk/sfk commit -F <ファイル>）の本体。bin/sfk から source して使う。
# 引数は -F <ファイル> だけを受け付け、.sfk/.githooks のフックを必ず通して git commit を流す。
# 引数の拒否・フック欠落は終了コード 2（git は呼ばない）。git の終了コードはそのまま返す。
# 必要な変数: PROJECT_ROOT（プロジェクトのルート。.sfk/sfk が置かれた .sfk の親）

sfk_commit_reject() {
  printf '%s\n' "[sfk commit] $1" >&2
  if [ -n "${2:-}" ]; then printf '%s\n' "$2" >&2; fi
  exit 2
}

sfk_commit_cmd() {
  local usage_msg="使い方: .sfk/sfk commit -F <ファイル>"
  local invoke_dir="$PWD"
  local file="" have_f=0 a

  if [ "$#" -eq 0 ]; then
    sfk_commit_reject "引数がありません。" "$usage_msg"
  fi

  while [ "$#" -gt 0 ]; do
    a="$1"
    shift
    case "$a" in
      -F)
        if [ "$have_f" -eq 1 ]; then
          sfk_commit_reject "-F は 1 回だけ指定できます。" "$usage_msg"
        fi
        if [ "$#" -eq 0 ]; then
          sfk_commit_reject "-F にファイルが指定されていません。" "$usage_msg"
        fi
        have_f=1
        file="$1"
        shift
        ;;
      -m | --message | --message=* | -m*)
        sfk_commit_reject "メッセージの直接指定（${a}）は受け付けません。" "メッセージはファイルに書き（Write ツールなど）、-F <ファイル> で渡す。"
        ;;
      -a | --all | -a*)
        sfk_commit_reject "${a} は受け付けません。" "先に git add を別に流してから、.sfk/sfk commit -F <ファイル> を流す。"
        ;;
      --amend)
        sfk_commit_reject "--amend は受け付けません。" "直前のコミットは書き換えない。直しは新しいコミットで足す。書き換えが要るときはユーザーに頼む。"
        ;;
      -n | --no-verify | -n*)
        sfk_commit_reject "${a} は受け付けません。" "フックは飛ばせない。コミットの決まりに当たったときは、出た理由に沿って直すか、例外の印（No-Issue: / Spec-Unchanged: と理由）をメッセージに書く。"
        ;;
      -C | -C*)
        sfk_commit_reject "-C（ディレクトリの指定）は受け付けません。" "worktree の中で .sfk/sfk commit -F <ファイル> を流す。"
        ;;
      -*)
        sfk_commit_reject "${a} は受け付けません。" "sfk commit は -F <ファイル> だけを受け付ける。"
        ;;
      *)
        sfk_commit_reject "パスの指定（${a}）は受け付けません。" "先に git add を別に流してから、.sfk/sfk commit -F <ファイル> を流す。"
        ;;
    esac
  done

  if [ "$have_f" -ne 1 ]; then
    sfk_commit_reject "-F が指定されていません。" "$usage_msg"
  fi
  if [ "$file" = "-" ]; then
    sfk_commit_reject "標準入力（-F -）は受け付けません。" "メッセージはファイルに書く（Write ツールなど）。"
  fi

  local abs_file
  case "$file" in
    /*) abs_file="$file" ;;
    *) abs_file="${invoke_dir%/}/$file" ;;
  esac
  if [ ! -e "$abs_file" ]; then
    sfk_commit_reject "メッセージのファイルがありません: ${file}"
  fi
  if [ ! -f "$abs_file" ]; then
    sfk_commit_reject "メッセージのファイルが普通のファイルではありません: ${file}"
  fi
  if [ ! -r "$abs_file" ]; then
    sfk_commit_reject "メッセージのファイルを読めません: ${file}"
  fi

  local hooks_dir="${PROJECT_ROOT}/.sfk/.githooks" h
  for h in pre-commit commit-msg; do
    if [ ! -f "${hooks_dir}/${h}" ] || [ ! -x "${hooks_dir}/${h}" ]; then
      printf '%s\n' "[sfk commit] 実行できるフックがありません（無い、または実行権限がありません）: ${hooks_dir}/${h}" >&2
      printf '%s\n' "./.sfk/sfk update を流してからコミットし直す。" >&2
      exit 2
    fi
  done

  # フックの置き場を固定するため、別の置き場や設定を指しうる環境変数を外してから git を呼ぶ
  local n
  for n in $(compgen -e); do
    case "$n" in
      GIT_CONFIG* | GIT_DIR | GIT_WORK_TREE | GIT_COMMON_DIR | GIT_INDEX_FILE | GIT_PREFIX) unset "$n" ;;
    esac
  done
  cd "$PROJECT_ROOT" || exit 1
  exec git -c "core.hooksPath=${hooks_dir}" commit -F "$abs_file"
}
