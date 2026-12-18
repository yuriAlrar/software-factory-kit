// #57 置いたファイルが欠けても自動同期で直り、worktree 作成時に必ず同期・Git フック・写しがそろう
// 期待値は issue #57 の本文（R1〜R13）だけから決めている。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'
import { planAndApply } from '../scripts/upgrade-templates.mjs'

// 親プロセスの GIT_*・SFK_*・CLAUDE_* を除く（git フックや sfk のフックの中から流された場合に備える）
for (const k of Object.keys(process.env)) if (/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) delete process.env[k]

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const TMP_BASE = fs.realpathSync(os.tmpdir())
const ENV_DIR = fs.mkdtempSync(path.join(TMP_BASE, 'sfk57-env-'))
const EMPTY_GLOBAL = path.join(ENV_DIR, 'gitconfig-empty')
fs.writeFileSync(EMPTY_GLOBAL, '[user]\n\tname = Test\n\temail = test@example.com\n')
const CACHE_DIR = path.join(ENV_DIR, 'cache')
fs.mkdirSync(CACHE_DIR, { recursive: true })
fs.mkdirSync(path.join(ENV_DIR, 'home'), { recursive: true })

const SECRET = 'S3CR3T-VALUE-57-DO-NOT-LEAK'
const ZERO = '0'.repeat(40)
const tempDirs = []
let seq = 0

function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(TMP_BASE, prefix))
  tempDirs.push(d)
  return d
}

/** extra の値が null のキーは環境変数から外す */
function env(extra = {}) {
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

function git(cwd, args, extra = {}) {
  return execFileSync('git', args, { cwd, env: env(extra), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** フックを通さないコミット（テストの下準備用） */
function commitQuiet(root, msg = 'prep') {
  git(root, ['add', '-A'])
  git(root, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', `${msg}\n\nNo-Issue: test`])
}

function commonDir(root) {
  return path.resolve(root, git(root, ['rev-parse', '--git-common-dir']))
}
function gitDir(root) {
  return path.resolve(root, git(root, ['rev-parse', '--git-dir']))
}
function localHooksPath(root) {
  const r = spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root, env: env(), encoding: 'utf8' })
  return r.stdout.trim()
}

function runSync(root, args = [], extra = {}) {
  return spawnSync('bash', [path.join(root, '.sfk/sync.sh'), ...args], { cwd: root, env: env(extra), encoding: 'utf8' })
}

/** sync.sh を流して --status-file の state と実行結果を返す */
function syncState(root, args = [], extra = {}) {
  const statusFile = path.join(ENV_DIR, `status-${seq++}`)
  const r = runSync(root, ['--quiet', '--status-file', statusFile, ...args], extra)
  const text = fs.existsSync(statusFile) ? fs.readFileSync(statusFile, 'utf8') : ''
  const m = text.match(/^state=(.*)$/m)
  return { state: m ? m[1] : null, status: r.status, stdout: r.stdout, stderr: r.stderr, statusText: text }
}

function runSfk(root, args, extra = {}) {
  return spawnSync(path.join(root, '.sfk/sfk'), args, { cwd: root, env: env(extra), encoding: 'utf8' })
}

function isExec(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function readConfig(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.sfk/config.json'), 'utf8'))
}
function editConfig(root, fn) {
  const c = readConfig(root)
  fn(c)
  fs.writeFileSync(path.join(root, '.sfk/config.json'), `${JSON.stringify(c, null, 2)}\n`)
}

// ---- テンプレート（導入済み・同期済みのリポジトリ）を 1 回だけ作り、各テストでは写して使う ----
let TEMPLATE = null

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

function cloneRepo() {
  const dest = path.join(mkTmp('sfk57-repo-'), 'repo')
  fs.cpSync(TEMPLATE, dest, { recursive: true, verbatimSymlinks: true })
  return dest
}

function addWorktree(parent, { hooks = true, extra = {} } = {}) {
  const wt = path.join(mkTmp('sfk57-wt-'), 'wt')
  const pre = hooks ? [] : ['-c', 'core.hooksPath=/dev/null']
  git(parent, [...pre, 'worktree', 'add', '-q', '-b', `b${seq++}`, wt], extra)
  return wt
}

function writeFile(root, rel, content, mode) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  if (mode !== undefined) fs.chmodSync(p, mode)
  return p
}

/** worktree.include を設定してコミットする（worktree は HEAD から作られるため） */
function setInclude(root, list, extraEdit) {
  editConfig(root, c => {
    c.worktree = { include: list }
    if (extraEdit) extraEdit(c)
  })
  commitQuiet(root, 'config')
}

/** 印は使わない（R6）: git ディレクトリ・共通ディレクトリに sfk-worktree-include-* が無いこと */
function assertNoMarks(wt, repo) {
  for (const d of [gitDir(wt), commonDir(wt), commonDir(repo)]) {
    const marks = fs.readdirSync(d).filter(f => f.startsWith('sfk-worktree-include'))
    assert.deepEqual(marks, [], d)
  }
}
const runCreated = (wt, args = [], extra = {}) => runSync(wt, args, { SFK_WORKTREE_CREATED: '1', ...extra })

function workingKitCopy() {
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

// =====================================================================
describe('#57 R1 展開の完全さを「最新」の判定に入れる', () => {
  it('#57 R1: 何も欠けていなければ展開しない（state=up-to-date）', () => {
    const repo = cloneRepo()
    assert.equal(syncState(repo).state, 'up-to-date')
  })

  it('#57 R1: スタンプ同じで .claude/CLAUDE.md を消すと --force 無しで戻り state=redeployed', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    const r = syncState(repo)
    assert.equal(r.status, 0)
    assert.equal(r.state, 'redeployed')
    assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), true)
  })

  it('#57 R1: .manifest に載る別のファイル（agents・skills・AGY ルール）が欠けても戻る', () => {
    for (const rel of ['.claude/agents/implementer.md', '.claude/skills/harness-issues/SKILL.md', '.agents/plugins/sfk/plugin.json']) {
      const repo = cloneRepo()
      fs.rmSync(path.join(repo, rel))
      assert.equal(syncState(repo).state, 'redeployed', rel)
      assert.equal(fs.existsSync(path.join(repo, rel)), true, rel)
    }
  })

  it('#57 R1: .sfk/.githooks/ を丸ごと消すと戻る', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/.githooks'), { recursive: true })
    assert.equal(syncState(repo).state, 'redeployed')
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) {
      assert.equal(isExec(path.join(repo, '.sfk/.githooks', h)), true, h)
    }
  })

  it('#57 R1: .sfk/.manifest を消すと展開し直し、.manifest も作り直される', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/.manifest'))
    assert.equal(syncState(repo).state, 'redeployed')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.manifest')), true)
  })

  it('#57 R1: .sfk/kit/VERSION が無いと展開し直す', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/kit/VERSION'))
    assert.equal(syncState(repo).state, 'redeployed')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit/VERSION')), true)
  })

  it('#57 R1: .last-deploy の 1 行目（スタンプ）が違えば展開し直す', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(repo, '.sfk/.last-deploy'), 'other-stamp\n')
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    const r = syncState(repo)
    assert.notEqual(r.state, 'up-to-date')
    assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), true)
  })

  it('#57 R1: --force では完全でも展開し直す', () => {
    const repo = cloneRepo()
    assert.equal(syncState(repo, ['--force']).state, 'redeployed')
  })

  it('#57 R1: .manifest の空行・空白だけの行は判定に使わない', () => {
    const repo = cloneRepo()
    const mf = path.join(repo, '.sfk/.manifest')
    const orig = fs.readFileSync(mf, 'utf8')
    fs.writeFileSync(mf, `\n   \n\t\n${orig}\n  \n`)
    assert.equal(syncState(repo).state, 'up-to-date')
  })

  it('#57 R1: .sfk/.githooks/ 配下の実行権限が欠けると展開し直し、権限が戻る', () => {
    const repo = cloneRepo()
    const f = path.join(repo, '.sfk/.githooks/commit-msg')
    fs.chmodSync(f, 0o644)
    assert.equal(syncState(repo).state, 'redeployed')
    assert.equal(isExec(f), true)
  })

  it('#57 R1: オフラインでキャッシュ・ローカル元が無いとき、欠けていても終了コード 0 で offline-missing（展開し直しはできない）', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    const r = syncState(repo, [], { SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1', SFK_CACHE_DIR: mkTmp('sfk57-emptycache-') })
    assert.equal(r.status, 0)
    assert.equal(r.state, 'offline-missing')
    assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), false)
  })
})

