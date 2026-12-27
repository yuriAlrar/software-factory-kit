// #5 R2: init の最後に、コミットすべきファイルの一覧と、コミットを促す案内を出す。
// 期待値は issue #5 の本文（R2）から決めている。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const BASH = ['/bin/bash', '/usr/bin/bash'].find(p => fs.existsSync(p)) ?? 'bash'
const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|GH_|GITHUB_TOKEN$)/.test(k)) env[k] = v
  }
  return { ...env, SFK_OFFLINE: '1', SFK_LOCAL_SOURCE: KIT_ROOT, ...extra }
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' })
}

/**
 * safe.directory で git に拒まれる環境（所有者が違うとみなさせる）。システム・グローバルの設定
 * （CI の /etc/gitconfig の safe.directory など）に左右されないよう、両方を外す。
 * この環境で git が実際に拒まなければ null（その環境では確かめられないので飛ばす）。
 */
function refusedGitEnv(repo) {
  const globalConfig = path.join(makeTempDir('sfk-init5-gitcfg-'), 'gitconfig')
  fs.writeFileSync(globalConfig, '')
  const extra = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig }
  const probe = spawnSync('git', ['-C', repo, 'rev-parse', '--git-dir'], { env: cleanEnv(extra), encoding: 'utf8', timeout: 30000 })
  return probe.status === 0 ? null : extra
}

function makeRepo() {
  const repo = makeTempDir('sfk-init5-')
  git(repo, ['init', '-q', '-b', 'main'])
  git(repo, ['config', 'user.email', 't@example.com'])
  git(repo, ['config', 'user.name', 'T'])
  fs.writeFileSync(path.join(repo, 'README'), 'x\n')
  git(repo, ['add', 'README'])
  git(repo, ['commit', '-q', '-m', 'init'])
  return repo
}

/** 同期は飛ばして init を流す（R2 の案内はシム・テンプレートの配置の結果だけで決まる） */
function init(target, extra = {}) {
  // HOME も一時ディレクトリにして、開発者の設定やキャッシュに触れない
  const home = makeTempDir('sfk-init5-home-')
  const r = spawnSync(BASH, [path.join(KIT_ROOT, 'sync/init.sh'), '--skip-sync', '--target', target], { cwd: target, env: cleanEnv({ HOME: home, SFK_CACHE_DIR: path.join(home, 'cache'), ...extra }), encoding: 'utf8', timeout: 60000 })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

/** 案内のブロック（見出しの行から、完了の行の手前まで） */
function guide(out) {
  const i = out.indexOf('[sfk init] 次のファイルを PJ のリポジトリにコミットしてください')
  if (i < 0) return null
  const end = out.indexOf('[sfk init] 完了しました', i)
  return out.slice(i, end < 0 ? undefined : end)
}

describe('#5 R2 init: コミットすべきファイルの一覧と案内', () => {
  it('#5 R2: 新しく導入した git リポジトリでは、置いたシムの一覧とコミットを促す案内・git add のコマンドを、完了の行より前に出す', () => {
    const repo = makeRepo()
    const out = init(repo)
    const g = guide(out)
    assert.ok(g, out)
    for (const rel of ['.sfk/config.json', '.sfk/sfk', '.sfk/sync.sh', '.sfk/run-hook.sh', '.claude/settings.json', '.agents/hooks.json', 'orca.yaml', '.github/workflows/sfk-policy.yml', '.gitignore']) {
      assert.ok(g.includes(`  - ${rel}\n`), `${rel} が一覧にあること\n${g}`)
    }
    assert.match(g, /git add -- .*\.sfk\/config\.json/)
    assert.match(g, /コミットします/)
    // 自動同期のもの（.gitignore で除外されるもの）は挙げない
    assert.doesNotMatch(g, /\.sfk\/kit|\.sfk\/\.githooks|\.claude\/CLAUDE\.md/)
    assert.ok(out.indexOf('[sfk init] 次のファイル') < out.indexOf('[sfk init] 完了しました'))
  })

  it('#5 R2: 全部コミットしたあとにもう一度 init しても、差分が無ければ一覧を出さない', () => {
    const repo = makeRepo()
    init(repo)
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', 'sfk\n\nNo-Issue: test'])
    const out = init(repo)
    assert.equal(guide(out), null, out)
  })

  it('#5 R2: 追跡しているシムを init が書き換えたときは、そのファイルを一覧に挙げる', () => {
    const repo = makeRepo()
    init(repo)
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-q', '-m', 'sfk\n\nNo-Issue: test'])
    // 追跡している .claude/settings.json の hooks を消しておくと、init の非破壊マージが書き足す
    const p = path.join(repo, '.claude/settings.json')
    const s = JSON.parse(fs.readFileSync(p, 'utf8'))
    delete s.hooks
    fs.writeFileSync(p, `${JSON.stringify(s, null, 2)}\n`)
    git(repo, ['commit', '-q', '-am', 'drop hooks\n\nNo-Issue: test'])
    const g = guide(init(repo))
    assert.ok(g)
    assert.match(g, /（1 件）/)
    assert.ok(g.includes('  - .claude/settings.json\n'), g)
  })

  it('#5 R2: .gitignore で外したシムは一覧に入れず、外れていることを別の行で知らせる', () => {
    const repo = makeRepo()
    fs.appendFileSync(path.join(repo, '.git/info/exclude'), '.vscode/\n')
    const out = init(repo)
    const g = guide(out)
    assert.ok(g, out)
    assert.ok(!g.includes('  - .vscode/tasks.json\n'), g)
    assert.match(out, /^\[sfk init\] \.gitignore で外れているシムがあります（\.vscode\/tasks\.json）。git worktree・CI では無くなります。意図どおりなら無視してください。$/m)
  })

  it('#5 R2: git が失敗して確かめられないときは、一覧をコミット済みとみなさず「確かめられませんでした」と出す', () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.git/index'), 'broken')
    const out = init(repo)
    assert.match(out, /\[sfk init\] PJ にコミットすべきファイルが git で追跡されているかを確かめられませんでした/)
    assert.equal(guide(out), null)
  })

  it('#5 R2: safe.directory で git に拒まれるときは「確かめられませんでした」を出し、「git のリポジトリにしたうえで」とは案内しない', (t) => {
    const repo = makeRepo()
    const env = refusedGitEnv(repo)
    if (!env) return t.skip('この環境の git は所有者の違いで拒まない')
    const out = init(repo, env)
    assert.match(out, /\[sfk init\] PJ にコミットすべきファイルが git で追跡されているかを確かめられませんでした/)
    assert.doesNotMatch(out, /git のリポジトリにしたうえで/)
    assert.equal(guide(out), null)
  })

  it('#5 R2: .git/HEAD が壊れているときは「確かめられませんでした」を出し、「git のリポジトリにしたうえで」とは案内しない', () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.git/HEAD'), 'broken\n')
    const out = init(repo)
    assert.match(out, /\[sfk init\] PJ にコミットすべきファイルが git で追跡されているかを確かめられませんでした/)
    assert.doesNotMatch(out, /git のリポジトリにしたうえで/)
    assert.equal(guide(out), null)
  })

  it('#5 R2: git のリポジトリでないときも、置いたファイルの一覧とコミットを促す案内を出す', () => {
    const dir = makeTempDir('sfk-init5-plain-')
    const g = guide(init(dir))
    assert.ok(g)
    assert.ok(g.includes('  - .sfk/config.json\n'), g)
    assert.match(g, /git のリポジトリにしたうえで、これらをコミットしてください/)
  })
})
