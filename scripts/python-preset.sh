#!/bin/bash
# python プリセットのコマンド（#33 R1・R2）。導入先では .sfk/kit/scripts/python-preset.sh として使う。
#
#   python-preset.sh pytest [pytest の引数...]
#     テストランナー（pytest）を import できる Python を次の順で探して pytest を流す。
#       1. <ルート>/.venv/bin/python
#       2. メインのチェックアウトの .venv/bin/python（git worktree で作業しているとき）
#       3. PATH の python3
#       4. PATH の python
#     「実行できるか」ではなく「pytest を import できるか」で選ぶ（中身が空の .venv を掴まない）。
#     どれも使えなければ、仮想環境の作り方を示して 1 で終わる。
#
#   python-preset.sh ruff-changed [ruff check の引数...]
#     変更した *.py（HEAD からの変更と、追跡していない新しいファイル。消したものは除く）だけに ruff check をかける。
#     対象が無ければ 0 で終わる。
set -u

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
cd "$ROOT" || exit 1
ROOT=$(pwd -P)
# 親から受け継いだ pathspec の解釈の切り替えを外す（下の :(glob) を効かせるため）
unset GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS

# git worktree のときの親（メイン）のチェックアウト（無ければ空）。
# sync/git-entry.sh の parent_checkout と同じ求め方: git worktree list --porcelain の 1 つ目の塊。bare は除く。
main_checkout() {
  local first path abs
  first=$(git -C "$ROOT" worktree list --porcelain 2>/dev/null | awk 'BEGIN{n=0} /^$/ {exit} {print}')
  [ -n "$first" ] || return 0
  printf '%s\n' "$first" | grep -Fxq 'bare' && return 0
  path=$(printf '%s\n' "$first" | sed -n '1s/^worktree //p')
  [ -n "$path" ] && [ -d "$path" ] || return 0
  abs=$(cd "$path" 2>/dev/null && pwd -P) || return 0
  [ -n "$abs" ] && [ "$abs" != "$ROOT" ] && printf '%s' "$abs"
  return 0
}

MAIN_ROOT=$(main_checkout)

# 名前 $1 の道具の候補（.venv の中のもの → メインのチェックアウトの .venv の中のもの）を CANDIDATES に入れる
venv_candidates() {
  CANDIDATES=("${ROOT}/.venv/bin/$1")
  [ -n "$MAIN_ROOT" ] && CANDIDATES+=("${MAIN_ROOT}/.venv/bin/$1")
  return 0
}

# モジュール $1 を import できる Python を FOUND_PY に入れる（見つからなければ 1）。確かめた結果は CHECKED に 1 行ずつ残す。
CHECKED=""
FOUND_PY=""
find_python() {
  local module="$1" py label
  venv_candidates python
  CANDIDATES+=(python3 python)
  for py in "${CANDIDATES[@]}"; do
    label="$py"
    case "$py" in
      "${ROOT}/"*) label="${py#"${ROOT}/"}" ;;
    esac
    case "$py" in
      */*)
        if [ ! -x "$py" ]; then
          CHECKED="${CHECKED}    - ${label}: 無い"$'\n'
          continue
        fi
        ;;
      *)
        if ! command -v "$py" >/dev/null 2>&1; then
          CHECKED="${CHECKED}    - ${label}: PATH に無い"$'\n'
          continue
        fi
        ;;
    esac
    if "$py" -c "import ${module}" >/dev/null 2>&1 </dev/null; then
      FOUND_PY="$py"
      return 0
    fi
    CHECKED="${CHECKED}    - ${label}: 在るが ${module} を import できない"$'\n'
  done
  return 1
}

# 仮想環境を作って依存を入れるコマンドの例（$1: 入れるパッケージ）
setup_command() {
  local pkg="$1"
  if [ -f uv.lock ]; then
    printf 'uv sync'
    return 0
  fi
  local req
  for req in requirements-dev.txt requirements-test.txt requirements.txt; do
    if [ -f "$req" ]; then
      printf 'python3 -m venv .venv && .venv/bin/pip install -r %s %s' "$req" "$pkg"
      return 0
    fi
  done
  if [ -f pyproject.toml ]; then
    printf 'python3 -m venv .venv && .venv/bin/pip install -e . %s' "$pkg"
    return 0
  fi
  printf 'python3 -m venv .venv && .venv/bin/pip install %s' "$pkg"
}

# 使える Python が無いときの案内（$1: 探したモジュール）
explain_missing() {
  local module="$1"
  {
    echo "[sfk] ${module} を import できる Python が見つからないため、止めました。確かめた順:"
    printf '%s' "$CHECKED"
    if ! command -v python3 >/dev/null 2>&1; then
      echo "  python3 が PATH にありません。先に Python 3 を入れてください。"
    fi
    echo "  プロジェクトのルートで仮想環境を作り、依存を入れてください:"
    echo "    $(setup_command "$module")"
  } >&2
}

run_pytest() {
  if ! find_python pytest; then
    explain_missing pytest
    exit 1
  fi
  exec "$FOUND_PY" -m pytest "$@"
}

# 変更した *.py を FILES に入れる
collect_changed_py() {
  local f
  FILES=()
  if git rev-parse -q --verify HEAD >/dev/null 2>&1; then
    while IFS= read -r -d '' f; do
      [ -f "$f" ] && FILES+=("$f")
    done < <(git diff --name-only -z --no-renames --diff-filter=d HEAD -- ':(glob)**/*.py' 2>/dev/null)
  else
    # まだコミットが無いときは、追跡しているもの全部が変更
    while IFS= read -r -d '' f; do
      [ -f "$f" ] && FILES+=("$f")
    done < <(git ls-files -z --cached -- ':(glob)**/*.py' 2>/dev/null)
  fi
  while IFS= read -r -d '' f; do
    [ -f "$f" ] && FILES+=("$f")
  done < <(git ls-files -z --others --exclude-standard -- ':(glob)**/*.py' 2>/dev/null)
  return 0
}

run_ruff_changed() {
  collect_changed_py
  if [ "${#FILES[@]}" -eq 0 ]; then
    echo "[sfk] 変更した *.py が無いため、ruff check を流しませんでした。" >&2
    exit 0
  fi
  local r
  venv_candidates ruff
  for r in "${CANDIDATES[@]}"; do
    [ -x "$r" ] && exec "$r" check --force-exclude "$@" -- "${FILES[@]}"
  done
  if command -v ruff >/dev/null 2>&1; then
    exec ruff check --force-exclude "$@" -- "${FILES[@]}"
  fi
  if find_python ruff; then
    exec "$FOUND_PY" -m ruff check --force-exclude "$@" -- "${FILES[@]}"
  fi
  {
    echo "[sfk] ruff が見つからないため、止めました（.venv/bin/ruff・PATH の ruff・python -m ruff を確かめました）。"
    echo "  プロジェクトのルートで仮想環境に ruff を入れてください:"
    echo "    $(setup_command ruff)"
  } >&2
  exit 1
}

sub="${1:-}"
[ "$#" -gt 0 ] && shift
case "$sub" in
  pytest) run_pytest "$@" ;;
  ruff-changed) run_ruff_changed "$@" ;;
  *)
    echo "使い方: python-preset.sh pytest [引数...] | ruff-changed [引数...]" >&2
    exit 2
    ;;
esac
