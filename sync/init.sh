#!/bin/bash
# sfk（software-factory-kit）導入・初期化スクリプト
# 使い方: init.sh [--preset default|nuxt|python|monorepo] [--repo owner/repo] [--ref main] [--target <dir>] [--skip-sync]
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
KIT_ROOT=$(cd "$SCRIPT_DIR/.." && pwd -P)

PRESET="default"
REPO="yuriAlrar/software-factory-kit"
REF="main"
TARGET_DIR=""
SKIP_SYNC=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --preset) PRESET="${2:?}"; shift 2 ;;
    --repo) REPO="${2:?}"; shift 2 ;;
    --ref) REF="${2:?}"; shift 2 ;;
    --target) TARGET_DIR="${2:?}"; shift 2 ;;
    --skip-sync) SKIP_SYNC=1; shift ;;
    -h|--help)
      cat <<'EOF'
使い方: init.sh [オプション]
  --preset <default|nuxt|python|monorepo>  プロジェクト構成プリセット（既定: default）
  --repo <owner/repo>                      sfk リポジトリ（既定: yuriAlrar/software-factory-kit）
  --ref <branch-or-tag>                    同期対象 ref（既定: main）
  --target <dir>                           導入先ディレクトリ（既定: カレントの git ルート）
  --skip-sync                              初回の自動同期をスキップ
EOF
      exit 0
      ;;
    *)
      echo "[sfk init] 不明なオプション: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$TARGET_DIR" ]; then
  TARGET_DIR=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
else
  TARGET_DIR=$(cd "$TARGET_DIR" && pwd -P)
fi

PROJECT_NAME=$(basename "$TARGET_DIR")
TPL="${KIT_ROOT}/templates"

echo "[sfk init] 導入先: ${TARGET_DIR}（プリセット: ${PRESET}）"

# 1. .sfk/ シム群を配置（常に最新のシムを配置）
mkdir -p "${TARGET_DIR}/.sfk"
cp "${KIT_ROOT}/sync/sync.sh" "${TARGET_DIR}/.sfk/sync.sh"
cp "${TPL}/sfk/run-hook.sh" "${TARGET_DIR}/.sfk/run-hook.sh"
cp "${TPL}/sfk/sfk" "${TARGET_DIR}/.sfk/sfk"
chmod +x "${TARGET_DIR}/.sfk/sync.sh" "${TARGET_DIR}/.sfk/run-hook.sh" "${TARGET_DIR}/.sfk/sfk"

# 2. .sfk/config.json（既存があれば保護）
if [ ! -f "${TARGET_DIR}/.sfk/config.json" ]; then
  preset_file="${TPL}/sfk/presets/${PRESET}.json"
  [ ! -f "$preset_file" ] && preset_file="${TPL}/sfk/config.json"
  if command -v jq >/dev/null 2>&1; then
    jq --arg name "$PROJECT_NAME" --arg repo "$REPO" --arg ref "$REF" \
      '.project.name = $name | .kit.repo = $repo | .kit.ref = $ref | .kit.feedbackRepo = $repo' \
      "$preset_file" > "${TARGET_DIR}/.sfk/config.json"
  else
    cp "$preset_file" "${TARGET_DIR}/.sfk/config.json"
  fi
  echo "  作成: .sfk/config.json"
else
  echo "  維持: .sfk/config.json（既存設定を保護）"
fi

# ヘルパー: 存在しない場合のみテンプレートをコピー
copy_if_missing() {
  local src="$1"
  local rel="$2"
  local mode="${3:-}"
  local dst="${TARGET_DIR}/${rel}"
  if [ ! -f "$dst" ]; then
    mkdir -p "$(dirname "$dst")"
    cp "$src" "$dst"
    [ -n "$mode" ] && chmod "$mode" "$dst"
    echo "  作成: ${rel}"
  else
    echo "  維持: ${rel}（既存ファイルあり。必要に応じて ${KIT_ROOT}/templates を参考にマージしてください）"
  fi
}

# 3. 各ツール（Claude / AGY / VSCode / Orca / Git / GitHub / Docs）のシム・雛形を非破壊配置
copy_if_missing "${TPL}/claude/settings.json" ".claude/settings.json"
copy_if_missing "${TPL}/claude/worktreeinclude" ".worktreeinclude"
copy_if_missing "${TPL}/agents/hooks.json" ".agents/hooks.json"
copy_if_missing "${TPL}/agents/skills.json" ".agents/skills.json"
copy_if_missing "${TPL}/vscode/tasks.json" ".vscode/tasks.json"
copy_if_missing "${TPL}/orca/orca.yaml" "orca.yaml"
copy_if_missing "${TPL}/githooks/commit-msg" ".githooks/commit-msg" "+x"
copy_if_missing "${TPL}/githooks/pre-commit" ".githooks/pre-commit" "+x"
copy_if_missing "${TPL}/githooks/post-checkout" ".githooks/post-checkout" "+x"
copy_if_missing "${TPL}/github/ISSUE_TEMPLATE/feature.yml" ".github/ISSUE_TEMPLATE/feature.yml"
copy_if_missing "${TPL}/github/workflows/sfk-policy.yml" ".github/workflows/sfk-policy.yml"
copy_if_missing "${TPL}/docs/agents/issue-tracker.md" "docs/agents/issue-tracker.md"
copy_if_missing "${TPL}/docs/agents/domain.md" "docs/agents/domain.md"

# 4. .gitignore に自動同期対象を追記（べき等）
GITIGNORE="${TARGET_DIR}/.gitignore"
MARKER="# --- sfk (software-factory-kit) auto-synced files ---"
if [ ! -f "$GITIGNORE" ] || ! grep -Fq "$MARKER" "$GITIGNORE"; then
  {
    [ -f "$GITIGNORE" ] && echo ""
    echo "$MARKER"
    echo ".sfk/kit/"
    echo ".sfk/.cache/"
    echo ".sfk/.manifest"
    echo ".sfk/.last-deploy"
    echo ".sfk/.last-passed-tests"
    echo ".claude/CLAUDE.md"
    echo ".claude/agents/"
    echo ".claude/skills/harness-issues/"
    echo ".agents/rules/sfk-process.md"
  } >> "$GITIGNORE"
  echo "  更新: .gitignore（sfk 自動同期ファイルを除外追加）"
fi

# 5. git core.hooksPath を設定
if [ -d "${TARGET_DIR}/.git" ] || [ -f "${TARGET_DIR}/.git" ]; then
  git -C "$TARGET_DIR" config core.hooksPath .githooks 2>/dev/null || true
fi

# 6. 初回展開を実行
if [ "$SKIP_SYNC" -eq 0 ]; then
  SFK_PROJECT_ROOT="$TARGET_DIR" bash "${TARGET_DIR}/.sfk/sync.sh" --force
fi

echo "[sfk init] 完了しました。診断するには ./.sfk/sfk doctor を実行してください。"
