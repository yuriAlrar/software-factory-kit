#!/bin/bash
# sfk（software-factory-kit）ブートストラップ同期スクリプト
# 2段階（Step 1: TTL 付き Fetch → Step 2: Worktree/PJ への Deploy）で最新ハーネスを配置する。
# 使い方: sync.sh [--force] [--quiet] [--no-upgrade-check] [--status-file <path>]
set -u

FORCE=0
QUIET=0
NO_UPGRADE_CHECK=0
STATUS_FILE=""
ORIG_ARGS=("$@")

# 同期の実行をまたぐ印（R9。この実行と、そこから起動した処理の中だけで効く）
#   SFK_SYNC_RESTARTED=1 : 取得元の同期の本体でやり直した処理（もう一度やり直さない）
#   SFK_SYNC_FETCHED=1   : 取得済み（アーカイブを取り直さない）
#   SFK_SYNC_KIT_VERSION : やり直す前の処理が決めた版
RESTARTED=0
[ "${SFK_SYNC_RESTARTED:-}" = "1" ] && RESTARTED=1
ALREADY_FETCHED=0
[ "${SFK_SYNC_FETCHED:-}" = "1" ] && ALREADY_FETCHED=1
INHERITED_VERSION="${SFK_SYNC_KIT_VERSION:-}"
INHERITED_FALLBACK="${SFK_SYNC_OFFLINE_FALLBACK:-0}"
unset SFK_SYNC_FETCHED SFK_SYNC_KIT_VERSION SFK_SYNC_OFFLINE_FALLBACK

while [ "$#" -gt 0 ]; do
  case "$1" in
    --force|-f) FORCE=1; shift ;;
    --quiet|-q) QUIET=1; shift ;;
    --no-upgrade-check) NO_UPGRADE_CHECK=1; shift ;;
    --status-file) STATUS_FILE="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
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
      {
        printf 'state=%s\n' "$state"
        printf 'detail=%s\n' "$detail"
      } > "$STATUS_FILE"
    } 2>/dev/null || true
  fi
}

# 使える同期の本体か: 通常ファイル・読める・空でない・bash -n が通る（何も出力しない）
is_usable_sync_body() {
  local f="$1"
  [ -f "$f" ] && [ -r "$f" ] && [ -s "$f" ] || return 1
  bash -n "$f" >/dev/null 2>&1
}

