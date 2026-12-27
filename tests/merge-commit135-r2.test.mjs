// #135 R2 ぶつかりが無かったマージで全件テストを飛ばすときは、飛ばしたことを 1 行出す。
// 期待値は issue #135 の本文（R2・受け入れ条件）だけから決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { SKIP_LINE, cleanup, commit, git, mergeHeadExists, mergeNoCommit, ran, setupRepo } from './helpers/merge135.mjs'

after(cleanup)

const skipLines = (stderr) => stderr.split('\n').filter((l) => l.includes(SKIP_LINE))

describe('#135 R2 ぶつかりの無いマージは流さず、そのことを 1 行出す', { concurrency: true }, () => {
  it('#135 R2: ぶつかりの無いマージのコミットでは preCommitTest を流さず、飛ばしたことを 1 行出してコミットする', () => {
    const { dir, marker } = setupRepo({ conflict: false, test: 'fail' })
    assert.equal(mergeNoCommit(dir).status, 0)
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), false, 'preCommitTest は流れない')
    assert.equal(skipLines(r.stderr).length, 1, r.stderr)
    assert.equal(mergeHeadExists(dir), false)
  })

  it('#135 R2: AUTO_MERGE が無い git でも、MERGE_MSG に Conflicts の行が無ければ飛ばして 1 行出す', () => {
    const { dir, marker } = setupRepo({ conflict: false, test: 'fail' })
    assert.equal(mergeNoCommit(dir).status, 0)
    git(dir, ['update-ref', '-d', 'AUTO_MERGE'])
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), false)
    assert.equal(skipLines(r.stderr).length, 1, r.stderr)
  })

  it('#135 R2: preCommitTest を置いていないときは、飛ばした旨も出さない', () => {
    const { dir } = setupRepo({ conflict: false, test: null })
    assert.equal(mergeNoCommit(dir).status, 0)
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(skipLines(r.stderr).length, 0, r.stderr)
  })

  it('#135 R2: ぶつかりを直したマージでは、飛ばした旨を出さない', () => {
    const { dir } = setupRepo({ conflict: true, test: 'pass' })
    mergeNoCommit(dir)
    git(dir, ['checkout', '--theirs', 'a.txt'])
    git(dir, ['add', 'a.txt'])
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(skipLines(r.stderr).length, 0, r.stderr)
  })

  it('#135 R2: ぶつかりを直したマージでも、前回パスしたときと同じ中身で飛ばすときは、その理由を 1 行出す', () => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'pass' })
    // 1 回目は pre-commit が通ったあと commit-msg で止まる（テストは通って記録が残る）
    const gate = path.join(dir, '.git', 'allow-msg')
    fs.writeFileSync(path.join(dir, '.git/hooks/commit-msg'), `#!/bin/bash\n[ -f '${gate}' ]\n`, { mode: 0o755 })
    mergeNoCommit(dir)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'resolved\n')
    git(dir, ['add', 'a.txt'])
    const first = commit(dir)
    assert.notEqual(first.status, 0, 'commit-msg で止まる')
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1, 'テストは 1 回流れた')
    fs.writeFileSync(gate, '')
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1, '2 回目は流れない')
    const lines = r.stderr.split('\n').filter((l) => /マージのコミット/.test(l) && /前回パスしたときと同じ中身/.test(l) && /流していません/.test(l))
    assert.equal(lines.length, 1, r.stderr)
  })

  it('#135 R2: ぶつかりを直したマージでも、testWatchPaths に当たる変更が無くて飛ばすときは、その理由を 1 行出す', () => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'pass', watch: ['src'] })
    mergeNoCommit(dir)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'resolved\n')
    git(dir, ['add', 'a.txt'])
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), false)
    const lines = r.stderr.split('\n').filter((l) => /マージのコミット/.test(l) && /testWatchPaths/.test(l) && /流していません/.test(l))
    assert.equal(lines.length, 1, r.stderr)
  })
})
