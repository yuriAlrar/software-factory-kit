// #62 R6 worktree での使い方（一時リポジトリにリンクされた worktree を作って .sfk/sfk commit を実際に動かす）
// 期待値は issue #62 の本文（R6・R3・R4・R5・受け入れ条件）だけから決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  assertRejected, cleanupTmp, commitCalls, countOf, git, headOf, installSfk, marksOf, mkProject, ownHook, runCommit, stage, writeHook, writeMsg,
} from './helpers/sfk-commit.mjs'

cleanupTmp()

const HOOKS_PATH = ['core', 'hooksPath'].join('.')

/** 主のプロジェクトと、リンクされた worktree（ブランチ wt-branch）を作る。フックは各自のものを置く */
function withWorktree({ wtHooks = true } = {}) {
  const proj = mkProject({ tag: 'MAIN' })
  const wt = path.join(proj.base, 'WT')
  git(proj.root, ['worktree', 'add', '-q', '-b', 'wt-branch', wt], {}, proj.home)
  installSfk(wt)
  if (wtHooks) {
    writeHook(wt, 'pre-commit')
    writeHook(wt, 'commit-msg')
  }
  return { proj, wt }
}
const tags = proj => marksOf(proj).map(l => l.split(':').slice(0, 2).join(':'))

describe('#62 R6 worktree での使い方', () => {
  it('#62 R6 worktree の中で流すと、wt-branch にコミットが 1 つ増え、主のブランチは変わらない（受け入れ条件）', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', 'worktree のメッセージ\n')
    const mainBefore = headOf(proj)
    const nWt = countOf(proj, wt)
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: wt, sfkRoot: wt })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj, wt), nWt + 1)
    assert.equal(git(wt, ['rev-parse', '--abbrev-ref', 'HEAD'], {}, proj.home), 'wt-branch')
    assert.equal(git(wt, ['log', '-1', '--format=%s'], {}, proj.home), 'worktree のメッセージ')
    assert.equal(headOf(proj), mainBefore, '主のブランチが動いた')
  })

  it('#62 R6 動くのはその worktree の .sfk/.githooks のフックで、主のフックは動かない', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', 'フックの確認\n')
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: wt, sfkRoot: wt })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(tags(proj), ['pre-commit:WT', 'commit-msg:WT'])
  })

  it('#62 R6 worktree の子ディレクトリで流しても、その worktree のブランチ・フックになる', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'sub/m.txt', '子から\n')
    const mainBefore = headOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: path.join(wt, 'sub'), sfkRoot: wt })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(git(wt, ['log', '-1', '--format=%s'], {}, proj.home), '子から')
    assert.equal(headOf(proj), mainBefore)
    assert.deepEqual(tags(proj), ['pre-commit:WT', 'commit-msg:WT'])
  })

  it('#62 R6 その worktree の .sfk/.githooks が欠けていれば R4 で止まる。主のチェックアウトのフックは使わない', () => {
    const { proj, wt } = withWorktree({ wtHooks: false })
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', '欠け\n')
    const before = headOf(proj, wt)
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: wt, sfkRoot: wt })
    assertRejected(assert, proj, r, before, { root: wt })
    assert.ok(r.stderr.includes('./.sfk/sfk update'), r.stderr)
    assert.ok(r.stderr.includes(path.join(wt, '.sfk/.githooks')), r.stderr)
  })

  it('#62 R6 その worktree の commit-msg に実行権限が無ければ、主が揃っていても R4 で止まる', () => {
    const { proj, wt } = withWorktree()
    fs.chmodSync(ownHook(wt, 'commit-msg'), 0o644)
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', '権限\n')
    const before = headOf(proj, wt)
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: wt, sfkRoot: wt })
    assertRejected(assert, proj, r, before, { root: wt })
  })

  it('#62 R6 主の作業ツリーから -C <worktree> を付けるやり方は受け付けない（終了コード 2・どちらにもコミットが増えない）', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    stage(proj, 'main-file.txt', 'main\n')
    writeMsg(proj.root, 'm.txt', 'C\n')
    const mainBefore = headOf(proj)
    const wtBefore = headOf(proj, wt)
    const r = runCommit(proj, ['-C', wt, '-F', 'm.txt'])
    assert.equal(r.status, 2, r.stderr)
    assert.equal(headOf(proj), mainBefore)
    assert.equal(headOf(proj, wt), wtBefore)
    assert.deepEqual(commitCalls(proj), [])
    assert.deepEqual(marksOf(proj), [])
    assert.ok(r.stderr.includes('worktree の中で'), r.stderr)
  })

  it('#62 R6 共有の設定（core.hooksPath=<別の置き場>）があっても、worktree では worktree の .sfk/.githooks が動く', () => {
    const { proj, wt } = withWorktree()
    const decoy = path.join(proj.aux, 'decoy')
    fs.mkdirSync(decoy)
    for (const h of ['pre-commit', 'commit-msg']) {
      fs.writeFileSync(path.join(decoy, h), `#!/bin/sh\necho "decoy:${h}" >> ${JSON.stringify(proj.marks)}\nexit 0\n`, { mode: 0o755 })
    }
    git(proj.root, ['config', HOOKS_PATH, decoy], {}, proj.home)
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', '共有設定\n')
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: wt, sfkRoot: wt })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(tags(proj), ['pre-commit:WT', 'commit-msg:WT'])
  })

  it('#62 R6 GIT_DIR・GIT_WORK_TREE が主を指していても、worktree の中で流せば worktree のブランチにコミットされる', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'wt-file.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', '環境変数\n')
    const mainBefore = headOf(proj)
    const nWt = countOf(proj, wt)
    const r = runCommit(proj, ['-F', 'm.txt'], {
      cwd: wt, sfkRoot: wt, envExtra: { GIT_DIR: path.join(proj.root, '.git'), GIT_WORK_TREE: proj.root },
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj, wt), nWt + 1)
    assert.equal(headOf(proj), mainBefore)
    assert.equal(git(wt, ['log', '-1', '--format=%s'], {}, proj.home), '環境変数')
  })

  it('#62 R6 worktree と主でステージが別: worktree でステージしたものだけがコミットされ、主のステージは変わらない', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'main-only.txt', 'main\n')
    stage(proj, 'wt-only.txt', 'wt\n', wt)
    writeMsg(wt, 'm.txt', 'ステージ\n')
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: wt, sfkRoot: wt })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(git(wt, ['show', '--name-only', '--format=', 'HEAD'], {}, proj.home), 'wt-only.txt')
    assert.equal(git(proj.root, ['diff', '--cached', '--name-only'], {}, proj.home), 'main-only.txt')
  })

  it('#62 R6 主の作業ツリーで流しても、worktree のブランチは変わらない', () => {
    const { proj, wt } = withWorktree()
    stage(proj, 'main-only.txt', 'main\n')
    writeMsg(proj.root, 'm.txt', '主\n')
    const wtBefore = headOf(proj, wt)
    const nMain = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), nMain + 1)
    assert.equal(headOf(proj, wt), wtBefore)
    assert.deepEqual(tags(proj), ['pre-commit:MAIN', 'commit-msg:MAIN'])
  })
})
