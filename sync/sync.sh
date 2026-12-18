#!/bin/bash
# sfk（software-factory-kit）ブートストラップ同期スクリプト
# 2段階（Step 1: TTL 付き Fetch → Step 2: Worktree/PJ への Deploy）で最新ハーネスを配置する。
# 使い方: sync.sh [--force] [--quiet] [--no-upgrade-check] [--status-file <path>]
set -u

FORCE=0
QUIET=0
NO_UPGRADE_CHECK=0
STATUS_FILE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --force|-f) FORCE=1; shift ;;
    --quiet|-q) QUIET=1; shift ;;
    --no-upgrade-check) NO_UPGRADE_CHECK=1; shift ;;
    --status-file) STATUS_FILE="${2:-}"; shift 2 ;;
    *) shift ;;
  esac
done

log() {
  [ "$QUIET" -eq 0 ] && echo "[sfk] $*" >&2
  return 0
}

write_status() {
  local state="$1"
  local detail="${2:-}"
  if [ -n "$STATUS_FILE" ]; then
    {
      printf 'state=%s\n' "$state"
      printf 'detail=%s\n' "$detail"
    } > "$STATUS_FILE" 2>/dev/null || true
  fi
}

send_desktop_notify() {
  local title="$1"
  local body="$2"
  if command -v osascript >/dev/null 2>&1; then
    osascript -e "display notification \"${body//\"/\\\"}\" with title \"${title//\"/\\\"}\"" >/dev/null 2>&1 || true
  elif command -v notify-send >/dev/null 2>&1; then
    notify-send "$title" "$body" >/dev/null 2>&1 || true
  fi
}

# プロジェクトルートを解決
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
if [ -n "${SFK_PROJECT_ROOT:-}" ] && [ -d "${SFK_PROJECT_ROOT}" ]; then
  PROJECT_ROOT=$(cd "$SFK_PROJECT_ROOT" && pwd -P)
elif [ "$(basename "$SCRIPT_DIR")" = ".sfk" ]; then
  PROJECT_ROOT=$(cd "$SCRIPT_DIR/.." && pwd -P)
else
  PROJECT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
fi

CONFIG_FILE="${PROJECT_ROOT}/.sfk/config.json"

cfg_get() {
  local expr="$1"
  local fallback="$2"
  if [ -f "$CONFIG_FILE" ] && command -v jq >/dev/null 2>&1; then
    local val
    val=$(jq -r "($expr) | select(. != null)" "$CONFIG_FILE" 2>/dev/null || true)
    if [ -n "$val" ]; then
      printf '%s' "$val"
      return 0
    fi
  fi
  printf '%s' "$fallback"
}

