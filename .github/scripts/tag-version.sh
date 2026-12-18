#!/bin/bash
# sfk 本体の版付け（#73）。.github/workflows/sfk-version.yml が、main への push のたびに流す。
# 導入先へ展開されるディレクトリ（bin/・harness/・scripts/・sync/・templates/）の外に置く（導入先に届かないように）。
# 外部のアクションとリポジトリの取り出しを使わず、gh の API（gh api）と bash・jq だけで、
# push されたコミットに版のタグ（軽量タグ）と GitHub Release を作る。
#
# 環境変数: GITHUB_REPOSITORY（owner/name）・GITHUB_SHA（push されたコミット）・GH_TOKEN（gh が使う）
# source すると関数だけを読み込む（単体テスト用）。直接実行すると版付けを行う。
#
# 関数:
#   sfk_is_version_tag <名前>              版のタグの形なら 0
#   sfk_version_cmp <a> <b>                大小を -1 / 0 / 1 で出力する
#   sfk_latest_version                     標準入力のタグ名（1 行 1 つ）から最新の版を出力する（無ければ空）
#   sfk_next_version <最新の版|空> <minor|patch>   次の版を出力する（空なら v0.1.0 を最新とみなす）
#   sfk_judge_bump                         標準入力の「PR 番号<TAB>ラベル（JSON の配列、またはカンマ区切り）」から、上げる桁を判定する
#                                          出力: 桁|PR 番号|使ったラベル|警告（無ければ空）
#   sfk_tags_at <コミット>                 標準入力の「タグ名 コミット」から、そのコミットを指すタグ名を出力する

SFK_VERSION_TAG_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
SFK_LABEL_MINOR='sfk-semver:minor'
SFK_LABEL_PATCH='sfk-semver:patch'

sfk_is_version_tag() {
  printf '%s\n' "${1:-}" | grep -Eq "$SFK_VERSION_TAG_RE"
}

# 版のタグだけを、小さい順に並べる
sfk_sort_versions() {
  grep -E "$SFK_VERSION_TAG_RE" | sort -t. -k1.2,1n -k2,2n -k3,3n
}

sfk_version_cmp() {
  local a="${1#v}" b="${2#v}"
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<< "$a"
  IFS=. read -r b1 b2 b3 <<< "$b"
  local x y
  for pair in "$a1 $b1" "$a2 $b2" "$a3 $b3"; do
    x="${pair% *}"
    y="${pair#* }"
    if [ "$x" -lt "$y" ]; then
      echo -1
      return 0
    elif [ "$x" -gt "$y" ]; then
      echo 1
      return 0
    fi
  done
  echo 0
}

sfk_latest_version() {
  sfk_sort_versions | tail -1
}

sfk_next_version() {
  local latest="${1:-}" bump="${2:-patch}"
  [ -n "$latest" ] || latest="v0.1.0"
  local major minor patch
  IFS=. read -r major minor patch <<< "${latest#v}"
  if [ "$bump" = "minor" ]; then
    printf 'v%s.%s.0\n' "$major" "$((minor + 1))"
  else
    printf 'v%s.%s.%s\n' "$major" "$minor" "$((patch + 1))"
  fi
}

sfk_judge_bump() {
  local lines count=0 number="" labels=""
  lines=$(cat)
  if [ -n "$lines" ]; then
    count=$(printf '%s\n' "$lines" | grep -c .)
  fi
  if [ "$count" -eq 0 ]; then
    printf 'patch|||%s\n' "このコミットに結びつくマージ済みの PR がありません（直接の push など）。patch にします。"
    return 0
  fi
  if [ "$count" -ge 2 ]; then
    number=$(printf '%s\n' "$lines" | cut -f1 | sed 's/^/#/' | paste -sd, - | sed 's/,/, /g')
    printf 'patch|||%s\n' "このコミットに結びつくマージ済みの PR が 2 つ以上あります（${number}）。patch にします。"
    return 0
  fi
  number=$(printf '%s' "$lines" | cut -f1)
  labels=$(printf '%s' "$lines" | cut -f2)
  # ラベルは完全一致で見る。第 2 欄が JSON の配列（["a","b"]）なら jq で配列のまま照合し、そうでなければカンマ区切りを分けて照合する
  local has_minor=0 has_patch=0
  if [ "${labels:0:1}" = "[" ]; then
    printf '%s' "$labels" | jq -e --arg l "$SFK_LABEL_MINOR" 'index($l) != null' >/dev/null 2>&1 && has_minor=1
    printf '%s' "$labels" | jq -e --arg l "$SFK_LABEL_PATCH" 'index($l) != null' >/dev/null 2>&1 && has_patch=1
  else
    local one
    while IFS= read -r one; do
      [ "$one" = "$SFK_LABEL_MINOR" ] && has_minor=1
      [ "$one" = "$SFK_LABEL_PATCH" ] && has_patch=1
    done < <(printf '%s\n' "$labels" | tr ',' '\n')
  fi
  if [ "$has_minor" -eq 1 ] && [ "$has_patch" -eq 0 ]; then
    printf 'minor|%s|%s|\n' "$number" "$SFK_LABEL_MINOR"
  elif [ "$has_patch" -eq 1 ] && [ "$has_minor" -eq 0 ]; then
    printf 'patch|%s|%s|\n' "$number" "$SFK_LABEL_PATCH"
  elif [ "$has_minor" -eq 1 ] && [ "$has_patch" -eq 1 ]; then
    printf 'patch|%s||%s\n' "$number" "PR #${number} に sfk-semver:minor と sfk-semver:patch の両方が付いています。patch にします。"
  else
    printf 'patch|%s||%s\n' "$number" "PR #${number} に sfk-semver のラベルがありません。patch にします。"
  fi
}

