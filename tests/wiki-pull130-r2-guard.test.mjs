import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { brokenDirs, git, makeFixture, runWiki } from './helpers/wiki-pull130.mjs'

const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

/** 移さず消さず、R3 の案内付きのエラーで止まったこと */
function assertRefused(fx, res) {
  assert.notEqual(res.status, 0, res.output)
  assert.ok(res.stderr.includes(fx.wiki), `写しの場所が書かれていない:\n${res.stderr}`)
  assert.match(res.stderr, /移すか消して/)
  assert.match(res.stderr, /wiki pull/)
  assert.deepEqual(brokenDirs(fx.wiki), [], '別の場所へ移した')
}

describe('#130 R2 sfk の写しの印が無いときは何も動かさない', () => {
  it('#130 R2: 写しの場所が普通のファイルなら、移さず消さず、案内付きのエラーで止まる', () => {
    const fx = makeFixture(tmpDirs)
    fs.mkdirSync(path.dirname(fx.wiki), { recursive: true })
    fs.writeFileSync(fx.wiki, 'not a folder')

    assertRefused(fx, runWiki(fx, ['pull']))
    assert.ok(fs.statSync(fx.wiki).isFile())
    assert.equal(fs.readFileSync(fx.wiki, 'utf8'), 'not a folder')
  })

  it('#130 R2: .git がファイルのフォルダ（別のリポジトリの worktree）は、移さず消さず、案内付きのエラーで止まる', () => {
    const fx = makeFixture(tmpDirs)
    // 別のリポジトリ（プロジェクト）の worktree を写しの場所に置く
    git(fx.root, ['worktree', 'add', '-q', '--detach', fx.wiki])
    fs.writeFileSync(path.join(fx.wiki, 'work.txt'), 'keep')
    const before = fs.readFileSync(path.join(fx.wiki, '.git'), 'utf8')
    // worktree の管理情報を消して、写しから見て使えない git にする
    fs.rmSync(path.join(fx.root, '.git', 'worktrees'), { recursive: true, force: true })

    assertRefused(fx, runWiki(fx, ['pull']))
    assert.ok(fs.statSync(path.join(fx.wiki, '.git')).isFile())
    assert.equal(fs.readFileSync(path.join(fx.wiki, '.git'), 'utf8'), before)
    assert.equal(fs.readFileSync(path.join(fx.wiki, 'work.txt'), 'utf8'), 'keep')
  })

  it('#130 R2: .git の無い中身のあるフォルダ（ホームの誤指定など）は、移さず消さず、案内付きのエラーで止まる', () => {
    const fx = makeFixture(tmpDirs)
    fs.mkdirSync(path.join(fx.wiki, 'Documents'), { recursive: true })
    fs.writeFileSync(path.join(fx.wiki, 'Documents', 'memo.txt'), 'keep')
    fs.writeFileSync(path.join(fx.wiki, '.profile'), 'keep')

    assertRefused(fx, runWiki(fx, ['pull']))
    assert.deepEqual(fs.readdirSync(fx.wiki).sort(), ['.profile', 'Documents'])
    assert.equal(fs.readFileSync(path.join(fx.wiki, 'Documents', 'memo.txt'), 'utf8'), 'keep')
  })

  it('#130 R2: 中を読めず判定できないときは、移さず消さず、案内付きのエラーで止まる', { skip: process.getuid?.() === 0 ? 'root では読み取りを止められない' : false }, () => {
    const fx = makeFixture(tmpDirs)
    assert.equal(runWiki(fx, ['pull']).status, 0)
    // .git を壊し、ページは消して、残るのは読めないフォルダだけにする（中にファイルがあるかを判定できない）
    fs.rmSync(path.join(fx.wiki, '.git', 'HEAD'))
    for (const name of fs.readdirSync(fx.wiki)) if (name !== '.git') fs.rmSync(path.join(fx.wiki, name), { recursive: true, force: true })
    const sub = path.join(fx.wiki, 'images')
    fs.mkdirSync(sub)
    fs.writeFileSync(path.join(sub, 'a.txt'), 'keep')
    fs.chmodSync(sub, 0o000)
    let res
    try {
      res = runWiki(fx, ['pull'])
    }
    finally {
      fs.chmodSync(sub, 0o755)
    }
    assertRefused(fx, res)
    assert.match(res.stderr, /判定できない/)
    assert.equal(fs.readFileSync(path.join(sub, 'a.txt'), 'utf8'), 'keep')
    assert.ok(fs.existsSync(path.join(fx.wiki, '.git')))
  })
})
