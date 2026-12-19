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

function doctor(root) {
  const r = spawnSync(BASH, [SFK_BIN, 'doctor'], { cwd: root, env: cleanEnv({ HOME: root, SFK_PROJECT_ROOT: root }), encoding: 'utf8', timeout: 60000 })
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
    for (const rel of ['.githooks', '.claude/hooks/old-guard.sh', '.agents/hooks/old-session.sh']) assert.ok(cmd.includes(` ${rel}`), cmd)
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

  it('#31 R1: git が使うフックの置き場が .githooks のまま（core.hooksPath=.githooks）なら、.githooks/ は残りとして挙げない', () => {
    const repo = project()
    writeFile(repo, '.githooks/commit-msg', '#!/bin/bash\n')
    git(repo, ['config', 'core.hooksPath', '.githooks'])
    const block = orphanBlock(doctor(repo).out)
    assert.ok(block === null || !/\.githooks\//.test(block), block)
  })

  it('#31 R1: 追跡していない旧フックは、git rm ではなく rm -r で消すよう案内する', () => {
    const repo = project()
    writeFile(repo, '.claude/hooks/scratch.sh', '#!/bin/bash\n')
    const block = orphanBlock(doctor(repo).out)
    assert.ok(block)
    assert.match(block, /^ {9}rm -r -- \.claude\/hooks\/scratch\.sh$/m)
    assert.doesNotMatch(block, /git rm/)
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
