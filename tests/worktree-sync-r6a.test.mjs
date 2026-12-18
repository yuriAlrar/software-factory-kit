// #57 r6a（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  SECRET,
  addWorktree,
  assertNoMarks,
  cloneRepo,
  editConfig,
  env,
  git,
  gitDir,
  runCreated,
  runSync,
  setInclude,
  writeFile,
  setupWorktreeSync,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R6 worktree を作った時点で 1 回だけ、PJ の写す一覧を親から写す', () => {
  function parentWithEnv(include = ['.env']) {
    const repo = cloneRepo()
    setInclude(repo, include)
    writeFile(repo, '.env', SECRET, 0o600)
    return repo
  }

  it('#57 R6: worktree add（作成の合図）→ .env が中身・パーミッション 0600 のまま写り、印は残らない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
    assert.equal(fs.statSync(path.join(wt, '.env')).mode & 0o777, 0o600)
    assertNoMarks(wt, repo)
    // 親は変わらない
    assert.equal(fs.readFileSync(path.join(repo, '.env'), 'utf8'), SECRET)
  })

  it('#57 R6: 写したあとで worktree の .env を消して同期しても戻らない。一覧に足したものも写さない', () => {
    const repo = parentWithEnv()
    writeFile(repo, '.env.local', 'local-secret', 0o600)
    const wt = addWorktree(repo)
    fs.rmSync(path.join(wt, '.env'))
    assert.equal(runSync(wt, ['--quiet']).status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
    editConfig(wt, c => { c.worktree.include = ['.env', '.env.local'] })
    assert.equal(runSync(wt, ['--quiet']).status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env.local')), false)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: 親のチェックアウトで同期しても何も写さず、写し済みの印も作らない', () => {
    const repo = parentWithEnv()
    assert.equal(runSync(repo, ['--quiet']).status, 0)
    assert.equal(fs.existsSync(path.join(gitDir(repo), 'sfk-worktree-include-done')), false)
  })

  it('#57 R6: worktree に既に .env があれば上書きしない（空ファイルでも）', () => {
    for (const existing of ['local-value', '']) {
      const repo = parentWithEnv()
      const wt = addWorktree(repo, { hooks: false })
      writeFile(wt, '.env', existing)
      runCreated(wt, ['--quiet'])
      assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), existing)
    }
  })

  it('#57 R6: worktree 側にシンボリックリンクがあるときも上書きしない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    fs.symlinkSync('nowhere', path.join(wt, '.env'))
    runCreated(wt, ['--quiet'])
    assert.equal(fs.lstatSync(path.join(wt, '.env')).isSymbolicLink(), true)
    assert.equal(fs.readlinkSync(path.join(wt, '.env')), 'nowhere')
  })

  it('#57 R6: 親に .env が無ければ何もせず、同期は成功する', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'])
    const wt = addWorktree(repo)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
    assert.equal(runSync(wt, ['--quiet']).status, 0)
  })

  it('#57 R6: 作成時に一覧が空なら何も写らず、あとから足しても同期では写らない', () => {
    const repo = cloneRepo()
    writeFile(repo, '.env', SECRET)
    const wt = addWorktree(repo)
    editConfig(wt, c => { c.worktree = { include: ['.env'] } })
    runSync(wt, ['--quiet'])
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: gitignore されていないパスは写さない', () => {
    const repo = cloneRepo()
    setInclude(repo, ['plain.txt'])
    writeFile(repo, 'plain.txt', SECRET)
    const wt = addWorktree(repo)
    assert.equal(fs.existsSync(path.join(wt, 'plain.txt')), false)
  })

  it('#57 R6: git に追跡されているパスは（gitignore 対象でも）写さない', () => {
    const repo = cloneRepo()
    writeFile(repo, 'tracked-ignored.txt', 'tracked-body')
    git(repo, ['add', '-f', 'tracked-ignored.txt'])
    setInclude(repo, ['tracked-ignored.txt'])
    const wt = addWorktree(repo, { hooks: false })
    fs.rmSync(path.join(wt, 'tracked-ignored.txt'))
    writeFile(repo, 'tracked-ignored.txt', 'changed-in-parent')
    runCreated(wt, ['--quiet'])
    assert.equal(fs.existsSync(path.join(wt, 'tracked-ignored.txt')), false)
  })

  it('#57 R6: 足りない親ディレクトリは作って写し、パーミッションを保つ（0640）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['apps/web/.env'])
    writeFile(repo, 'apps/web/.env', SECRET, 0o640)
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, 'apps/web/.env'), 'utf8'), SECRET)
    assert.equal(fs.statSync(path.join(wt, 'apps/web/.env')).mode & 0o777, 0o640)
  })

  it('#57 R6: ディレクトリの要素（末尾 /）は、worktree 側に無いとき丸ごと写す', () => {
    const repo = cloneRepo()
    setInclude(repo, ['secrets/'])
    writeFile(repo, 'secrets/a.txt', 'A')
    writeFile(repo, 'secrets/sub/b.txt', 'B')
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, 'secrets/a.txt'), 'utf8'), 'A')
    assert.equal(fs.readFileSync(path.join(wt, 'secrets/sub/b.txt'), 'utf8'), 'B')
  })

  it('#57 R6: ディレクトリの要素は、worktree 側に既にあれば中を足さない', () => {
    const repo = cloneRepo()
    setInclude(repo, ['secrets/'])
    writeFile(repo, 'secrets/a.txt', 'A')
    const wt = addWorktree(repo, { hooks: false })
    writeFile(wt, 'secrets/keep.txt', 'K')
    runCreated(wt, ['--quiet'])
    assert.equal(fs.existsSync(path.join(wt, 'secrets/a.txt')), false)
    assert.equal(fs.readFileSync(path.join(wt, 'secrets/keep.txt'), 'utf8'), 'K')
  })
})
