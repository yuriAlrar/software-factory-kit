// #66 sync.sh --force が、導入先が git で管理しているファイルを古い .manifest に従って消さない
// 期待値は issue #66 の本文（R1・R2・受け入れ条件）だけから決めている。共通の準備は tests/helpers/worktree-sync.mjs。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { cloneRepo, commitQuiet, git, runSync, setupWorktreeSync, writeFile } from './helpers/worktree-sync.mjs'

setupWorktreeSync()

const manifestLines = repo =>
  fs
    .readFileSync(path.join(repo, '.sfk/.manifest'), 'utf8')
    .split('\n')
    .filter(l => l !== '')

/** 古い .manifest に行を足す（過去の sfk が配ったことにする） */
function addToOldManifest(repo, rel) {
  if (!manifestLines(repo).includes(rel)) fs.appendFileSync(path.join(repo, '.sfk/.manifest'), `${rel}\n`)
}

describe('#66 受け入れ条件: 追跡している .worktreeinclude は --force の後もそのまま残る', () => {
  it('#66 R1 R2: 古い .manifest に .worktreeinclude があり、git で追跡しているとき、--force 後も中身が変わらず git status に差分が出ない', () => {
    const repo = cloneRepo()
    const content = '# PJ が管理\n.env\n'
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), content)
    git(repo, ['add', '-f', '.worktreeinclude'])
    commitQuiet(repo, 'track worktreeinclude')
    addToOldManifest(repo, '.worktreeinclude')

    const r = runSync(repo, ['--quiet', '--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(fs.existsSync(path.join(repo, '.worktreeinclude')), '.worktreeinclude が残ること')
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), content)
    assert.equal(git(repo, ['status', '--porcelain', '--', '.worktreeinclude']), '')
    // R2: 追跡しているファイルは新しい .manifest に載せない
    assert.ok(!manifestLines(repo).includes('.worktreeinclude'), '新しい .manifest に .worktreeinclude が無いこと')
  })

  it('#66 R1 R2: --force を 2 回続けても .worktreeinclude は残り、.manifest にも載らない', () => {
    const repo = cloneRepo()
    const content = '# PJ が管理\n'
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), content)
    git(repo, ['add', '-f', '.worktreeinclude'])
    commitQuiet(repo, 'track worktreeinclude')
    addToOldManifest(repo, '.worktreeinclude')

    for (let i = 0; i < 2; i++) {
      const r = runSync(repo, ['--quiet', '--force'])
      assert.equal(r.status, 0, r.stderr)
    }
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), content)
    assert.equal(git(repo, ['status', '--porcelain', '--', '.worktreeinclude']), '')
    assert.ok(!manifestLines(repo).includes('.worktreeinclude'))
  })
})

describe('#66 R1 古い .manifest の掃除で、git が追跡しているファイルは消さない', () => {
  it('#66 R1: 古い .manifest にあり今は配られないファイルでも、git で追跡していれば消さない', () => {
    const repo = cloneRepo()
    const rel = '.claude/agents/retired-agent.md'
    writeFile(repo, rel, 'PJ が残したい中身\n')
    git(repo, ['add', '-f', rel])
    commitQuiet(repo, 'track retired agent')
    addToOldManifest(repo, rel)

    const r = runSync(repo, ['--quiet', '--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(repo, rel), 'utf8'), 'PJ が残したい中身\n')
    assert.equal(git(repo, ['status', '--porcelain', '--', rel]), '')
    assert.ok(!manifestLines(repo).includes(rel), 'R2: 新しい .manifest に載らないこと')
  })

  it('#66 R2: 追跡されたまま sfk が配り続けているファイル（.claude/agents/*.md）は、--force の後も .manifest に残る', () => {
    const repo = cloneRepo()
    const rel = '.claude/agents/implementer.md'
    assert.ok(fs.existsSync(path.join(repo, rel)), 'sfk が配っているエージェント定義があること')
    assert.ok(manifestLines(repo).includes(rel), '下準備: .manifest に載っていること')
    git(repo, ['add', '-f', rel])
    commitQuiet(repo, 'track deployed agent')

    const r = runSync(repo, ['--quiet', '--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(fs.existsSync(path.join(repo, rel)))
    assert.ok(manifestLines(repo).includes(rel), '追跡されたまま配られるファイルの記録は変えないこと')
  })

  it('#66 R1: 追跡していないファイルは、これまでどおり古い .manifest に従って消す', () => {
    const repo = cloneRepo()
    const rel = '.claude/agents/retired-agent.md'
    writeFile(repo, rel, 'old\n')
    addToOldManifest(repo, rel)

    const r = runSync(repo, ['--quiet', '--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!fs.existsSync(path.join(repo, rel)), '追跡していないファイルは消えること')
    assert.ok(!manifestLines(repo).includes(rel))
  })

  it('#66 R1: git リポジトリでないところでも同期は止まらず、古い .manifest のファイルは消す', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true })
    const rel = '.claude/agents/retired-agent.md'
    writeFile(repo, rel, 'old\n')
    addToOldManifest(repo, rel)

    const r = runSync(repo, ['--quiet', '--force'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!fs.existsSync(path.join(repo, rel)))
    assert.ok(fs.existsSync(path.join(repo, '.worktreeinclude')), '追跡されていないので .worktreeinclude は配られること')
    assert.ok(manifestLines(repo).includes('.worktreeinclude'))
  })
})