sfk_tags_at() {
  local sha="$1" name commit
  while read -r name commit; do
    [ "$commit" = "$sha" ] && printf '%s\n' "$name"
  done
  return 0
}

# GitHub Actions の注釈（改行・% を escape する）
sfk_annotate() {
  local level="$1" message="$2"
  message=${message//'%'/'%25'}
  message=${message//$'\r'/}
  message=${message//$'\n'/'%0A'}
  printf '::%s::%s\n' "$level" "$message"
}

# Release を作る。作れなければ error の注釈を出して 1 を返す。
sfk_create_release() {
  local repo="$1" tag="$2"
  local args=(-X POST "repos/${repo}/releases" -f "tag_name=${tag}" -f "name=${tag}" -F generate_release_notes=true -F draft=false -F prerelease=false)
  local out
  if ! out=$(gh api "${args[@]}" 2>&1); then
    sfk_annotate error "${tag} の GitHub Release を作れませんでした: ${out}（ジョブを流し直すと Release だけを作ります）"
    return 1
  fi
  return 0
}

# Release が無ければ作る（あれば何もしない）
sfk_ensure_release() {
  local repo="$1" tag="$2" out
  if out=$(gh api "repos/${repo}/releases/tags/${tag}" 2>&1); then
    return 0
  fi
  case "$out" in
    *404*|*"Not Found"*) ;;
    *)
      sfk_annotate error "${tag} の GitHub Release を確かめられませんでした: ${out}"
      return 1
      ;;
  esac
  sfk_create_release "$repo" "$tag"
}

sfk_tag_version_main() {
  local repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY が必要です}"
  local sha="${GITHUB_SHA:?GITHUB_SHA が必要です}"
  local short="${sha:0:12}"

  local tag_lines
  if ! tag_lines=$(gh api --paginate "repos/${repo}/tags?per_page=100" --jq '.[] | "\(.name) \(.commit.sha)"' 2>&1); then
    sfk_annotate error "タグの一覧を取れませんでした: ${tag_lines}"
    return 1
  fi

  local names latest existing
  names=$(printf '%s\n' "$tag_lines" | awk 'NF >= 2 {print $1}')
  latest=$(printf '%s\n' "$names" | sfk_latest_version)

  # すでにこのコミットに版のタグが付いているときは、新しく付けない（Release が無ければ作る）
  existing=$(printf '%s\n' "$tag_lines" | sfk_tags_at "$sha" | sfk_latest_version)
  if [ -n "$existing" ]; then
    sfk_annotate notice "コミット ${short} にはすでに版 ${existing} が付いています。新しいタグは付けません。"
    sfk_ensure_release "$repo" "$existing" || return 1
    return 0
  fi

  # 結びつく PR とラベルから上げる桁を決める
  local prs_json prs judged
  if prs_json=$(gh api "repos/${repo}/commits/${sha}/pulls" 2>&1) \
    && prs=$(printf '%s' "$prs_json" | jq -r --arg sha "$sha" '.[] | select(.merged_at != null and .merge_commit_sha == $sha) | "\(.number)\t\([.labels[].name] | tojson)"' 2>/dev/null); then
    judged=$(printf '%s\n' "$prs" | sed '/^$/d' | sfk_judge_bump)
  else
    judged=$(printf 'patch|||%s\n' "結びつく PR を調べる API が失敗しました。patch にします。")
  fi
  local bump pr label warning
  IFS='|' read -r bump pr label warning <<< "$judged"
  [ -n "$warning" ] && sfk_annotate warning "$warning"

  local next
  next=$(sfk_next_version "$latest" "$bump")

  local out
  if ! out=$(gh api -X POST "repos/${repo}/git/refs" -f "ref=refs/tags/${next}" -f "sha=${sha}" 2>&1); then
    sfk_annotate error "タグ ${next} を付けられませんでした: ${out}"
    return 1
  fi
  sfk_annotate notice "版 ${next} をコミット ${short} に付けました（上げた桁: ${bump}、ラベル: ${label:-なし}、PR: ${pr:+#}${pr:-なし}）。"

  sfk_create_release "$repo" "$next" || return 1
  return 0
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -u
  sfk_tag_version_main
  exit $?
fi
