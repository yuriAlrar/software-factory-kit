#!/bin/bash
# フック共通ユーティリティ（.sfk/config.json 読み取り・node/nvm 解決・issue 番号抽出）

# PR の本文に版の行が無いときの警告の文言（scripts/policy/lib.mjs の VERSION_LINE_WARNING と同じ。#73）
SFK_VERSION_LINE_WARNING='PR の本文に sfk の版の行がありません。本文に「sfk: <.sfk/sfk version の出力>」の行を書く。'

sfk_ensure_node() {
  if command -v node >/dev/null 2>&1; then
    return 0
  fi
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    set +u
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
    nvm use >/dev/null 2>&1
    set -u
  fi
  command -v node >/dev/null 2>&1
}

sfk_config_get() {
  local expr="$1"
  local fallback="${2:-}"
  local cfg="${SFK_PROJECT_ROOT:-.}/.sfk/config.json"
  if [ -f "$cfg" ] && command -v jq >/dev/null 2>&1; then
    local val
    val=$(jq -r "($expr) | select(. != null)" "$cfg" 2>/dev/null)
    if [ -n "$val" ]; then
      printf '%s' "$val"
      return 0
    fi
  fi
  printf '%s' "$fallback"
}

sfk_extract_issue_number() {
  local branch="$1"
  local pattern
  pattern=$(sfk_config_get '.git.issueBranch' '^feature/issue([0-9]+)$')
  # JS 正規表現の \d を POSIX ERE の [0-9] に変換
  local ere
  ere=$(printf '%s' "$pattern" | sed 's/\\d/[0-9]/g')
  printf '%s' "$branch" | sed -nE "s#${ere}#\1#p"
}

# 引数 $1: フック入力 JSON から取った cwd（空でもよい）。
# cwd が存在するディレクトリならその git トップレベル（worktree 自身のルート）を返す。
# cwd が取れない場合のみ既存の SFK_PROJECT_ROOT / CLAUDE_PROJECT_DIR を予備として使う。
sfk_resolve_hook_root() {
  local hook_cwd="${1:-}"
  if [ -n "$hook_cwd" ] && [ -d "$hook_cwd" ]; then
    local top
    top=$(git -C "$hook_cwd" rev-parse --show-toplevel 2>/dev/null || true)
    if [ -n "$top" ] && [ -d "$top" ]; then
      printf '%s' "$top"
      return 0
    fi
    (cd "$hook_cwd" && pwd -P)
    return 0
  fi
  printf '%s' "${SFK_PROJECT_ROOT:-${CLAUDE_PROJECT_DIR:-.}}"
}