# 取得元の sync/sync.sh が、いま動いている自分のファイルとバイト単位で違い、使えるなら、それに任せて処理をやり直す（R2）。
# 1 回の同期の実行でやり直すのは 1 回まで。取得は済んだものとして、やり直した先ではアーカイブを取り直さない。
restart_with_source_if_different() {
  local src_dir="$1" cand="${1}/sync/sync.sh" rc
  [ "$RESTARTED" -eq 0 ] || return 0
  [ -f "$0" ] || return 0
  cmp -s "$0" "$cand" 2>/dev/null
  rc=$?
  [ "$rc" -eq 1 ] || return 0
  is_usable_sync_body "$cand" || return 0
  SFK_PROJECT_ROOT="$PROJECT_ROOT" SFK_SYNC_RESTARTED=1 SFK_SYNC_FETCHED=1 SFK_SYNC_KIT_VERSION="${KIT_VERSION:-}" SFK_SYNC_OFFLINE_FALLBACK="${offline_fallback:-0}" \
    exec bash "$cand" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
  return 0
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
[ -f "$LAST_DEPLOY" ] && PREV_STAMP=$(LC_ALL=C tr -d '\000' < "$LAST_DEPLOY" 2>/dev/null | head -1 || true)

# ---- 版（#73）: 版の正本は版のタグ。VERSION の中身は版として使わない ----
VERSION_TAG_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
KIT_VERSION="unknown"

is_version_tag() {
  printf '%s\n' "${1:-}" | grep -Eq "$VERSION_TAG_RE"
}

# 標準入力のタグ名（1 行 1 つ）から、版のタグのうち最大のものを出す（無ければ空）
max_version_tag() {
  grep -E "$VERSION_TAG_RE" | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -1
}

# コミットの全桁（SHA-1 は 40 桁・SHA-256 は 64 桁）か
is_full_sha() {
  printf '%s\n' "${1:-}" | grep -Eq '^([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$'
}

# 前の同期の .last-deploy の version=（版のタグの形のときだけ。同じスタンプのときだけ使う）
prev_deploy_version() {
  local stamp="$1" v=""
  [ -f "$LAST_DEPLOY" ] && [ -n "$PREV_STAMP" ] && [ "$PREV_STAMP" = "$stamp" ] || return 0
  v=$(LC_ALL=C tr -d '\000' < "$LAST_DEPLOY" 2>/dev/null | LC_ALL=C sed -n 's/^version=//p' | LC_ALL=C head -1 | LC_ALL=C tr -d '[:space:]')
  is_version_tag "$v" && printf '%s' "$v"
  return 0
}

# 同じコミットについて前に調べた結果（キャッシュの .version: 「<コミット> <版>」の行）
cached_version_for() {
  local sha="$1" file="${CACHE_SLOT:-}/.version" v=""
  [ -n "${CACHE_SLOT:-}" ] && [ -f "$file" ] || return 0
  v=$(awk -v s="$sha" '$1 == s {r = $2} END {print r}' "$file" 2>/dev/null)
  if [ "$v" = "unknown" ] || is_version_tag "$v"; then
    printf '%s' "$v"
  fi
  return 0
}

store_cached_version() {
  local sha="$1" ver="$2" file="${CACHE_SLOT:-}/.version" tmp
  [ -n "${CACHE_SLOT:-}" ] || return 0
  mkdir -p "$CACHE_SLOT" 2>/dev/null || return 0
  tmp="${file}.tmp.$$"
  {
    [ -f "$file" ] && awk -v s="$sha" '$1 != s' "$file" 2>/dev/null | tail -49
    printf '%s %s\n' "$sha" "$ver"
  } > "$tmp" 2>/dev/null && mv "$tmp" "$file" 2>/dev/null || rm -f "$tmp" 2>/dev/null
  return 0
}

# 子プロセス（git-remote-https など）ごと止める
kill_tree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null); do
    kill_tree "$child"
  done
  kill "$pid" 2>/dev/null
  return 0
}

# 5 秒までで git ls-remote を流す（引数は ls-remote 以降のすべて）（標準出力に結果を出す。時間切れ・失敗は 1）。
# 認証は聞かない（GIT_TERMINAL_PROMPT=0）。時間切れのときは git の子プロセスごと止め、待ちの sleep も残さない。
bounded_ls_remote() {
  local out pid wd rc
  out=$(mktemp "${TMPDIR:-/tmp}/sfk-tags.XXXXXX" 2>/dev/null) || return 1
  ( GIT_TERMINAL_PROMPT=0 exec git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=5 ls-remote "$@" ) > "$out" 2>/dev/null </dev/null &
  pid=$!
  # sleep が小数を受け付けない環境では 1 秒刻みにする（打ち切りを 5 秒より早めない）
  local step=0.2 ticks=25
  sleep 0.01 2>/dev/null || { step=1; ticks=5; }
  (
    i=0
    while [ "$i" -lt "$ticks" ]; do
      kill -0 "$pid" 2>/dev/null || exit 0
      sleep "$step"
      i=$((i + 1))
    done
    kill_tree "$pid"
  ) >/dev/null 2>&1 </dev/null &
  wd=$!
  wait "$pid" 2>/dev/null
  rc=$?
  wait "$wd" 2>/dev/null
  [ "$rc" -eq 0 ] && cat "$out"
  rm -f "$out"
  [ "$rc" -eq 0 ]
}

ls_remote_tags() {
  bounded_ls_remote --tags "https://github.com/${REPO}.git"
}

# git ls-remote --tags の出力（標準入力）から、コミット $1 を指すタグ名を出す。
# 注釈付きタグは「refs/tags/<名前>^{}」の行のコミットを指すものとし、その行が無いタグは自分の行のコミットを指すものとする。
tags_pointing_at() {
  awk -F'\t' -v want="$1" '
    BEGIN { want = tolower(want) }
    $2 !~ /^refs\/tags\// { next }
    {
      n = substr($2, 11)
      if (n ~ /\^\{\}$/) { sub(/\^\{\}$/, "", n); sha[n] = tolower($1); peeled[n] = 1 }
      else if (!(n in peeled)) sha[n] = tolower($1)
    }
    END { for (n in sha) if (sha[n] == want) print n }
  '
}

