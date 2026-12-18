// #73 版付け（タグ・Release・同期・CLI・警告）のテスト共通部。
// 期待値は issue #73 の本文（R1〜R11）と、その後の仕様の更新コメントだけから決めている。
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const KIT_ROOT = path.resolve(import.meta.dirname, '../..')
export const TMP_BASE = fs.realpathSync(os.tmpdir())
export const SCRIPT = path.join(KIT_ROOT, '.github/scripts/tag-version.sh')
export const S = 'abcdef0123456789abcdef0123456789abcdef01'
export const OTHER = '1111111111111111111111111111111111111111'
export const REPO = 'acme/kit-fixture'

const STRIP = /^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|GH_|GITHUB_)/

const dirs = []
export function mkTmp(prefix = 'sfk73-') {
  const d = fs.mkdtempSync(path.join(TMP_BASE, prefix))
  dirs.push(d)
  return d
}
export function cleanup() {
  while (dirs.length) {
    const d = dirs.pop()
    spawnSync('chmod', ['-R', 'u+rwX', d])
    fs.rmSync(d, { recursive: true, force: true })
  }
}

/** 親の GIT_*・SFK_*・CLAUDE_*・GH_*・GITHUB_* を外した環境。extra の値が null のキーは外す */
export function cleanEnv(extra = {}) {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) e[k] = v
  e.GIT_CONFIG_NOSYSTEM = '1'
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete e[k]
    else e[k] = v
  }
  return e
}