# コマンド文字列内の `git -C <dir>` または `cd <dir> && ...` から判定先リポジトリルートを解決する。
# 引数 $1: コマンド文字列、$2: 基準ディレクトリ（既定 SFK_HOOK_CWD または SFK_PROJECT_ROOT）
sfk_resolve_command_dir() {
  local cmd="${1:-}"
  local base="${2:-${SFK_HOOK_CWD:-${SFK_PROJECT_ROOT:-.}}}"
  local target=""

  # 1. git -C <dir> を優先的に拾う（引用符・裸パス対応）
  target=$(printf '%s' "$cmd" | sed -nE 's/.*(^|[^[:alnum:]_-])git[[:space:]]+-C[[:space:]]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:];|&]+)).*/\3\4\5/p' | head -1)

  # 2. 無ければコマンド中の cd <dir>（&& や ; の手前）を拾う
  if [ -z "$target" ]; then
    target=$(printf '%s' "$cmd" | sed -nE 's/.*(^|[[:space:];&|])cd[[:space:]]+("([^"]+)"|'"'"'([^'"'"']+)'"'"'|([^[:space:];|&]+))([[:space:]]*(&&|;|$)).*/\3\4\5/p' | head -1)
  fi

  if [ -n "$target" ] && [ "$target" != "-" ]; then
    case "$target" in
      "~") target="$HOME" ;;
      "~/"*) target="${HOME}/${target#~/}" ;;
      /*) ;;
      *) target="${base}/${target}" ;;
    esac
    if [ -d "$target" ]; then
      sfk_resolve_hook_root "$target"
      return 0
    fi
  fi

  sfk_resolve_hook_root "$base"
}

# 引数 $1: ファイルパス。リポジトリ直下からの相対パスを stdout に出力する。
# カレントディレクトリをリポジトリルートにしてから呼ぶ。
# リポジトリ外の絶対パスなら 1 を返す（symlink 下でも一致するよう物理・論理パスの両方で照らす）。
sfk_relative_path() {
  local file="$1"
  local root_p root_l
  root_p=$(pwd -P)
  root_l=$(pwd -L)
  case "$file" in
    "$root_p"/*) printf '%s' "${file#"$root_p"/}"; return 0 ;;
    "$root_l"/*) printf '%s' "${file#"$root_l"/}"; return 0 ;;
    /*)
      # macOS の /var -> /private/var や symlink 下の絶対パスを物理パスへ解決して再照合する
      local dir="$file" tail="" base="" phys_dir="" phys_file=""
      while [ "$dir" != "/" ] && [ "$dir" != "." ] && [ ! -d "$dir" ]; do
        base=$(basename "$dir")
        if [ -z "$tail" ]; then
          tail="$base"
        else
          tail="${base}/${tail}"
        fi
        dir=$(dirname "$dir")
      done
      if [ -d "$dir" ]; then
        phys_dir=$(cd "$dir" 2>/dev/null && pwd -P || true)
        if [ -n "$phys_dir" ]; then
          phys_file="${phys_dir%/}${tail:+/${tail}}"
          case "$phys_file" in
            "$root_p"/*) printf '%s' "${phys_file#"$root_p"/}"; return 0 ;;
          esac
        fi
      fi
      return 1
      ;;
    *) printf '%s' "${file#./}"; return 0 ;;
  esac
}

# 引数 $1: jq 式。.sfk/config.json にそのキーが存在する（null でない）なら 0 を返す。
sfk_config_has() {
  local expr="$1"
  local cfg="${SFK_PROJECT_ROOT:-.}/.sfk/config.json"
  [ -f "$cfg" ] || return 1
  command -v jq >/dev/null 2>&1 || return 1
  jq -e "($expr) != null" "$cfg" >/dev/null 2>&1
}

# 引数 $1: jq 式。.sfk/config.json の文字列配列を 1 行 1 要素で出力する（無ければ無出力）。
# 式の値が配列でないとき（オブジェクト・文字列など）は 0 件として扱う。
sfk_config_list() {
  local expr="$1"
  local cfg="${SFK_PROJECT_ROOT:-.}/.sfk/config.json"
  [ -f "$cfg" ] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  jq -r "(($expr) | if type == \"array\" then . else [] end)[] | select(type == \"string\" and . != \"\")" "$cfg" 2>/dev/null || true
}

# sfk が管理するファイル（ハーネスのシムと自動同期ファイル）の既定の保護パス。
# .sfk/config.json（PJ 固有設定）および .sfk/.last-passed-tests（pre-commit キャッシュ）は除外し、編集を許可する。
# .sfk/config.json の policy.protectedPaths に書いた要素はこの一覧に追加される（置き換えない）。
sfk_default_protected_paths() {
  cat <<'EOF'
.sfk/kit/
.sfk/.cache/
.sfk/.githooks/
.sfk/sync.sh
.sfk/run-hook.sh
.sfk/sfk
.sfk/.manifest
.sfk/.last-deploy
.githooks/
.git/hooks/
.agents/
.worktreeinclude
orca.yaml
.vscode/tasks.json
.claude/settings.json
.claude/settings.local.json
.claude/CLAUDE.md
.claude/agents/
.claude/skills/harness-issues/
.github/workflows/sfk-policy.yml
EOF
}

# 引数 $1: 相対パス、$2: 改行区切りのパス一覧。
# 末尾が / の要素はディレクトリ前方一致、それ以外は完全一致またはその配下として照らす。
# 一致した要素を stdout に出力して 0、一致しなければ 1 を返す。
sfk_path_in_list() {
  local relative="$1"
  local list="$2"
  [ -z "$list" ] && return 1
  local entry
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    entry=$(sfk_normalize_entry "$entry")
    case "$entry" in
      */)
        if [ "$relative" != "${relative#"$entry"}" ]; then
          printf '%s' "$entry"
          return 0
        fi
        ;;
      *)
        if [ "$relative" = "$entry" ] || [ "$relative" != "${relative#"$entry"/}" ]; then
          printf '%s' "$entry"
          return 0
        fi
        ;;
    esac
  done <<< "$list"
  return 1
}