# 取得元から展開するコミットの版を決めて KIT_VERSION に入れる。
#   $1=スタンプ  $2=コミット（全桁でなければ unknown）  $3=1 ならネットワークに出たので版のタグを調べる
# 取れなかったとき・調べなかったときは、同じコミットについて前に調べた結果。それも無ければ unknown。
resolve_remote_version() {
  local stamp="$1" sha="$2" online="$3" listing names found="" got=0 v=""
  KIT_VERSION="unknown"
  is_full_sha "$sha" || return 0
  if [ "$online" = "1" ] && command -v git >/dev/null 2>&1; then
    if listing=$(ls_remote_tags); then
      got=1
      names=$(printf '%s\n' "$listing" | tags_pointing_at "$sha")
      found=$(printf '%s\n' "$names" | max_version_tag)
    fi
  fi
  if [ "$got" -eq 1 ]; then
    KIT_VERSION="${found:-unknown}"
    store_cached_version "$sha" "$KIT_VERSION"
    return 0
  fi
  v=$(cached_version_for "$sha")
  [ -n "$v" ] || v=$(prev_deploy_version "$stamp")
  KIT_VERSION="${v:-unknown}"
  return 0
}

# SFK_LOCAL_SOURCE（開発・テスト用）: その git リポジトリの HEAD を指す版のタグ
resolve_local_version() {
  local found="" top="" dir=""
  if command -v git >/dev/null 2>&1; then
    # そのディレクトリ自身がリポジトリの最上位のときだけ見る（親のリポジトリのタグを拾わない）
    dir=$(cd "$1" 2>/dev/null && pwd -P) || dir=""
    top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) && top=$(cd "$top" 2>/dev/null && pwd -P) || top=""
    if [ -n "$dir" ] && [ "$dir" = "$top" ]; then
      found=$(git -C "$1" tag --points-at HEAD 2>/dev/null | max_version_tag || true)
    fi
  fi
  KIT_VERSION="${found:-unknown}"
  return 0
}

# 同じコミットのまま版だけ変わったとき、.last-deploy の version= の行だけを書き換える（ほかの行は変えない）
rewrite_deploy_version() {
  [ -f "$LAST_DEPLOY" ] || return 0
  local cur has=0 tmp
  cur=$(LC_ALL=C tr -d '\000' < "$LAST_DEPLOY" 2>/dev/null | LC_ALL=C sed -n 's/^version=//p' | LC_ALL=C head -1)
  [ "$cur" = "$KIT_VERSION" ] && return 0
  LC_ALL=C grep -aq '^version=' "$LAST_DEPLOY" 2>/dev/null && has=1
  tmp="${LAST_DEPLOY}.tmp.$$"
  if LC_ALL=C awk -v v="$KIT_VERSION" -v has="$has" '
    NR == 1 { print; if (has == 0) print "version=" v; next }
    /^version=/ { if (!done) print "version=" v; done = 1; next }
    { print }
  ' "$LAST_DEPLOY" > "$tmp" 2>/dev/null; then
    mv "$tmp" "$LAST_DEPLOY" 2>/dev/null || rm -f "$tmp" 2>/dev/null
  else
    rm -f "$tmp" 2>/dev/null
  fi
  return 0
}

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

  if [ "$FORCE" -eq 0 ] && [ -n "$PREV_STAMP" ] && [ "$PREV_STAMP" = "$stamp" ] && [ -f "${PROJECT_ROOT}/.sfk/kit/VERSION" ] && deploy_is_complete && is_usable_sync_body "${PROJECT_ROOT}/.sfk/kit/sync/sync.sh"; then
    rewrite_deploy_version
    write_status "up-to-date" "$stamp"
    check_template_upgrades
    return 0
  fi

  if SFK_SYNC_QUIET="$QUIET" bash "$deploy_script" "$src_dir" "$PROJECT_ROOT" "$stamp" "$KIT_VERSION"; then
    local ver="$KIT_VERSION"
    if [ -z "$PREV_STAMP" ]; then
      log "初回展開しました（${ver} / ${stamp}）。"
      write_status "deployed" "${ver} (${stamp})"
    elif [ "$PREV_STAMP" != "$stamp" ]; then
      log "更新しました（${ver} / ${stamp}）。"
      write_status "updated" "${ver} (${stamp})"
    else
      log "再展開しました（${ver} / ${stamp}）。"
      write_status "redeployed" "${ver} (${stamp})"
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
  resolve_local_version "$SFK_LOCAL_SOURCE"
  restart_with_source_if_different "$SFK_LOCAL_SOURCE"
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
if [ "$ALREADY_FETCHED" -eq 1 ]; then
  need_fetch=0
