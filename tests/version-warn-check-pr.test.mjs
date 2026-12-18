// #73 R9 PR 本文に版の行が無いときの警告: 版の行の判定と、CI の policy（check-pr.mjs）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, git, gitInit, mkTmp } from './helpers/version.mjs'

after(cleanup)

const WARNING = 'PR の本文に sfk の版の行がありません。本文に「sfk: <.sfk/sfk version の出力>」の行を書く。'
const { hasVersionLine, VERSION_LINE_WARNING } = await import(path.join(KIT_ROOT, 'scripts/policy/lib.mjs'))

describe('#73 R9 版の行の判定', () => {
  const yes = [
    ['B01 版の表記', 'sfk: v0.2.0（29dc2670074e）'],
    ['B02 前に空白', '  sfk: unknown'],
    ['B03 本文の途中の行', 'issue: #1\n\n## 変更の概要\nx\nsfk: v0.2.0\nあと'],
    ['B10 前がタブ', '\tsfk: v0.2.0'],
    ['B11 CRLF 改行', 'issue: #1\r\nsfk: v0.2.0\r\n'],
    ['B13 コロンの直後に空白が無い', 'sfk:v0.2.0'],
    ['B15 コードブロックの中でも区別しない', '```\nsfk: v0.2.0\n```'],
    ['B16 値の形は確かめない', 'sfk: ???'],
  ]
  const no = [
    ['B04 値なし', 'sfk:'],
    ['B05 空白だけ', 'sfk:   '],
    ['B06 箇条書きの先頭', '- sfk: v0.2.0'],
    ['B07 大文字', 'SFK: v0.2.0'],
    ['B08 引用', '> sfk: v0.2.0'],
    ['B09 コロンの前に空白', 'sfk : v0.2.0'],
    ['B12 空の本文', ''],
    ['B14 文中', 'see sfk: v0.2.0'],
    ['B17 行の頭が sfk ではない（後ろに続く語）', 'sfkx: v0.2.0'],
    ['B18 issue の行だけ', 'issue: #12（題）'],
  ]
  for (const [n, t] of yes) it(`#73 R9 ${n} は版の行がある`, () => assert.equal(hasVersionLine(t), true))
  for (const [n, t] of no) it(`#73 R9 ${n} は版の行がない`, () => assert.equal(hasVersionLine(t), false))
  it('#73 R9 警告の文言は仕様のとおり', () => assert.equal(VERSION_LINE_WARNING, WARNING))
})

let d
let base
let head
let bin
before(() => {
  d = mkTmp('sfk73-cipr-')
  gitInit(d)
  fs.writeFileSync(path.join(d, 'a'), '1')
  git(d, ['add', '-A'])
  git(d, ['commit', '-q', '-m', 'base\n\nNo-Issue: x'])
  base = git(d, ['rev-parse', 'HEAD'])
  git(d, ['switch', '-q', '-c', 'feature/issue12'])
  fs.writeFileSync(path.join(d, 'b'), '1')
  git(d, ['add', '-A'])
  git(d, ['commit', '-q', '-m', 'feat\n\nNo-Issue: x'])
  head = git(d, ['rev-parse', 'HEAD'])
  bin = mkTmp('sfk73-ghfail-')
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
})

function check(body, { headRef = 'feature/issue12', baseRef = 'main' } = {}) {
  const f = path.join(d, `body-${Math.random().toString(36).slice(2)}.md`)
  fs.writeFileSync(f, body)
  const r = spawnSync('node', [path.join(KIT_ROOT, 'scripts/policy/check-pr.mjs'), '--base-ref', baseRef, '--head-ref', headRef, '--base', base, '--head', head, '--body-file', f], {
    cwd: d,
    encoding: 'utf8',
    env: cleanEnv({ HOME: d, PATH: `${bin}${path.delimiter}${process.env.PATH}` }),
  })
  const out = r.stdout.split('\n')
  return {
    status: r.status,
    out: r.stdout,
    versionWarnings: out.filter((l) => l === `::warning::${WARNING}`),
    errors: out.filter((l) => l.startsWith('::error::')),
  }
}

describe('#73 R9 CI の policy（check-pr.mjs）', () => {
  it('#73 R9 H01 版の行が無いとき、警告を 1 つ出して通る（終了コード 0・違反なし）', () => {
    const r = check('issue: #12\n')
    assert.equal(r.status, 0, r.out)
    assert.equal(r.versionWarnings.length, 1, r.out)
    assert.deepEqual(r.errors, [])
  })
  it('#73 R9 H02 版の行があれば警告は出ない・結果は同じ', () => {
    const r = check('issue: #12\nsfk: v0.2.0（29dc2670074e）\n')
    assert.equal(r.status, 0, r.out)
    assert.equal(r.versionWarnings.length, 0)
  })
  it('#73 R9 H03 版の行が無く別の違反（#N 無し）もあるとき、違反の数は版の行で増えず、警告は 1 つ', () => {
    const withLine = check('no issue ref\nsfk: v0.2.0\n')
    const without = check('no issue ref\n')
    assert.equal(withLine.status, 1)
    assert.equal(without.status, 1)
    assert.deepEqual(without.errors, withLine.errors, '違反の一覧は版の行の有無で変わらない')
    assert.equal(without.versionWarnings.length, 1)
    assert.ok(!without.errors.some((e) => e.includes('sfk の版の行')))
  })
  it('#73 R9 H04 リリースの PR（main への PR など決まりを確かめない PR）には出ない', () => {
    const r = check('x\n', { headRef: 'staging', baseRef: 'main' })
    assert.equal(r.status, 0, r.out)
    assert.equal(r.versionWarnings.length, 0)
  })
  it('#73 R9 H05 空の本文でも警告は 1 つ', () => {
    const r = check('')
    assert.equal(r.versionWarnings.length, 1, r.out)
  })
  it('#73 R9 H07 本文が CRLF でも版の行を見つける', () => {
    const r = check('issue: #12\r\nsfk: v0.2.0\r\n')
    assert.equal(r.versionWarnings.length, 0, r.out)
  })
})
