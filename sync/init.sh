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

mkdir -p "${TARGET_DIR}/.sfk"

# 1. .sfk/config.json（既存があれば保護）
CONFIG_CREATED=0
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
  CONFIG_CREATED=1
  # 作ったときだけ、testWatchPaths の候補を導入先に実在するパスに絞る（実在するものが無ければ空＝全変更で流す）
  if command -v node >/dev/null 2>&1 && [ -f "${KIT_ROOT}/scripts/watch-paths.mjs" ]; then
    node "${KIT_ROOT}/scripts/watch-paths.mjs" "$TARGET_DIR" </dev/null || true
  fi
else
  echo "  維持: .sfk/config.json（既存設定を保護）"
fi

# 作ったときだけ、typecheck が pyright で、pyright が見つからなければ typecheck を空にする（python プリセット）
if [ "$CONFIG_CREATED" -eq 1 ] && ! command -v pyright >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs")
    const file = process.argv[1]
    try {
      const c = JSON.parse(fs.readFileSync(file, "utf8"))
      const t = c && c.commands && c.commands.typecheck
      if (typeof t === "string" && /^\s*pyright(\s|$)/.test(t)) {
        c.commands.typecheck = ""
        fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n")
        console.log("  調整: pyright が見つからないため、commands.typecheck を空にしました")
      }
    } catch {}
  ' "${TARGET_DIR}/.sfk/config.json" </dev/null || true
fi

# 2. シム・テンプレート配置と非破壊マージ（upgrade-templates.mjs に一本化）
if command -v node >/dev/null 2>&1 && [ -f "${KIT_ROOT}/scripts/upgrade-templates.mjs" ]; then
  SFK_PROJECT_ROOT="$TARGET_DIR" SFK_KIT_DIR="$KIT_ROOT" node "${KIT_ROOT}/scripts/upgrade-templates.mjs" --apply
else
  # Node が無い場合のフォールバック（最小シムのみ配置）
  cp "${TPL}/sfk/sync.sh" "${TARGET_DIR}/.sfk/sync.sh"
  cp "${TPL}/sfk/run-hook.sh" "${TARGET_DIR}/.sfk/run-hook.sh"
  cp "${TPL}/sfk/sfk" "${TARGET_DIR}/.sfk/sfk"
  chmod +x "${TARGET_DIR}/.sfk/sync.sh" "${TARGET_DIR}/.sfk/run-hook.sh" "${TARGET_DIR}/.sfk/sfk"
fi

# 3. 初回展開を実行（.sfk/kit/・ハーネス・自動同期 Git フック .sfk/.githooks/・.worktreeinclude）
if [ "$SKIP_SYNC" -eq 0 ]; then
  SFK_PROJECT_ROOT="$TARGET_DIR" bash "${TARGET_DIR}/.sfk/sync.sh" --force --no-upgrade-check
fi

# 4. Git の入口（共通フック置き場の中継）を整える。core.hooksPath は .sfk/.githooks に書かない
if [ -f "${KIT_ROOT}/sync/git-entry.sh" ]; then
  bash "${KIT_ROOT}/sync/git-entry.sh" "$TARGET_DIR" hooks --quiet </dev/null >/dev/null 2>&1 || true
fi

# 5. 自動同期ファイル（.sfk/.manifest）のうち Git 追跡されたまま残っているものを検知して案内（#19）
if [ -f "${TARGET_DIR}/.sfk/.manifest" ] && command -v git >/dev/null 2>&1 && git -C "$TARGET_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  manifest_files=()
  while IFS= read -r rel; do
    [ -n "$rel" ] && manifest_files+=("$rel")
  done < "${TARGET_DIR}/.sfk/.manifest"
  if [ "${#manifest_files[@]}" -gt 0 ]; then
    tracked_files=()
    while IFS= read -r t; do
      [ -n "$t" ] && tracked_files+=("$t")
    done < <(git -C "$TARGET_DIR" ls-files -- "${manifest_files[@]}" 2>/dev/null || true)
    if [ "${#tracked_files[@]}" -gt 0 ]; then
      echo "" >&2
      echo "[sfk init] 警告: 自動同期対象のファイルが Git 追跡されたまま残っています（${#tracked_files[@]} 件）。" >&2
      echo "  .gitignore へ追記しても既存の追跡は解除されません。以下で追跡を解除してください（ローカルファイルは残ります）:" >&2
      printf '  git rm --cached' >&2
      for t in "${tracked_files[@]}"; do
        printf ' %q' "$t" >&2
      done
      printf '\n\n' >&2
    fi
  fi
fi

echo "[sfk init] 完了しました。診断するには ./.sfk/sfk doctor を実行してください。"
