#!/bin/bash
# sfk Git 入口の整備（共通フック置き場の中継・core.hooksPath の移行・.worktreeinclude・worktree への写し）
# 使い方: git-entry.sh <project_root> <mode> [--quiet] [--dry-run]
#   mode:
#     hooks    共通フック置き場の中継を置き、sfk の hooksPath を外す（R2・R7）
#     include  .worktreeinclude を作り直す（git 追跡済みなら触れない。R5）
#     copy     作成の合図（SFK_WORKTREE_CREATED=1）のときだけ、リンクされた worktree へ PJ の写す一覧を写す（R6）
#     setup    hooks + include
#     all      hooks + include + copy
#   --dry-run  hooks のみ有効。変更せず、変更が要る項目を stdout に 1 行ずつ出す（relay:<フック名> / hooksPath）
# 環境変数: SFK_WORKTREE_CREATED=1 のとき「作成の合図」による同期として扱う（R6）
# 安全契約: 標準出力には何も出さない（--dry-run を除く）。写したファイルの中身は読まず、出力にも出さない。
# どの失敗も終了コード 0（フェイルオープン）。
set -u

PROJECT_ROOT_ARG="${1:-}"
MODE="${2:-}"
[ "$#" -ge 2 ] && shift 2 || shift "$#"
QUIET=0
DRY_RUN=0
for a in "$@"; do
  case "$a" in
    --quiet|-q) QUIET=1 ;;
    --dry-run) DRY_RUN=1 ;;
  esac
done

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR 2>/dev/null || true

RELAY_MARKER='sfk-hook-relay:'
PJ_COMMENT='# --- プロジェクト固有（.sfk/config.json の worktree.include）---'

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
KIT_DIR=$(cd "$SCRIPT_DIR/.." && pwd -P)

# git 管理下かの判定（sfk_git_tracked。#69 R2）。読めないときは何もしない（フェイルオープン）
# shellcheck source=sync/git-tracked.sh
. "${SCRIPT_DIR}/git-tracked.sh" 2>/dev/null || exit 0

[ -n "$PROJECT_ROOT_ARG" ] && [ -d "$PROJECT_ROOT_ARG" ] || exit 0
ROOT=$(cd "$PROJECT_ROOT_ARG" && pwd -P) || exit 0

log() {
  [ "$QUIET" -eq 0 ] && echo "[sfk] $*" >&2
  return 0
}

# git が無い・git リポジトリでないときは何もしない（R11）
command -v git >/dev/null 2>&1 || exit 0
git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

abs_dir() {
  (cd "$1" 2>/dev/null && pwd -P)
}

