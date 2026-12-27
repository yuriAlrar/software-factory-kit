// #93 R1 同期のきっかけ（フックを直接呼ぶ単体 + 実 git 操作の結合）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { SHA_A, SHA_B, ZERO, commit, git, lockExists, mkRepo, mkTmp, runHook, settle, waitCalls, waitUntil } from './helpers/hook-relay.mjs'

function resetCalls(repo) {
  fs.rmSync(repo.out, { recursive: true, force: true })
  fs.mkdirSync(repo.out)
}

describe('#93 R1 同期のきっかけ（単体: フックの引数）', { concurrency: true }, () => {
  it('#93 R1: post-checkout 第 3 引数 1（ブランチ切り替え）→ フックからの同期を始める', async () => {
    const repo = mkRepo()
    const r = runHook(repo, 'post-checkout', [SHA_A, SHA_B, '1'])
    assert.equal(r.status, 0)
    const cs = await waitCalls(repo, 1)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].env.SFK_WORKTREE_CREATED, '<unset>')
  })

  it('#93 R1: post-checkout 第 3 引数 0（ファイル単位）→ 同期しない', async () => {
    const repo = mkRepo()
    assert.equal(runHook(repo, 'post-checkout', [SHA_A, SHA_B, '0']).status, 0)
    assert.equal((await settle(repo)).length, 0)
    assert.equal(lockExists(repo), false)
  })

  it('#93 R1: 作成の合図（第 1 引数がゼロハッシュ）→ 作成時の同期だけ（SFK_WORKTREE_CREATED=1 で 1 回。裏の同期は足さない）', async () => {
    const repo = mkRepo()
    const r = runHook(repo, 'post-checkout', [ZERO, SHA_B, '1'])
    assert.equal(r.status, 0)
    const cs = await settle(repo, 1500)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].env.SFK_WORKTREE_CREATED, '1')
    assert.equal(cs[0].ended, true, '作成時の同期はフックが終わる前に終わっている')
  })

  for (const squash of ['0', '1']) {
    it(`#93 R1: post-merge 第 1 引数 ${squash} → 同期を始める（squash によらない）`, async () => {
      const repo = mkRepo()
      assert.equal(runHook(repo, 'post-merge', [squash]).status, 0)
      assert.equal((await waitCalls(repo, 1)).length, 1)
    })
  }

  it('#93 R1: post-rewrite rebase → 同期を始める', async () => {
    const repo = mkRepo()
    assert.equal(runHook(repo, 'post-rewrite', ['rebase'], { input: `${SHA_A} ${SHA_B}\n` }).status, 0)
    assert.equal((await waitCalls(repo, 1)).length, 1)
  })

  it('#93 R1: post-rewrite amend → 同期しない', async () => {
    const repo = mkRepo()
    assert.equal(runHook(repo, 'post-rewrite', ['amend'], { input: `${SHA_A} ${SHA_B}\n` }).status, 0)
    assert.equal((await settle(repo)).length, 0)
    assert.equal(lockExists(repo), false)
  })
})

describe('#93 R1 同期のきっかけ（結合: 実際の git の操作）', { concurrency: true }, () => {
  it('#93 R1: git switch <ブランチ> → 同期する', async () => {
    const repo = mkRepo()
    git(repo, ['switch', '-q', 'other'])
    assert.equal((await waitCalls(repo, 1)).length, 1)
  })

  it('#93 R1: git switch -c <新ブランチ> → 同期する', async () => {
    const repo = mkRepo()
    git(repo, ['switch', '-q', '-c', 'newbranch'])
    assert.equal((await waitCalls(repo, 1)).length, 1)
  })

  it('#93 R1: git checkout -- <ファイル> → 同期しない', async () => {
    const repo = mkRepo()
    fs.writeFileSync(path.join(repo.root, 'a.txt'), 'changed\n')
    git(repo, ['checkout', '--', 'a.txt'])
    assert.equal((await settle(repo)).length, 0)
  })

  it('#93 R1: git merge（早送り）→ 同期する', async () => {
    const repo = mkRepo()
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'nosfk'])
    git(repo, ['merge', '-q', '--ff-only', 'other'])
    assert.equal((await waitCalls(repo, 1)).length, 1)
  })

  it('#93 R1: git merge（マージコミット）→ 同期する', async () => {
    const repo = mkRepo()
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', '-c', 'side'])
    fs.writeFileSync(path.join(repo.root, 'side.txt'), 's\n')
    commit(repo, 'side')
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'main'])
    fs.writeFileSync(path.join(repo.root, 'main.txt'), 'm\n')
    commit(repo, 'main')
    git(repo, ['merge', '-q', '--no-edit', '--no-verify', 'side'])
    assert.equal((await waitCalls(repo, 1)).length, 1)
  })

  it('#93 R1: git commit --amend（post-rewrite amend）→ 同期しない', async () => {
    const repo = mkRepo()
    fs.writeFileSync(path.join(repo.root, 'x.txt'), 'x\n')
    commit(repo, 'x')
    git(repo, ['commit', '-q', '--amend', '--no-verify', '-m', 'x2'])
    assert.equal((await settle(repo)).length, 0)
  })

  it('#93 R1: git rebase → 同期する', async () => {
    const repo = mkRepo()
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', '-c', 'feat'])
    fs.writeFileSync(path.join(repo.root, 'f.txt'), 'f\n')
    commit(repo, 'f')
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'main'])
    fs.writeFileSync(path.join(repo.root, 'm.txt'), 'm\n')
    commit(repo, 'm')
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'feat'])
    git(repo, ['rebase', '-q', 'main'])
    assert.ok((await waitCalls(repo, 1)).length >= 1)
  })

  it('#93 R1: git pull（早送り）→ 同期する', async () => {
    const repo = mkRepo()
    const remote = path.join(mkTmp('sfk93-remote-'), 'r')
    git(repo, ['clone', '-q', '--bare', repo.root, remote])
    git(repo, ['remote', 'add', 'origin', remote])
    git(repo, ['fetch', '-q', 'origin'])
    git(repo, ['branch', '-q', '--set-upstream-to=origin/main', 'main'])
    const other = path.join(mkTmp('sfk93-other-'), 'c')
    git(repo, ['clone', '-q', remote, other])
    fs.writeFileSync(path.join(other, 'n.txt'), 'n\n')
    git(repo, ['add', '-A'], {}, other)
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'n'], {}, other)
    git(repo, ['push', '-q', 'origin', 'HEAD:main'], {}, other)
    git(repo, ['pull', '-q', '--ff-only'])
    assert.ok((await waitCalls(repo, 1)).length >= 1)
  })
})
