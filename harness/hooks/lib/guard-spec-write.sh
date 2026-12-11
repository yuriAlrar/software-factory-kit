#!/bin/bash
# Write/Edit 実行前の仕様書・retiredPaths 書き込みガード。
# 引数 $1: 書き込もうとしているファイルパス
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

file="${1:-}"
[ -z "$file" ] && exit 0

cd "${SFK_PROJECT_ROOT:-.}" || exit 0

# リポジトリ直下からの相対パスにする（symlink 下でも一致するよう物理・論理パスの両方で照らす）
root_p=$(pwd -P)
root_l=$(pwd -L)
case "$file" in
  "$root_p"/*) relative="${file#"$root_p"/}" ;;
  "$root_l"/*) relative="${file#"$root_l"/}" ;;
  /*) exit 0 ;;
  *) relative="$file" ;;
esac

specs_dir=$(sfk_config_get '.project.specsDir' 'docs/specs')
specs_dir="${specs_dir%/}"

# 高速パス: specsDir 配下、または retiredPaths の prefix/pattern 候補に当たる場合のみ Node を呼ぶ
needs_check=0
case "$relative" in
  "${specs_dir}"/*) needs_check=1 ;;
esac

if [ "$needs_check" -eq 0 ] && [ -f ".sfk/config.json" ] && command -v jq >/dev/null 2>&1; then
  prefixes=$(jq -r '.policy.retiredPaths[]?.prefix // empty' .sfk/config.json 2>/dev/null || true)
  if [ -n "$prefixes" ]; then
    while IFS= read -r p; do
      [ -z "$p" ] && continue
      case "$relative" in
        "$p"*) needs_check=1; break ;;
      esac
    done <<< "$prefixes"
  fi
  if [ "$needs_check" -eq 0 ]; then
    # specsDir 以外の任意正規表現 pattern が設定されている場合もチェック対象にする
    other_patterns=$(jq -r --arg sd "^${specs_dir}/" '.policy.retiredPaths[]?.pattern // empty | select(startswith($sd) | not)' .sfk/config.json 2>/dev/null || true)
    [ -n "$other_patterns" ] && needs_check=1
  fi
fi

[ "$needs_check" -eq 0 ] && exit 0

sfk_ensure_node || exit 0
spec_write_script="${SFK_KIT_DIR}/scripts/policy/spec-write.mjs"
[ -f "$spec_write_script" ] || exit 0

reason=$(SFK_PROJECT_ROOT="${SFK_PROJECT_ROOT:-$root_p}" node "$spec_write_script" "$relative" 2>/dev/null || true)
[ -z "$reason" ] && exit 0

printf '%s' "$reason"
exit 1