GIT_DIR_ABS=$(git -C "$ROOT" rev-parse --absolute-git-dir 2>/dev/null || true)
COMMON_RAW=$(git -C "$ROOT" rev-parse --git-common-dir 2>/dev/null || true)
[ -n "$GIT_DIR_ABS" ] && [ -n "$COMMON_RAW" ] || exit 0
case "$COMMON_RAW" in
  /*) COMMON_DIR=$(abs_dir "$COMMON_RAW") ;;
  *) COMMON_DIR=$(abs_dir "$ROOT/$COMMON_RAW") ;;
esac
[ -n "$COMMON_DIR" ] || exit 0
GIT_DIR_ABS=$(abs_dir "$GIT_DIR_ABS" || printf '%s' "$GIT_DIR_ABS")

IS_LINKED=0
[ "$GIT_DIR_ABS" != "$COMMON_DIR" ] && IS_LINKED=1

HOOKS_DIR="${COMMON_DIR}/hooks"
RELAY_SRC="${KIT_DIR}/templates/sfk/hook-relay"
HOOK_TPL_DIR="${KIT_DIR}/templates/githooks"

is_relay_file() {
  [ -f "$1" ] && grep -Fq "$RELAY_MARKER" "$1" 2>/dev/null
}

# ---- hooks: 中継の設置・hooksPath の移行（R2・R7）----

# kit の templates/githooks/ にあるフック名を 1 行 1 件で出す
kit_hook_names() {
  [ -d "$HOOK_TPL_DIR" ] || return 0
  local f
  for f in "$HOOK_TPL_DIR"/*; do
    [ -f "$f" ] && basename "$f"
  done
}

all_relays_in_place=1

do_hooks() {
  all_relays_in_place=1
  [ -f "$RELAY_SRC" ] || { all_relays_in_place=0; return 0; }

  if [ "$DRY_RUN" -eq 0 ]; then
    mkdir -p "$HOOKS_DIR" 2>/dev/null || true
  fi

  local name target tmp
  local names
  names=$(kit_hook_names)
  while IFS= read -r name; do
    [ -z "$name" ] && continue
    target="${HOOKS_DIR}/${name}"
    if [ -e "$target" ] || [ -L "$target" ]; then
      if ! is_relay_file "$target"; then
        # sfk の中継でない既存ファイルには触れない（R7 の 3）
        all_relays_in_place=0
        continue
      fi
      if cmp -s "$RELAY_SRC" "$target" && [ -x "$target" ]; then
        continue
      fi
    fi
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "relay:${name}"
      continue
    fi
    tmp="${target}.sfk-tmp.$$"
    if cp "$RELAY_SRC" "$tmp" 2>/dev/null && chmod 755 "$tmp" 2>/dev/null && mv -f "$tmp" "$target" 2>/dev/null; then
      :
    else
      rm -f "$tmp" 2>/dev/null || true
      all_relays_in_place=0
    fi
  done <<< "$names"

  # kit から消えたフックの中継だけを消す
  if [ -d "$HOOKS_DIR" ]; then
    local f base
    for f in "$HOOKS_DIR"/*; do
      [ -f "$f" ] || continue
      base=$(basename "$f")
      case "$base" in *.sample|*.sfk-tmp.*) continue ;; esac
      is_relay_file "$f" || continue
      if ! printf '%s\n' "$names" | grep -Fxq "$base"; then
        if [ "$DRY_RUN" -eq 1 ]; then
          echo "relay-remove:${base}"
        else
          rm -f "$f" 2>/dev/null || true
        fi
      fi
    done
  fi

  # core.hooksPath の扱い（R7）
  local local_hp
  local_hp=$(git -C "$ROOT" config --local --get core.hooksPath 2>/dev/null || true)
  local migrate=0
  case "$local_hp" in
    .sfk/.githooks) migrate=1 ;;
    .githooks) [ -f "${ROOT}/.githooks/post-checkout" ] || migrate=1 ;;
  esac
  if [ "$migrate" -eq 1 ] && [ "$all_relays_in_place" -eq 1 ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "hooksPath"
    else
      git -C "$ROOT" config --local --unset-all core.hooksPath 2>/dev/null || true
    fi
    local_hp=""
  fi

  # ローカルに無く、グローバル・システムにあるときは、ローカルに共通フック置き場の絶対パスを書く（R7 の 4）
  if [ -z "$local_hp" ] || { [ "$migrate" -eq 0 ] && is_own_abs_hookspath "$local_hp"; }; then
    local outer
    outer=$(git config --global --get core.hooksPath 2>/dev/null || true)
    [ -z "$outer" ] && outer=$(git config --system --get core.hooksPath 2>/dev/null || true)
    if [ -n "$outer" ] && [ "$local_hp" != "$HOOKS_DIR" ]; then
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "hooksPath"
      else
        git -C "$ROOT" config --local core.hooksPath "$HOOKS_DIR" 2>/dev/null || true
      fi
    fi
  fi
  return 0
}

# 以前の同期が書いた共通フック置き場の絶対パス（リポジトリを動かした後の古い値）か
is_own_abs_hookspath() {
  local v="$1"
  [ -n "$v" ] || return 1
  case "$v" in
    /*/"$(basename "$COMMON_DIR")"/hooks) return 0 ;;
  esac
  return 1
}

# ---- PJ の写す一覧（R5）----

# .sfk/config.json の worktree.include から使える要素だけを 1 行 1 件で出す（jq が無ければ 0 件）
pj_include_list() {
  local cfg="${ROOT}/.sfk/config.json"
  [ -f "$cfg" ] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  jq -r '
    (.worktree.include | if type == "array" then . else [] end)[]
    | select(type == "string" and . != ""
        and (test("[\n\r]") | not)
        and (startswith("/") | not) and (startswith(":") | not)
        and (test("[*?\\[]") | not)
        and ((split("/") | map(select(. == "..")) | length) == 0)
        and ((sub("^(\\./)+"; "") | split("/")[0]) != ".git"))
  ' "$cfg" 2>/dev/null || true
}

