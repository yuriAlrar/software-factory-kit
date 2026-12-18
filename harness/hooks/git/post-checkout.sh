#!/bin/bash
# git post-checkout フック本体（新規 worktree 作成時の sfk 自動展開）
# 引数: $1=prev_head $2=new_head $3=branch_flag
set -u

PREV_HEAD="${1:-}"
# 新規 worktree 作成 / 初回チェックアウト（prev_head がゼロハッシュ）のときのみ動く
printf '%s' "$PREV_HEAD" | grep -Eq '^0+$' || exit 0

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE 2>/dev/null || true

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
cd "$ROOT" || exit 0
export SFK_PROJECT_ROOT="$ROOT"

# 1. 通常の同期（グローバルキャッシュが TTL 内なら ~50ms で展開）
if [ -f "${ROOT}/.sfk/sync.sh" ] && [ ! -f "${ROOT}/.sfk/kit/VERSION" ]; then
  bash "${ROOT}/.sfk/sync.sh" --quiet </dev/null 2>/dev/null || true
fi

# 2. オフライン＆キャッシュ空で展開できなかった場合、親リポジトリの .sfk/kit から引き継ぐ
if [ ! -f "${ROOT}/.sfk/kit/VERSION" ]; then
  common_dir=$(git rev-parse --git-common-dir 2>/dev/null || true)
  if [ -n "$common_dir" ]; then
    # 相対パスの場合は絶対パス化
    case "$common_dir" in
      /*) ;;
      *) common_dir=$(cd "$ROOT/$common_dir" 2>/dev/null && pwd -P || true) ;;
    esac
    main_root=$(dirname "$common_dir")
    if [ -n "$main_root" ] && [ "$main_root" != "$ROOT" ] && [ -f "${main_root}/.sfk/kit/sync/deploy.sh" ]; then
      stamp="worktree-inherited"
      [ -f "${main_root}/.sfk/.last-deploy" ] && stamp=$(LC_ALL=C tr -d '\000' < "${main_root}/.sfk/.last-deploy" 2>/dev/null | head -1)
      [ -n "$stamp" ] || stamp="worktree-inherited"
      ver="unknown"
      [ -f "${main_root}/.sfk/.last-deploy" ] && ver=$(LC_ALL=C tr -d '\000' < "${main_root}/.sfk/.last-deploy" 2>/dev/null | LC_ALL=C sed -n 's/^version=//p' | LC_ALL=C head -1 | LC_ALL=C tr -d '[:space:]')
      [ -n "$ver" ] || ver="unknown"
      bash "${main_root}/.sfk/kit/sync/deploy.sh" "${main_root}/.sfk/kit" "$ROOT" "$stamp" "$ver" </dev/null 2>/dev/null || true
    fi
  fi
fi

exit 0
