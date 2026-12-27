// #135 R2 ぶつかりが無かったマージで全件テストを飛ばすときは、飛ばしたことを 1 行出す。
// 期待値は issue #135 の本文（R2・受け入れ条件）だけから決めている。
import assert from 'node:assert/strict'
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
})