// =====================================================================
describe('#57 R3 .worktreeinclude のひな形', () => {
  const tpl = fs.readFileSync(path.join(KIT_ROOT, 'templates/claude/worktreeinclude'), 'utf8')

  it('#57 R3: sfk の一覧が 9 行（この順）', () => {
    const lines = tpl.split('\n').map(l => l.trim()).filter(l => l !== '' && !l.startsWith('#'))
    assert.deepEqual(lines, [
      '.sfk/kit/',
      '.sfk/.manifest',
      '.sfk/.last-deploy',
      '.sfk/.githooks/',
      '.claude/CLAUDE.md',
      '.claude/agents/',
      '.claude/skills/harness-issues/',
      '.agents/plugins/sfk/',
      '.agents/rules/sfk-process.md',
    ])
  })
})

// =====================================================================
describe('#57 R5 導入先が worktree に写すファイルを足せる（.worktreeinclude の生成）', () => {
  const tpl = fs.readFileSync(path.join(KIT_ROOT, 'templates/claude/worktreeinclude'), 'utf8')

  /** ひな形のあとに続く PJ 分（区切りコメント 1 行 + 要素） */
  function tail(repo) {
    const c = fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8')
    assert.ok(c.startsWith(tpl), 'ひな形で始まること')
    return c.slice(tpl.length).split('\n').filter(l => l !== '')
  }

  it('#57 R5: worktree.include が無いとき、ひな形と同じ中身', () => {
    const repo = cloneRepo()
    editConfig(repo, c => delete c.worktree)
    fs.rmSync(path.join(repo, '.worktreeinclude'))
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl)
  })

  it('#57 R5: [".env", ".env.local", ".env"] → ひな形のあと、コメント 1 行、.env、.env.local（重複は 1 つ・書いた順）', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env', '.env.local', '.env'] } })
    runSync(repo, ['--quiet'])
    const t = tail(repo)
    assert.equal(t.length, 3)
    assert.ok(t[0].startsWith('#'))
    assert.deepEqual(t.slice(1), ['.env', '.env.local'])
  })

  it('#57 R5: スタンプ同じ・--force 無しの同期でも .env が載る（展開を飛ばすときも作り直す）', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    assert.equal(syncState(repo).state, 'up-to-date')
    assert.deepEqual(tail(repo).slice(1), ['.env'])
  })

  it('#57 R5: 使えない要素（空・非文字列・絶対・..・.git・ワイルドカード）は無視され、使える要素だけが載る', () => {
    const repo = cloneRepo()
    const bad = ['', 5, null, { a: 1 }, ['x'], '/etc/passwd', '../x', 'a/../b', '..', '.git', '.git/', '.git/config', 'a*', 'b?', 'c[0]', 'dir/*.env']
    editConfig(repo, c => { c.worktree = { include: [...bad, 'ok.env', 'sec/'] } })
    runSync(repo, ['--quiet'])
    assert.deepEqual(tail(repo).slice(1), ['ok.env', 'sec/'])
  })

  it('#57 R5: 使える要素が 0 件なら区切りコメントも出さずひな形と同じ', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['', '../x', 'a*'] } })
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl)
  })

  it('#57 R5: worktree.include が配列でない（文字列・オブジェクト・数値）→ 0 件として扱う', () => {
    for (const bad of ['.env', { a: '.env' }, 3, null]) {
      const repo = cloneRepo()
      editConfig(repo, c => { c.worktree = { include: bad } })
      const r = runSync(repo, ['--quiet'])
      assert.equal(r.status, 0)
      assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl, JSON.stringify(bad))
    }
  })

  it('#57 R5: sfk の一覧と同じ行は PJ 分から除く', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.sfk/kit/', '.claude/CLAUDE.md', '.env'] } })
    runSync(repo, ['--quiet'])
    assert.deepEqual(tail(repo).slice(1), ['.env'])
  })

  it('#57 R5: 中身が同じなら .worktreeinclude を書き直さない（更新時刻が変わらない）', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    runSync(repo, ['--quiet'])
    const f = path.join(repo, '.worktreeinclude')
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(f, old, old)
    runSync(repo, ['--quiet'])
    assert.equal(fs.statSync(f).mtime.getTime(), old.getTime())
  })

  it('#57 R5: sfk を更新してひな形が変わっても、PJ の写す一覧の分は消えない', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    runSync(repo, ['--quiet'])
    const fakeKit = workingKitCopy()
    fs.appendFileSync(path.join(fakeKit, 'templates/claude/worktreeinclude'), '.sfk/new-in-kit/\n')
    const r = runSync(repo, ['--quiet', '--force'], { SFK_LOCAL_SOURCE: fakeKit })
    assert.equal(r.status, 0)
    const c = fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8').split('\n')
    assert.ok(c.includes('.sfk/new-in-kit/'))
    assert.ok(c.includes('.env'))
  })

  it('#57 R5: .worktreeinclude が git 追跡対象のとき sfk は触れない', () => {
    const repo = cloneRepo()
    const f = path.join(repo, '.worktreeinclude')
    fs.writeFileSync(f, '# PJ が管理\n.env\n')
    git(repo, ['add', '-f', '.worktreeinclude'])
    editConfig(repo, c => { c.worktree = { include: ['.env.local'] } })
    runSync(repo, ['--quiet'])
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(f, 'utf8'), '# PJ が管理\n.env\n')
  })

  it('#57 R5: 追跡対象のときも、R6 の写しは worktree.include に従う', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# PJ が管理\n')
    git(repo, ['add', '-f', '.worktreeinclude'])
    setInclude(repo, ['.env'])
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

  it('#57 R5: jq が無い環境でも同期は 0 で終わり、PJ の写す一覧は 0 件として扱う', () => {
    const jq = spawnSync('bash', ['-c', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin command -v jq']).stdout.toString().trim()
    if (jq) return // 最小の PATH にも jq があるなら確かめられない
    const bin = mkTmp('sfk57-bin-')
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    const r = runSync(repo, ['--quiet'], { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl)
  })
})

// =====================================================================
describe('#57 R2 中継（共通フック置き場）', () => {
  const kitHooks = fs.readdirSync(path.join(KIT_ROOT, 'templates/githooks'))

  it('#57 R2: kit の githooks と同じ名前の中継が、実行できる状態で共通フック置き場に置かれ、2 行目に印がある', () => {
    const repo = cloneRepo()
    for (const h of kitHooks) fs.rmSync(path.join(commonDir(repo), 'hooks', h), { force: true })
    runSync(repo, ['--quiet'])
    assert.ok(kitHooks.includes('commit-msg') && kitHooks.includes('pre-commit') && kitHooks.includes('post-checkout'))
    for (const h of kitHooks) {
      const p = path.join(commonDir(repo), 'hooks', h)
      assert.equal(isExec(p), true, h)
      assert.match(fs.readFileSync(p, 'utf8').split('\n')[1], /sfk-hook-relay:/, h)
    }
  })

  it('#57 R2: 中身が同じなら書き直さない', () => {
    const repo = cloneRepo()
    const p = path.join(commonDir(repo), 'hooks/commit-msg')
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(p, old, old)
    runSync(repo, ['--quiet'])
    assert.equal(fs.statSync(p).mtime.getTime(), old.getTime())
  })

  it('#57 R2: kit からフックが消えたら中継だけを消し、sfk の中継でないファイルは消さない', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
    const fakeKit = workingKitCopy()
    fs.copyFileSync(path.join(fakeKit, 'templates/githooks/pre-commit'), path.join(fakeKit, 'templates/githooks/post-merge'))
    runSync(repo, ['--quiet', '--force'], { SFK_LOCAL_SOURCE: fakeKit })
    assert.equal(isExec(path.join(hooks, 'post-merge')), true, '追加したフックの中継が置かれる')
    fs.rmSync(path.join(fakeKit, 'templates/githooks/post-merge'))
    runSync(repo, ['--quiet', '--force'], { SFK_LOCAL_SOURCE: fakeKit })
    assert.equal(fs.existsSync(path.join(hooks, 'post-merge')), false, 'kit から消えた中継は消える')
    assert.equal(fs.readFileSync(path.join(hooks, 'pre-push'), 'utf8'), '#!/bin/sh\necho mine\n')
    assert.equal(isExec(path.join(hooks, 'commit-msg')), true)
  })

  it('#57 R2: .sample で終わる別名は対象外（触れず、同名の中継は置かれる）', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'commit-msg'))
    fs.writeFileSync(path.join(hooks, 'commit-msg.sample'), 'sample-body\n')
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(hooks, 'commit-msg.sample'), 'utf8'), 'sample-body\n')
    assert.match(fs.readFileSync(path.join(hooks, 'commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  // ---- 中継の動き（1〜5） ----
  function relayRepo() {
    const dir = mkTmp('sfk57-relay-')
    git(dir, ['init', '-q', '-b', 'main'])
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) {
      const p = path.join(dir, '.git/hooks', h)
      fs.copyFileSync(path.join(KIT_ROOT, 'templates/sfk/hook-relay'), p)
      fs.chmodSync(p, 0o755)
    }
    return dir
  }
  const runRelay = (dir, hook, args = [], input = '', extra = {}) =>
    spawnSync('bash', [path.join(dir, '.git/hooks', hook), ...args], { cwd: dir, env: env(extra), input, encoding: 'utf8' })

  it('#57 R2-1: worktree の .sfk/.githooks/<フック名> が実行できれば、引数と標準入力をそのまま渡し、終了コードで終わる', () => {
    const dir = relayRepo()
    const out = path.join(dir, 'seen.txt')
    writeFile(dir, '.sfk/.githooks/pre-commit', `#!/bin/bash\nprintf '%s|' "$@" > '${out}'\ncat >> '${out}'\nexit 7\n`, 0o755)
    const r = runRelay(dir, 'pre-commit', ['a b', 'c'], 'STDIN-DATA')
    assert.equal(r.status, 7)
    assert.equal(fs.readFileSync(out, 'utf8'), 'a b|c|STDIN-DATA')
  })

  it('#57 R2-2: .sfk/.githooks/<フック名> が無く .sfk/sync.sh があれば、--quiet で 1 回流してから実行する', () => {
    const dir = relayRepo()
    const log = path.join(dir, 'sync-args.txt')
    writeFile(
      dir,
      '.sfk/sync.sh',
      `#!/bin/bash\necho "$@" >> '${log}'\nmkdir -p .sfk/.githooks\nprintf '#!/bin/bash\\nexit 3\\n' > .sfk/.githooks/commit-msg\nchmod +x .sfk/.githooks/commit-msg\n`,
      0o755,
    )
    const r = runRelay(dir, 'commit-msg', ['msgfile'])
    assert.equal(r.status, 3)
    assert.equal(fs.readFileSync(log, 'utf8').trim(), '--quiet')
  })

  it('#57 R2-4: 同期しても .sfk/.githooks/<フック名> が出来ないときは何もせず 0 で終わる（フェイルオープン）', () => {
    const dir = relayRepo()
    writeFile(dir, '.sfk/sync.sh', '#!/bin/bash\nexit 1\n', 0o755)
    for (const h of ['commit-msg', 'pre-commit']) assert.equal(runRelay(dir, h, ['x']).status, 0, h)
  })

  it('#57 R2-5: worktree に .sfk/sync.sh が無い（sfk 導入前）ときは何もせず 0 で終わる', () => {
    const dir = relayRepo()
    for (const h of ['commit-msg', 'pre-commit']) assert.equal(runRelay(dir, h, ['x']).status, 0, h)
    assert.equal(runRelay(dir, 'post-checkout', [ZERO, 'abc', '1']).status, 0)
    assert.equal(fs.existsSync(path.join(dir, '.sfk')), false)
  })

  it('#57 R2-3: post-checkout の第 1 引数がゼロハッシュのときだけ、親の kit から展開して引き継ぐ（それ以外は引き継がない）', () => {
    const parent = cloneRepo()
    const wt = addWorktree(parent, { hooks: false })
    assert.equal(fs.existsSync(path.join(wt, '.sfk/.githooks')), false, '前提: フックを通さない worktree には無い')
    const relay = path.join(commonDir(wt), 'hooks/post-checkout')
    const offline = { SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1', SFK_CACHE_DIR: mkTmp('sfk57-emptycache-') }
    const run = prev => spawnSync('bash', [relay, prev, 'deadbeef', '1'], { cwd: wt, env: env(offline), encoding: 'utf8' })

    const ordinary = run('1'.repeat(40))
    assert.equal(ordinary.status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.sfk/.githooks/post-checkout')), false, '通常のチェックアウトでは引き継がない')

    const created = run(ZERO)
    assert.equal(created.status, 0)
    assert.equal(isExec(path.join(wt, '.sfk/.githooks/post-checkout')), true, '作成の合図では親の kit から展開される')
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
  })
})

// =====================================================================
describe('#57 R2 結合: git worktree add で最新の sfk がそろい、コミットでフックが動く', () => {
  it('#57 R2: worktree add 直後に .sfk/.githooks/*・.claude/CLAUDE.md・.claude/agents/* がそろう', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/.githooks'), { recursive: true }) // 親側にも無い状態でも作成時に整う
    const wt = addWorktree(repo)
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) assert.equal(isExec(path.join(wt, '.sfk/.githooks', h)), true, h)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
    const agents = fs.readdirSync(path.join(wt, '.claude/agents')).filter(f => f.endsWith('.md'))
    assert.ok(agents.length >= 5)
  })

  it('#57 R2: worktree でのコミットで commit-msg が止め、pre-commit が動く', () => {
    const repo = cloneRepo()
    const marker = path.join(ENV_DIR, `pre-commit-ran-${seq++}`)
    setInclude(repo, [], c => {
      c.commands = { ...(c.commands ?? {}), preCommitTest: `echo ran > '${marker}'`, testWatchPaths: ['src'] }
    })
    const wt = addWorktree(repo)
    writeFile(wt, 'src/a.txt', 'x\n')
    git(wt, ['add', 'src/a.txt'])
    const blocked = spawnSync('git', ['commit', '-m', '決まりに反するメッセージ'], { cwd: wt, env: env(), encoding: 'utf8' })
    assert.notEqual(blocked.status, 0)
    assert.match(blocked.stderr, /issue のブランチ/)

    const ok = spawnSync('git', ['commit', '-m', '通る\n\nNo-Issue: test'], { cwd: wt, env: env(), encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(fs.existsSync(marker), true, 'pre-commit が preCommitTest を流した')
  })

  it('#57 R2: オフラインでキャッシュ・ローカル元が無くても、作成時に親の kit から引き継がれる', () => {
    const repo = cloneRepo()
    const wt = addWorktree(repo, {
      extra: { SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1', SFK_CACHE_DIR: mkTmp('sfk57-emptycache-') },
    })
    assert.equal(isExec(path.join(wt, '.sfk/.githooks/commit-msg')), true)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
  })

  it('#57 R4: フックを通さずに作った worktree でも、同期（セッション開始と同じ入口）で欠けたファイルがそろう', () => {
    const repo = cloneRepo()
    const wt = addWorktree(repo, { hooks: false })
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), false)
    const r = spawnSync('bash', [path.join(wt, '.sfk/run-hook.sh'), 'claude', 'session-start'], {
      cwd: wt,
      env: env({ SFK_PROJECT_ROOT: wt, CLAUDE_PROJECT_DIR: wt }),
      input: '{}',
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
    assert.equal(isExec(path.join(wt, '.sfk/.githooks/commit-msg')), true)
  })
})

// =====================================================================
describe('#57 R4 セッション開始の同期でも完全さを確かめる', () => {
  function sessionStart(repo, tool) {
    return spawnSync('bash', [path.join(repo, '.sfk/run-hook.sh'), tool, 'session-start'], {
      cwd: repo,
      env: env({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo }),
      input: tool === 'agy' ? JSON.stringify({ cwd: repo }) : '{}',
      encoding: 'utf8',
    })
  }

  it('#57 R4: Claude のセッション開始で欠けたファイルが戻り、redeployed の知らせは出ない（欠けていないときと同じ出力）', () => {
    const repo = cloneRepo()
    const before = sessionStart(repo, 'claude')
    assert.equal(before.status, 0, before.stderr)
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    fs.rmSync(path.join(repo, '.sfk/.githooks'), { recursive: true })
    const after = sessionStart(repo, 'claude')
    assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), true)
    assert.equal(isExec(path.join(repo, '.sfk/.githooks/commit-msg')), true)
    assert.equal(after.stdout, before.stdout)
  })

  it('#57 R4: AGY のセッション開始でも戻り、標準出力は厳密な JSON だけ（同期・写しのログを混ぜない）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'])
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    fs.rmSync(path.join(wt, '.claude'), { recursive: true, force: true })
    const r = sessionStart(wt, 'agy')
    assert.equal(r.status, 0, r.stderr)
    const json = JSON.parse(r.stdout) // 例外なら JSON 以外が混ざっている
    assert.ok(json !== null && typeof json === 'object')
    assert.deepEqual(Object.keys(json).filter(k => k !== 'injectSteps'), [])
    assert.equal(r.stdout.includes(SECRET), false)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
  })
})

