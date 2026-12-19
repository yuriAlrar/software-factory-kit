// #69 R1 --force などで、git 管理下のため置き換えずに残したファイルがあったとき、利用者に 1 行で知らせる
// （どのファイルを残したか、管理から外すと sfk の更新を受けられること）。--quiet のときは sync.sh のほかの警告と同じく出さない。
// sfk が配らなくなったファイルを消さずに残したときは、それとは別の 1 行で知らせる（レビュー 1 回目のメインの判断）。
// 期待値は issue #69 の本文だけから決めている。共通の準備は tests/helpers/worktree-sync.mjs（一時ディレクトリ・SFK_LOCAL_SOURCE・GIT_* の除去）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { cloneRepo, commitQuiet, git, runSync, setupWorktreeSync, writeFile } from './helpers/worktree-sync.mjs'

setupWorktreeSync()

const KEPT_RE = /git 管理下のため置き換えずに残し/
const RETIRED_RE = /配らなくなったファイル/

/** 残したことを知らせる行（1 行のはず）だけを返す */
const keptLines = stderr => stderr.split('\n').filter(l => KEPT_RE.test(l))

function trackWorktreeInclude(repo) {
  fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# PJ が管理\n.env\n')
  git(repo, ['add', '-f', '.worktreeinclude'])
  commitQuiet(repo, 'track worktreeinclude')
}

function addToOldManifest(repo, rel) {
  const p = path.join(repo, '.sfk/.manifest')
  const lines = fs.readFileSync(p, 'utf8').split('\n')
  if (!lines.includes(rel)) fs.appendFileSync(p, `${rel}\n`)
}

describe('#69 R1 git 管理下のため残したファイルを 1 行で知らせる', () => {
  it('#69 R1: 追跡している .worktreeinclude を --force で残したとき、そのファイル名と「管理から外すと sfk の更新を受けられる」ことを stderr に 1 行で出す（stdout には出さない）', () => {
    const repo = cloneRepo()
    trackWorktreeInclude(repo)
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    const lines = keptLines(r.stderr)
    assert.equal(lines.length, 1, r.stderr)
    assert.match(lines[0], /\.worktreeinclude/)
    assert.match(lines[0], /管理から外す/)
    assert.match(lines[0], /sfk の更新を受けられ/)
    assert.doesNotMatch(r.stdout, KEPT_RE)
    assert.doesNotMatch(r.stderr, RETIRED_RE, '配らなくなったファイルの行は出さない')
  })

  it('#69 R1: 配らなくなったファイルを消さずに残したときは、R1 の行とは別の 1 行（不要なら git rm で消す）で出す', () => {
    const repo = cloneRepo()
    const rel = '.claude/agents/retired-agent.md'
    writeFile(repo, rel, 'PJ が残したい中身\n')
    git(repo, ['add', '-f', rel])
    trackWorktreeInclude(repo)
    addToOldManifest(repo, rel)
    addToOldManifest(repo, '.worktreeinclude')
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    const kept = keptLines(r.stderr)
    assert.equal(kept.length, 1, r.stderr)
    assert.ok(kept[0].includes('.worktreeinclude'), kept[0])
    assert.ok(!kept[0].includes(rel), '配らなくなったファイルは R1 の行に入れない')
    const retired = r.stderr.split('\n').filter(l => RETIRED_RE.test(l))
    assert.equal(retired.length, 1, r.stderr)
    assert.ok(retired[0].includes(rel), retired[0])
    // 以前は「同じ行に .worktreeinclude が 2 度並ばない」ことを数えていた。行を種類で分けたので、
    // 重複は「.worktreeinclude が R1 の行にあり、配らなくなったファイルの行には無い」ことで確かめる。
    assert.ok(!retired[0].includes('.worktreeinclude'), '.worktreeinclude は R1 の行だけに出す')
    assert.match(retired[0], /git rm/)
    assert.doesNotMatch(retired[0], /管理から外す/)
    assert.equal(fs.readFileSync(path.join(repo, rel), 'utf8'), 'PJ が残したい中身\n', '挙動（残す）は変えない')
  })

  it('#69 R1: --quiet のときはどちらの行も出さない（sync.sh のほかの警告と同じ）', () => {
    const repo = cloneRepo()
    const rel = '.claude/agents/retired-agent.md'
    writeFile(repo, rel, 'x\n')
    git(repo, ['add', '-f', rel])
    trackWorktreeInclude(repo)
    addToOldManifest(repo, rel)
    const r = runSync(repo, ['--force', '--quiet'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(keptLines(r.stderr), [])
    assert.doesNotMatch(r.stderr, RETIRED_RE)
    assert.ok(fs.existsSync(path.join(repo, '.worktreeinclude')), '残すこと自体は変わらない')
    assert.ok(fs.existsSync(path.join(repo, rel)))
  })

  it('#69 R1: git 管理下で残したファイルが無いときは出さない', () => {
    const repo = cloneRepo()
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(keptLines(r.stderr), [])
    assert.doesNotMatch(r.stderr, RETIRED_RE)
  })
})
