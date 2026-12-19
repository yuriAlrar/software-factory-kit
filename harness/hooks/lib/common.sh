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

# 書き込みガード（guard-sfk-write.sh・guard-command.mjs）と同じ実効の保護パスを 1 行 1 要素で出力する:
# 既定 + policy.protectedPaths の追加分 + .sfk/.manifest に記録された同期ファイル。
# 例外（protectedPathsAllow）は含めたまま返す（呼び出し側で外す）。
sfk_guarded_paths() {
  sfk_effective_protected_paths
  local manifest="${SFK_PROJECT_ROOT:-.}/.sfk/.manifest" line
  [ -f "$manifest" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    # guard-command.mjs と同じく前後の空白を外し、空行は飛ばす
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [ -n "$line" ] && printf '%s\n' "$line"
  done < "$manifest"
  return 0
}

# 引数 $1: worktree のルート。保護パス（sfk_guarded_paths − policy.protectedPathsAllow）のうち、
# 追跡しているファイルの未コミットの差分（変更・削除・名前の変更。ステージ済みも含む）があるパスを 1 行 1 件で出力する。
# 追跡されていない新規ファイルは数えない（導入直後や sfk update の直後に、まだコミットしていない新規の同期ファイルで警告しないため）。
# 起点より新しい sfk 同期を持つブランチから issue ブランチを切ると、サンドボックスが保護パスを書き換えさせず
# 前の版が差分で残ることがある（#88）。doctor とセッション開始のフックがこの関数を共有する。
# git status は 1 回だけ呼ぶ。git でない・git が失敗したときは何も出さない（フェイルオープン）。
sfk_protected_dirty_paths() {
  local root="${1:-${SFK_PROJECT_ROOT:-.}}"
  command -v git >/dev/null 2>&1 || return 0
  local protected allowed entry
  protected=$(SFK_PROJECT_ROOT="$root" sfk_guarded_paths)
  allowed=$(SFK_PROJECT_ROOT="$root" sfk_config_list '.policy.protectedPathsAllow')
  local -a specs=()
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    entry=$(sfk_normalize_entry "$entry")
    # リポジトリの外を指す要素は git status をまるごと失敗させるので外す
    case "$entry" in
      ''|/*|..|../*) continue ;;
    esac
    specs+=("$entry")
  done <<< "$protected"
  [ "${#specs[@]}" -gt 0 ] || return 0

  # ルートがリポジトリのサブディレクトリでも、出すパスをルートからの相対にそろえる
  # （--porcelain の出力はトップレベルからの相対。pathspec は -C のディレクトリからの相対）
  local prefix out
  prefix=$(git -C "$root" rev-parse --show-prefix 2>/dev/null) || return 0
  out=$(git --no-optional-locks --literal-pathspecs -C "$root" status --porcelain=v1 -z --untracked-files=no -- "${specs[@]}" 2>/dev/null | tr '\0' '\n') || return 0
  [ -n "$out" ] || return 0

  local line code path skip_next=0
  while IFS= read -r line; do
    if [ "$skip_next" -eq 1 ]; then
      # 名前の変更・複製の元のパス（-z の形では次の要素に来る）
      skip_next=0
      continue
    fi
    [ "${#line}" -gt 3 ] || continue
    code="${line:0:2}"
    path="${line:3}"
    if [ -n "$prefix" ]; then
      case "$path" in
        "$prefix"*) path="${path#"$prefix"}" ;;
        *) continue ;;
      esac
    fi
    case "$code" in
      R*|C*|?R|?C) skip_next=1 ;;
    esac
    if [ -n "$allowed" ] && sfk_path_in_list "$path" "$allowed" >/dev/null; then
      continue
    fi
    printf '%s\n' "$path"
  done <<< "$out"
}

# 引数 $1: worktree のルート。保護パスに未コミットの差分があれば、セッション開始で出す 1 行の警告を出力する（#88）。
# 差分が無ければ何も出さない。並べるパスは 5 件まで。
sfk_protected_dirty_notice() {
  local dirty n list
  dirty=$(sfk_protected_dirty_paths "${1:-}")
  [ -n "$dirty" ] || return 0
  n=$(printf '%s\n' "$dirty" | grep -c .)
  list=$(printf '%s\n' "$dirty" | head -5 | awk 'NR > 1 { printf ", " } { printf "%s", $0 }')
  [ "$n" -gt 5 ] && list="${list} ほか"
  printf '[sfk] 警告: sfk の保護パスに未コミットの差分があります（%s 件: %s）。保護パスなので、人に伝えて「同期の取り込みとしてこのブランチにコミットする」か「起点の版に戻す」かを決めてもらう（詳しくは ./.sfk/sfk doctor）。' "$n" "$list"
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
