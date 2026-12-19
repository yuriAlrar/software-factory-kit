#!/bin/bash
# sfk 配置エンジン（キャッシュ済みのソースから導入先プロジェクトの所定フォルダへ展開）
# 使い方: deploy.sh <source_kit_dir> <target_project_dir> <stamp> [<version>]
#   <version>: 展開するコミットに付いた版のタグ名（例 v0.2.0）。省略のときは unknown。worktree の引き継ぎでは親の version= をそのまま写す
set -eu

SRC_DIR="${1:?source_kit_dir is required}"
TARGET_DIR="${2:?target_project_dir is required}"
STAMP="${3:?stamp is required}"
KIT_VERSION_ARG="${4:-unknown}"

KIT_DEST="${TARGET_DIR}/.sfk/kit"
KIT_TMP="${TARGET_DIR}/.sfk/.kit.tmp.$$"
GITHOOKS_DEST="${TARGET_DIR}/.sfk/.githooks"
MANIFEST="${TARGET_DIR}/.sfk/.manifest"
MANIFEST_NEW="${TARGET_DIR}/.sfk/.manifest.new.$$"
LAST_DEPLOY="${TARGET_DIR}/.sfk/.last-deploy"

cleanup() {
  rm -rf "$KIT_TMP" "$MANIFEST_NEW"
}
trap cleanup EXIT

mkdir -p "${TARGET_DIR}/.sfk"

# 1. .sfk/kit/ を一時ディレクトリに構築してアトミックに差し替え
mkdir -p "$KIT_TMP"
for item in VERSION bin harness scripts sync templates; do
  if [ -e "${SRC_DIR}/${item}" ]; then
    cp -R "${SRC_DIR}/${item}" "${KIT_TMP}/${item}"
  fi
done
# 実行権限を保証
chmod +x "${KIT_TMP}/bin/sfk" 2>/dev/null || true
find "${KIT_TMP}/harness/hooks" "${KIT_TMP}/sync" -type f -name '*.sh' -exec chmod +x {} + 2>/dev/null || true

rm -rf "$KIT_DEST"
mv "$KIT_TMP" "$KIT_DEST"

# 2. ハーネスファイルを所定フォルダへ配置し、マニフェストを記録
: > "$MANIFEST_NEW"

deploy_file() {
  local src="$1"
  local rel="$2"
  local mode="${3:-}"
  local dst="${TARGET_DIR}/${rel}"
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
  [ -n "$mode" ] && chmod "$mode" "$dst"
  printf '%s\n' "$rel" >> "$MANIFEST_NEW"
}

if [ -f "${KIT_DEST}/harness/rules/process.md" ]; then
  # 既存の非 sfk 管理 .claude/CLAUDE.md があれば上書き前にバックアップ退避する（#19）
  existing_claude_md="${TARGET_DIR}/.claude/CLAUDE.md"
  if [ -f "$existing_claude_md" ] && ! grep -Fq "sfk（software-factory-kit）が自動同期で管理します" "$existing_claude_md"; then
    bak_rel=".claude/CLAUDE.md.pre-sfk.bak"
    if [ -e "${TARGET_DIR}/${bak_rel}" ]; then
      bak_rel=".claude/CLAUDE.md.pre-sfk.$(date -u +%Y%m%d%H%M%S).bak"
    fi
    cp "$existing_claude_md" "${TARGET_DIR}/${bak_rel}"
    echo "[sfk] 警告: 既存の非 sfk 管理ファイル .claude/CLAUDE.md を上書き前に ${bak_rel} へ退避しました。" >&2
    echo "[sfk] プロジェクト固有の規約が含まれる場合は、リポジトリルートの CLAUDE.md へ移設したうえで退避ファイルを削除してください。" >&2
  fi
  deploy_file "${KIT_DEST}/harness/rules/process.md" ".claude/CLAUDE.md"
fi

# AGY プラグイン形式（.agents/plugins/sfk/）で自動配置し、ルート AGENTS.md と衝突せず常時自動ロードさせる（#18）
if [ -f "${KIT_DEST}/harness/rules/agy-plugin.json" ]; then
  deploy_file "${KIT_DEST}/harness/rules/agy-plugin.json" ".agents/plugins/sfk/plugin.json"
