#!/bin/bash
# sfk 配置エンジン（キャッシュ済みのソースから導入先プロジェクトの所定フォルダへ展開）
# 使い方: deploy.sh <source_kit_dir> <target_project_dir> <stamp>
set -eu

SRC_DIR="${1:?source_kit_dir is required}"
TARGET_DIR="${2:?target_project_dir is required}"
STAMP="${3:?stamp is required}"

KIT_DEST="${TARGET_DIR}/.sfk/kit"
KIT_TMP="${TARGET_DIR}/.sfk/.kit.tmp.$$"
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
  local dst="${TARGET_DIR}/${rel}"
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
  printf '%s\n' "$rel" >> "$MANIFEST_NEW"
}

if [ -f "${KIT_DEST}/harness/rules/process.md" ]; then
  deploy_file "${KIT_DEST}/harness/rules/process.md" ".claude/CLAUDE.md"
fi

if [ -f "${KIT_DEST}/harness/rules/agy-adapter.md" ]; then
  deploy_file "${KIT_DEST}/harness/rules/agy-adapter.md" ".agents/rules/sfk-process.md"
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

# 3. 旧マニフェストに存在し新マニフェストから消えたファイルだけを安全に掃除（PJ固有ファイルには触れない）
if [ -f "$MANIFEST" ]; then
  while IFS= read -r old_rel; do
    [ -z "$old_rel" ] && continue
    if ! grep -Fxq "$old_rel" "$MANIFEST_NEW"; then
      rm -f "${TARGET_DIR}/${old_rel}"
      # 空になった親ディレクトリがあれば削除（ルート直下の .claude / .agents 自体は残す）
      parent=$(dirname "${TARGET_DIR}/${old_rel}")
      while [ "$parent" != "${TARGET_DIR}" ] && [ "$parent" != "${TARGET_DIR}/.claude" ] && [ "$parent" != "${TARGET_DIR}/.claude/skills" ] && [ "$parent" != "${TARGET_DIR}/.agents" ] && [ "$parent" != "/" ]; do
        rmdir "$parent" 2>/dev/null || break
        parent=$(dirname "$parent")
      done
    fi
  done < "$MANIFEST"
fi

mv "$MANIFEST_NEW" "$MANIFEST"

# 4. 適用済みバージョン情報を記録
kit_version="unknown"
[ -f "${KIT_DEST}/VERSION" ] && kit_version=$(tr -d '[:space:]' < "${KIT_DEST}/VERSION")
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
{
  printf '%s\n' "$STAMP"
  printf 'version=%s\n' "$kit_version"
  printf 'deployed_at=%s\n' "$now"
} > "$LAST_DEPLOY"

# 5. .githooks が存在し core.hooksPath が未設定なら自動有効化（サンドボックス等で失敗しても続行）
if [ -d "${TARGET_DIR}/.githooks" ] && command -v git >/dev/null 2>&1; then
  current_hooks=$(git -C "$TARGET_DIR" config --get core.hooksPath 2>/dev/null || true)
  if [ -z "$current_hooks" ]; then
    git -C "$TARGET_DIR" config core.hooksPath .githooks 2>/dev/null || true
  fi
fi