// =====================================================================
describe('#57 R6 worktree を作った時点で 1 回だけ、PJ の写す一覧を親から写す', () => {
  function parentWithEnv(include = ['.env']) {
    const repo = cloneRepo()
    setInclude(repo, include)
    writeFile(repo, '.env', SECRET, 0o600)
    return repo
  }

  it('#57 R6: worktree add（作成の合図）→ .env が中身・パーミッション 0600 のまま写り、印は残らない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
    assert.equal(fs.statSync(path.join(wt, '.env')).mode & 0o777, 0o600)
    assertNoMarks(wt, repo)
    // 親は変わらない
    assert.equal(fs.readFileSync(path.join(repo, '.env'), 'utf8'), SECRET)
  })

  it('#57 R6: 写したあとで worktree の .env を消して同期しても戻らない。一覧に足したものも写さない', () => {
    const repo = parentWithEnv()
    writeFile(repo, '.env.local', 'local-secret', 0o600)
    const wt = addWorktree(repo)
    fs.rmSync(path.join(wt, '.env'))
    assert.equal(runSync(wt, ['--quiet']).status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
    editConfig(wt, c => { c.worktree.include = ['.env', '.env.local'] })
    assert.equal(runSync(wt, ['--quiet']).status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env.local')), false)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: 親のチェックアウトで同期しても何も写さず、写し済みの印も作らない', () => {
    const repo = parentWithEnv()
    assert.equal(runSync(repo, ['--quiet']).status, 0)
    assert.equal(fs.existsSync(path.join(gitDir(repo), 'sfk-worktree-include-done')), false)
  })

  it('#57 R6: worktree に既に .env があれば上書きしない（空ファイルでも）', () => {
    for (const existing of ['local-value', '']) {
      const repo = parentWithEnv()
      const wt = addWorktree(repo, { hooks: false })
      writeFile(wt, '.env', existing)
      runCreated(wt, ['--quiet'])
      assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), existing)
    }
  })

  it('#57 R6: worktree 側にシンボリックリンクがあるときも上書きしない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    fs.symlinkSync('nowhere', path.join(wt, '.env'))
    runCreated(wt, ['--quiet'])
    assert.equal(fs.lstatSync(path.join(wt, '.env')).isSymbolicLink(), true)
    assert.equal(fs.readlinkSync(path.join(wt, '.env')), 'nowhere')
  })

  it('#57 R6: 親に .env が無ければ何もせず、同期は成功する', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'])
    const wt = addWorktree(repo)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
    assert.equal(runSync(wt, ['--quiet']).status, 0)
  })

  it('#57 R6: 作成時に一覧が空なら何も写らず、あとから足しても同期では写らない', () => {
    const repo = cloneRepo()
    writeFile(repo, '.env', SECRET)
    const wt = addWorktree(repo)
    editConfig(wt, c => { c.worktree = { include: ['.env'] } })
    runSync(wt, ['--quiet'])
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: gitignore されていないパスは写さない', () => {
    const repo = cloneRepo()
    setInclude(repo, ['plain.txt'])
    writeFile(repo, 'plain.txt', SECRET)
    const wt = addWorktree(repo)
    assert.equal(fs.existsSync(path.join(wt, 'plain.txt')), false)
  })

  it('#57 R6: git に追跡されているパスは（gitignore 対象でも）写さない', () => {
    const repo = cloneRepo()
    writeFile(repo, 'tracked-ignored.txt', 'tracked-body')
    git(repo, ['add', '-f', 'tracked-ignored.txt'])
    setInclude(repo, ['tracked-ignored.txt'])
    const wt = addWorktree(repo, { hooks: false })
    fs.rmSync(path.join(wt, 'tracked-ignored.txt'))
    writeFile(repo, 'tracked-ignored.txt', 'changed-in-parent')
    runCreated(wt, ['--quiet'])
    assert.equal(fs.existsSync(path.join(wt, 'tracked-ignored.txt')), false)
  })

  it('#57 R6: 足りない親ディレクトリは作って写し、パーミッションを保つ（0640）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['apps/web/.env'])
    writeFile(repo, 'apps/web/.env', SECRET, 0o640)
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, 'apps/web/.env'), 'utf8'), SECRET)
    assert.equal(fs.statSync(path.join(wt, 'apps/web/.env')).mode & 0o777, 0o640)
  })

  it('#57 R6: ディレクトリの要素（末尾 /）は、worktree 側に無いとき丸ごと写す', () => {
    const repo = cloneRepo()
    setInclude(repo, ['secrets/'])
    writeFile(repo, 'secrets/a.txt', 'A')
    writeFile(repo, 'secrets/sub/b.txt', 'B')
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, 'secrets/a.txt'), 'utf8'), 'A')
    assert.equal(fs.readFileSync(path.join(wt, 'secrets/sub/b.txt'), 'utf8'), 'B')
  })

  it('#57 R6: ディレクトリの要素は、worktree 側に既にあれば中を足さない', () => {
    const repo = cloneRepo()
    setInclude(repo, ['secrets/'])
    writeFile(repo, 'secrets/a.txt', 'A')
    const wt = addWorktree(repo, { hooks: false })
    writeFile(wt, 'secrets/keep.txt', 'K')
    runCreated(wt, ['--quiet'])
    assert.equal(fs.existsSync(path.join(wt, 'secrets/a.txt')), false)
    assert.equal(fs.readFileSync(path.join(wt, 'secrets/keep.txt'), 'utf8'), 'K')
  })

  it('#57 R6: ファイルの要素なのに親ではディレクトリ、またはその逆のときは飛ばす', () => {
    const repo = cloneRepo()
    setInclude(repo, ['conf', 'd/'])
    writeFile(repo, 'conf/x.txt', 'X') // ファイルの要素 conf が親ではディレクトリ
    writeFile(repo, 'd', 'file-not-dir') // ディレクトリの要素 d/ が親ではファイル
    const wt = addWorktree(repo)
    assert.equal(fs.existsSync(path.join(wt, 'conf')), false)
    assert.equal(fs.existsSync(path.join(wt, 'd')), false)
    assert.equal(runCreated(wt, ['--quiet']).status, 0)
  })

  it('#57 R6: 親のパスがシンボリックリンクなら指す先の中身をファイルとして写す。指す先が無ければ飛ばす', () => {
    const repo = cloneRepo()
    setInclude(repo, ['link.env', 'broken.env', '.env'])
    writeFile(repo, 'real.env', SECRET, 0o600)
    fs.symlinkSync('real.env', path.join(repo, 'link.env'))
    fs.symlinkSync('does-not-exist', path.join(repo, 'broken.env'))
    writeFile(repo, '.env', 'plain')
    const wt = addWorktree(repo)
    const st = fs.lstatSync(path.join(wt, 'link.env'))
    assert.equal(st.isSymbolicLink(), false)
    assert.equal(st.isFile(), true)
    assert.equal(fs.readFileSync(path.join(wt, 'link.env'), 'utf8'), SECRET)
    assert.equal(fs.existsSync(path.join(wt, 'broken.env')), false)
    assert.equal(fs.lstatSync(path.join(wt, 'broken.env'), { throwIfNoEntry: false }), undefined)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), 'plain', '1 つ失敗・スキップしても残りは写す')
  })

  it('#57 R6: 写したことの知らせは標準エラーに [sfk] で始まる 1 行（パス列挙）。標準出力・状態ファイルに中身もパスも出さない', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env', '.env.local'])
    writeFile(repo, '.env', SECRET, 0o600)
    writeFile(repo, '.env.local', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    const statusFile = path.join(ENV_DIR, `st-${seq++}`)
    const r = runCreated(wt, ['--status-file', statusFile])
    assert.equal(r.status, 0)
    assert.match(r.stderr, /^\[sfk\] worktree に写しました: .*\.env.*\.env\.local/m)
    for (const text of [r.stdout, r.stderr, fs.readFileSync(statusFile, 'utf8')]) assert.equal(text.includes(SECRET), false)
    assert.equal(r.stdout.includes('worktree に写しました'), false)
    assert.equal(fs.readFileSync(statusFile, 'utf8').includes('.env'), false)
  })

  it('#57 R6: --quiet のときは何も出さない（写しは行う）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'])
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    const r = runCreated(wt, ['--quiet'])
    assert.equal(r.status, 0)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
    assert.equal(r.stderr.includes('写しました'), false)
    assert.equal(r.stdout.includes('写しました'), false)
    assert.equal(r.stdout.includes(SECRET) || r.stderr.includes(SECRET), false)
  })

  it('#57 R6: kit.autoSync=false でも写しは行う（作成の合図）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'], c => { c.kit.autoSync = false })
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

  it('#57 R6: kit.autoSync=false でも、フックを通さない worktree の作成の合図の同期で写しは行う', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'], c => { c.kit.autoSync = false })
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    assert.equal(runCreated(wt, ['--quiet']).status, 0)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

  it('#57 R6: kit.autoSync=false のとき kit の同期・展開は行わない（--force 無し）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'], c => { c.kit.autoSync = false })
    const wt = addWorktree(repo, { hooks: false })
    const r = syncState(wt, [], { SFK_WORKTREE_CREATED: '1' })
    assert.equal(r.status, 0)
    assert.equal(r.state, 'skipped')
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), false)
  })

  it('#57 R6: Git フックを通らずに作った worktree では、sync.sh を流しても（何回でも）写さない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    assert.equal(runSync(wt, ['--quiet']).status, 0)
    assert.equal(runSync(wt, ['--quiet', '--force']).status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
    assertNoMarks(wt, repo)
  })

  it('#57 R6: 前の HEAD が全 0 でない post-checkout（通常のチェックアウト）では写さない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    const relay = path.join(commonDir(wt), 'hooks/post-checkout')
    const r = spawnSync('bash', [relay, '1'.repeat(40), 'deadbeef', '1'], { cwd: wt, env: env(), encoding: 'utf8' })
    assert.equal(r.status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: セッション開始の同期では写さない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    spawnSync('bash', [path.join(wt, '.sfk/run-hook.sh'), 'claude', 'session-start'], {
      cwd: wt, env: env({ SFK_PROJECT_ROOT: wt, CLAUDE_PROJECT_DIR: wt }), input: '{}', encoding: 'utf8',
    })
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: 作成の合図でも、親のチェックアウトでは何も写さず、worktree に .sfk/sync.sh が無いときも何もしない', () => {
    const repo = parentWithEnv()
    assert.equal(runCreated(repo, ['--quiet']).status, 0)
    assertNoMarks(repo, repo)
    const wt = addWorktree(repo, { hooks: false })
    fs.rmSync(path.join(wt, '.sfk/sync.sh'))
    const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/git-entry.sh'), wt, 'copy', '--quiet'], { cwd: wt, env: env({ SFK_WORKTREE_CREATED: '1' }), encoding: 'utf8' })
    assert.equal(r.status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: 作成の合図がもう一度来ても、worktree 側にあるものを上書きしない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo)
    fs.writeFileSync(path.join(wt, '.env'), 'edited')
    runCreated(wt, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), 'edited')
  })

  it('#57 R10: 写しの途中で 1 つのパスが失敗しても、残りを写し、終了コード 0', () => {
    const repo = cloneRepo()
    setInclude(repo, ['locked/.env', '.env'])
    writeFile(repo, 'locked/.env', 'L')
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    fs.mkdirSync(path.join(wt, 'locked'))
    fs.chmodSync(path.join(wt, 'locked'), 0o555)
    const r = runCreated(wt, ['--quiet'])
    assert.equal(r.status, 0)
    assert.equal(fs.existsSync(path.join(wt, 'locked/.env')), false)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

})

