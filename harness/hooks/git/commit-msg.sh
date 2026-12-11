#!/bin/bash
# git commit-msg フック本体
set -u

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
LIB_DIR=$(cd "$SCRIPT_DIR/../lib" && pwd -P)
# shellcheck source=../lib/common.sh
. "$LIB_DIR/common.sh"

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
cd "$ROOT" || exit 1
export SFK_PROJECT_ROOT="$ROOT"

if ! sfk_ensure_node; then
  echo "[決まりの確かめ] node が見つからないため、コミットの決まりを確かめられませんでした（CI の policy ジョブで確かめます）。" >&2
  exit 0
fi

exec node "${SFK_KIT_DIR}/scripts/policy/check-commit.mjs" "$@"
