import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { brokenDirs, git, makeFixture, pushRemoteChange, runWiki } from './helpers/wiki-pull130.mjs'

const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('#130 受け入れ条件 3 壊れていない写しの動きは今と同じ', () => {
  it('#130 受け入れ条件 3: 写しが無ければ clone し、あれば pull で最新にする', () => {
    const fx = makeFixture(tmpDirs)
    let res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-general.md')))

    // 手元の、まだ commit していない書きかけは pull で消えない（--autostash）
    fs.appendFileSync(path.join(fx.wiki, 'Review-knowledge-general.md'), '\n書きかけ\n')
    pushRemoteChange(fx, 'Review-knowledge-testing.md', '# テストコード\n')
    res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    assert.match(res.stdout, /最新にしました/)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-testing.md')))
    assert.match(fs.readFileSync(path.join(fx.wiki, 'Review-knowledge-general.md'), 'utf8'), /書きかけ/)
    assert.deepEqual(brokenDirs(fx.wiki), [])
    assert.doesNotMatch(res.output, /壊れ/)
  })

  it('#130 受け入れ条件 3: 壊れていない写しからは、これまでどおり push できる', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    fs.writeFileSync(path.join(fx.wiki, 'Review-knowledge-security.md'), '# セキュリティ\n\n### SC-001\n**新しい項目**\n')
    const res = runWiki(fx, ['push', '#130 の試験'])
    assert.equal(res.status, 0, res.output)
    const files = git(fx.bare, ['ls-tree', '--name-only', 'master']).split('\n')
    assert.ok(files.includes('Review-knowledge-security.md'))
    assert.ok(files.includes('Review-knowledge.md'), '目次が作られていない')
  })

  it('#130 受け入れ条件 3: REVIEW_KNOWLEDGE_DIR がシンボリックリンクを通して正常な写しを指すとき、pull が成功し何も移されない', () => {
    const fx = makeFixture(tmpDirs)
    const real = fx.wiki
    assert.equal(runWiki(fx, ['pull']).status, 0)
    const link = path.join(fx.base, 'wiki-link')
    fs.symlinkSync(real, link)
    fx.wiki = link

    pushRemoteChange(fx, 'Review-knowledge-testing.md', '# テストコード\n')
    const res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    assert.match(res.stdout, /最新にしました/)
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'リンクが外された')
    assert.equal(fs.readlinkSync(link), real)
    assert.ok(fs.existsSync(path.join(real, 'Review-knowledge-testing.md')))
    assert.deepEqual(brokenDirs(link), [])
    assert.deepEqual(brokenDirs(real), [])
  })
})
