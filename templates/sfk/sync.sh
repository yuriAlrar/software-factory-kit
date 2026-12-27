#!/bin/bash
# sfk 同期シム（導入先プロジェクトにコミットする入口）
# 処理の本体はキット側（.sfk/kit/sync/sync.sh）にある。ここはそれへ任せるだけで、
# キットが無いときだけ、使える同期の本体を探す・取得する。
# 使い方: sync.sh [--force] [--quiet] [--no-upgrade-check] [--status-file <path>]
# 引数と環境変数はそのまま引き継ぐ。標準出力には何も出さない。
set -u

FORCE=0
QUIET=0
STATUS_FILE=""
ARGS=("$@")
while [ "$#" -gt 0 ]; do
  case "$1" in
    --force|-f) FORCE=1; shift ;;
    --quiet|-q) QUIET=1; shift ;;
    --status-file) STATUS_FILE="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    *) shift ;;
  esac
done

# 任せた先から起動した処理の中では、もう任せない（R9）。状態ファイルがあれば、その旨を書く
if [ "${SFK_SYNC_DELEGATED:-}" = "1" ]; then
  if [ -n "$STATUS_FILE" ]; then
    { { printf 'state=%s\n' "skipped"; printf 'detail=%s\n' "nested-sync"; } > "$STATUS_FILE"; } 2>/dev/null || true
  fi
  exit 0
fi

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
if [ -n "${SFK_PROJECT_ROOT:-}" ] && [ -d "${SFK_PROJECT_ROOT}" ]; then
  PROJECT_ROOT=$(cd "$SFK_PROJECT_ROOT" && pwd -P)
elif [ "$(basename "$SCRIPT_DIR")" = ".sfk" ]; then
  PROJECT_ROOT=$(cd "$SCRIPT_DIR/.." && pwd -P)
else
  PROJECT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
fi

# 使える同期の本体か: 通常ファイル・読める・空でない・bash -n が通る
usable() {
  [ -f "$1" ] && [ -r "$1" ] && [ -s "$1" ] || return 1
  bash -n "$1" >/dev/null 2>&1
}

# 任せる（戻らない。終了コードは任せた先のもの）
delegate() {
  SFK_PROJECT_ROOT="$PROJECT_ROOT" SFK_SYNC_DELEGATED=1 exec bash "$1" ${ARGS[@]+"${ARGS[@]}"}
}

# 1. キットの同期の本体（新旧・中身は比べない）
KIT_SYNC="${PROJECT_ROOT}/.sfk/kit/sync/sync.sh"
usable "$KIT_SYNC" && delegate "$KIT_SYNC"

# ---- 以下はキットが使えないときの手順（R7） ----
CONFIG_FILE="${PROJECT_ROOT}/.sfk/config.json"
cfg_get() {
  local val
  if [ -f "$CONFIG_FILE" ] && command -v jq >/dev/null 2>&1; then
    val=$(jq -r "($1) | select(. != null)" "$CONFIG_FILE" 2>/dev/null || true)
    if [ -n "$val" ]; then printf '%s' "$val"; return 0; fi
  fi
  printf '%s' "$2"
}

write_status() {
  [ -n "$STATUS_FILE" ] || return 0
  { { printf 'state=%s\n' "$1"; printf 'detail=%s\n' "${2:-}"; } > "$STATUS_FILE"; } 2>/dev/null || true
  return 0
}

AUTO_SYNC=$(cfg_get '.kit.autoSync' 'true')
REPO=$(cfg_get '.kit.repo' 'yuriAlrar/software-factory-kit')
REF=$(cfg_get '.kit.ref' 'main')

# 2. SFK_LOCAL_SOURCE
if [ -n "${SFK_LOCAL_SOURCE:-}" ] && [ -d "${SFK_LOCAL_SOURCE}" ] && usable "${SFK_LOCAL_SOURCE}/sync/sync.sh"; then
  delegate "${SFK_LOCAL_SOURCE}/sync/sync.sh"
fi

# 3. リンクされた worktree なら、親のチェックアウトのキット
if command -v git >/dev/null 2>&1; then
  gd=$(cd "$PROJECT_ROOT" 2>/dev/null && git rev-parse --git-dir 2>/dev/null) || gd=""
  gc=$(cd "$PROJECT_ROOT" 2>/dev/null && git rev-parse --git-common-dir 2>/dev/null) || gc=""
  if [ -n "$gd" ] && [ -n "$gc" ]; then
    gd=$(cd "$PROJECT_ROOT" && cd "$gd" 2>/dev/null && pwd -P) || gd=""
    gc=$(cd "$PROJECT_ROOT" && cd "$gc" 2>/dev/null && pwd -P) || gc=""
    if [ -n "$gd" ] && [ -n "$gc" ] && [ "$gd" != "$gc" ]; then
      wt=$(git -C "$PROJECT_ROOT" worktree list --porcelain 2>/dev/null | awk 'NR==1{ if ($0 ~ /^worktree /) p=substr($0,10); next } /^$/ {exit} /^bare$/ {bare=1} END { if (!bare) print p }')
      if [ -n "$wt" ] && [ "$wt" != "$PROJECT_ROOT" ] && usable "${wt}/.sfk/kit/sync/sync.sh"; then
        delegate "${wt}/.sfk/kit/sync/sync.sh"
      fi
    fi
  fi
