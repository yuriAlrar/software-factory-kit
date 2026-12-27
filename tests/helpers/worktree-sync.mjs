// #57 置いたファイルが欠けても自動同期で直り、worktree 作成時に必ず同期・Git フック・写しがそろう
// 期待値は issue #57 の本文（R1〜R13）だけから決めている。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before } from 'node:test'
import { waitRelayBg } from './relay-bg.mjs'

export { waitRelayBg }

// 親プロセスの GIT_*・SFK_*・CLAUDE_* を除く（git フックや sfk のフックの中から流された場合に備える）
for (const k of Object.keys(process.env)) if (/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) delete process.env[k]

export const KIT_ROOT = path.resolve(import.meta.dirname, '../..')
export const TMP_BASE = fs.realpathSync(os.tmpdir())
export const ENV_DIR = fs.mkdtempSync(path.join(TMP_BASE, 'sfk57-env-'))
export const EMPTY_GLOBAL = path.join(ENV_DIR, 'gitconfig-empty')
fs.writeFileSync(EMPTY_GLOBAL, '[user]\n\tname = Test\n\temail = test@example.com\n')
export const CACHE_DIR = path.join(ENV_DIR, 'cache')
fs.mkdirSync(CACHE_DIR, { recursive: true })
fs.mkdirSync(path.join(ENV_DIR, 'home'), { recursive: true })

export const SECRET = 'S3CR3T-VALUE-57-DO-NOT-LEAK'
export const ZERO = '0'.repeat(40)
export const tempDirs = []
let seq = 0
export const nextSeq = () => seq++

export function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(TMP_BASE, prefix))
  tempDirs.push(d)
  return d
}

/** extra の値が null のキーは環境変数から外す */
export function env(extra = {}) {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) e[k] = v
  Object.assign(e, {
    HOME: path.join(ENV_DIR, 'home'),
    GIT_CONFIG_GLOBAL: EMPTY_GLOBAL,
    GIT_CONFIG_NOSYSTEM: '1',
    SFK_LOCAL_SOURCE: KIT_ROOT,
    SFK_CACHE_DIR: CACHE_DIR,
  })
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete e[k]
    else e[k] = v
  }
  return e
}

export function git(cwd, args, extra = {}) {
  return execFileSync('git', args, { cwd, env: env(extra), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** フックを通さないコミット（テストの下準備用） */
export function commitQuiet(root, msg = 'prep') {
  git(root, ['add', '-A'])
  git(root, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', `${msg}\n\nNo-Issue: test`])
}

export function commonDir(root) {
  return path.resolve(root, git(root, ['rev-parse', '--git-common-dir']))
}
export function gitDir(root) {
  return path.resolve(root, git(root, ['rev-parse', '--git-dir']))
}
export function localHooksPath(root) {
  const r = spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root, env: env(), encoding: 'utf8' })
  return r.stdout.trim()
}

export function runSync(root, args = [], extra = {}) {
  return spawnSync('bash', [path.join(root, '.sfk/sync.sh'), ...args], { cwd: root, env: env(extra), encoding: 'utf8' })
}

/** sync.sh を流して --status-file の state と実行結果を返す */
export function syncState(root, args = [], extra = {}) {
  const statusFile = path.join(ENV_DIR, `status-${nextSeq()}`)
  const r = runSync(root, ['--quiet', '--status-file', statusFile, ...args], extra)
  const text = fs.existsSync(statusFile) ? fs.readFileSync(statusFile, 'utf8') : ''
  const m = text.match(/^state=(.*)$/m)
  return { state: m ? m[1] : null, status: r.status, stdout: r.stdout, stderr: r.stderr, statusText: text }
}

export function runSfk(root, args, extra = {}) {
  return spawnSync(path.join(root, '.sfk/sfk'), args, { cwd: root, env: env(extra), encoding: 'utf8' })
}

export function isExec(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

export function readConfig(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.sfk/config.json'), 'utf8'))
}
export function editConfig(root, fn) {
  const c = readConfig(root)
  fn(c)
  fs.writeFileSync(path.join(root, '.sfk/config.json'), `${JSON.stringify(c, null, 2)}\n`)
}

// ---- テンプレート（導入済み・同期済みのリポジトリ）を 1 回だけ作り、各テストでは写して使う ----
export let TEMPLATE = null

/** 各テストファイルの先頭（トップレベル）で 1 回呼ぶ。状態はファイルごとに独立（並列に流れても共有しない） */
export function setupWorktreeSync() {
  before(() => {
    const repo = path.join(fs.mkdtempSync(path.join(TMP_BASE, 'sfk57-tpl-')), 'repo')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'])
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], {
      cwd: repo,
      env: env(),
      stdio: 'pipe',
    })
    fs.appendFileSync(
      path.join(repo, '.gitignore'),
      ['.env', '.env.local', 'secrets/', 'link.env', 'real.env', 'broken.env', 'conf', 'd', 'tracked-ignored.txt', 'locked/', ''].join('\n'),
    )
    // 初回同期
    const r = runSync(repo, ['--quiet'])
    assert.equal(r.status, 0, r.stderr)
    commitQuiet(repo, 'init')
    TEMPLATE = repo
  })

  after(() => {
    fs.rmSync(ENV_DIR, { recursive: true, force: true })
    fs.rmSync(path.dirname(TEMPLATE), { recursive: true, force: true })
  })

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      // 権限を落としたディレクトリがあっても消せるようにする
      spawnSync('chmod', ['-R', 'u+rwX', d])
      fs.rmSync(d, { recursive: true, force: true })
    }
  })
}

export function cloneRepo() {
  const dest = path.join(mkTmp('sfk57-repo-'), 'repo')
  fs.cpSync(TEMPLATE, dest, { recursive: true, verbatimSymlinks: true })
  return dest
}

export function addWorktree(parent, { hooks = true, extra = {} } = {}) {
  const wt = path.join(mkTmp('sfk57-wt-'), 'wt')
  const pre = hooks ? [] : ['-c', 'core.hooksPath=/dev/null']
  git(parent, [...pre, 'worktree', 'add', '-q', '-b', `b${nextSeq()}`, wt], extra)
  return wt
}

export function writeFile(root, rel, content, mode) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  if (mode !== undefined) fs.chmodSync(p, mode)
  return p
}

/** worktree.include を設定してコミットする（worktree は HEAD から作られるため） */
export function setInclude(root, list, extraEdit) {
  editConfig(root, c => {
    c.worktree = { include: list }
    if (extraEdit) extraEdit(c)
  })
  commitQuiet(root, 'config')
}

/** 印は使わない（R6）: git ディレクトリ・共通ディレクトリに sfk-worktree-include-* が無いこと */
export function assertNoMarks(wt, repo) {
  for (const d of [gitDir(wt), commonDir(wt), commonDir(repo)]) {
    const marks = fs.readdirSync(d).filter(f => f.startsWith('sfk-worktree-include'))
    assert.deepEqual(marks, [], d)
  }
}
export const runCreated = (wt, args = [], extra = {}) => runSync(wt, args, { SFK_WORKTREE_CREATED: '1', ...extra })

export function workingKitCopy() {
  const dest = mkTmp('sfk57-kit-')
  fs.cpSync(KIT_ROOT, dest, {
    recursive: true,
    filter: src => {
      const rel = path.relative(KIT_ROOT, src)
      return !(rel === '.git' || rel.startsWith('.git/') || rel === 'tests' || rel === 'node_modules' || rel.startsWith('.sfk'))
    },
  })
  return dest
}
