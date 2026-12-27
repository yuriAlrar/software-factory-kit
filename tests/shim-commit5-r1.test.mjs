// #5 R1: doctor が、PJ にコミットすべきシムが git で追跡されているか（git ls-files）を確かめる。
// 期待値は issue #5 の本文（R1・受け入れ条件）から決めている。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const SFK_BIN = path.join(KIT_ROOT, 'bin/sfk')
const BASH = ['/bin/bash', '/usr/bin/bash'].find(p => fs.existsSync(p)) ?? 'bash'
const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

/** 親の GIT_*・SFK_*・CLAUDE_*・GH_* を除いた環境 */
function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|GH_|GITHUB_TOKEN$)/.test(k)) env[k] = v
  }
  return { ...env, SFK_OFFLINE: '1', ...extra }
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' })
}

function writeFile(root, rel, content) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), content)
}

/**
 * safe.directory で git に拒まれる環境（所有者が違うとみなさせる）。システム・グローバルの設定
 * （CI の /etc/gitconfig の safe.directory など）に左右されないよう、両方を外す。
 * この環境で git が実際に拒まなければ null（その環境では確かめられないので飛ばす）。
 */
function refusedGitEnv(repo) {
  const globalConfig = path.join(makeTempDir('sfk-shim5-gitcfg-'), 'gitconfig')
  fs.writeFileSync(globalConfig, '')
  const extra = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig }
  const probe = spawnSync('git', ['-C', repo, 'rev-parse', '--git-dir'], { env: cleanEnv(extra), encoding: 'utf8', timeout: 30000 })
  return probe.status === 0 ? null : extra
}

/** シムを一部置いた導入先（Wiki は見ない設定） */
function makeProject({ gitRepo = true } = {}) {
  const root = makeTempDir('sfk-shim5-')
  if (gitRepo) {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 't@example.com'])
    git(root, ['config', 'user.name', 'T'])
    writeFile(root, 'README', 'x\n')
    git(root, ['add', 'README'])
    git(root, ['commit', '-q', '-m', 'init'])
  }
  writeFile(root, '.sfk/config.json', JSON.stringify({ wiki: { enabled: false } }))
  writeFile(root, '.sfk/sync.sh', '#!/bin/bash\n')
  writeFile(root, 'orca.yaml', 'scripts: {}\n')
  return root
}

/** doctor を流す（HOME は一時ディレクトリ。extra で環境を足す） */
function doctor(root, extra = {}) {
  const home = makeTempDir('sfk-shim5-home-')
  const r = spawnSync(BASH, [SFK_BIN, 'doctor'], { cwd: root, env: cleanEnv({ HOME: home, SFK_PROJECT_ROOT: root, ...extra }), encoding: 'utf8', timeout: 60000 })
  return { out: r.stdout, code: r.status }
}

const OK_RE = /\[OK\] {3}PJ にコミットすべきシムは git で追跡されています/
const UNVERIFIED_RE = /^ {2}\[WARN\] PJ にコミットすべきシムが git で追跡されているかを確かめられませんでした/m

/** 追跡の確認の WARN ブロック（WARN 行と続く字下げ行） */
function shimBlock(out) {
  const lines = out.split('\n')
  const i = lines.findIndex(l => l.includes('[WARN] PJ にコミットすべきシムが git で追跡されていません'))
  if (i < 0) return null
  const block = [lines[i]]
  for (let j = i + 1; j < lines.length && /^ {9}\S/.test(lines[j]); j++) block.push(lines[j])
  return block.join('\n')
}