fi

# 4. キャッシュ（同期の本体と同じ置き場所の決め方）
primary="${SFK_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/sfk}"
if mkdir -p "$primary" 2>/dev/null && [ -w "$primary" ]; then
  CACHE_ROOT="$primary"
else
  CACHE_ROOT="${PROJECT_ROOT}/.sfk/.cache"
  mkdir -p "$CACHE_ROOT" 2>/dev/null || true
fi
SAFE_REPO=$(printf '%s' "$REPO" | tr '/:' '__')
SAFE_REF=$(printf '%s' "$REF" | tr '/:' '__')
CACHE_SLOT="${CACHE_ROOT}/${SAFE_REPO}/${SAFE_REF}"
CACHE_SRC="${CACHE_SLOT}/src"
usable "${CACHE_SRC}/sync/sync.sh" && delegate "${CACHE_SRC}/sync/sync.sh"

# どれも見つからない
if [ "$AUTO_SYNC" = "false" ] && [ "$FORCE" -eq 0 ]; then
  write_status "skipped" "autoSync=false"
  exit 0
fi

give_up() {
  [ "$QUIET" -eq 0 ] && echo "[sfk] 警告: リモートから取得できずローカルキャッシュも無いためスキップしました（オフラインまたはネットワーク制限）。" >&2
  write_status "offline-missing" "${REPO}@${REF}"
  exit 0
}

[ "${SFK_OFFLINE:-0}" = "1" ] && give_up
command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1 || give_up

remote_sha=$(curl -fsSL --max-time 5 -H "Accept: application/vnd.github.sha" -H "User-Agent: sfk-sync" \
  "https://api.github.com/repos/${REPO}/commits/${REF}" 2>/dev/null | tr -d '[:space:]' || true)
# API で取れなければ空のまま（後でアーカイブのハッシュで代用する。git ls-remote は使わない）

# macOS の mktemp は「mktemp -d」「mktemp -d -t <接頭辞>」では TMPDIR を見ない。テンプレートを明示して TMPDIR の下に作る (#90)
tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/sfk-sync.XXXXXXXXXX" 2>/dev/null) || tmp_dir=""
if [ -z "$tmp_dir" ]; then
  # ネットワーク不通と見分けられるよう、手元で作れなかったことを出す（--quiet のときは出さない）
  [ "$QUIET" -eq 0 ] && echo "[sfk] 警告: 一時ディレクトリを作れませんでした（TMPDIR=${TMPDIR:-/tmp}）。" >&2
  give_up
fi
tarball="${tmp_dir}/kit.tar.gz"
if ! curl -fsSL --max-time 15 -H "User-Agent: sfk-sync" "https://github.com/${REPO}/archive/${REF}.tar.gz" -o "$tarball" 2>/dev/null; then
  rm -rf "$tmp_dir"; give_up
fi
mkdir -p "${tmp_dir}/extract"
if ! tar -xzf "$tarball" -C "${tmp_dir}/extract" 2>/dev/null; then
  rm -rf "$tmp_dir"; give_up
fi
extracted=$(find "${tmp_dir}/extract" -mindepth 1 -maxdepth 1 -type d | head -1)
if [ -z "$extracted" ] || [ ! -f "${extracted}/sync/deploy.sh" ] || ! usable "${extracted}/sync/sync.sh"; then
  rm -rf "$tmp_dir"; give_up
fi
[ -n "$remote_sha" ] || remote_sha=$(shasum "$tarball" | cut -c1-12)

# キャッシュに残す（同期の本体が TTL の中として扱えるよう .sha と .fetched_at も書く）
mkdir -p "$CACHE_SLOT" 2>/dev/null
rm -rf "${CACHE_SRC}.tmp"
if ! { mv "$extracted" "${CACHE_SRC}.tmp" && rm -rf "$CACHE_SRC" && mv "${CACHE_SRC}.tmp" "$CACHE_SRC"; } 2>/dev/null; then
  rm -rf "$tmp_dir"; give_up
fi
{ printf '%s\n' "$remote_sha" > "${CACHE_SLOT}/.sha"; } 2>/dev/null || true
{ date +%s > "${CACHE_SLOT}/.fetched_at"; } 2>/dev/null || true
rm -rf "$tmp_dir"

# 取得は済んだので、任せた先ではアーカイブを取り直さない
export SFK_SYNC_FETCHED=1
delegate "${CACHE_SRC}/sync/sync.sh"
