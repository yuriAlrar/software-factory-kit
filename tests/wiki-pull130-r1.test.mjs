import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { isUsableWikiClone } from '../scripts/review-knowledge.mjs'
import { brokenDirs, emptyGitFiles, git, makeFixture, pushRemoteChange, runWiki } from './helpers/wiki-pull130.mjs'

const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('#130 R1 写しが使える git リポジトリかを確かめる', () => {
  it('#130 R1: clone した写しは使える、.git のファイルが無い写しと .git の無い写しは使えない', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    assert.equal(isUsableWikiClone(fx.wiki), true)
    emptyGitFiles(fx.wiki)
    assert.equal(isUsableWikiClone(fx.wiki), false)
    assert.equal(isUsableWikiClone(path.join(fx.base, 'nothing-here')), false)
  })

  it('#130 R1: 写しが別の git リポジトリの中にあっても、親のリポジトリを写しとみなさない', () => {
    const fx = makeFixture(tmpDirs)
    // 写しをプロジェクト（git リポジトリ）の中に置く
    fx.wiki = path.join(fx.root, 'wiki-copy')
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    assert.equal(isUsableWikiClone(fx.wiki), false)

    const parentHead = git(fx.root, ['rev-parse', 'HEAD'])
    const res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    assert.equal(isUsableWikiClone(fx.wiki), true)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-general.md')))
    assert.equal(git(fx.root, ['rev-parse', 'HEAD']), parentHead, '親のリポジトリが動いた')
  })

  it('#130 R1: 親から GIT_DIR / GIT_WORK_TREE を引き継いでも、写し自身を確かめる', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    const parentEnv = { GIT_DIR: path.join(fx.root, '.git'), GIT_WORK_TREE: fx.root }
    const parentHead = git(fx.root, ['rev-parse', 'HEAD'])

    // 壊れていない写しは、親の GIT_DIR があっても写しの方を pull する
    pushRemoteChange(fx, 'Review-knowledge-testing.md', '# テストコード\n')
    let res = runWiki(fx, ['pull'], parentEnv)
    assert.equal(res.status, 0, res.output)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-testing.md')))

    // 壊れた写しは、親の GIT_DIR があっても壊れているとみなして clone し直す
    emptyGitFiles(fx.wiki)
    for (const file of fs.readdirSync(fx.wiki)) if (file !== '.git') fs.rmSync(path.join(fx.wiki, file), { recursive: true })
    const saved = { ...process.env }
    try {
      Object.assign(process.env, parentEnv)
      assert.equal(isUsableWikiClone(fx.wiki), false)
    }
    finally {
      delete process.env.GIT_DIR
      delete process.env.GIT_WORK_TREE
      Object.assign(process.env, saved)
    }
    res = runWiki(fx, ['pull'], parentEnv)
    assert.equal(res.status, 0, res.output)
    assert.equal(isUsableWikiClone(fx.wiki), true)
    assert.deepEqual(brokenDirs(fx.wiki), [])
    assert.equal(git(fx.root, ['rev-parse', 'HEAD']), parentHead, '親のリポジトリが動いた')
  })
})
