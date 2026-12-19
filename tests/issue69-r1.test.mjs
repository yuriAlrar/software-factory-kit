// #69 R1 --force などで、git 管理下のため置き換えずに残したファイルがあったとき、利用者に 1 行で知らせる
// （どのファイルを残したか、管理から外すと sfk の更新を受けられること）。--quiet のときは sync.sh のほかの警告と同じく出さない。
// 期待値は issue #69 の本文だけから決めている。共通の準備は tests/helpers/worktree-sync.mjs（一時ディレクトリ・SFK_LOCAL_SOURCE・GIT_* の除去）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { cloneRepo, commitQuiet, git, runSync, setupWorktreeSync, writeFile } from './helpers/worktree-sync.mjs'

setupWorktreeSync()

const KEPT_RE = /置き換えずに残し/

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

describe('#69 R1 git 管理下のため残したファイルを 1 行で知らせる', { concurrency: 4 }, () => {
  it('#69 R1: 追跡している .worktreeinclude を --force で残したとき、そのファイル名と「管理から外すと sfk の更新を受けられる」ことを 1 行で出す', () => {
    const repo = cloneRepo()
    trackWorktreeInclude(repo)
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    const lines = keptLines(r.stderr)
    assert.equal(lines.length, 1, r.stderr)
    assert.match(lines[0], /\.worktreeinclude/)
    assert.match(lines[0], /管理から外す/)
    assert.match(lines[0], /sfk の更新を受けられ/)
  })

  it('#69 R1: 古い .manifest にあって追跡しているため消さずに残したファイルも、同じ 1 行にまとめて出す', () => {
    const repo = cloneRepo()
    const rel = '.claude/agents/retired-agent.md'
    writeFile(repo, rel, 'PJ が残したい中身\n')
    git(repo, ['add', '-f', rel])
    trackWorktreeInclude(repo)
    addToOldManifest(repo, rel)
    addToOldManifest(repo, '.worktreeinclude')
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    const lines = keptLines(r.stderr)
    assert.equal(lines.length, 1, r.stderr)
    assert.ok(lines[0].includes(rel), lines[0])
    assert.ok(lines[0].includes('.worktreeinclude'), lines[0])
    // 同じファイルを 2 度並べない
    assert.equal(lines[0].split('.worktreeinclude').length - 1, 1, lines[0])
    assert.equal(fs.readFileSync(path.join(repo, rel), 'utf8'), 'PJ が残したい中身\n', '挙動（残す）は変えない')
  })

  it('#69 R1: --quiet のときは出さない（sync.sh のほかの警告と同じ）', () => {
    const repo = cloneRepo()
    trackWorktreeInclude(repo)
    const r = runSync(repo, ['--force', '--quiet'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(keptLines(r.stderr), [])
    assert.ok(fs.existsSync(path.join(repo, '.worktreeinclude')), '残すこと自体は変わらない')
  })

  it('#69 R1: git 管理下で残したファイルが無いときは出さない', () => {
    const repo = cloneRepo()
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(keptLines(r.stderr), [])
  })

  it('#69 R1: 知らせる行は stderr に出し、stdout には出さない', () => {
    const repo = cloneRepo()
    trackWorktreeInclude(repo)
    const r = runSync(repo, ['--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stdout, KEPT_RE)
  })
})