# 要素の先頭の ./ を（繰り返しあれば全部）取り除いた文字列を出力する。末尾の / は取り除かない。
sfk_normalize_entry() {
  local entry="$1"
  while [ "$entry" != "${entry#./}" ]; do
    entry="${entry#./}"
  done
  printf '%s' "$entry"
}

# 実効の保護パス（既定 + policy.protectedPaths の追加分）を 1 行 1 要素で出力する。
# 例外（protectedPathsAllow）と .sfk/.manifest は含めない（呼び出し側で扱う）。
sfk_effective_protected_paths() {
  sfk_default_protected_paths
  sfk_config_list '.policy.protectedPaths'
}

# 引数 $1: ファイル。sfk が共通フック置き場に置く中継（印の行を含むファイル）なら 0 を返す。
sfk_hook_is_relay() {
  [ -f "$1" ] && grep -Fq 'sfk-hook-relay:' "$1" 2>/dev/null
}

# 引数 $1: ファイル。sfk の中継、または .sfk/run-hook.sh に渡す sfk のフックなら 0 を返す。
sfk_hook_is_sfk() {
  [ -f "$1" ] || return 1
  sfk_hook_is_relay "$1" || grep -Fq '.sfk/run-hook.sh' "$1" 2>/dev/null
}

# 引数 $1: worktree のルート。git が使うフックの置き場を絶対パスで出力する（core.hooksPath を含めて git が決めたもの）。
sfk_git_hooks_dir() {
  local root="$1" p
  p=$(git -C "$root" rev-parse --git-path hooks 2>/dev/null) || return 1
  [ -n "$p" ] || return 1
  case "$p" in
    /*) printf '%s' "$p" ;;
    *) printf '%s' "${root%/}/${p}" ;;
  esac
}

# 引数 $1: worktree のルート。git が使う置き場に、実行できる sfk の commit-msg があれば 0 を返す。
sfk_commit_hook_ok() {
  local dir
  dir=$(sfk_git_hooks_dir "$1") || return 1
  [ -x "${dir}/commit-msg" ] && sfk_hook_is_sfk "${dir}/commit-msg"
}

# init がシムとして置き、PJ にコミットすべきファイルを 1 行 1 件で出力する（#5）。
# 一覧は scripts/upgrade-templates.mjs が置くもの（シム・JSON 設定・無ければ補完するテンプレート・.gitignore）と
# sync/init.sh が作る .sfk/config.json に合わせる。自動同期のもの（.sfk/kit/・.sfk/.githooks/・.worktreeinclude など）は含めない。
sfk_committed_shim_paths() {
  printf '%s\n' \
    .sfk/config.json \
    .sfk/sfk \
    .sfk/sync.sh \
    .sfk/run-hook.sh \
    .claude/settings.json \
    .agents/hooks.json \
    .agents/skills.json \
    .vscode/tasks.json \
    orca.yaml \
    .github/ISSUE_TEMPLATE/feature.yml \
    .github/workflows/sfk-policy.yml \
    docs/agents/issue-tracker.md \
    docs/agents/domain.md \
    .gitignore
}

# git を、パスの指定の解釈と位置を変える環境変数を外して実行する（#5）。
# GIT_GLOB_PATHSPECS などが親から渡っていると、--literal-pathspecs とぶつかって失敗したり、パスが別の意味になったりするため。
sfk_git_plain() {
  (
    unset GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS \
      GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX GIT_NAMESPACE
    exec git "$@"
  )
}

# 引数 $1: ディレクトリ。git を使わずに、そこか、その上のディレクトリに .git（ディレクトリでもファイルでもよい）があれば 0 を返す（#5）。
# git が失敗する状態（safe.directory での拒否・壊れた HEAD など）でも「リポジトリの中」と判断できるようにするため。
sfk_inside_git_dir_tree() {
  local d
  d=$(cd "$1" 2>/dev/null && pwd -P) || return 1
  while :; do
    [ -e "${d}/.git" ] && return 0
    [ "$d" = "/" ] && return 1
    d=$(dirname "$d")
  done
}

# 引数 $1: PJ のルート。sfk_committed_shim_paths のうち、ルートにあるのに git が追跡していないもの（git ls-files に出ない）を
# 1 行 1 件「<種類>\t<パス>」で出力する（#5）。種類は次のどちらか。無いファイルは数えない（有無は doctor のほかの項目が見る）。
#   UNTRACKED: 追跡しておらず、.gitignore でも外れていない（コミットすべきもの）
#   IGNORED:   追跡しておらず、.gitignore で外れている（PJ がわざと外しているかもしれないもの）
# 戻り値: 0 = 確かめた（出力が空なら全部追跡している）、1 = git のリポジトリでない（確かめない）、
#         2 = リポジトリの中なのに git が無い・失敗して確かめられなかった（「未追跡なし」とは区別する）
# 「リポジトリの中か」は git を使わずに .git の有無で決める（sfk_inside_git_dir_tree）。
# リポジトリの中で rev-parse・ls-files・check-ignore のどれかが失敗したら 2 にする。
sfk_shim_tracking_status() {
  local root="${1:-${SFK_PROJECT_ROOT:-.}}" rel tracked ignored rc
  sfk_inside_git_dir_tree "$root" || return 1
  command -v git >/dev/null 2>&1 || return 2
  sfk_git_plain -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 2
  local -a present=() untracked=()
  while IFS= read -r rel; do
    [ -e "${root}/${rel}" ] && present+=("$rel")
  done < <(sfk_committed_shim_paths)
  [ "${#present[@]}" -gt 0 ] || return 0
  # ls-files の出力は -C のディレクトリからの相対（ルートがリポジトリのサブディレクトリでも rel とそろう）
  tracked=$(sfk_git_plain --literal-pathspecs -C "$root" ls-files -- "${present[@]}" 2>/dev/null) || return 2
  for rel in "${present[@]}"; do
    printf '%s\n' "$tracked" | grep -Fxq -- "$rel" || untracked+=("$rel")
  done
  [ "${#untracked[@]}" -gt 0 ] || return 0
  # check-ignore の終了コード: 0 = 外れているものがある、1 = 無い、それ以外 = 失敗
  rc=0
  ignored=$(sfk_git_plain -C "$root" check-ignore -- "${untracked[@]}" 2>/dev/null) || rc=$?
  [ "$rc" -le 1 ] || return 2
  for rel in "${untracked[@]}"; do
    if printf '%s\n' "$ignored" | grep -Fxq -- "$rel"; then
      printf 'IGNORED\t%s\n' "$rel"
    else
      printf 'UNTRACKED\t%s\n' "$rel"
    fi
  done
  return 0
}

# 引数 $1 以降: パス。コミットするための git add のコマンドを 1 行で出力する。
sfk_git_add_command() {
  local p
  printf 'git add --'
  for p in "$@"; do
    printf ' %q' "$p"
  done
  printf '\n'
}
