// #127 R1 下の issue ブランチの候補は、起点（git.branchFrom）より先の固有のコミットを持ち、HEAD と同じコミットを指さないものに限る。
// 期待値は issue #127 の本文（R1・受け入れ条件）とコメントの発生記録から決めている。
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { branch, commit, git, prBase, setupRepo } from './helpers/pr-base127.mjs'

let repo
afterEach(() => repo?.cleanup())

describe('#127 R1 起点にすでにあるコミットだけのブランチは下のブランチにしない', () => {
  it('受け入れ条件: 2 本切って片方だけコミット → コミットした側で宛先は defaultBaseBranch、終了コード 0', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    branch(repo.work, 'feature/issue2')
    commit(repo.work, 'issue2 の作業')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim().split('\n')[0], 'stg')
  })

  it('コミットの無いほうを push してあっても、その上に積んだとは見ない', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    git(repo.work, 'push', '-q', 'origin', 'feature/issue1')
    branch(repo.work, 'feature/issue2')
    commit(repo.work, 'issue2 の作業')
    git(repo.work, 'fetch', '-q', 'origin')
    const r = prBase(repo.work, '--why')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.split('\n')[0], 'stg')
    assert.doesNotMatch(r.stdout, /feature\/issue1/)
  })
})

describe('#127 R1 本当に積んだブランチでは今と同じく判定する', () => {
  it('下のブランチに固有の push していないコミットがあれば終了コード 3 で止まる', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    git(repo.work, 'switch', '-q', '-c', 'feature/issue2')
    commit(repo.work, 'issue2 の作業')
    const r = prBase(repo.work)
    assert.equal(r.status, 3)
    assert.match(r.stderr, /feature\/issue1/)
  })

  it('下のブランチを push してあれば、そのブランチを宛先にする', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    git(repo.work, 'push', '-q', 'origin', 'feature/issue1')
    git(repo.work, 'switch', '-q', '-c', 'feature/issue2')
    commit(repo.work, 'issue2 の作業')
    git(repo.work, 'fetch', '-q', 'origin')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim().split('\n')[0], 'feature/issue1')
  })
})

describe('#127 R1 HEAD と同じコミットを指すブランチ（上に積む側）は下のブランチにしない', () => {
  it('今のブランチの先頭から切ったコミットの無いブランチがあっても止まらない（今のブランチは push 済み）', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    git(repo.work, 'push', '-q', 'origin', 'feature/issue1')
    git(repo.work, 'fetch', '-q', 'origin')
    git(repo.work, 'branch', 'feature/issue2')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim().split('\n')[0], 'stg')
  })

  it('今のブランチがまだ push していなくても止まらない', () => {
    repo = setupRepo()
    branch(repo.work, 'feature/issue1')
    commit(repo.work, 'issue1 の作業')
    git(repo.work, 'branch', 'feature/issue2')
    const r = prBase(repo.work)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim().split('\n')[0], 'stg')
  })
})
