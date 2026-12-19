// #88 R2 sfk doctor: 保護パス（既定 + policy.protectedPaths − policy.protectedPathsAllow）に
// 未コミットの差分があれば WARN を出し、2 択を案内する。止めない（終了コードを変えない）。
// 期待値は issue #88 の本文の R2 から決めている。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, git, gitInit, mkTmp } from './helpers/version.mjs'

after(cleanup)

const SFK = path.join(KIT_ROOT, 'bin/sfk')
let bin
let cache

before(() => {
  // gh は呼ばれても失敗する偽物にし、実 GitHub に触れない
  bin = mkTmp('sfk88-bin-')
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
  cache = mkTmp('sfk88-cache-')
})

function write(repo, rel, body) {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), body)
}

/** 保護パスを含むファイルをコミットした一時リポジトリ */
function makeRepo(config) {
  const repo = mkTmp('sfk88-doc-')
  gitInit(repo, 'main')
  write(repo, '.claude/settings.json', '{}\n')
  write(repo, '.sfk/sync.sh', '#!/bin/bash\n')
  write(repo, 'orca.yaml', 'a: 1\n')
  write(repo, 'src/app.txt', 'x\n')
  write(repo, 'extra/conf.txt', 'x\n')
  if (config) write(repo, '.sfk/config.json', `${JSON.stringify(config)}\n`)
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '-m', 'base'])
  return repo
}

