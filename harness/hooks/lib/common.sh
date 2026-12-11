#!/bin/bash
# フック共通ユーティリティ（.sfk/config.json 読み取り・node/nvm 解決・issue 番号抽出）

sfk_ensure_node() {
  if command -v node >/dev/null 2>&1; then
    return 0
  fi
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    set +u
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
    nvm use >/dev/null 2>&1
    set -u
  fi
  command -v node >/dev/null 2>&1
}

sfk_config_get() {
  local expr="$1"
  local fallback="${2:-}"
  local cfg="${SFK_PROJECT_ROOT:-.}/.sfk/config.json"
  if [ -f "$cfg" ] && command -v jq >/dev/null 2>&1; then
    local val
    val=$(jq -r "$expr // empty" "$cfg" 2>/dev/null)
    if [ -n "$val" ]; then
      printf '%s' "$val"
      return 0
    fi
  fi
  printf '%s' "$fallback"
}

sfk_extract_issue_number() {
  local branch="$1"
  local pattern
  pattern=$(sfk_config_get '.git.issueBranch' '^feature/issue([0-9]+)$')
  # JS 正規表現の \d を POSIX ERE の [0-9] に変換
  local ere
  ere=$(printf '%s' "$pattern" | sed 's/\\d/[0-9]/g')
  printf '%s' "$branch" | sed -nE "s#${ere}#\1#p"
}