// =====================================================================
describe('#57 R7 既存の core.hooksPath の扱い', () => {
  it('#57 R7-1: ローカル core.hooksPath=.sfk/.githooks は同期で外れ、共通フック置き場に中継が置かれる', () => {
    const repo = cloneRepo()
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) fs.rmSync(path.join(commonDir(repo), 'hooks', h))
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    const r = runSync(repo, ['--quiet'])
    assert.equal(r.status, 0)
    assert.equal(localHooksPath(repo), '')
    assert.match(fs.readFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-1: sfk update でも同じく外れる', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    const r = runSfk(repo, ['update'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(localHooksPath(repo), '')
  })

  it('#57 R7-1: 旧式の .githooks（post-checkout が無いもの）も外れ、post-checkout があるものは触れない', () => {
    const legacy = cloneRepo()
    writeFile(legacy, '.githooks/commit-msg', '#!/bin/sh\nexit 0\n', 0o755)
    git(legacy, ['config', '--local', 'core.hooksPath', '.githooks'])
    runSync(legacy, ['--quiet'])
    assert.equal(localHooksPath(legacy), '')

    const withPc = cloneRepo()
    writeFile(withPc, '.githooks/commit-msg', '#!/bin/sh\nexit 0\n', 0o755)
    writeFile(withPc, '.githooks/post-checkout', '#!/bin/sh\nexit 0\n', 0o755)
    git(withPc, ['config', '--local', 'core.hooksPath', '.githooks'])
    runSync(withPc, ['--quiet'])
    assert.equal(localHooksPath(withPc), '.githooks')
  })

  it('#57 R7-2: .husky のような別の core.hooksPath には触れない（中継は置く）', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(commonDir(repo), 'hooks/commit-msg'))
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    runSync(repo, ['--quiet'])
    assert.equal(localHooksPath(repo), '.husky')
    assert.match(fs.readFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-3: 共通フック置き場に sfk の中継でない同名ファイルがあれば、書き換えず消さず、そのフックの中継は置かない', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'commit-msg'))
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.writeFileSync(path.join(hooks, 'commit-msg'), '#!/bin/sh\necho custom\n', { mode: 0o755 })
    runSync(repo, ['--quiet'])
    runSync(repo, ['--quiet', '--force'])
    assert.equal(fs.readFileSync(path.join(hooks, 'commit-msg'), 'utf8'), '#!/bin/sh\necho custom\n')
    assert.match(fs.readFileSync(path.join(hooks, 'pre-commit'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-4: グローバル設定にだけ core.hooksPath があるとき、ローカルに共通フック置き場の絶対パスを書く', () => {
    const globalCfg = path.join(ENV_DIR, `global-${seq++}`)
    fs.writeFileSync(globalCfg, '[user]\n\tname = T\n\temail = t@e\n[core]\n\thooksPath = /nonexistent/global-hooks\n')
    const repo = cloneRepo()
    assert.equal(localHooksPath(repo), '')
    runSync(repo, ['--quiet'], { GIT_CONFIG_GLOBAL: globalCfg })
    assert.equal(localHooksPath(repo), path.join(commonDir(repo), 'hooks'))
  })

  it('#57 R7-4: リポジトリを動かしても次の同期で絶対パスが直る', () => {
    const globalCfg = path.join(ENV_DIR, `global-${seq++}`)
    fs.writeFileSync(globalCfg, '[user]\n\tname = T\n\temail = t@e\n[core]\n\thooksPath = /nonexistent/global-hooks\n')
    const repo = cloneRepo()
    runSync(repo, ['--quiet'], { GIT_CONFIG_GLOBAL: globalCfg })
    const moved = path.join(mkTmp('sfk57-moved-'), 'moved')
    fs.renameSync(repo, moved)
    runSync(moved, ['--quiet'], { GIT_CONFIG_GLOBAL: globalCfg })
    assert.equal(localHooksPath(moved), path.join(commonDir(moved), 'hooks'))
  })

  it('#57 R7: init.sh は core.hooksPath を .sfk/.githooks に書かず、中継を置く', () => {
    const repo = path.join(mkTmp('sfk57-init-'), 'repo')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'])
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], { cwd: repo, env: env(), stdio: 'pipe' })
    assert.equal(localHooksPath(repo), '')
    assert.match(fs.readFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-4: init.sh もグローバルにだけ core.hooksPath があるときは同じ扱い', () => {
    const globalCfg = path.join(ENV_DIR, `global-${seq++}`)
    fs.writeFileSync(globalCfg, '[user]\n\tname = T\n\temail = t@e\n[core]\n\thooksPath = /nonexistent/global-hooks\n')
    const repo = path.join(mkTmp('sfk57-init-'), 'repo')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'], { GIT_CONFIG_GLOBAL: globalCfg })
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], {
      cwd: repo,
      env: env({ GIT_CONFIG_GLOBAL: globalCfg }),
      stdio: 'pipe',
    })
    assert.equal(localHooksPath(repo), path.join(commonDir(repo), 'hooks'))
  })

  it('#57 R7: planAndApply が git:hooks-relay と git:core.hooksPath の変更を返し、適用後は差分ゼロ', () => {
    const repo = cloneRepo()
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) fs.rmSync(path.join(commonDir(repo), 'hooks', h))
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    const kitDir = path.join(repo, '.sfk/kit')
    const plan = JSON.stringify(planAndApply({ projectRoot: repo, kitDir, apply: false }))
    assert.match(plan, /git:hooks-relay/)
    assert.match(plan, /git:core\.hooksPath/)
    assert.equal(localHooksPath(repo), '.sfk/.githooks', '--check では変えない')
    planAndApply({ projectRoot: repo, kitDir, apply: true })
    assert.equal(localHooksPath(repo), '')
    assert.equal(isExec(path.join(commonDir(repo), 'hooks/commit-msg')), true)
    assert.deepEqual(planAndApply({ projectRoot: repo, kitDir, apply: false }), [])
  })
})