elif [ "$FORCE" -eq 1 ] || [ ! -d "$CACHE_SRC" ] || [ -z "$cached_sha" ]; then
  need_fetch=1
else
  elapsed=$((now_epoch - fetched_at))
  if [ "$elapsed" -ge "$TTL" ]; then
    need_fetch=1
  fi
fi

offline_fallback=0
went_network=0
# シムが取得した直後は、ネットワークに出た扱い（版のタグを調べる）。やり直した処理は版を引き継ぐ
[ "$ALREADY_FETCHED" -eq 1 ] && [ "$RESTARTED" -eq 0 ] && went_network=1
# やり直す前に取得できていなかったとき、その印を引き継ぐ（「注意: リモート確認できなかった…」のログを残す）
[ "$RESTARTED" -eq 1 ] && [ "$INHERITED_FALLBACK" = "1" ] && offline_fallback=1
if [ "$need_fetch" -eq 1 ] && [ "${SFK_OFFLINE:-0}" != "1" ]; then
  if command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
    went_network=1
    remote_sha=$(curl -fsSL --max-time 5 \
      -H "Accept: application/vnd.github.sha" \
      -H "User-Agent: sfk-sync" \
      "https://api.github.com/repos/${REPO}/commits/${REF}" 2>/dev/null | tr -d '[:space:]' || true)

    if [ -z "$remote_sha" ] && command -v git >/dev/null 2>&1; then
      remote_sha=$(bounded_ls_remote "https://github.com/${REPO}.git" "refs/heads/${REF}" "refs/tags/${REF}" 2>/dev/null | head -1 | awk '{print $1}' || true)
    fi

    if [ -n "$remote_sha" ] && [ "$remote_sha" = "$cached_sha" ] && [ -d "$CACHE_SRC" ]; then
      mkdir -p "$CACHE_SLOT"
      printf '%s\n' "$now_epoch" > "$CACHE_TIME_FILE" 2>/dev/null || true
    else
      # macOS の mktemp は「mktemp -d」「mktemp -d -t <接頭辞>」では TMPDIR を見ない。テンプレートを明示して TMPDIR の下に作る (#90)
      tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/sfk-sync.XXXXXXXXXX" 2>/dev/null) || tmp_dir=""
      # ネットワーク不通と見分けられるよう、手元で作れなかったことを出す（--quiet のときは出さない）
      [ -n "$tmp_dir" ] || log "警告: 一時ディレクトリを作れませんでした（TMPDIR=${TMPDIR:-/tmp}）。"
      tarball="${tmp_dir}/kit.tar.gz"
      if [ -n "$tmp_dir" ] && curl -fsSL --max-time 15 -H "User-Agent: sfk-sync" \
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
      [ -n "$tmp_dir" ] && rm -rf "$tmp_dir"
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
  if [ "$RESTARTED" -eq 1 ] && { [ "$INHERITED_VERSION" = "unknown" ] || is_version_tag "$INHERITED_VERSION"; }; then
    KIT_VERSION="$INHERITED_VERSION"
  else
    resolve_remote_version "${REPO}@${REF}@${short_sha}" "${cached_sha:-}" "$went_network"
  fi
  restart_with_source_if_different "$CACHE_SRC"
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
