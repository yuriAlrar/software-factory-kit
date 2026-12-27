import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { isUsableWikiClone } from '../scripts/review-knowledge.mjs'
import { brokenDirs, emptyGitFiles, makeFixture, runWiki } from './helpers/wiki-pull130.mjs'

const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

/** 写しのページのファイルを全部消す（.git だけを残す） */
function removePages(wiki) {
  for (const name of fs.readdirSync(wiki)) if (name !== '.git') fs.rmSync(path.join(wiki, name), { recursive: true, force: true })
}

describe('#130 R2 使えない写しを clone し直す', () => {
  it('#130 R2（受け入れ条件 1）: .git のファイルが全部消えフォルダだけ残った写しは、clone し直されて成功する', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    removePages(fx.wiki)
    // フォルダだけが残っている（logs・objects・refs など）
    assert.ok(fs.existsSync(path.join(fx.wiki, '.git', 'objects')))

    const res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    assert.equal(isUsableWikiClone(fx.wiki), true)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-general.md')))
    // ページのファイルが無いので、そのまま置き換える（別の場所を作らない）
    assert.deepEqual(brokenDirs(fx.wiki), [])
  })

  it('#130 R2（受け入れ条件 2）: .git が壊れてページが残る写しは、ページを別の場所へ移し、その場所を表示する', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    // push していないページ
    fs.writeFileSync(path.join(fx.wiki, 'Review-knowledge-security.md'), '# セキュリティ\n\n### SC-001\n**まだ push していない**\n')

    const res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    const moved = brokenDirs(fx.wiki)
    assert.equal(moved.length, 1, `移した先が 1 つではない: ${moved.join(', ')}`)
    assert.ok(path.basename(moved[0]).startsWith(`${path.basename(fx.wiki)}.broken-`))
    assert.equal(
      fs.readFileSync(path.join(moved[0], 'Review-knowledge-security.md'), 'utf8'),
      '# セキュリティ\n\n### SC-001\n**まだ push していない**\n',
    )
    assert.ok(res.output.includes(moved[0]), `移した場所が表示されない:\n${res.output}`)
    // 写しは clone し直されている
    assert.equal(isUsableWikiClone(fx.wiki), true)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-general.md')))
    assert.ok(!fs.existsSync(path.join(fx.wiki, 'Review-knowledge-security.md')))
  })

  it('#130 R2: 下のフォルダにだけファイルが残っていても、消さずに移す', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    removePages(fx.wiki)
    fs.mkdirSync(path.join(fx.wiki, 'images'))
    fs.writeFileSync(path.join(fx.wiki, 'images', 'a.txt'), 'keep')

    const res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    const moved = brokenDirs(fx.wiki)
    assert.equal(moved.length, 1)
    assert.equal(fs.readFileSync(path.join(moved[0], 'images', 'a.txt'), 'utf8'), 'keep')
    assert.equal(isUsableWikiClone(fx.wiki), true)
  })

  it('#130 R2: .git が無くページだけが残ったフォルダは、移さず消さず、案内付きのエラーで止まる', () => {
    const fx = makeFixture(tmpDirs)
    fs.mkdirSync(fx.wiki, { recursive: true })
    fs.writeFileSync(path.join(fx.wiki, 'note.md'), 'keep')

    const res = runWiki(fx, ['pull'])
    assert.notEqual(res.status, 0)
    assert.ok(res.stderr.includes(fx.wiki), res.stderr)
    assert.match(res.stderr, /移すか消して/)
    assert.match(res.stderr, /wiki pull/)
    assert.deepEqual(brokenDirs(fx.wiki), [])
    assert.deepEqual(fs.readdirSync(fx.wiki), ['note.md'])
    assert.equal(fs.readFileSync(path.join(fx.wiki, 'note.md'), 'utf8'), 'keep')
  })

  it('#130 R2: 写しの場所が空のフォルダなら、そのまま clone する', () => {
    const fx = makeFixture(tmpDirs)
    fs.mkdirSync(fx.wiki, { recursive: true })
    const res = runWiki(fx, ['pull'])
    assert.equal(res.status, 0, res.output)
    assert.equal(isUsableWikiClone(fx.wiki), true)
    assert.ok(fs.existsSync(path.join(fx.wiki, 'Review-knowledge-general.md')))
    assert.deepEqual(brokenDirs(fx.wiki), [])
  })

  it('#130 R2: 末尾 / 付きで指定した、リンクでない、ページの残る壊れた写しは、移されて clone し直される', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    fs.writeFileSync(path.join(fx.wiki, 'draft.md'), 'keep')

    const res = runWiki(fx, ['pull'], { REVIEW_KNOWLEDGE_DIR: `${fx.wiki}/` })
    assert.equal(res.status, 0, res.output)
    const moved = brokenDirs(fx.wiki)
    assert.equal(moved.length, 1, `移した先が 1 つではない: ${moved.join(', ')}`)
    assert.equal(fs.readFileSync(path.join(moved[0], 'draft.md'), 'utf8'), 'keep')
    assert.ok(res.output.includes(moved[0]), `移した場所が表示されない:\n${res.output}`)
    assert.equal(isUsableWikiClone(fx.wiki), true)
    assert.ok(!fs.existsSync(path.join(fx.wiki, 'draft.md')))
  })
})