fi

if [ -f "${KIT_DEST}/harness/rules/agy-adapter.md" ]; then
  deploy_file "${KIT_DEST}/harness/rules/agy-adapter.md" ".agents/plugins/sfk/rules/AGENTS.md"
fi

if [ -d "${KIT_DEST}/harness/agents" ]; then
  while IFS= read -r agent_file; do
    [ -f "$agent_file" ] || continue
    base=$(basename "$agent_file")
    deploy_file "$agent_file" ".claude/agents/${base}"
  done < <(find "${KIT_DEST}/harness/agents" -maxdepth 1 -type f -name '*.md' | sort)
fi

if [ -d "${KIT_DEST}/harness/skills" ]; then
  while IFS= read -r skill_file; do
    [ -f "$skill_file" ] || continue
    rel_under_skills="${skill_file#"${KIT_DEST}/harness/skills/"}"
    deploy_file "$skill_file" ".claude/skills/${rel_under_skills}"
  done < <(find "${KIT_DEST}/harness/skills" -type f | sort)
fi

# 3. 自動同期 Git フック（.sfk/.githooks/）を最新テンプレートから展開
#    これにより新フック（post-checkout 等）の追加も自動同期だけで全 PJ に反映される
if [ -d "${KIT_DEST}/templates/githooks" ]; then
  mkdir -p "$GITHOOKS_DEST"
  while IFS= read -r hook_file; do
    [ -f "$hook_file" ] || continue
    base=$(basename "$hook_file")
    deploy_file "$hook_file" ".sfk/.githooks/${base}" "+x"
  done < <(find "${KIT_DEST}/templates/githooks" -maxdepth 1 -type f | sort)
fi

# git が追跡しているか（判定は sync/git-tracked.sh の 1 か所。#69 R2）
#   0: 追跡している / 1: 追跡していない（git が無い・git リポジトリでないときも）/ 2: 判定できない
# shellcheck source=sync/git-tracked.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/git-tracked.sh"
git_tracked_state() {
  local rc=0
  sfk_git_tracked "$TARGET_DIR" "$1" >/dev/null || rc=$?
  return "$rc"
}

# 置き換え・削除をせずに残したファイル（#69 R1。最後に種類ごとに 1 行で知らせる）
#   kept_tracked: 配るはずのファイルを、git 管理下のため置き換えなかった
#   kept_retired: sfk が配らなくなったファイルを、git 管理下のため消さなかった
#   kept_unknown: git が失敗して管理下か判定できず、置き換え・削除をしなかった
kept_tracked=()
kept_retired=()
kept_unknown=()
in_list() {
  local needle="$1" k
  shift
  for k in "$@"; do
    [ "$k" = "$needle" ] && return 0
  done
  return 1
}

# 4. .worktreeinclude が Git 追跡されていない場合は自動同期で配置（追跡済みなら PJ 側を尊重し、
#    新しいマニフェストにも載せない。#66 R2）。判定できないときも置き換えない（#69）
if [ -f "${KIT_DEST}/templates/claude/worktreeinclude" ]; then
  wi_state=0
  git_tracked_state ".worktreeinclude" || wi_state=$?
  case "$wi_state" in
    0) kept_tracked+=(".worktreeinclude") ;;
    1) deploy_file "${KIT_DEST}/templates/claude/worktreeinclude" ".worktreeinclude" ;;
    *) [ -e "${TARGET_DIR}/.worktreeinclude" ] && kept_unknown+=(".worktreeinclude") ;;
  esac
fi