# Git 入口の整備（中継・.worktreeinclude・worktree への写し）を kit のスクリプトに任せる。失敗しても同期は止めない。
# 標準出力には何も出さない（AGY のセッション開始は標準出力が protojson のみ）。
run_git_entry() {
  local mode="$1"
  local ge="${PROJECT_ROOT}/.sfk/kit/sync/git-entry.sh"
  if [ ! -f "$ge" ] && [ "${SFK_WORKTREE_CREATED:-}" = "1" ] && command -v git >/dev/null 2>&1; then
    # kit が未展開の新しい worktree（autoSync=false、またはオフラインでキャッシュ空）: 作成の合図の写しだけは親のチェックアウトの kit で行う
    local parent
    parent=$(git -C "$PROJECT_ROOT" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')
    [ -n "$parent" ] && ge="${parent}/.sfk/kit/sync/git-entry.sh"
  fi
  [ -f "$ge" ] || return 0
  local args=()
  [ "$QUIET" -eq 1 ] && args+=(--quiet)
  bash "$ge" "$PROJECT_ROOT" "$mode" ${args[@]+"${args[@]}"} </dev/null >/dev/null || true
  return 0
}

AUTO_SYNC=$(cfg_get '.kit.autoSync' 'true')
if [ "$AUTO_SYNC" = "false" ] && [ "$FORCE" -eq 0 ]; then
  write_status "skipped" "autoSync=false"
  run_git_entry copy
  exit 0
fi

REPO=$(cfg_get '.kit.repo' 'yuriAlrar/software-factory-kit')
REF=$(cfg_get '.kit.ref' 'main')
TTL=$(cfg_get '.kit.syncIntervalSeconds' '3600')
AUTO_UPGRADE_TPL=$(cfg_get '.kit.autoUpgradeTemplates' 'false')
DESKTOP_NOTIFY=$(cfg_get '.kit.desktopNotify' 'false')
LAST_DEPLOY="${PROJECT_ROOT}/.sfk/.last-deploy"
PREV_STAMP=""
[ -f "$LAST_DEPLOY" ] && PREV_STAMP=$(head -1 "$LAST_DEPLOY" 2>/dev/null || true)

check_template_upgrades() {
  [ "$NO_UPGRADE_CHECK" -eq 1 ] && return 0
  local upgrade_script="${PROJECT_ROOT}/.sfk/kit/scripts/upgrade-templates.mjs"
  [ -f "$upgrade_script" ] || return 0
  command -v node >/dev/null 2>&1 || return 0

  if [ "$AUTO_UPGRADE_TPL" = "true" ]; then
    SFK_PROJECT_ROOT="$PROJECT_ROOT" SFK_KIT_DIR="${PROJECT_ROOT}/.sfk/kit" \
      node "$upgrade_script" --apply >&2 2>/dev/null || true
    return 0
  fi

  local pending
  pending=$(SFK_PROJECT_ROOT="$PROJECT_ROOT" SFK_KIT_DIR="${PROJECT_ROOT}/.sfk/kit" \
    node "$upgrade_script" --check --brief 2>/dev/null || true)
  if [ -n "$pending" ]; then
    local notice="シム/設定テンプレートの更新があります（${pending}）。反映するには ./.sfk/sfk update を実行してください。"
    echo "[sfk] ${notice}" >&2
    if [ "$DESKTOP_NOTIFY" = "true" ]; then
      send_desktop_notify "sfk ($(basename "$PROJECT_ROOT"))" "$notice"
    fi
  fi
}

# 展開の完全さ: .sfk/.manifest があり、空でない全行のパスが通常ファイルとして存在する。
# .sfk/.githooks/ 配下は実行権限も要る。
deploy_is_complete() {
  local manifest="${PROJECT_ROOT}/.sfk/.manifest"
  [ -f "$manifest" ] || return 1
  local rel
  while IFS= read -r rel || [ -n "$rel" ]; do
    case "$rel" in *[![:space:]]*) ;; *) continue ;; esac
    [ -f "${PROJECT_ROOT}/${rel}" ] || return 1
    case "$rel" in
      .sfk/.githooks/*) [ -x "${PROJECT_ROOT}/${rel}" ] || return 1 ;;
    esac
  done < "$manifest"
  return 0
}

deploy_from_source() {
  local src_dir="$1"
  local stamp="$2"
  local deploy_script="${src_dir}/sync/deploy.sh"
  if [ ! -f "$deploy_script" ]; then
    log "警告: ${deploy_script} が見つからないため展開をスキップします。"
    write_status "error" "missing-deploy"
    return 0
  fi

  if [ "$FORCE" -eq 0 ] && [ -n "$PREV_STAMP" ] && [ "$PREV_STAMP" = "$stamp" ] && [ -f "${PROJECT_ROOT}/.sfk/kit/VERSION" ] && deploy_is_complete; then
    write_status "up-to-date" "$stamp"
    check_template_upgrades
    return 0
  fi

  if bash "$deploy_script" "$src_dir" "$PROJECT_ROOT" "$stamp"; then
    local ver="unknown"
    [ -f "${PROJECT_ROOT}/.sfk/kit/VERSION" ] && ver=$(tr -d '[:space:]' < "${PROJECT_ROOT}/.sfk/kit/VERSION")
    if [ -z "$PREV_STAMP" ]; then
      log "初回展開しました（v${ver} / ${stamp}）。"
      write_status "deployed" "v${ver} (${stamp})"
    elif [ "$PREV_STAMP" != "$stamp" ]; then
      log "更新しました（v${ver} / ${stamp}）。"
      write_status "updated" "v${ver} (${stamp})"
    else
      log "再展開しました（v${ver} / ${stamp}）。"
      write_status "redeployed" "v${ver} (${stamp})"
    fi
    check_template_upgrades
  else
    log "警告: 展開に失敗しました（フェイルオープンで続行）。"
    write_status "error" "deploy-failed"
  fi
}

# ローカルソースモード（開発・テスト用）
if [ -n "${SFK_LOCAL_SOURCE:-}" ] && [ -d "${SFK_LOCAL_SOURCE}" ]; then
  local_rev=$(git -C "$SFK_LOCAL_SOURCE" rev-parse --short HEAD 2>/dev/null || echo "local")
  local_hash=$(find "$SFK_LOCAL_SOURCE" -maxdepth 4 -not -path '*/.git/*' -type f -exec ls -l {} + 2>/dev/null | shasum | cut -c1-12 || echo "0")
  deploy_from_source "$SFK_LOCAL_SOURCE" "local@${local_rev}@${local_hash}"
  run_git_entry all
  exit 0
fi

# キャッシュディレクトリの決定（グローバルキャッシュ優先、書けなければ PJ 内 .sfk/.cache にフォールバック）
pick_cache_root() {
  local primary="${SFK_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/sfk}"
  if mkdir -p "$primary" 2>/dev/null && [ -w "$primary" ]; then
    printf '%s' "$primary"
    return 0
  fi
  local fallback="${PROJECT_ROOT}/.sfk/.cache"
  mkdir -p "$fallback" 2>/dev/null || true
  printf '%s' "$fallback"
}

CACHE_ROOT=$(pick_cache_root)
SAFE_REPO=$(printf '%s' "$REPO" | tr '/:' '__')
SAFE_REF=$(printf '%s' "$REF" | tr '/:' '__')
CACHE_SLOT="${CACHE_ROOT}/${SAFE_REPO}/${SAFE_REF}"
CACHE_SRC="${CACHE_SLOT}/src"
CACHE_SHA_FILE="${CACHE_SLOT}/.sha"
CACHE_TIME_FILE="${CACHE_SLOT}/.fetched_at"

now_epoch=$(date +%s)
cached_sha=""
[ -f "$CACHE_SHA_FILE" ] && cached_sha=$(tr -d '[:space:]' < "$CACHE_SHA_FILE" 2>/dev/null || true)
fetched_at=0
[ -f "$CACHE_TIME_FILE" ] && fetched_at=$(tr -d '[:space:]' < "$CACHE_TIME_FILE" 2>/dev/null || echo 0)

# Step 1: Fetch 判定（TTL 内 & キャッシュ済みならネットワーク接続しない）
need_fetch=0
if [ "$FORCE" -eq 1 ] || [ ! -d "$CACHE_SRC" ] || [ -z "$cached_sha" ]; then
  need_fetch=1
else
  elapsed=$((now_epoch - fetched_at))
  if [ "$elapsed" -ge "$TTL" ]; then
    need_fetch=1
  fi
fi

offline_fallback=0
if [ "$need_fetch" -eq 1 ] && [ "${SFK_OFFLINE:-0}" != "1" ]; then
  if command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
    remote_sha=$(curl -fsSL --max-time 5 \
      -H "Accept: application/vnd.github.sha" \
      -H "User-Agent: sfk-sync" \
      "https://api.github.com/repos/${REPO}/commits/${REF}" 2>/dev/null | tr -d '[:space:]' || true)

    if [ -z "$remote_sha" ] && command -v git >/dev/null 2>&1; then
      remote_sha=$(git ls-remote "https://github.com/${REPO}.git" "refs/heads/${REF}" "refs/tags/${REF}" 2>/dev/null | head -1 | awk '{print $1}' || true)
    fi

    if [ -n "$remote_sha" ] && [ "$remote_sha" = "$cached_sha" ] && [ -d "$CACHE_SRC" ]; then
      mkdir -p "$CACHE_SLOT"
      printf '%s\n' "$now_epoch" > "$CACHE_TIME_FILE" 2>/dev/null || true
    else
      tmp_dir=$(mktemp -d 2>/dev/null || mktemp -d -t sfk)
      tarball="${tmp_dir}/kit.tar.gz"
      if curl -fsSL --max-time 15 -H "User-Agent: sfk-sync" \
        "https://github.com/${REPO}/archive/${REF}.tar.gz" -o "$tarball" 2>/dev/null; then
        mkdir -p "${tmp_dir}/extract"
        if tar -xzf "$tarball" -C "${tmp_dir}/extract" 2>/dev/null; then
          extracted=$(find "${tmp_dir}/extract" -mindepth 1 -maxdepth 1 -type d | head -1)
          if [ -n "$extracted" ] && [ -f "${extracted}/sync/deploy.sh" ]; then
            mkdir -p "$CACHE_SLOT"
            rm -rf "${CACHE_SRC}.tmp"
            mv "$extracted" "${CACHE_SRC}.tmp"
            rm -rf "$CACHE_SRC"
            mv "${CACHE_SRC}.tmp" "$CACHE_SRC"
            if [ -z "$remote_sha" ]; then
              remote_sha=$(shasum "$tarball" | cut -c1-12)
            fi
            cached_sha="$remote_sha"
            printf '%s\n' "$cached_sha" > "$CACHE_SHA_FILE" 2>/dev/null || true
            printf '%s\n' "$now_epoch" > "$CACHE_TIME_FILE" 2>/dev/null || true
          else
            offline_fallback=1
          fi
        else
          offline_fallback=1
        fi
      else
        offline_fallback=1
      fi
      rm -rf "$tmp_dir"
    fi
  else
    offline_fallback=1
  fi
elif [ "${SFK_OFFLINE:-0}" = "1" ]; then
  offline_fallback=1
fi

# Step 2: Deploy（キャッシュがあれば Worktree へ展開）
if [ -d "$CACHE_SRC" ] && [ -f "${CACHE_SRC}/sync/deploy.sh" ]; then
  short_sha=$(printf '%s' "${cached_sha:-cached}" | cut -c1-12)
  deploy_from_source "$CACHE_SRC" "${REPO}@${REF}@${short_sha}"
  if [ "$offline_fallback" -eq 1 ] && [ "$FORCE" -eq 1 ]; then
    log "注意: リモート確認できなかったためローカルキャッシュ（${short_sha}）を使用しました。"
  fi
else
  log "警告: リモートから取得できずローカルキャッシュも無いためスキップしました（オフラインまたはネットワーク制限）。"
  write_status "offline-missing" "${REPO}@${REF}"
fi

run_git_entry all
exit 0