// =====================================================================
describe('#57 R8 コミットのガードは、実際に git が使うフックで判定する', () => {
  const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')
  const relaySrc = path.join(KIT_ROOT, 'templates/sfk/hook-relay')
  const sfkHookSrc = path.join(KIT_ROOT, 'templates/githooks/commit-msg')

  function guard(cwd, command) {
    const r = spawnSync('bash', [DISPATCH, 'claude', 'pre-bash'], {
      cwd,
      env: env({ SFK_KIT_DIR: KIT_ROOT, SFK_PROJECT_ROOT: cwd, CLAUDE_PROJECT_DIR: cwd }),
      input: JSON.stringify({ cwd, tool_input: { command } }),
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    if (r.stdout.trim() === '') return { decision: 'allow', reason: '' }
    const o = JSON.parse(r.stdout).hookSpecificOutput
    return { decision: o.permissionDecision, reason: o.permissionDecisionReason ?? '' }
  }

  function plainRepo() {
    const dir = mkTmp('sfk57-guard-')
    git(dir, ['init', '-q', '-b', 'feature/issue57'])
    git(dir, ['config', 'user.email', 't@e'])
    git(dir, ['config', 'user.name', 't'])
    return dir
  }
  function putHook(file, src, mode = 0o755) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.copyFileSync(src, file)
    fs.chmodSync(file, mode)
  }
  const COMMIT = 'git commit -m "msg"'

  it('#57 R8: hooksPath 無し・共通フック置き場に中継 → 親のチェックアウトでも、リンクされた worktree でも通す', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc)
    writeFile(dir, 'a.txt', 'a')
    commitQuiet(dir)
    assert.equal(guard(dir, COMMIT).decision, 'allow')
    const wt = addWorktree(dir)
    assert.equal(guard(wt, COMMIT).decision, 'allow')
  })

  it('#57 R8: フックが何も無いなら止める。理由に確かめた置き場のパスと ./.sfk/sfk update が出る', () => {
    const dir = plainRepo()
    const r = guard(dir, COMMIT)
    assert.equal(r.decision, 'deny')
    assert.ok(r.reason.includes(path.join(dir, '.git/hooks')), r.reason)
    assert.ok(r.reason.includes('./.sfk/sfk update'), r.reason)
  })

  it('#57 R8: 中継が実行できない（権限無し）なら止める', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc, 0o644)
    assert.equal(guard(dir, COMMIT).decision, 'deny')
  })

  it('#57 R8: sfk の中継でも sfk のフックでもない commit-msg なら止める', () => {
    const dir = plainRepo()
    fs.mkdirSync(path.join(dir, '.git/hooks'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.git/hooks/commit-msg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    assert.equal(guard(dir, COMMIT).decision, 'deny')
  })

  it('#57 R8: ローカル core.hooksPath=.sfk/.githooks（移行前）で、その worktree に sfk のフックがあれば通し、無い worktree は止める', () => {
    const dir = plainRepo()
    fs.writeFileSync(path.join(dir, '.gitignore'), '.sfk/.githooks/\n')
    git(dir, ['config', 'core.hooksPath', '.sfk/.githooks'])
    assert.equal(guard(dir, COMMIT).decision, 'deny', '無い')
    putHook(path.join(dir, '.sfk/.githooks/commit-msg'), sfkHookSrc)
    assert.equal(guard(dir, COMMIT).decision, 'allow')
    writeFile(dir, 'a.txt', 'a')
    commitQuiet(dir)
    git(dir, ['add', '-f', '.sfk/.githooks/commit-msg']) // 追跡して worktree にも出るようにしない（無い worktree を作る）
    git(dir, ['reset', '-q', '.sfk/.githooks/commit-msg'])
    const wt = addWorktree(dir, { hooks: false })
    assert.equal(fs.existsSync(path.join(wt, '.sfk/.githooks/commit-msg')), false)
    assert.equal(guard(wt, COMMIT).decision, 'deny')
  })

  it('#57 R8: core.hooksPath=.husky で .husky/commit-msg が sfk のものでないなら止める。理由に .husky が出る', () => {
    const dir = plainRepo()
    git(dir, ['config', 'core.hooksPath', '.husky'])
    writeFile(dir, '.husky/commit-msg', '#!/bin/sh\nnpx commitlint\n', 0o755)
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc) // 共通フック置き場に中継があっても、git は使わない
    const r = guard(dir, COMMIT)
    assert.equal(r.decision, 'deny')
    assert.ok(r.reason.includes('.husky'), r.reason)
    assert.ok(r.reason.includes('./.sfk/sfk update'), r.reason)
  })

  it('#57 R8: --no-verify・-n・core.hooksPath を含むコマンドは、フックが正しくても止める', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc)
    for (const cmd of [
      'git commit --no-verify -m x',
      'git commit -n -m x',
      'git commit -nm x',
      'git -c core.hooksPath=/dev/null commit -m x',
    ]) {
      assert.equal(guard(dir, cmd).decision, 'deny', cmd)
    }
  })

  it('#57 R8: git commit 以外のコマンドは、フックが無くても通す', () => {
    const dir = plainRepo()
    for (const cmd of ['git status', 'ls -la', 'git log --oneline']) assert.equal(guard(dir, cmd).decision, 'allow', cmd)
  })
})

