// #93 フックからの同期（中継 templates/sfk/hook-relay）のテスト共通部
// 期待値は issue #93 の本文（R1〜R12）だけから決めている。
// 一時 git リポジトリに中継を置き、.sfk/sync.sh を「呼ばれた印」を書き出す偽物に差し替えて使う。ネットワークには出ない。
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'

// 親プロセスの GIT_*・SFK_*・CLAUDE_* を除く（git フックの中から流された場合に備える）
for (const k of Object.keys(process.env)) if (/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) delete process.env[k]

export const KIT_ROOT = path.resolve(import.meta.dirname, '../..')
export const TMP_BASE = fs.realpathSync(os.tmpdir())
export const RELAY_SRC = path.join(KIT_ROOT, 'templates/sfk/hook-relay')
export const HOOK_NAMES = ['commit-msg', 'pre-commit', 'post-checkout', 'post-merge', 'post-rewrite']
export const ZERO = '0'.repeat(40)
export const SHA_A = 'a'.repeat(40)
export const SHA_B = 'b'.repeat(40)

const ENV_DIR = fs.mkdtempSync(path.join(TMP_BASE, 'sfk93-env-'))
const GLOBAL = path.join(ENV_DIR, 'gitconfig')
fs.writeFileSync(GLOBAL, '[user]\n\tname = Test\n\temail = test@example.com\n')
fs.mkdirSync(path.join(ENV_DIR, 'home'), { recursive: true })
const tempDirs = [ENV_DIR]
after(() => {
  for (const d of tempDirs) {
    spawnSync('chmod', ['-R', 'u+rwX', d])
    fs.rmSync(d, { recursive: true, force: true })
  }
})

export function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(TMP_BASE, prefix))
  tempDirs.push(d)
  return d
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 秒の切り替わり直後（ミリ秒が小さい）まで待ち、現在の UNIX 秒を返す。境界（599/600 秒）の判定が揺れないようにする */
export async function alignSecond() {
  while (Date.now() % 1000 > 150) await sleep(10)
  return Math.floor(Date.now() / 1000)
}

/** extra の値が null のキーは環境変数から外す */
export function env(extra = {}) {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) e[k] = v
  Object.assign(e, {
    HOME: path.join(ENV_DIR, 'home'),
    GIT_CONFIG_GLOBAL: GLOBAL,
    GIT_CONFIG_NOSYSTEM: '1',
    SFK_OFFLINE: '1',
    SFK_HOOK_LOCK_WAIT_SECONDS: '1',
    SFK_HOOK_SYNC_WAIT_SECONDS: '2',
  })
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete e[k]
    else e[k] = v
  }
  return e
}

const FAKE_SYNC = `#!/bin/bash
# 偽の同期の入口: 呼ばれた印を $FAKE_OUT/call.<pid>/ に書く
out="\${FAKE_OUT:?}"
d="$out/call.$$"
mkdir -p "$d"
date +%s > "$d/start"
: > "$d/args"
for a in "$@"; do printf '%s\\n' "$a" >> "$d/args"; done
pwd -P > "$d/cwd"
for v in SFK_PROJECT_ROOT SFK_WORKTREE_CREATED GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR; do
  if [ "\${!v+set}" = set ]; then echo "$v=\${!v}"; else echo "$v=<unset>"; fi
done > "$d/env"
cl=$(git rev-parse --git-common-dir 2>/dev/null)
[ -n "$cl" ] && cat "$cl/sfk-sync.lock" > "$d/lock" 2>/dev/null
echo FAKE-STDOUT
echo FAKE-STDERR >&2
if [ -n "\${FAKE_READ_STDIN:-}" ]; then read -t 3 -r _x; echo $? > "$d/stdin_rc"; fi
if [ -n "\${FAKE_STEAL:-}" ] && [ -n "$cl" ]; then printf '%b' "$FAKE_STEAL" > "$cl/sfk-sync.lock"; fi
[ -n "\${FAKE_SLEEP:-}" ] && sleep "$FAKE_SLEEP"
date +%s > "$d/end.tmp" && mv "$d/end.tmp" "$d/end"
exit "\${FAKE_EXIT:-0}"
`

/**
 * 一時リポジトリを作る。
 * - コミット A（README）→ ブランチ nosfk（.sfk/sync.sh が無い）→ コミット B（.sfk/sync.sh = 偽の入口を追跡）→ main と other が B
 * - 共通フック置き場に中継 5 つ。.sfk/.githooks/{commit-msg,pre-commit} は何もしない実体（追跡外）
 */
