#!/bin/bash
# sfk 管理ファイル（ハーネスのシムと自動同期ファイル）への書き込みガード。
# 読み取りは一切制限せず、エージェントからの書き込みだけを拒否する。
# .sfk/config.json は既定で編集許可（プロジェクト設定の更新用）。
# 引数 $1: 書き込もうとしているファイルパス
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

file="${1:-}"
[ -z "$file" ] && exit 0

cd "${SFK_PROJECT_ROOT:-.}" || exit 0

relative=$(sfk_relative_path "$file") || exit 0
[ -z "$relative" ] && exit 0

# policy.protectedPaths が設定されていればそれを使う（空配列ならガード無効）
if sfk_config_has '.policy.protectedPaths'; then
  protected=$(sfk_config_list '.policy.protectedPaths')
else
  protected=$(sfk_default_protected_paths)
fi
[ -z "$protected" ] && exit 0

# policy.protectedPathsAllow に当たるパスは保護対象から外す
allowed=$(sfk_config_list '.policy.protectedPathsAllow')
if [ -n "$allowed" ] && sfk_path_in_list "$relative" "$allowed" >/dev/null; then
  exit 0
fi

matched=$(sfk_path_in_list "$relative" "$protected" || true)

# .sfk/.manifest に記録された自動同期ファイルも動的に保護（protectedPaths が有効なときのみ）
if [ -z "$matched" ] && [ -f ".sfk/.manifest" ]; then
  if grep -Fxq "$relative" ".sfk/.manifest" 2>/dev/null; then
    matched=".sfk/.manifest"
  fi
fi

[ -z "$matched" ] && exit 0

printf '[sfk] %s は sfk が管理するファイル（%s）のため、エージェントからの書き込みを禁止しています。読み取りは可能です。プロジェクト設定は .sfk/config.json またはルート CLAUDE.md を編集してください。ハーネス自体の変更が必要なときは、差分を提案して開発者に適用してもらうか harness-issues で sfk へ issue を起票してください（恒久的に許可する場合は .sfk/config.json の policy.protectedPathsAllow に追記）。' \
  "$relative" "$matched"
exit 1