// =====================================================================
describe('#57 R9 status・doctor に入口の状態を出す', () => {
  const warnLines = out => out.split('\n').filter(l => /\[WARN\]/.test(l))

  it('#57 R9: status の git hooks: 行に、共通フック置き場のパスと「sfk 中継」が出る', () => {
    const repo = cloneRepo()
    const out = runSfk(repo, ['status']).stdout
    const line = out.split('\n').find(l => l.startsWith('git hooks:'))
    assert.ok(line, out)
    assert.ok(line.includes(path.join(commonDir(repo), 'hooks')), line)
    assert.match(line, /（sfk 中継）/)
  })

  it('#57 R9: status は core.hooksPath=.husky のとき「.husky（sfk 以外）」を出す', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    assert.match(runSfk(repo, ['status']).stdout, /git hooks:\s+\.husky（sfk 以外）/)
  })

  it('#57 R9: status は共通フック置き場に sfk 以外の commit-msg があるとき「sfk 以外」と出す', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    assert.match(runSfk(repo, ['status']).stdout, /git hooks:\s+\S*\.git\/hooks（sfk 以外）/)
  })

  it('#57 R9: doctor は中継があれば WARN を出さない（hooksPath の判定は OK）', () => {
    const repo = cloneRepo()
    const out = runSfk(repo, ['doctor']).stdout
    assert.deepEqual(warnLines(out), [], out)
    assert.match(out, /\[OK\]\s+\.sfk\/\.githooks\/post-checkout/)
  })

  it('#57 R9: doctor は sfk 以外の hooksPath（.husky）を WARN で示す', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.some(l => l.includes('.husky')), w.join('\n'))
  })

  it('#57 R9: doctor は共通フック置き場の sfk 以外のファイルを、そのパスつきで WARN する', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.some(l => l.includes(path.join(commonDir(repo), 'hooks/commit-msg'))), w.join('\n'))
  })

  it('#57 R9: doctor は中継が無いとき WARN する', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(commonDir(repo), 'hooks/commit-msg'))
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.length >= 1)
  })

  it('#57 R9: 「core.hooksPath が .githooks なら OK」はやめる（実際のフックが無ければ WARN）', () => {
    const repo = cloneRepo()
    writeFile(repo, '.githooks/post-checkout', '#!/bin/sh\n', 0o755)
    git(repo, ['config', '--local', 'core.hooksPath', '.githooks'])
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.length >= 1)
  })

  it('#57 R9: doctor の .sfk/.githooks/* の有無の確かめは残る（無ければ OK にならない）', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/.githooks/post-checkout'))
    const lines = runSfk(repo, ['doctor']).stdout.split('\n').filter(l => l.includes('.sfk/.githooks/post-checkout'))
    assert.ok(lines.length >= 1)
    assert.ok(lines.every(l => !/\[OK\]/.test(l)), lines.join('\n'))
  })
})

