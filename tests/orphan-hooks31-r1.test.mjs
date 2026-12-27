// #31 R1: doctor が、sfk へ移ったあとに参照されなくなった旧フック（.githooks/・.claude/hooks/*.sh・.agents/hooks/*.sh）の
// 残りを WARN で知らせ、消すコマンドを案内する。参照されている PJ 固有のフックは WARN にしない。
// 期待値は issue #31 の本文（R1・受け入れ条件）から決めている。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const SFK_BIN = path.join(KIT_ROOT, 'bin/sfk')
const BASH = ['/bin/bash', '/usr/bin/bash'].find(p => fs.existsSync(p)) ?? 'bash'
const tempDirs = []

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

// sfk を導入し（.sfk/.githooks と共通フック置き場の中継まで）、導入物をコミットした種のリポジトリ。テストごとに写す
let seed
before(() => {
  seed = path.join(makeTempDir('sfk-orphan31-seed-'), 'repo')
  fs.mkdirSync(seed)
  git(seed, ['init', '-q', '-b', 'main'])
  git(seed, ['config', 'user.email', 't@example.com'])
  git(seed, ['config', 'user.name', 'T'])
  writeFile(seed, 'README', 'x\n')
  git(seed, ['add', 'README'])
  git(seed, ['commit', '-q', '-m', 'init'])
  execFileSync(BASH, [path.join(KIT_ROOT, 'sync/init.sh'), '--target', seed], {
    cwd: seed,
    env: cleanEnv({ HOME: seed, SFK_LOCAL_SOURCE: KIT_ROOT, SFK_CACHE_DIR: path.join(seed, '.git/sfk-cache') }),
    stdio: 'pipe',
    timeout: 120000,
  })
  // Wiki を見に行かない
  const cfgPath = path.join(seed, '.sfk/config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.wiki = { ...(cfg.wiki ?? {}), enabled: false }
  fs.writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`)
})

after(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

function project() {
  const repo = path.join(makeTempDir('sfk-orphan31-'), 'repo')
  fs.cpSync(seed, repo, { recursive: true, verbatimSymlinks: true })
  return repo
}

function doctor(root, extra = {}) {
  const r = spawnSync(BASH, [SFK_BIN, 'doctor'], { cwd: root, env: cleanEnv({ HOME: root, SFK_PROJECT_ROOT: root, ...extra }), encoding: 'utf8', timeout: 60000 })
  return { out: r.stdout, code: r.status }
}

/** 旧フックの WARN ブロック（WARN 行と続く字下げ行） */
function orphanBlock(out) {
  const lines = out.split('\n')
  const i = lines.findIndex(l => l.includes('[WARN] sfk へ移ったあとに参照されなくなった旧フックが残っています'))
  if (i < 0) return null
  const block = [lines[i]]
  for (let j = i + 1; j < lines.length && /^ {9}\S/.test(lines[j]); j++) block.push(lines[j])
  return block.join('\n')
}

/** .claude/settings.json の hooks に PJ 固有のフックを足す */
function referenceFromClaude(repo, command) {
  const p = path.join(repo, '.claude/settings.json')
  const s = JSON.parse(fs.readFileSync(p, 'utf8'))
  s.hooks.PostToolUse = [...(s.hooks.PostToolUse ?? []), { matcher: 'Edit', hooks: [{ type: 'command', command }] }]
  fs.writeFileSync(p, `${JSON.stringify(s, null, 2)}\n`)
}

describe('#31 R1 doctor: 参照されなくなった旧フックの残り', () => {
  it('#31 前提: 旧フックが無いときは WARN を出さない', () => {
    const r = doctor(project())
    assert.equal(orphanBlock(r.out), null, r.out)
  })

  it('#31 受け入れ条件: 参照を外した .claude/hooks/・.agents/hooks/・.githooks/ が残っていると WARN にし、git rm -r で消すコマンドを案内する', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/old-guard.sh', '#!/bin/bash\n')
    writeFile(repo, '.agents/hooks/old-session.sh', '#!/bin/bash\n')
    writeFile(repo, '.githooks/commit-msg', '#!/bin/bash\n')
    writeFile(repo, '.githooks/pre-commit', '#!/bin/bash\n')
    git(repo, ['add', '-f', '.claude/hooks', '.agents/hooks', '.githooks'])
    const block = orphanBlock(doctor(repo).out)
    assert.ok(block)
    assert.match(block, /（3 件）/)
    assert.match(block, /- \.githooks\//)
    assert.match(block, /- \.claude\/hooks\/old-guard\.sh/)
    assert.match(block, /- \.agents\/hooks\/old-session\.sh/)
    const cmd = block.split('\n').find(l => l.trim().startsWith('git rm -r --'))
    assert.ok(cmd, block)
    for (const rel of ['.githooks', '.claude/hooks/old-guard.sh', '.agents/hooks/old-session.sh']) assert.ok(cmd.includes(` ':(literal)${rel}'`), cmd)
    // .githooks/ には中のファイルの件数と名前を添え、PJ のルートで実行するよう書く
    assert.match(block, /- \.githooks\/（中のファイル 2 件: commit-msg, pre-commit。/)
    assert.match(block, /PJ のルートで/)
  })

  it('#31 受け入れ条件: .claude/settings.json から参照されている PJ 固有のフックは WARN にしない（参照されていないものだけを挙げる）', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/format.sh', '#!/bin/bash\n')
    writeFile(repo, '.claude/hooks/old-guard.sh', '#!/bin/bash\n')
    referenceFromClaude(repo, 'bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/format.sh')
    const block = orphanBlock(doctor(repo).out)
    assert.ok(block)
    assert.match(block, /（1 件）/)
    assert.doesNotMatch(block, /format\.sh/)
    assert.match(block, /old-guard\.sh/)
  })

  it('#31 受け入れ条件: .agents/hooks.json から参照されているフックは WARN にせず、全部参照されていれば OK を出す', () => {
    const repo = project()
    writeFile(repo, '.agents/hooks/pj-check.sh', '#!/bin/bash\n')
    const p = path.join(repo, '.agents/hooks.json')
    const h = JSON.parse(fs.readFileSync(p, 'utf8'))
    h['pj-check'] = { PreToolUse: [{ type: 'command', command: './hooks/pj-check.sh' }] }
    fs.writeFileSync(p, `${JSON.stringify(h, null, 2)}\n`)
    const r = doctor(repo)
    assert.equal(orphanBlock(r.out), null, r.out)
    assert.match(r.out, /\[OK\] {3}参照されていない旧フック/)
  })

  it('#31 R1: 参照されているフックが名前で読み込むスクリプトは、参照されているものとみなす', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/main.sh', '#!/bin/bash\n. "$(dirname "$0")/lib.sh"\n')
    writeFile(repo, '.claude/hooks/lib.sh', 'helper() { :; }\n')
    referenceFromClaude(repo, 'bash .claude/hooks/main.sh')
    const r = doctor(repo)
    assert.equal(orphanBlock(r.out), null, r.out)
  })

  it('#31 R1: git が使うフックの置き場が .githooks のまま（core.hooksPath=.githooks に sfk の commit-msg）なら、.githooks/ は挙げない', () => {
    const repo = project()
    writeFile(repo, '.githooks/commit-msg', '#!/bin/bash\nexec bash "$(git rev-parse --show-toplevel)/.sfk/run-hook.sh" git commit-msg "$@"\n')
    fs.chmodSync(path.join(repo, '.githooks/commit-msg'), 0o755)
    git(repo, ['config', 'core.hooksPath', '.githooks'])
    assert.equal(orphanBlock(doctor(repo).out), null)
  })

  it('#31 R1: .claude/settings.local.json から参照されているフックは WARN にしない', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/local-only.sh', '#!/bin/bash\n')
    writeFile(repo, '.claude/settings.local.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'bash .claude/hooks/local-only.sh' }] }] } }))
    const r = doctor(repo)
    assert.equal(orphanBlock(r.out), null, r.out)
  })

  it('#31 R1: .sfk/config.json（customCommitChecks など）から参照されているフックは WARN にしない', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/commit-check.sh', '#!/bin/bash\n')
    const p = path.join(repo, '.sfk/config.json')
    const c = JSON.parse(fs.readFileSync(p, 'utf8'))
    c.policy = { ...(c.policy ?? {}), customCommitChecks: [{ name: 'pj', command: 'bash .claude/hooks/commit-check.sh' }] }
    fs.writeFileSync(p, `${JSON.stringify(c, null, 2)}\n`)
    const r = doctor(repo)
    assert.equal(orphanBlock(r.out), null, r.out)
  })

  it('#31 R1: WARN の文に、見た場所（4 つの設定ファイル）と、CI・package.json から呼んでいないか確かめることを書く', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/old-guard.sh', '#!/bin/bash\n')
    const block = orphanBlock(doctor(repo).out)
    assert.ok(block)
    for (const src of ['.claude/settings.json', '.claude/settings.local.json', '.agents/hooks.json', '.sfk/config.json']) assert.ok(block.includes(src), `${src}\n${block}`)
    assert.match(block, /CI・package\.json/)
  })

  it('#31 R1: [ ] や空白を含む名前でも、案内の git rm は挙げたファイルだけに当たる（参照されている別のファイルに当たらない）', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/a[1].sh', '#!/bin/bash\n')
    writeFile(repo, '.claude/hooks/a1.sh', '#!/bin/bash\n')
    writeFile(repo, '.claude/hooks/old hook.sh', '#!/bin/bash\n')
    referenceFromClaude(repo, 'bash .claude/hooks/a1.sh')
    git(repo, ['add', '-f', '--', ':(literal).claude/hooks/a[1].sh', '.claude/hooks/a1.sh', '.claude/hooks/old hook.sh'])
    git(repo, ['commit', '-q', '-m', 'old hooks\n\nNo-Issue: テストの下準備'])
    // 親から GIT_GLOB_PATHSPECS が渡っていても判定は変わらない
    const r = spawnSync(BASH, [SFK_BIN, 'doctor'], { cwd: repo, env: cleanEnv({ HOME: repo, SFK_PROJECT_ROOT: repo, GIT_GLOB_PATHSPECS: '1' }), encoding: 'utf8', timeout: 60000 })
    const block = orphanBlock(r.stdout)
    assert.ok(block, r.stdout)
    assert.match(block, /（2 件）/)
    assert.doesNotMatch(block, /- \.claude\/hooks\/a1\.sh/)
    const cmd = block.split('\n').map(l => l.trim()).find(l => l.startsWith('git rm -r --'))
    assert.ok(cmd, block)
    // 案内のコマンドを -n（消さずに対象だけ出す）で流す
    const dry = spawnSync(BASH, ['-c', cmd.replace(/^git rm -r --/, 'git rm -r -n --')], { cwd: repo, env: cleanEnv({ HOME: repo }), encoding: 'utf8', timeout: 30000 })
    assert.equal(dry.status, 0, dry.stderr)
    const removed = dry.stdout.split('\n').filter(Boolean).sort()
    assert.deepEqual(removed, ["rm '.claude/hooks/a[1].sh'", "rm '.claude/hooks/old hook.sh'"])
  })

  it('#31 R1: 追跡していない旧フックは、git rm ではなく rm -r で消すよう案内する', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/scratch.sh', '#!/bin/bash\n')
    const block = orphanBlock(doctor(repo).out)
    assert.ok(block)
    assert.match(block, /^ {9}rm -r -- '\.claude\/hooks\/scratch\.sh'$/m)
    assert.doesNotMatch(block, /git rm/)
  })

  /** 追跡済みの旧フックを 1 つコミットした導入先 */
  function projectWithTrackedOrphan() {
    const repo = project()
    writeFile(repo, '.claude/hooks/old-guard.sh', '#!/bin/bash\n')
    git(repo, ['add', '-f', '.claude/hooks/old-guard.sh'])
    git(repo, ['commit', '-q', '-m', 'old hook\n\nNo-Issue: テストの下準備'])
    return repo
  }

  /** 追跡を確かめられなかったとき: rm -r には寄せず、git rm を 1 件ずつ先に試すよう案内している */
  function assertUnverifiedGuidance(block) {
    assert.ok(block)
    assert.match(block, /- \.claude\/hooks\/old-guard\.sh/)
    assert.doesNotMatch(block, /^ {9}rm -r --/m)
    assert.match(block, /追跡を確かめられませんでした/)
    assert.match(block, /1 件ずつ/)
    assert.match(block, /^ {9}git rm -r -- ':\(literal\)\.claude\/hooks\/old-guard\.sh'$/m)
  }

  it('#31 R1: index が壊れて追跡を確かめられないとき、追跡済みのフックに rm -r を案内しない', () => {
    const repo = projectWithTrackedOrphan()
    fs.writeFileSync(path.join(repo, '.git/index'), 'broken')
    const block = orphanBlock(doctor(repo).out)
    assertUnverifiedGuidance(block)
    assert.match(block, /git が失敗して/)
  })

  /**
   * safe.directory で git に拒まれる環境（所有者が違うとみなさせる）。システム・グローバルの設定
   * （CI の /etc/gitconfig の safe.directory など）に左右されないよう、両方を外す。
   * この環境で git が実際に拒まなければ null（その環境では確かめられないので飛ばす）。
   */
  function refusedGitEnv(repo) {
    const globalConfig = path.join(makeTempDir('sfk-orphan31-gitcfg-'), 'gitconfig')
    fs.writeFileSync(globalConfig, '')
    const extra = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig }
    const probe = spawnSync('git', ['-C', repo, 'rev-parse', '--git-dir'], { env: cleanEnv({ HOME: repo, ...extra }), encoding: 'utf8', timeout: 30000 })
    return probe.status === 0 ? null : extra
  }

  it('#31 R1: safe.directory で git に拒まれるとき、追跡済みのフックに rm -r を案内せず、safe.directory を確かめるよう書く', (t) => {
    const repo = projectWithTrackedOrphan()
    const env = refusedGitEnv(repo)
    if (!env) return t.skip('この環境の git は所有者の違いで拒まない')
    const block = orphanBlock(doctor(repo, env).out)
    assertUnverifiedGuidance(block)
    assert.match(block, /safe\.directory/)
  })

  it('#31 R1: 確かめられないものが複数あるとき、git rm を 1 行に 1 件ずつ案内する', (t) => {
    const repo = projectWithTrackedOrphan()
    writeFile(repo, '.agents/hooks/old-session.sh', '#!/bin/bash\n')
    const env = refusedGitEnv(repo)
    if (!env) return t.skip('この環境の git は所有者の違いで拒まない')
    const block = orphanBlock(doctor(repo, env).out)
    const lines = block.split('\n').filter(l => l.trim().startsWith('git rm -r --'))
    assert.deepEqual(lines.map(l => l.trim()).sort(), [
      "git rm -r -- ':(literal).agents/hooks/old-session.sh'",
      "git rm -r -- ':(literal).claude/hooks/old-guard.sh'",
    ])
  })

  it('#31 R1: git が見つからないときは「git が見つからないため」と書き、safe.directory の案内は出さない', () => {
    const repo = projectWithTrackedOrphan()
    // git だけを除いたコマンド置き場（標準の置き場から git 以外をリンクする）
    const bin = makeTempDir('sfk-orphan31-nogit-')
    const link = (name, target) => {
      if (name === 'git') return
      const dest = path.join(bin, name)
      try { fs.lstatSync(dest); return } catch {}
      fs.symlinkSync(target, dest)
    }
    for (const name of ['jq']) {
      const w = spawnSync('sh', ['-c', 'command -v jq'], { encoding: 'utf8' })
      if (w.status === 0) link(name, w.stdout.trim())
    }
    link('node', process.execPath)
    for (const sys of ['/bin', '/usr/bin']) {
      let names = []
      try { names = fs.readdirSync(sys) } catch { continue }
      for (const name of names) link(name, path.join(sys, name))
    }
    const block = orphanBlock(doctor(repo, { PATH: bin }).out)
    assertUnverifiedGuidance(block)
    assert.match(block, /git が見つからないため/)
    assert.doesNotMatch(block, /safe\.directory/)
  })

  it('#31 対象外: doctor は旧フックを消さない', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/old-guard.sh', '#!/bin/bash\n')
    writeFile(repo, '.githooks/commit-msg', '#!/bin/bash\n')
    doctor(repo)
    assert.ok(fs.existsSync(path.join(repo, '.claude/hooks/old-guard.sh')))
    assert.ok(fs.existsSync(path.join(repo, '.githooks/commit-msg')))
  })
})