describe('#5 R1 doctor: シムの git 追跡', () => {
  it('#5 R1: 未追跡のシムがあると WARN になり、その一覧とコミットを促す一文・git add のコマンドを出す', () => {
    const root = makeProject()
    const r = doctor(root)
    const block = shimBlock(r.out)
    assert.ok(block, r.out)
    assert.match(block, /（3 件）/)
    for (const rel of ['.sfk/config.json', '.sfk/sync.sh', 'orca.yaml']) assert.match(block, new RegExp(`- ${rel.replace(/\./g, '\\.')}$`, 'm'))
    assert.match(block, /コミットしてください/)
    assert.match(block, /git add -- .*\.sfk\/config\.json/)
    // 置いていないシムは挙げない
    assert.doesNotMatch(block, /\.sfk\/run-hook\.sh|\.claude\/settings\.json/)
  })

  it('#5 受け入れ条件: コミットしたあとは OK になる', () => {
    const root = makeProject()
    assert.ok(shimBlock(doctor(root).out))
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'add shims'])
    const r = doctor(root)
    assert.equal(shimBlock(r.out), null, r.out)
    assert.match(r.out, /\[OK\] {3}PJ にコミットすべきシムは git で追跡されています/)
  })

  it('#5 R1: 一部だけ追跡しているときは、未追跡のものだけを挙げる', () => {
    const root = makeProject()
    git(root, ['add', '.sfk/config.json'])
    git(root, ['commit', '-q', '-m', 'config'])
    const block = shimBlock(doctor(root).out)
    assert.ok(block)
    assert.match(block, /（2 件）/)
    assert.doesNotMatch(block, /config\.json/)
  })

  it('#5 R1: .gitignore で外したシムは WARN にせず、INFO で知らせる（未追跡で ignore されていないものだけを WARN にする）', () => {
    const root = makeProject()
    writeFile(root, '.vscode/tasks.json', '{}\n')
    writeFile(root, '.gitignore', '.vscode/\n')
    const out = doctor(root).out
    const block = shimBlock(out)
    assert.ok(block, out)
    assert.doesNotMatch(block, /\.vscode\/tasks\.json/)
    assert.doesNotMatch(block, /git add -f/)
    assert.match(out, /^ {2}\[INFO\] \.gitignore で外れているシムがあります（\.vscode\/tasks\.json）。git worktree・CI では無くなります。意図どおりなら無視してください$/m)
  })

  it('#5 R1: .gitignore で外したシムしか残っていなければ、OK と INFO を出し、WARN は出さない', () => {
    const root = makeProject()
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'add shims'])
    writeFile(root, '.vscode/tasks.json', '{}\n')
    fs.appendFileSync(path.join(root, '.git/info/exclude'), '.vscode/\n')
    const out = doctor(root).out
    assert.equal(shimBlock(out), null, out)
    assert.match(out, /\[OK\] {3}PJ にコミットすべきシムは git で追跡されています/)
    assert.match(out, /\[INFO\] \.gitignore で外れているシムがあります（\.vscode\/tasks\.json）/)
  })

  it('#5 R1: GIT_GLOB_PATHSPECS=1 を渡されても、未追跡のシムを「追跡されています」とは言わない', () => {
    const root = makeProject()
    const r = doctor(root, { GIT_GLOB_PATHSPECS: '1' })
    assert.doesNotMatch(r.out, OK_RE)
    assert.ok(shimBlock(r.out), r.out)
  })

  it('#5 R1: GIT_ICASE_PATHSPECS=1 を渡されても、未追跡のシムを WARN にする', () => {
    const root = makeProject()
    const r = doctor(root, { GIT_ICASE_PATHSPECS: '1' })
    assert.match(shimBlock(r.out) ?? '', /（3 件）/, r.out)
  })

  it('#5 R1: git が失敗して確かめられないときは、OK にせず「確かめられませんでした」の WARN を出す', () => {
    const root = makeProject()
    // 壊れた index を置き、ls-files を失敗させる
    fs.writeFileSync(path.join(root, '.git/index'), 'broken')
    const out = doctor(root).out
    assert.doesNotMatch(out, /\[OK\] {3}PJ にコミットすべきシムは git で追跡されています/)
    assert.match(out, /^ {2}\[WARN\] PJ にコミットすべきシムが git で追跡されているかを確かめられませんでした/m)
  })

  it('#5 R1: safe.directory で git に拒まれるときは、黙らずに「確かめられませんでした」の WARN を出す', (t) => {
    const root = makeProject()
    const env = refusedGitEnv(root)
    if (!env) return t.skip('この環境の git は所有者の違いで拒まない')
    const out = doctor(root, env).out
    assert.doesNotMatch(out, OK_RE)
    assert.match(out, UNVERIFIED_RE)
  })

  it('#5 R1: .git/HEAD が壊れているときは、黙らずに「確かめられませんでした」の WARN を出す', () => {
    const root = makeProject()
    fs.writeFileSync(path.join(root, '.git/HEAD'), 'broken\n')
    const out = doctor(root).out
    assert.doesNotMatch(out, OK_RE)
    assert.match(out, UNVERIFIED_RE)
  })

  it('#5 R1: 親から GIT_DIR（別のリポジトリ）を渡されても、PJ のリポジトリで判定する', () => {
    const root = makeProject()
    const other = makeProject()
    git(other, ['add', '-A'])
    git(other, ['commit', '-q', '-m', 'all tracked'])
    const block = shimBlock(doctor(root, { GIT_DIR: path.join(other, '.git') }).out)
    assert.match(block ?? '', /（3 件）/)
  })

  it('#5 R1: git のリポジトリでないときは、追跡の確認を飛ばす（OK も WARN も出さず、doctor は最後まで流れる）', () => {
    const root = makeProject({ gitRepo: false })
    const r = doctor(root)
    assert.doesNotMatch(r.out, /PJ にコミットすべきシム/)
    assert.match(r.out, /--- 結果: OK \d+ \/ WARN \d+ \/ NG 0 ---/)
  })
})