// =====================================================================
describe('#57 R10・R11 フェイルオープンと git の外', () => {
  it('#57 R10: 中継の設置が失敗しても sync.sh は 0 で終わり、展開は続ける', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    fs.chmodSync(hooks, 0o555)
    try {
      const r = syncState(repo)
      assert.equal(r.status, 0)
      assert.equal(r.state, 'redeployed')
      assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), true)
    } finally {
      fs.chmodSync(hooks, 0o755)
    }
  })

  it('#57 R10: 失敗した対象のほかは処理を続ける（.worktreeinclude の作り直しも行われる）', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'pre-commit'))
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    fs.chmodSync(hooks, 0o555)
    try {
      assert.equal(runSync(repo, ['--quiet']).status, 0)
    } finally {
      fs.chmodSync(hooks, 0o755)
    }
    assert.ok(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8').split('\n').includes('.env'))
  })

  it('#57 R10: 中継は .sfk/.githooks/<フック> を実行できたとき、その終了コード（拒否）を返す', () => {
    const repo = cloneRepo()
    writeFile(repo, 'a.txt', 'a')
    git(repo, ['add', 'a.txt'])
    const r = spawnSync('git', ['commit', '-m', '拒否されるメッセージ'], { cwd: repo, env: env(), encoding: 'utf8' })
    assert.notEqual(r.status, 0)
  })

  it('#57 R10: AGY のセッション開始は、中継が置けなくても標準出力に protojson 以外を出さない', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.chmodSync(hooks, 0o555)
    try {
      const r = spawnSync('bash', [path.join(repo, '.sfk/run-hook.sh'), 'agy', 'session-start'], {
        cwd: repo,
        env: env({ SFK_PROJECT_ROOT: repo }),
        input: JSON.stringify({ cwd: repo }),
        encoding: 'utf8',
      })
      assert.equal(r.status, 0)
      JSON.parse(r.stdout)
    } finally {
      fs.chmodSync(hooks, 0o755)
    }
  })

  function nonGitCopy() {
    const dest = path.join(mkTmp('sfk57-nogit-'), 'proj')
    fs.cpSync(TEMPLATE, dest, { recursive: true, verbatimSymlinks: true, filter: s => path.basename(s) !== '.git' })
    return dest
  }

  it('#57 R11: git リポジトリでないとき、sync.sh は 0 で、R1 は働き、R5 の PJ 分・R6・R7 は何もしない', () => {
    const proj = nonGitCopy()
    editConfig(proj, c => { c.worktree = { include: ['.env'] } })
    fs.rmSync(path.join(proj, '.claude/CLAUDE.md'))
    const r = syncState(proj)
    assert.equal(r.status, 0)
    assert.equal(r.state, 'redeployed')
    assert.equal(fs.existsSync(path.join(proj, '.claude/CLAUDE.md')), true)
    assert.equal(fs.readFileSync(path.join(proj, '.worktreeinclude'), 'utf8').split('\n').includes('.env'), false)
    assert.equal(fs.existsSync(path.join(proj, '.git')), false)
  })

  it('#57 R11: git-entry.sh は git リポジトリでない場所では何もせず、どのモードでも終了コード 0', () => {
    const proj = nonGitCopy()
    for (const mode of ['hooks', 'include', 'copy', 'all']) {
      const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/git-entry.sh'), proj, mode, '--quiet'], { cwd: proj, env: env(), encoding: 'utf8' })
      assert.equal(r.status, 0, `${mode}: ${r.stderr}`)
    }
    assert.equal(fs.existsSync(path.join(proj, '.git')), false)
  })
})