# 5. 旧マニフェストに存在し新マニフェストから消えたファイルだけを安全に掃除（PJ固有ファイルには触れない）
#    git が追跡しているファイルは PJ が管理しているものとして消さない（#66 R1）。
#    git が無い・git リポジトリでないときは追跡なしとして従来どおり掃除する。
#    判定できないとき（#69）は消さず、次の同期でまた確かめられるよう、ファイルがあれば新しいマニフェストに残す。
#    ただし .worktreeinclude は載せ直さない（手順 4 で配っておらず PJ が管理しているかもしれないので、記録すると次の掃除で sfk のものとして消しうる）。
if [ -f "$MANIFEST" ]; then
  while IFS= read -r old_rel; do
    [ -z "$old_rel" ] && continue
    if ! grep -Fxq "$old_rel" "$MANIFEST_NEW"; then
      old_state=0
      git_tracked_state "$old_rel" || old_state=$?
      if [ "$old_state" -eq 0 ]; then
        if ! in_list "$old_rel" "${kept_tracked[@]+"${kept_tracked[@]}"}" && ! in_list "$old_rel" "${kept_retired[@]+"${kept_retired[@]}"}"; then
          kept_retired+=("$old_rel")
        fi
        continue
      fi
      if [ "$old_state" -ne 1 ]; then
        if [ -e "${TARGET_DIR}/${old_rel}" ]; then
          in_list "$old_rel" "${kept_unknown[@]+"${kept_unknown[@]}"}" || kept_unknown+=("$old_rel")
        fi
        if [ -f "${TARGET_DIR}/${old_rel}" ] && [ "$old_rel" != ".worktreeinclude" ]; then
          printf '%s\n' "$old_rel" >> "$MANIFEST_NEW"
        fi
        continue
      fi
      rm -f "${TARGET_DIR}/${old_rel}"
      parent=$(dirname "${TARGET_DIR}/${old_rel}")
      while [ "$parent" != "${TARGET_DIR}" ] && [ "$parent" != "${TARGET_DIR}/.claude" ] && [ "$parent" != "${TARGET_DIR}/.claude/skills" ] && [ "$parent" != "${TARGET_DIR}/.agents" ] && [ "$parent" != "${TARGET_DIR}/.sfk" ] && [ "$parent" != "/" ]; do
        rmdir "$parent" 2>/dev/null || break
        parent=$(dirname "$parent")
      done
    fi
  done < "$MANIFEST"
fi

mv "$MANIFEST_NEW" "$MANIFEST"

# 残したファイルを種類ごとに 1 行で知らせる（#69 R1）。sync.sh --quiet のとき（SFK_SYNC_QUIET=1）は、
# sync.sh のほかの警告と同じく出さない。
join_kept() {
  local out
  out=$(printf '%s, ' "$@")
  printf '%s' "${out%, }"
}
if [ "${SFK_SYNC_QUIET:-0}" != "1" ]; then
  if [ "${#kept_tracked[@]}" -gt 0 ]; then
    echo "[sfk] git 管理下のため置き換えずに残しました: $(join_kept "${kept_tracked[@]}")（git rm --cached で管理から外すと sfk の更新を受けられます）" >&2
  fi
  if [ "${#kept_retired[@]}" -gt 0 ]; then
    echo "[sfk] sfk が配らなくなったファイルを、git 管理下のため消さずに残しました: $(join_kept "${kept_retired[@]}")（不要なら git rm で消してください）" >&2
  fi
  if [ "${#kept_unknown[@]}" -gt 0 ]; then
    echo "[sfk] 警告: git が失敗して管理下か判定できなかったため、置き換え・削除をせずに残しました: $(join_kept "${kept_unknown[@]}")（git status で原因を確かめてください）" >&2
  fi
fi

# 6. 適用済みバージョン情報を記録
# 版の正本は版のタグ。VERSION の中身は版として使わない（展開済みの目印）
kit_version="$KIT_VERSION_ARG"
[ -n "$kit_version" ] || kit_version="unknown"
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
{
  printf '%s\n' "$STAMP"
  printf 'version=%s\n' "$kit_version"
  printf 'deployed_at=%s\n' "$now"
} > "$LAST_DEPLOY"

# 7. Git の入口を整える: 共通フック置き場に中継を置き、sfk の hooksPath（.sfk/.githooks）は外す。
#    .worktreeinclude は PJ の写す一覧（worktree.include）を含めて作り直す。失敗しても展開は成功として扱う。
if [ -f "${KIT_DEST}/sync/git-entry.sh" ]; then
  bash "${KIT_DEST}/sync/git-entry.sh" "$TARGET_DIR" setup --quiet </dev/null >/dev/null 2>&1 || true
fi
