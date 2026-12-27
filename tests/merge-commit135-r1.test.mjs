// #135 R1 ぶつかりを直したマージのコミットでは、commands.preCommitTest を流す。
// 期待値は issue #135 の本文（R1・受け入れ条件）だけから決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { cleanup, commit, git, gitPath, hasAutoMerge, mergeHeadExists, mergeNoCommit, ran, setupRepo } from './helpers/merge135.mjs'

after(cleanup)

/** ぶつかりを直して add するところまで進める */
function resolveConflict(dir) {
  const m = mergeNoCommit(dir)
  assert.notEqual(m.status, 0, 'ぶつかる')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'resolved\n')
  git(dir, ['add', 'a.txt'])
}

describe('#135 R1 ぶつかりを直したマージでは全件テストを流す', { concurrency: true }, () => {
  it('#135 R1: ぶつかりを直して git commit すると preCommitTest が流れ、通ればコミットされる', () => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'pass' })
    resolveConflict(dir)
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), true, 'preCommitTest が流れた')
    assert.equal(mergeHeadExists(dir), false, 'マージのコミットができた')
    assert.equal(git(dir, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').length, 3)
  })

  it('#135 R1: ぶつかりを直したマージで preCommitTest が失敗すると、コミットが止まる', () => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'fail' })
    const before = git(dir, ['rev-parse', 'HEAD'])
    resolveConflict(dir)
    const r = commit(dir)
    assert.notEqual(r.status, 0, 'コミットが止まる')
    assert.equal(ran(marker), true, 'preCommitTest が流れた')
    assert.equal(git(dir, ['rev-parse', 'HEAD']), before, 'HEAD は動かない')
    assert.equal(mergeHeadExists(dir), true, 'マージの途中のまま')
  })

  it('#135 R1: AUTO_MERGE が無い git でも、MERGE_MSG の Conflicts の行でぶつかりを見分けて流す', () => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'pass' })
    resolveConflict(dir)
    git(dir, ['update-ref', '-d', 'AUTO_MERGE'])
    assert.match(fs.readFileSync(gitPath(dir, 'MERGE_MSG'), 'utf8'), /^#?\s*Conflicts:/m)
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), true)
  })

  it('#135 R1: MERGE_MSG に Conflicts の行が無くても、マージの自動の結果（AUTO_MERGE）との差があれば流す', (t) => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'pass' })
    resolveConflict(dir)
    if (!hasAutoMerge(dir)) return t.skip('この git は AUTO_MERGE を書かない')
    const msg = gitPath(dir, 'MERGE_MSG')
    fs.writeFileSync(msg, fs.readFileSync(msg, 'utf8').replace(/^#?\s*Conflicts:[\s\S]*$/m, ''))
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), true)
  })

  it('#135 R1: ぶつかりの無いマージでも、自動の結果から手で変えてコミットするときは流す', (t) => {
    const { dir, marker } = setupRepo({ conflict: false, test: 'pass' })
    assert.equal(mergeNoCommit(dir).status, 0)
    if (!hasAutoMerge(dir)) return t.skip('この git は AUTO_MERGE を書かない')
    fs.writeFileSync(path.join(dir, 'b.txt'), 'edited during merge\n')
    git(dir, ['add', 'b.txt'])
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), true)
  })

  it('#135 R1: MERGE_MSG も AUTO_MERGE も無く判定できないときは、流す側に倒す', () => {
    const { dir, marker } = setupRepo({ conflict: false, test: 'pass' })
    assert.equal(mergeNoCommit(dir).status, 0)
    git(dir, ['update-ref', '-d', 'AUTO_MERGE'])
    fs.rmSync(gitPath(dir, 'MERGE_MSG'), { force: true })
    const r = commit(dir)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), true)
  })

  it('#135 R1: linked worktree でぶつかりを直したマージでも、MERGE_MSG を git-path で探して流す', () => {
    const { dir, marker } = setupRepo({ conflict: true, test: 'pass' })
    const wt = path.join(dir, '.git', 'wt135')
    git(dir, ['worktree', 'add', '-q', '-b', 'side', wt, 'main'])
    fs.mkdirSync(path.join(wt, '.sfk'), { recursive: true })
    fs.copyFileSync(path.join(dir, '.sfk/config.json'), path.join(wt, '.sfk/config.json'))
    resolveConflict(wt)
    // AUTO_MERGE が無くても、worktree ごとの MERGE_MSG の Conflicts の行で見分ける
    git(wt, ['update-ref', '-d', 'AUTO_MERGE'])
    const msg = gitPath(wt, 'MERGE_MSG')
    assert.equal(msg.startsWith(path.join(dir, '.git', 'worktrees')), true, msg)
    assert.equal(fs.existsSync(path.join(wt, '.git', 'MERGE_MSG')), false, '.git はファイル')
    const r = commit(wt)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(ran(marker), true)
  })
})