export function mkRepo({ relay = true, entities = true } = {}) {
  const root = path.join(mkTmp('sfk93-repo-'), 'repo')
  fs.mkdirSync(root)
  const out = mkTmp('sfk93-out-')
  const repo = { root, out, common: path.join(root, '.git'), gitDir: path.join(root, '.git') }
  const g = (args, extra) => git(repo, args, extra)
  g(['init', '-q', '-b', 'main'])
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n')
  g(['add', '-A'])
  g(['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'A'])
  g(['branch', 'nosfk'])
  fs.mkdirSync(path.join(root, '.sfk'), { recursive: true })
  fs.writeFileSync(path.join(root, '.sfk/sync.sh'), FAKE_SYNC)
  g(['add', '-A'])
  g(['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'B'])
  g(['branch', 'other'])
  fs.appendFileSync(path.join(root, '.git/info/exclude'), '.sfk/.githooks/\n')
  if (entities) {
    fs.mkdirSync(path.join(root, '.sfk/.githooks'), { recursive: true })
    for (const h of ['commit-msg', 'pre-commit']) {
      fs.writeFileSync(path.join(root, '.sfk/.githooks', h), '#!/bin/bash\nexit 0\n', { mode: 0o755 })
    }
  }
  if (relay) installRelay(repo)
  return repo
}

export function installRelay(repo, names = HOOK_NAMES) {
  const hooks = path.join(repo.common, 'hooks')
  fs.mkdirSync(hooks, { recursive: true })
  for (const n of names) {
    const p = path.join(hooks, n)
    fs.copyFileSync(RELAY_SRC, p)
    fs.chmodSync(p, 0o755)
  }
}

/** git / フックの実行環境。FAKE_OUT は偽の入口の印の置き場 */
export function envFor(repo, extra = {}) {
  return env({ FAKE_OUT: repo.out, ...extra })
}

export function git(repo, args, extra = {}, cwd = repo.root) {
  return execFileSync('git', args, { cwd, env: envFor(repo, extra), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** フックを使わないコミット */
export function commit(repo, msg, cwd = repo.root) {
  git(repo, ['add', '-A'], {}, cwd)
  git(repo, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--no-verify', '-m', msg], {}, cwd)
}

/** リンクされた worktree を（フック無しで）作る */
export function addWorktree(repo, branch = `wt${Math.random().toString(36).slice(2, 8)}`) {
  const wt = path.join(mkTmp('sfk93-wt-'), 'wt')
  git(repo, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '-b', branch, wt, 'other'])
  const w = { root: wt, out: repo.out, common: repo.common, gitDir: null }
  w.gitDir = path.resolve(wt, git(w, ['rev-parse', '--git-dir'], {}, wt))
  return w
}

export function gitDirOf(repo) {
  return path.resolve(repo.root, git(repo, ['rev-parse', '--git-dir']))
}

/** フックを直接呼ぶ（git が呼ぶのと同じ形: cwd は作業ツリーのルート） */
export function runHook(repo, name, args = [], { cwd = repo.root, extra = {}, input, hooksDir } = {}) {
  const file = path.join(hooksDir ?? path.join(repo.common, 'hooks'), name)
  const t0 = Date.now()
  const r = spawnSync(file, args, { cwd, env: envFor(repo, extra), encoding: 'utf8', input: input ?? '', timeout: 60000 })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, elapsed: Date.now() - t0 }
}

/** フックを直接呼ぶ（非同期。標準入力は閉じずに開けたままにできる） */
export function spawnHook(repo, name, args = [], { cwd = repo.root, extra = {}, keepStdin = false } = {}) {
  const file = path.join(repo.common, 'hooks', name)
  const t0 = Date.now()
  const child = spawn(file, args, { cwd, env: envFor(repo, extra), stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (d) => (stdout += d))
  child.stderr.on('data', (d) => (stderr += d))
  if (!keepStdin) child.stdin.end()
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ status: code, stdout, stderr, elapsed: Date.now() - t0 })))
  return { child, done }
}

/** 偽の入口の呼ばれた記録 */
export function calls(repo) {
  const names = fs.existsSync(repo.out) ? fs.readdirSync(repo.out).filter((n) => n.startsWith('call.')) : []
  return names.sort().map((n) => {
    const d = path.join(repo.out, n)
    const rd = (f) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null)
    const envLines = (rd('env') ?? '').split('\n').filter(Boolean)
    const envMap = Object.fromEntries(envLines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    return {
      name: n,
      args: (rd('args') ?? '').split('\n').filter((_, i, a) => i < a.length - 1 || a[i] !== ''),
      cwd: (rd('cwd') ?? '').trim(),
      env: envMap,
      lock: rd('lock'),
      start: Number(rd('start')),
      ended: fs.existsSync(path.join(d, 'end')),
      endSec: rd('end') === null ? null : Number(rd('end')),
      stdinRc: rd('stdin_rc') === null ? null : Number(rd('stdin_rc')),
    }
  })
}

/** 条件が真になるまで待つ（最大 timeout ミリ秒）。真になったら true */
export async function waitUntil(fn, timeout = 12000, step = 50) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (fn()) return true
    await sleep(step)
  }
  return !!fn()
}

/** 偽の入口が n 回（以上）終わるまで待つ */
export async function waitCalls(repo, n = 1, timeout = 12000) {
  await waitUntil(() => calls(repo).filter((c) => c.ended).length >= n, timeout)
  return calls(repo)
}

/** 同期が走らないことの確認: ms 待ってから記録を返す */
export async function settle(repo, ms = 1500) {
  await sleep(ms)
  return calls(repo)
}

export const lockPath = (repo) => path.join(repo.common, 'sfk-sync.lock')
export const lockExists = (repo) => fs.existsSync(lockPath(repo))
export const readLock = (repo) => fs.readFileSync(lockPath(repo), 'utf8')
export function writeLock(repo, text, mtimeSec) {
  fs.writeFileSync(lockPath(repo), text)
  if (mtimeSec !== undefined) fs.utimesSync(lockPath(repo), mtimeSec, mtimeSec)
}
export const lockText = (pid, started) => `pid=${pid}\nstarted=${started}\n`
export const LIVE_PID = process.pid
export function deadPid() {
  return spawnSync('true').pid
}
