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

# 引数 $1: ファイルパス。リポジトリ直下からの相対パスを stdout に出力する。
# カレントディレクトリをリポジトリルートにしてから呼ぶ。
# リポジトリ外の絶対パスなら 1 を返す（symlink 下でも一致するよう物理・論理パスの両方で照らす）。
sfk_relative_path() {
  local file="$1"
  local root_p root_l
  root_p=$(pwd -P)
  root_l=$(pwd -L)
  case "$file" in
    "$root_p"/*) printf '%s' "${file#"$root_p"/}" ;;
    "$root_l"/*) printf '%s' "${file#"$root_l"/}" ;;
    /*) return 1 ;;
    *) printf '%s' "${file#./}" ;;
  esac
}

# 引数 $1: jq 式。.sfk/config.json にそのキーが存在する（null でない）なら 0 を返す。
sfk_config_has() {
  local expr="$1"
  local cfg="${SFK_PROJECT_ROOT:-.}/.sfk/config.json"
  [ -f "$cfg" ] || return 1
  command -v jq >/dev/null 2>&1 || return 1
  jq -e "($expr) != null" "$cfg" >/dev/null 2>&1
}

# 引数 $1: jq 式。.sfk/config.json の文字列配列を 1 行 1 要素で出力する（無ければ無出力）。
sfk_config_list() {
  local expr="$1"
  local cfg="${SFK_PROJECT_ROOT:-.}/.sfk/config.json"
  [ -f "$cfg" ] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  jq -r "($expr)[]? | select(type == \"string\")" "$cfg" 2>/dev/null || true
}

# sfk が管理するファイル（ハーネスのシムと自動同期ファイル）の既定の保護パス。
# .sfk/config.json（PJ 固有設定）および .sfk/.last-passed-tests（pre-commit キャッシュ）は除外し、編集を許可する。
# .sfk/config.json の policy.protectedPaths を設定するとこの一覧を置き換える。
sfk_default_protected_paths() {
  cat <<'EOF'
.sfk/kit/
.sfk/.cache/
.sfk/.githooks/
.sfk/sync.sh
.sfk/run-hook.sh
.sfk/sfk
.sfk/.manifest
.sfk/.last-deploy
.githooks/
.agents/
.worktreeinclude
orca.yaml
.vscode/tasks.json
.claude/settings.json
.claude/settings.local.json
.claude/CLAUDE.md
.claude/agents/
.claude/skills/harness-issues/
.github/workflows/sfk-policy.yml
EOF
}

# 引数 $1: 相対パス、$2: 改行区切りのパス一覧。
# 末尾が / の要素はディレクトリ前方一致、それ以外は完全一致またはその配下として照らす。
# 一致した要素を stdout に出力して 0、一致しなければ 1 を返す。
sfk_path_in_list() {
  local relative="$1"
  local list="$2"
  [ -z "$list" ] && return 1
  local entry
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    entry="${entry#./}"
    case "$entry" in
      */)
        if [ "$relative" != "${relative#"$entry"}" ]; then
          printf '%s' "$entry"
          return 0
        fi
        ;;
      *)
        if [ "$relative" = "$entry" ] || [ "$relative" != "${relative#"$entry"/}" ]; then
          printf '%s' "$entry"
          return 0
        fi
        ;;
    esac
  done <<< "$list"
  return 1
}
