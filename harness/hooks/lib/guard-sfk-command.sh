#!/bin/bash
# Bash / run_command 実行前の sfk 管理ファイル改ざん防止ガード（AGY のシェル書き込み防御＋Claude 多層防御）。
# 引数 $1: 実行しようとしているシェルコマンド文字列
# 許可: exit 0（出力なし）、拒否: 理由を stdout に出力して exit 1
# 注意: 読み取りコマンド（cat / grep / head / ls / git status 等）、.sfk/config.json 編集、正規の .sfk/sfk 実行は許可する。
set -u

LIB_DIR=$(cd "$(dirname "$0")" && pwd -P)
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

command="${1:-}"
[ -z "$command" ] && exit 0

cd "${SFK_PROJECT_ROOT:-.}" || exit 0

# policy.protectedPaths が明示的に空配列ならガード無効
if sfk_config_has '.policy.protectedPaths'; then
  protected=$(sfk_config_list '.policy.protectedPaths')
  [ -z "$protected" ] && exit 0
fi

PROTECTED_RE='(\.sfk/(kit|\.cache|\.githooks|sync\.sh|run-hook\.sh|sfk|\.manifest|\.last-deploy)|\.claude/(CLAUDE\.md|settings\.json|settings\.local\.json|agents|skills/harness-issues)|\.agents/|\.githooks|\.worktreeinclude|orca\.yaml|\.vscode/tasks\.json|\.github/workflows/sfk-policy\.yml)'

# 保護対象パスへの言及が無ければ高速パスで即許可
printf '%s' "$command" | grep -Eq "$PROTECTED_RE" || exit 0

# .sfk/config.json のみを対象とする操作は許可
stripped=$(printf '%s' "$command" | sed -E 's#\.sfk/config\.json##g')
printf '%s' "$stripped" | grep -Eq "$PROTECTED_RE" || exit 0

# 正規の .sfk/sfk 実行（読み取り・運用コマンド）で、リダイレクトや破壊操作を含まない場合は許可
if printf '%s' "$command" | grep -Eq '^[[:space:]]*(\./)?\.sfk/sfk([[:space:]]|$)' \
  && ! printf '%s' "$command" | grep -Eq '(>|>>|[|&;].*\b(rm|mv|cp|tee|sed|perl|python|python3|node|ruby|chmod|truncate)\b)'; then
  exit 0
fi

# 1. リダイレクト（> または >>）が保護パスへ向かっている
if printf '%s' "$command" | grep -Eq "(>>?)[[:space:]]*['\"]?[^[:space:]'\";|&]*${PROTECTED_RE}"; then
  printf '%s' "[sfk] シェルコマンドによる sfk 管理ファイルへのリダイレクト書き込みは禁止されています。プロジェクト設定を変更する場合は .sfk/config.json またはルート CLAUDE.md を編集してください。"
  exit 1
fi

# 2. ファイル変更・削除系コマンドが保護パスと組み合わされている
if printf '%s' "$command" | grep -Eq '(^|[[:space:];|&`\(])(tee|rm|mv|cp|install|truncate|chmod|ln|touch)([[:space:]]|$)' \
  || printf '%s' "$command" | grep -Eq '(^|[[:space:];|&`\(])sed[[:space:]]+[^;|&]*-i'; then
  printf '%s' "[sfk] シェルコマンドによる sfk 管理ファイルの変更・削除は禁止されています。プロジェクト設定を変更する場合は .sfk/config.json またはルート CLAUDE.md を編集してください。"
  exit 1
fi

# 3. スクリプト言語のインライン実行で保護パスを書き換えようとしている
if printf '%s' "$command" | grep -Eq '(^|[[:space:];|&`\(])(python3?|node|perl|ruby)[[:space:]]+[^;|&]*(-c|-e)[[:space:]]' \
  && printf '%s' "$command" | grep -Eq '(write|open\(|writeFile|appendFile|unlink|rmSync|rename|copyFile|chmod|inplace)'; then
  printf '%s' "[sfk] スクリプト実行による sfk 管理ファイルの書き換えは禁止されています。プロジェクト設定を変更する場合は .sfk/config.json またはルート CLAUDE.md を編集してください。"
  exit 1
fi

exit 0
