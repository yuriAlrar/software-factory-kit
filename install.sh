#!/bin/bash
# sfk（software-factory-kit）ワンライナー導入スクリプト
# 例: curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset nuxt
set -eu

REPO="${SFK_REPO:-yuriAlrar/software-factory-kit}"
REF="${SFK_REF:-main}"

# 引数に --repo / --ref が含まれていれば取得元にも反映する
args=("$@")
i=0
while [ "$i" -lt "${#args[@]}" ]; do
  case "${args[$i]}" in
    --repo) REPO="${args[$((i+1))]}"; i=$((i+2)) ;;
    --ref)  REF="${args[$((i+1))]}"; i=$((i+2)) ;;
    *)      i=$((i+1)) ;;
  esac
done

# ローカルソース指定があればそのまま実行
if [ -n "${SFK_LOCAL_SOURCE:-}" ] && [ -f "${SFK_LOCAL_SOURCE}/sync/init.sh" ]; then
  exec bash "${SFK_LOCAL_SOURCE}/sync/init.sh" "$@"
fi

# このスクリプト自体がリポジトリ内から直接実行された場合
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd -P || true)
if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/sync/init.sh" ]; then
  exec bash "${SCRIPT_DIR}/sync/init.sh" "$@"
fi

# macOS の mktemp は「mktemp -d」「mktemp -d -t <接頭辞>」では TMPDIR を見ない。テンプレートを明示して TMPDIR の下に作る (#90)
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sfk-install.XXXXXXXXXX") || { echo "[sfk install] エラー: 一時ディレクトリを作れませんでした（TMPDIR=${TMPDIR:-/tmp}）。" >&2; exit 1; }
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

echo "[sfk install] ${REPO}@${REF} を取得しています…"
curl -fsSL --max-time 20 -H "User-Agent: sfk-install" \
  "https://github.com/${REPO}/archive/${REF}.tar.gz" -o "${TMP_DIR}/kit.tar.gz"
tar -xzf "${TMP_DIR}/kit.tar.gz" -C "$TMP_DIR"
EXTRACTED=$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -1)

if [ -z "$EXTRACTED" ] || [ ! -f "${EXTRACTED}/sync/init.sh" ]; then
  echo "[sfk install] エラー: キットの展開に失敗しました。" >&2
  exit 1
fi

bash "${EXTRACTED}/sync/init.sh" "$@"