// =====================================================================
describe('#57 R13 周辺の追随', () => {
  const read = rel => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')

  it('#57 R13: 設定のひな形とプリセット 3 つに "worktree": { "include": [] } がある', () => {
    for (const rel of [
      'templates/sfk/config.json',
      'templates/sfk/presets/nuxt.json',
      'templates/sfk/presets/python.json',
      'templates/sfk/presets/monorepo.json',
    ]) {
      const j = JSON.parse(read(rel))
      assert.deepEqual(j.worktree, { include: [] }, rel)
    }
  })

  it('#57 R13: init.sh で導入した設定に worktree.include の空配列が入る（プリセットごと）', () => {
    const j = readConfig(TEMPLATE)
    assert.deepEqual(j.worktree?.include, [])
  })

  it('#57 R13: sfk update は PJ が書いた worktree.include を壊さない', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env', 'secrets/'] } })
    const r = runSfk(repo, ['update'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).worktree.include, ['.env', 'secrets/'])
  })

  it('#57 R13: docs/config-reference.md に worktree.include の説明がある', () => {
    const t = read('docs/config-reference.md')
    assert.match(t, /worktree/)
    assert.match(t, /`include`/)
    assert.match(t, /\.git\/hooks\//)
  })

  it('#57 R13: docs/architecture.md の保護パスの説明に .git/hooks/ があり、中継の説明がある', () => {
    const t = read('docs/architecture.md')
    assert.match(t, /\.git\/hooks\//)
    assert.match(t, /中継/)
  })

  it('#57 R13: docs/onboarding.md が core.hooksPath を設定するスクリプトを消す案内と、中継に触れている', () => {
    const t = read('docs/onboarding.md')
    assert.match(t, /core\.hooksPath/)
    assert.match(t, /中継/)
  })
})
