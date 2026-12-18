// #57 r1（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  cloneRepo,
  isExec,
  mkTmp,
  syncState,
  setupWorktreeSync,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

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
