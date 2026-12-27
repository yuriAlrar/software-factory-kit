import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { brokenDirs, emptyGitFiles, makeFixture, runWiki } from './helpers/wiki-pull130.mjs'

const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('#130 R3 直せなかったときのエラー', () => {
  it('#130 R3: clone し直せないと、写しの場所と直し方（移すか消して wiki pull）をエラーに書く', () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    fs.writeFileSync(path.join(fx.wiki, 'draft.md'), 'keep')
    // clone 元を無くして、clone し直せないようにする
    fs.rmSync(fx.bare, { recursive: true, force: true })

    const res = runWiki(fx, ['pull'])
    assert.notEqual(res.status, 0)
    assert.ok(res.stderr.includes(fx.wiki), `写しの場所が書かれていない:\n${res.stderr}`)
    assert.match(res.stderr, /移すか消して/)
    assert.match(res.stderr, /wiki pull/)
    // 残っていたページは消えずに、その場所もエラーに書かれる
    const moved = brokenDirs(fx.wiki)
    assert.equal(moved.length, 1)
    assert.equal(fs.readFileSync(path.join(moved[0], 'draft.md'), 'utf8'), 'keep')
    assert.ok(res.stderr.includes(moved[0]), `移した場所が書かれていない:\n${res.stderr}`)
  })

  it('#130 R3: 壊れた写しを動かせないと、写しの場所と直し方をエラーに書き、写しは消さない', { skip: process.getuid?.() === 0 ? 'root では書き込みを止められない' : false }, () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    emptyGitFiles(fx.wiki)
    fs.writeFileSync(path.join(fx.wiki, 'draft.md'), 'keep')
    const parent = path.dirname(fx.wiki)
    fs.chmodSync(parent, 0o555)
    let res
    try {
      res = runWiki(fx, ['pull'])
    }
    finally {
      fs.chmodSync(parent, 0o755)
    }
    assert.notEqual(res.status, 0)
    assert.ok(res.stderr.includes(fx.wiki), res.stderr)
    assert.match(res.stderr, /移すか消して/)
    assert.match(res.stderr, /wiki pull/)
    assert.equal(fs.readFileSync(path.join(fx.wiki, 'draft.md'), 'utf8'), 'keep')
  })
})
