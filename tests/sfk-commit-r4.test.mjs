// #62 R4 フックがあるかの確認（一時リポジトリで .sfk/sfk commit を実際に動かす）
// 期待値は issue #62 の本文（R4・「今の挙動との関係」・失敗・例外のとき）だけから決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  assertRejected, cleanupTmp, commitCalls, countOf, headOf, marksOf, mkProject, ownHook, runCommit, stage, writeMsg,
} from './helpers/sfk-commit.mjs'

cleanupTmp()

/** 準備したプロジェクトで、ステージとメッセージを用意する */
function ready(opts) {
  const proj = mkProject(opts)
  stage(proj)
  writeMsg(proj.root, 'm.txt', '4 のメッセージ\n')
  return proj
}
const hook = (proj, name) => path.join(proj.root, '.sfk/.githooks', name)

function assertStopped(proj, r, before, { mustMention = [] } = {}) {
  assertRejected(assert, proj, r, before)
  assert.ok(r.stderr.includes('./.sfk/sfk update'), `「./.sfk/sfk update」が無い:\n${r.stderr}`)
  for (const p of mustMention) assert.ok(r.stderr.includes(p), `標準エラーに「${p}」が無い:\n${r.stderr}`)
}

describe('#62 R4 フックがあるかの確認: 足りないときは git を呼ばず、パスと update の案内を出して終了コード 2', () => {
  it('#62 R4 pre-commit が無い → 終了コード 2。そのパスと update の案内', () => {
    const proj = ready()
    fs.rmSync(hook(proj, 'pre-commit'))
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, {})
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.ok(r.stderr.includes(hook(proj, 'pre-commit')), r.stderr)
  })

  it('#62 R4 commit-msg が無い（受け入れ条件の系統）→ 終了コード 2。そのパスと update の案内', () => {
    const proj = ready()
    fs.rmSync(hook(proj, 'commit-msg'))
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assertStopped(proj, r, before, { mustMention: [hook(proj, 'commit-msg')] })
  })

  it('#62 R4 両方無い → 終了コード 2。先に見る pre-commit のパス 1 つの理由でよい', () => {
    const proj = ready()
    fs.rmSync(hook(proj, 'pre-commit'))
    fs.rmSync(hook(proj, 'commit-msg'))
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assertStopped(proj, r, before, { mustMention: [hook(proj, 'pre-commit')] })
  })

  it('#62 R4 pre-commit に実行権限が無い → 終了コード 2。そのパスと update の案内', () => {
    const proj = ready()
    fs.chmodSync(ownHook(proj.root, 'pre-commit'), 0o644)
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, { mustMention: [hook(proj, 'pre-commit')] })
  })

  it('#62 R4 commit-msg に実行権限が無い（受け入れ条件）→ 終了コード 2。そのパスと update の案内', () => {
    const proj = ready()
    fs.chmodSync(ownHook(proj.root, 'commit-msg'), 0o644)
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, { mustMention: [hook(proj, 'commit-msg')] })
  })

  it('#62 R4 両方とも実行権限が無い → 終了コード 2', () => {
    const proj = ready()
    fs.chmodSync(ownHook(proj.root, 'pre-commit'), 0o644)
    fs.chmodSync(ownHook(proj.root, 'commit-msg'), 0o644)
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, { mustMention: [hook(proj, 'pre-commit')] })
  })

  it('#62 R4 .sfk/.githooks ごと無い → 終了コード 2。update の案内', () => {
    const proj = ready()
    fs.rmSync(path.join(proj.root, '.sfk/.githooks'), { recursive: true })
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, {})
  })

  it('#62 R4 pre-commit の場所がディレクトリ（実行ビットあり）→ 終了コード 2（普通のファイルでない）', () => {
    const proj = ready()
    fs.rmSync(hook(proj, 'pre-commit'))
    fs.mkdirSync(hook(proj, 'pre-commit'), { mode: 0o755 })
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, { mustMention: [hook(proj, 'pre-commit')] })
  })

  it('#62 R4 commit-msg が行き先の無いシンボリックリンク → 終了コード 2', () => {
    const proj = ready()
    fs.rmSync(hook(proj, 'commit-msg'))
    fs.symlinkSync(path.join(proj.root, 'no-such-hook'), hook(proj, 'commit-msg'))
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, { mustMention: [hook(proj, 'commit-msg')] })
  })

  it('#62 R4 commit-msg が実行権限の無いファイルへのシンボリックリンク → 終了コード 2（リンク先で見る）', () => {
    const proj = ready()
    const target = path.join(proj.aux, 'real-commit-msg')
    fs.copyFileSync(hook(proj, 'commit-msg'), target)
    fs.chmodSync(target, 0o644)
    fs.rmSync(hook(proj, 'commit-msg'))
    fs.symlinkSync(target, hook(proj, 'commit-msg'))
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, {})
  })

  it('#62 R4 commit-msg が実行できる普通のファイルへのシンボリックリンクなら通る', () => {
    const proj = ready()
    const target = path.join(proj.aux, 'real-commit-msg')
    fs.copyFileSync(hook(proj, 'commit-msg'), target)
    fs.chmodSync(target, 0o755)
    fs.rmSync(hook(proj, 'commit-msg'))
    fs.symlinkSync(target, hook(proj, 'commit-msg'))
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
  })

  it('#62 R4 権限が 700（所有者だけが実行できる）でも通る', () => {
    const proj = ready()
    ownHook(proj.root, 'pre-commit', 0o700)
    ownHook(proj.root, 'commit-msg', 0o700)
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
  })

  it('#62 R4 post-checkout など 2 つ以外のフックが無くても、2 つが揃えば通る', () => {
    const proj = ready()
    assert.equal(fs.existsSync(hook(proj, 'post-checkout')), false)
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
  })

  it('#62 R4 共通のフック置き場（.git/hooks）に別のフックがあっても、.sfk/.githooks が欠けていれば止まる', () => {
    const proj = ready()
    for (const n of ['pre-commit', 'commit-msg']) {
      fs.writeFileSync(path.join(proj.root, '.git/hooks', n), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    }
    fs.rmSync(hook(proj, 'commit-msg'))
    const before = headOf(proj)
    assertStopped(proj, runCommit(proj, ['-F', 'm.txt']), before, {})
  })

  it('#62 R4 子ディレクトリで流しても、確かめるのは .sfk の親（プロジェクトのルート）の .sfk/.githooks', () => {
    const proj = ready()
    fs.mkdirSync(path.join(proj.root, 'sub'), { recursive: true })
    writeMsg(proj.root, 'sub/m.txt', '子から\n')
    fs.rmSync(hook(proj, 'commit-msg'))
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: path.join(proj.root, 'sub') })
    assertStopped(proj, r, before, { mustMention: [hook(proj, 'commit-msg')] })
  })

  it('#62 R4 引数が不正なときは R3 の理由だけを出し、R4 の理由（update の案内）は出さない（確かめる順は R3→R4）', () => {
    const proj = ready()
    fs.rmSync(hook(proj, 'pre-commit'))
    fs.rmSync(hook(proj, 'commit-msg'))
    const before = headOf(proj)
    const r = runCommit(proj, ['-m', 'x'])
    assert.equal(r.status, 2)
    assert.equal(headOf(proj), before)
    assert.deepEqual(commitCalls(proj), [])
    assert.deepEqual(marksOf(proj), [])
    assert.ok(r.stderr.includes('ファイルに書き'), r.stderr)
    assert.equal(r.stderr.includes('./.sfk/sfk update'), false, r.stderr)
  })
})