/** 作者はそのリポジトリのローカル設定で決める（グローバル設定に頼らない） */
export function gitInit(dir, branch = 'main') {
  const env = cleanEnv({ HOME: dir })
  execFileSync('git', ['init', '-q', '-b', branch, dir], { env, stdio: 'pipe' })
  for (const [k, v] of [
    ['user.name', 'Test'],
    ['user.email', 'test@example.com'],
    ['commit.gpgsign', 'false'],
  ])
    execFileSync('git', ['-C', dir, 'config', '--local', k, v], { env, stdio: 'pipe' })
}
export function git(dir, args, extra = {}) {
  return execFileSync('git', ['-C', dir, ...args], {
    env: cleanEnv({ HOME: dir, ...extra }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

// ---- 偽の gh（版付けスクリプト用） ----
const FAKE_GH = `#!/bin/bash
D="$FAKE_GH_DIR"
printf '%s\\n' "$*" >> "$D/calls.log"
printf '%s\\n' "\${GH_TOKEN-<unset>}" >> "$D/tokens.log"
method=""; endpoint=""; hasfield=0; jqexpr=""; hasjq=0
args=("$@")
for ((i=0;i<\${#args[@]};i++)); do
  a="\${args[$i]}"
  case "$a" in
    -X|--method) method="\${args[$((i+1))]}"; i=$((i+1));;
    -f|-F|--field|--raw-field) hasfield=1; i=$((i+1));;
    --jq|-q) hasjq=1; jqexpr="\${args[$((i+1))]}"; i=$((i+1));;
    -H|--header) i=$((i+1));;
    -*) ;;
    api) ;;
    *) [ -z "$endpoint" ] && endpoint="$a";;
  esac
done
[ -z "$method" ] && { if [ "$hasfield" = 1 ]; then method=POST; else method=GET; fi; }
base="\${endpoint##*/}"
fail() { printf '%s\\n' "$1" >&2; exit 1; }
case "$endpoint" in
  */tags|*/tags\\?*)
    [ -e "$D/tags_fail" ] && fail "tags fail"
    # 本物の gh と同じく、API の JSON を返し、--jq があれば本物の jq にかけて返す
    json='[]'; [ -e "$D/tags.json" ] && json=$(cat "$D/tags.json")
    if [ "$hasjq" = 1 ]; then printf '%s' "$json" | jq -r "$jqexpr" || fail "jq failed"; else printf '%s\n' "$json"; fi
    exit 0;;
  */commits/*/pulls*)
    [ -e "$D/pulls_fail" ] && fail "pulls fail"
    if [ -e "$D/pulls.json" ]; then cat "$D/pulls.json"; else echo '[]'; fi; exit 0;;
  */git/refs)
    [ "$method" = POST ] || fail "unexpected"
    [ -e "$D/refs_fail" ] && fail "$(cat "$D/refs_fail")"
    echo '{}'; exit 0;;
  */releases|*/releases\\?*)
    if [ "$method" = POST ]; then
      [ -e "$D/release_fail" ] && fail "release fail"
      echo '{}'; exit 0
    fi
    [ -e "$D/releases_existing" ] && { printf '['; sed 's/.*/{"tag_name":"&"}/' "$D/releases_existing" | paste -sd, -; printf ']\\n'; }
    exit 0;;
  */releases/tags/*)
    if [ -e "$D/releases_existing" ] && grep -qxF "$base" "$D/releases_existing"; then echo '{"id":1}'; exit 0; fi
    fail "HTTP 404 Not Found";;
esac
echo "UNKNOWN-CALL $*" >> "$D/unknown.log"
exit 1
`

export function prJson(number, labels, { merged = true, sha = S } = {}) {
  return {
    number,
    merged_at: merged ? '2026-12-19T00:00:00Z' : null,
    merge_commit_sha: sha,
    labels: labels.map((name) => ({ name })),
  }
}

/**
 * 版付けスクリプトを偽の gh で流す。
 * opts: tags（["名前 sha"…]）, prs（prJson の配列）, tagsFail, pullsFail, refsFail（メッセージ）, releaseFail,
 *       releases（既にある Release のタグ名）, sha
 */
export function runTagScript(opts = {}) {
  const dir = mkTmp('sfk73-gh-')
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 })
  const w = (n, c) => fs.writeFileSync(path.join(dir, n), c)
  w('calls.log', '')
  w('tokens.log', '')
  if (opts.tags) {
    // "名前 sha" の並びを、API（GET /repos/{repo}/tags）と同じ形の JSON にする
    const arr = opts.tags.map((t) => {
      const [name, tagSha] = t.split(' ')
      return { name, commit: { sha: tagSha, url: `https://api.example.invalid/commits/${tagSha}` }, zipball_url: '', tarball_url: '', node_id: 'x' }
    })
    w('tags.json', JSON.stringify(arr))
  }
  if (opts.prs) w('pulls.json', JSON.stringify(opts.prs))
  if (opts.tagsFail) w('tags_fail', '')
  if (opts.pullsFail) w('pulls_fail', '')
  if (opts.refsFail) w('refs_fail', opts.refsFail)
  if (opts.releaseFail) w('release_fail', '')
  if (opts.releases) w('releases_existing', opts.releases.map((t) => `${t}\n`).join(''))
  const sha = opts.sha ?? S
  const r = spawnSync('bash', [SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60000,
    env: cleanEnv({
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HOME: dir,
      FAKE_GH_DIR: dir,
      GITHUB_REPOSITORY: REPO,
      GITHUB_SHA: sha,
      GH_TOKEN: 'dummy-token-73',
    }),
  })
  const calls = fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean)
  const lines = (r.stdout || '').split('\n')
  const ann = (k) => lines.filter((l) => l.startsWith(`::${k}::`)).map((l) => l.slice(k.length + 4))
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    calls,
    tokens: fs.readFileSync(path.join(dir, 'tokens.log'), 'utf8').split('\n').filter(Boolean),
    warnings: ann('warning'),
    notices: ann('notice'),
    errors: ann('error'),
    tagPosts: calls.filter((c) => /git\/refs/.test(c) && /POST/.test(c)),
    releasePosts: calls.filter((c) => /releases/.test(c) && /POST/.test(c)),
    createdTag() {
      const c = this.tagPosts[0]
      const m = c && c.match(/ref=refs\/tags\/(\S+)/)
      return m ? m[1] : null
    },
    unknown: fs.existsSync(path.join(dir, 'unknown.log')) ? fs.readFileSync(path.join(dir, 'unknown.log'), 'utf8') : '',
  }
}

/** スクリプトを source して関数を呼ぶ（stdin を渡せる） */
export function callFn(body, input = '') {
  const r = spawnSync('bash', ['-c', `source "${SCRIPT}"; ${body}`], {
    input,
    encoding: 'utf8',
    env: cleanEnv({ HOME: TMP_BASE }),
    timeout: 30000,
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}

/** 非同期に流す（待つだけのテストを describe の concurrency で同時に動かすため）。結果の形は spawnSync に合わせる */
export function spawnAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const { input, timeout = 120000, ...rest } = opts
    const c = spawn(cmd, args, { ...rest, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    c.stdout.setEncoding('utf8')
    c.stderr.setEncoding('utf8')
    c.stdout.on('data', (d) => (stdout += d))
    c.stderr.on('data', (d) => (stderr += d))
    const timer = setTimeout(() => c.kill('SIGKILL'), timeout)
    c.on('close', (status) => {
      clearTimeout(timer)
      resolve({ status, stdout, stderr, elapsed: Date.now() - t0 })
    })
    c.stdin.end(input ?? '')
  })
}

/** 同期で眠る（busy wait にならない）。秒単位の時刻（deployed_at）が変わるのを待つのに使う */
export function sleepMs(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, end - Date.now()))
}