function doctor(repo) {
  const r = spawnSync('bash', [SFK, 'doctor'], {
    cwd: repo,
    encoding: 'utf8',
    env: cleanEnv({
      HOME: repo,
      SFK_PROJECT_ROOT: repo,
      SFK_OFFLINE: '1',
      SFK_CACHE_DIR: cache,
      SFK_LOCAL_SOURCE: KIT_ROOT,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    }),
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}

const OK_LINE = '[OK]   保護パスに未コミットの差分はありません'
const WARN_HEAD = '[WARN] 保護パスに未コミットの差分があります'

/** WARN の見出しから、次の [..] の行の手前までの塊 */
function warnBlock(out) {
  const lines = out.split('\n')
  const i = lines.findIndex(l => l.includes(WARN_HEAD))
  if (i < 0) return null
  const block = [lines[i]]
  for (let j = i + 1; j < lines.length && !/^\s*\[(OK|WARN|NG|INFO)\]/.test(lines[j]) && !lines[j].startsWith('---'); j++) block.push(lines[j])
  return block.join('\n')
}

describe('#88 R2 doctor の保護パスの差分', () => {
  it('#88 R2 D01 差分が無い → OK の行、WARN なし', () => {
    const repo = makeRepo()
    const r = doctor(repo)
    assert.equal(r.status, 0, r.err)
    assert.ok(r.out.includes(OK_LINE), r.out)
    assert.equal(warnBlock(r.out), null)
  })

  it('#88 R2 D02 保護パス以外だけに差分 → OK のまま', () => {
    const repo = makeRepo()
    write(repo, 'src/app.txt', 'changed\n')
    write(repo, 'src/new.txt', 'n\n')
    const r = doctor(repo)
    assert.ok(r.out.includes(OK_LINE), r.out)
    assert.equal(warnBlock(r.out), null)
  })

  it('#88 R2 D03 変更・削除 → 件数とパスを並べ、2 択を案内する。終了コードは 0', () => {
    const repo = makeRepo()
    write(repo, '.claude/settings.json', '{"x":1}\n')
    fs.rmSync(path.join(repo, '.sfk/sync.sh'))
    write(repo, 'src/app.txt', 'changed\n')
    const r = doctor(repo)
    assert.equal(r.status, 0, r.err)
    const block = warnBlock(r.out)
    assert.ok(block, r.out)
    assert.ok(block.includes('（2 件）'), block)
    for (const p of ['.claude/settings.json', '.sfk/sync.sh']) assert.ok(block.includes(`- ${p}`), `${p}: ${block}`)
    assert.ok(!block.includes('src/app.txt'), block)
    assert.match(block, /同期の取り込み/)
    assert.match(block, /起点の版に戻す/)
    assert.ok(!r.out.includes(OK_LINE))
  })

  it('#88 R2 D03b 追跡されていない新規ファイルだけ（導入直後・update 直後の形）→ 警告しない', () => {
    const repo = makeRepo()
    write(repo, '.agents/new.json', '{}\n')
    write(repo, '.vscode/tasks.json', '{}\n')
    const r = doctor(repo)
    assert.ok(r.out.includes(OK_LINE), r.out)
    assert.equal(warnBlock(r.out), null)
  })

  it('#88 R2 D04 ステージ済みの差分も数える', () => {
    const repo = makeRepo()
    write(repo, 'orca.yaml', 'a: 2\n')
    git(repo, ['add', 'orca.yaml'])
    const block = warnBlock(doctor(repo).out)
    assert.ok(block && block.includes('- orca.yaml'), block)
  })

  it('#88 R2 D05 policy.protectedPaths で足した場所の差分も警告する', () => {
    const repo = makeRepo({ policy: { protectedPaths: ['extra/'] } })
    write(repo, 'extra/conf.txt', 'changed\n')
    const block = warnBlock(doctor(repo).out)
    assert.ok(block && block.includes('- extra/conf.txt'), block)
  })

  it('#88 R2 D06 policy.protectedPathsAllow で外した場所は警告しない', () => {
    const repo = makeRepo({ policy: { protectedPathsAllow: ['orca.yaml'] } })
    write(repo, 'orca.yaml', 'a: 2\n')
    const r = doctor(repo)
    assert.ok(r.out.includes(OK_LINE), r.out)
  })

  it('#88 R2 D07 リポジトリの外を指す追加要素があっても判定は壊れない', () => {
    const repo = makeRepo({ policy: { protectedPaths: ['../outside/', '/abs/path'] } })
    write(repo, '.claude/settings.json', '{"x":1}\n')
    const block = warnBlock(doctor(repo).out)
    assert.ok(block && block.includes('- .claude/settings.json'), block)
  })

  it('#88 R2 D09 保護パスの中でのステージ済みの名前の変更（git mv）→ 1 件、新しいパスだけを出す（元のパスは出さない）', () => {
    const repo = makeRepo()
    write(repo, '.claude/agents/old.md', 'agent\n')
    git(repo, ['add', '.claude/agents/old.md'])
    git(repo, ['commit', '-q', '-m', 'agent'])
    git(repo, ['mv', '.claude/agents/old.md', '.claude/agents/new.md'])
    const block = warnBlock(doctor(repo).out)
    assert.ok(block, 'WARN が出る')
    assert.ok(block.includes('（1 件）'), block)
    const items = block.split('\n').filter(l => /^\s+- /.test(l)).map(l => l.trim().slice(2))
    assert.deepEqual(items, ['.claude/agents/new.md'])
  })

  it('#88 R2 D10 .sfk/.manifest に記録された同期ファイル（追跡中）の差分も、書き込みガードと同じく警告する', () => {
    const repo = makeRepo()
    write(repo, 'docs/synced.md', 'v1\n')
    git(repo, ['add', 'docs/synced.md'])
    git(repo, ['commit', '-q', '-m', 'synced'])
    write(repo, '.sfk/.manifest', '  docs/synced.md  \n\n')
    write(repo, 'docs/synced.md', 'v2\n')
    const block = warnBlock(doctor(repo).out)
    assert.ok(block && block.includes('- docs/synced.md'), block)
  })

  it('#88 R2 D11 ルートがリポジトリのサブディレクトリでも、パスはルートからの相対で出し、protectedPathsAllow が効く', () => {
    const top = mkTmp('sfk88-top-')
    gitInit(top, 'main')
    const repo = path.join(top, 'app')
    write(repo, '.claude/settings.json', '{}\n')
    write(repo, 'orca.yaml', 'a: 1\n')
    write(repo, '.sfk/config.json', `${JSON.stringify({ policy: { protectedPathsAllow: ['orca.yaml'] } })}\n`)
    write(top, 'orca.yaml', 'top: 1\n')
    git(top, ['add', '-A'])
    git(top, ['commit', '-q', '-m', 'base'])
    write(repo, '.claude/settings.json', '{"x":1}\n')
    write(repo, 'orca.yaml', 'a: 2\n')
    write(top, 'orca.yaml', 'top: 2\n')
    const block = warnBlock(doctor(repo).out)
    assert.ok(block, 'WARN が出る')
    assert.ok(block.includes('（1 件）'), block)
    const items = block.split('\n').filter(l => /^\s+- /.test(l)).map(l => l.trim().slice(2))
    assert.deepEqual(items, ['.claude/settings.json'])
  })

  it('#88 R2 D08 git リポジトリでなければ、この項目は出さず doctor は最後まで流れる', () => {
    const dir = mkTmp('sfk88-nogit-')
    const r = doctor(dir)
    assert.ok(!r.out.includes('保護パスに未コミットの差分'), r.out)
    assert.match(r.out, /--- 結果:/)
  })
})