do_include() {
  local tpl="${KIT_DIR}/templates/claude/worktreeinclude"
  [ -f "$tpl" ] || return 0
  local dst="${ROOT}/.worktreeinclude"
  # 追跡済みなら PJ が管理する。判定できない（2）ときも触れない（#69）
  local st=0
  sfk_git_tracked "$ROOT" ".worktreeinclude" >/dev/null || st=$?
  [ "$st" -eq 1 ] || return 0
  local tmp="${ROOT}/.sfk/.worktreeinclude.tmp.$$"
  mkdir -p "${ROOT}/.sfk" 2>/dev/null || return 0
  cat "$tpl" > "$tmp" 2>/dev/null || { rm -f "$tmp"; return 0; }
  local extra
  extra=$(pj_include_list | awk -v tpl="$tpl" '
    BEGIN { while ((getline line < tpl) > 0) seen[line] = 1 }
    !($0 in seen) { seen[$0] = 1; print }
  ')
  if [ -n "$extra" ]; then
    { printf '%s\n' "$PJ_COMMENT"; printf '%s\n' "$extra"; } >> "$tmp"
  fi
  if [ ! -f "$dst" ] || ! cmp -s "$tmp" "$dst"; then
    mkdir -p "$(dirname "$dst")" 2>/dev/null || true
    cp "$tmp" "$dst" 2>/dev/null || true
  fi
  rm -f "$tmp"
  return 0
}

# ---- copy: worktree 作成時に 1 回だけ写す（R6）----

# 親のチェックアウト（git worktree list の 1 行目。bare なら無し）を出す
parent_checkout() {
  local first path
  first=$(git -C "$ROOT" worktree list --porcelain 2>/dev/null | awk 'BEGIN{n=0} /^$/ {exit} {print}')
  [ -n "$first" ] || return 1
  printf '%s\n' "$first" | grep -Fxq 'bare' && return 1
  path=$(printf '%s\n' "$first" | sed -n '1s/^worktree //p')
  [ -n "$path" ] && [ -d "$path" ] || return 1
  abs_dir "$path"
}

copied=()

copy_one() {
  local parent="$1" entry="$2"
  local is_dir=0 rel src dst
  case "$entry" in */) is_dir=1 ;; esac
  rel="${entry%/}"
  while [ "$rel" != "${rel#./}" ]; do rel="${rel#./}"; done
  [ -n "$rel" ] || return 0
  src="${parent}/${rel}"
  dst="${ROOT}/${rel}"

  if [ "$is_dir" -eq 1 ]; then
    [ -d "$src" ] || return 0
  else
    [ -f "$src" ] || return 0   # シンボリックリンクは指す先が通常ファイルのときだけ（-f は先を辿る）
  fi
  # worktree 側に何も無いときだけ（ファイル・ディレクトリ・シンボリックリンクのどれも）
  { [ -e "$dst" ] || [ -L "$dst" ]; } && return 0

  # 追跡されていない（誤ってコミットされない）かつ gitignore 対象のときだけ
  # 判定できない（2）ときも写さない（#69）
  local st=0
  sfk_git_tracked "$ROOT" "$rel" >/dev/null || st=$?
  [ "$st" -eq 1 ] || return 0
  if [ "$is_dir" -eq 1 ]; then
    git -C "$ROOT" check-ignore -q -- "${rel}/" 2>/dev/null || return 0
  else
    git -C "$ROOT" check-ignore -q -- "$rel" 2>/dev/null || return 0
  fi

  mkdir -p "$(dirname "$dst")" 2>/dev/null || return 0
  if [ "$is_dir" -eq 1 ]; then
    if ( umask 077; cp -RHp "$src" "$dst" ) 2>/dev/null; then
      copied+=("$entry")
    else
      rm -rf "$dst" 2>/dev/null || true
    fi
  else
    if ( umask 077; cp -pL "$src" "$dst" ) 2>/dev/null; then
      copied+=("$entry")
    else
      rm -f "$dst" 2>/dev/null || true
    fi
  fi
  return 0
}

# 現在の worktree へ写す（印は残さない。worktree 側に無いものだけを写すので、重ねて呼ばれても上書きしない）
do_copy() {
  local parent entry joined="" c
  parent=$(parent_checkout) || return 0
  [ -n "$parent" ] && [ "$parent" != "$ROOT" ] || return 0
  copied=()
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    copy_one "$parent" "$entry"
  done <<< "$(pj_include_list)"
  if [ "${#copied[@]}" -gt 0 ]; then
    for c in "${copied[@]}"; do
      if [ -z "$joined" ]; then joined="$c"; else joined="${joined}, ${c}"; fi
    done
    log "worktree に写しました: ${joined}"
  fi
  return 0
}

# 写すのは作成の合図（中継が worktree 作成時の post-checkout で流す同期）のときだけ。
# リンクされた worktree で、.sfk/sync.sh があるときに限る。
do_copy_if_created() {
  [ "${SFK_WORKTREE_CREATED:-}" = "1" ] || return 0
  [ "$IS_LINKED" -eq 1 ] || return 0
  [ -f "${ROOT}/.sfk/sync.sh" ] || return 0
  do_copy
}

case "$MODE" in
  hooks) do_hooks ;;
  include) do_include ;;
  copy) do_copy_if_created ;;
  setup) do_hooks; do_include ;;
  all) do_hooks; do_include; do_copy_if_created ;;
esac

exit 0
