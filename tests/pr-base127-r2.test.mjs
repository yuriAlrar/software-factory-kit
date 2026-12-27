// #127 R2 起点にあって宛先に無いコミットが PR の差分に混ざるときは、止めずに注意として出す（どのコミットが混ざるか）。
// 期待値は issue #127 の本文（R2）から決めている。
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { branch, commit, git, prBase, prBaseMerged, setupRepo } from './helpers/pr-base127.mjs'

let repo
afterEach(() => repo?.cleanup())

describe('#127 R2 起点にあって宛先に無いコミットの注意', () => {
  it('混ざるコミットを注意として出し、止めない（宛先の 1 行は標準出力のまま）', () => {
    repo = setupRepo({ aheadSubject: 'sfk を入れる' })
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'stg\n')
    assert.match(r.stderr, /注意/)
    assert.ok(r.stderr.includes(repo.fromOnly), `短い SHA ${repo.fromOnly} が出ていない: ${r.stderr}`)
    assert.match(r.stderr, /sfk を入れる/)
    assert.doesNotMatch(r.stderr, /issue1 の作業/)
  })

  it('起点と宛先が同じなら注意を出さない', () => {
    repo = setupRepo({ defaultBase: 'main' })
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'main')
    assert.doesNotMatch(r.stderr, /注意/)
  })

  it('起点のコミットがすでに宛先（下のブランチ）にあれば注意を出さない', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    git(repo.work, 'push', '-q', 'origin', 'feature/issue1')
    git(repo.work, 'switch', '-q', '-c', 'feature/issue2')
    commit(repo.work, 'issue2 の作業')
    git(repo.work, 'fetch', '-q', 'origin')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'feature/issue1')
    assert.doesNotMatch(r.stderr, /注意/)
  })

  it('--why 2>&1 で読んでも 1 行目が宛先、2 行目が理由で、注意はそのあとに出る', () => {
    repo = setupRepo({ aheadSubject: 'sfk を入れる' })
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    const r = prBaseMerged(repo.work, '--why')
    assert.equal(r.status, 0, r.output)
    const lines = r.output.split('\n')
    assert.equal(lines[0], 'stg')
    assert.match(lines[1], /stg/)
    assert.doesNotMatch(lines[1], /注意/)
    assert.match(lines.slice(2).join('\n'), /注意[\s\S]*sfk を入れる/)
  })
})
