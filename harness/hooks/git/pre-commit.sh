#!/bin/bash
# git pre-commit フック本体（.sfk/config.json の commands.preCommitTest を実行）
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)
# shellcheck source=../lib/common.sh
. "$LIB_DIR/common.sh"

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
cd "$ROOT" || exit 1
export SFK_PROJECT_ROOT="$ROOT"

test_cmd=$(sfk_config_get '.commands.preCommitTest' '')
[ -z "$test_cmd" ] && exit 0

# マージのコミットが、ぶつかりを直した（または自動の結果から手で変えた）ものかを見分ける。
# 0: 直した / 判定できない（テストを流す側に倒す）、1: ぶつかりの無いマージ
sfk_merge_was_resolved() {
  local msg_file clean_by_msg=0 rc
  msg_file=$(git rev-parse --git-path MERGE_MSG 2>/dev/null || true)
  if [ -n "$msg_file" ] && [ -r "$msg_file" ]; then
    # 新しい git は「# Conflicts:」、古い git は「Conflicts:」と書く
    grep -Eq '^#?[[:space:]]*Conflicts:' "$msg_file" 2>/dev/null && return 0
    clean_by_msg=1
  fi
  # AUTO_MERGE（マージの自動の結果）があれば、インデックスとの差で手直しを見分ける
  if git rev-parse -q --verify AUTO_MERGE >/dev/null 2>&1; then
    git diff --cached --quiet AUTO_MERGE -- >/dev/null 2>&1
    rc=$?
    [ "$rc" -eq 0 ] && return 1
    return 0
  fi
  [ "$clean_by_msg" -eq 1 ] && return 1
  return 0
}

is_merge=0
if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  is_merge=1
  if ! sfk_merge_was_resolved; then
    echo "[テスト] マージのコミットなので、全件テストは流していません（ぶつかりを直したマージでは流します）。" >&2
    exit 0
  fi
  echo "[テスト] ぶつかりを直したマージのコミットなので、全件テストの対象にします。" >&2
fi

# マージのコミットで、ここから先の理由で飛ばすときは、その理由を 1 行出す
sfk_skip_merge() {
  [ "$is_merge" -eq 1 ] && echo "[テスト] マージのコミットですが、$1ので、全件テストは流していません。" >&2
  exit 0
}

# テスト対象パス（testWatchPaths が空なら全ファイル対象）
paths=()
if [ -f ".sfk/config.json" ] && command -v jq >/dev/null 2>&1; then
  while IFS= read -r p; do
    [ -n "$p" ] && paths+=("$p")
  done < <(jq -r '.commands.testWatchPaths[]? // empty' .sfk/config.json 2>/dev/null || true)
fi

if [ "${#paths[@]}" -gt 0 ]; then
  changed=$(git status --porcelain -- "${paths[@]}" 2>/dev/null || true)
  [ -z "$changed" ] && sfk_skip_merge 'testWatchPaths に当たる変更が無い'
  fingerprint=$(
    {
      git diff HEAD -- "${paths[@]}"
      git ls-files --others --exclude-standard -z -- "${paths[@]}" | xargs -0 shasum 2>/dev/null || true
    } | shasum | cut -d' ' -f1
  )
else
  changed=$(git status --porcelain 2>/dev/null || true)
  [ -z "$changed" ] && sfk_skip_merge '変更が無い'
  fingerprint=$(
    {
      git diff HEAD
      git ls-files --others --exclude-standard -z | xargs -0 shasum 2>/dev/null || true
    } | shasum | cut -d' ' -f1
  )
fi

cache=".sfk/.last-passed-tests"
[ -f "$cache" ] && [ "$(cat "$cache")" = "$fingerprint" ] && sfk_skip_merge '前回パスしたときと同じ中身な'

# Node / nvm 環境を必要に応じて読み込む
sfk_ensure_node >/dev/null 2>&1 || true

echo "[テスト] コミット前の全件テスト（${test_cmd}）を流しています…" >&2
log=$(sh -c "$test_cmd" 2>&1)
status=$?
if [ "$status" -eq 0 ]; then
  mkdir -p "$(dirname "$cache")"
  echo "$fingerprint" > "$cache"
  printf '%s\n' "$log" | grep -E '^ *(Test Files|Tests|passed|ok )' | tail -10 >&2 || true
  exit 0
fi

{
  echo "[テスト] コミット前テスト（${test_cmd}）が失敗したため、コミットを止めました。原因を直してからコミットし直す（テストの期待値を実装に合わせて書き換えないこと）。"
  printf '%s\n' "$log" | grep -E 'FAIL|ERROR|AssertionError|Expected|Received|Test Files|Tests |timed out|not ok' | head -60
} >&2
exit 1
