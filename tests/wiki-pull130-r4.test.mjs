import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { emptyGitFiles, git, makeFixture, runWiki } from './helpers/wiki-pull130.mjs'

const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('#130 R4 wiki push は壊れた写しで止まる', () => {
  it('#130 R4: 壊れた写しでは push せずに止め、wiki pull を案内する（親のリポジトリにも commit しない）', () => {
    const fx = makeFixture(tmpDirs)
    // 写しをプロジェクト（git リポジトリ）の中に置き、壊れたときに親へ上らないことも確かめる
    fx.wiki = path.join(fx.root, 'wiki-copy')
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    fs.writeFileSync(path.join(fx.wiki, 'Review-knowledge-testing.md'), '# テストコード\n')
    const parentHead = git(fx.root, ['rev-parse', 'HEAD'])
    const remoteHead = git(fx.bare, ['rev-parse', 'master'])

    const res = runWiki(fx, ['push', '#130 の試験'])
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /wiki pull/)
    assert.ok(res.stderr.includes(fx.wiki), res.stderr)
    assert.equal(git(fx.root, ['rev-parse', 'HEAD']), parentHead, '親のリポジトリに commit した')
    assert.equal(git(fx.bare, ['rev-parse', 'master']), remoteHead, 'Wiki が動いた')
    // 写しのページはそのまま
    assert.equal(fs.readFileSync(path.join(fx.wiki, 'Review-knowledge-testing.md'), 'utf8'), '# テストコード\n')
  })

  it('#130 R4: 親から GIT_DIR を引き継いでも、壊れた写しでは止まる', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    const parentHead = git(fx.root, ['rev-parse', 'HEAD'])
    const res = runWiki(fx, ['push', '#130 の試験'], { GIT_DIR: path.join(fx.root, '.git'), GIT_WORK_TREE: fx.root })
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /wiki pull/)
    assert.equal(git(fx.root, ['rev-parse', 'HEAD']), parentHead)
  })
})
