// #39: Orca 連携の資料（docs/orca.md）と、ハーネスに機能を足す前に IDE の既存機能を確かめる決まりが
// 書かれていることを確かめる。文言の言い換えで壊れないよう、置き換えの効かない語（キー名・IDE 名・
// パス・見出しの語）だけを固定する。文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const orcaDoc = read('docs/orca.md')
const processMd = read('harness/rules/process.md')
const agyAdapter = read('harness/rules/agy-adapter.md')

const KEYS = [
  'scripts',
  'setupAgentStartupPolicy',
  'issueCommand',
  'defaultTabs',
  'environmentRecipes',
  'worktree',
]
const IDES = ['Claude Code', 'Antigravity', 'VSCode', 'Orca']

// 表の行（| で始まる行）のうち、先頭のセルが `key` のものを返す。
function tableRow(text, key) {
  return text
    .split('\n')
    .find((line) => line.startsWith('|') && line.split('|')[1]?.trim() === `\`${key}\``)
}

// process.md の手順 n の本文（次の手順の番号の手前まで）を返す。
function step(n) {
  const start = processMd.search(new RegExp(`\\n${n}\\. \\*\\*`))
  assert.ok(start >= 0, `手順 ${n} がない`)
  const rest = processMd.slice(start + 1)
  const next = rest.search(new RegExp(`\\n${n + 1}\\. \\*\\*`))
  return next < 0 ? rest : rest.slice(0, next)
}

describe('#39 R1 docs/orca.md に orca.yaml のキーの対応表がある', () => {
  for (const key of KEYS) {
    it(`\`${key}\` の行があり、何をするか・使っているか・理由の列が埋まっている`, () => {
      const row = tableRow(orcaDoc, key)
      assert.ok(row, `\`${key}\` の行が表にない`)
      const cells = row.split('|').slice(1, -1).map((c) => c.trim())
      assert.equal(cells.length, 4, `\`${key}\` の行の列が 4 つでない: ${row}`)
      for (const cell of cells) assert.ok(cell.length > 0, `\`${key}\` の行に空の列がある: ${row}`)
    })
  }

  it('worktree の行に sharedDirectories と include が載っている', () => {
    const row = tableRow(orcaDoc, 'worktree')
    assert.match(row, /sharedDirectories/)
    assert.match(row, /worktree\.include/)
  })

  it('sfk が Orca に任せているもの（#35）と、情報の出どころが書かれている', () => {
    assert.match(orcaDoc, /#35/)
    assert.match(orcaDoc, /^## .*出どころ/m)
    assert.match(orcaDoc, /https:\/\/orca\.dev\/docs/)
  })
})

describe('#39 R2 ハーネスに機能を足す前に IDE の既存機能を確かめる決まり', () => {
  it('process.md の手順 1 に、4 つの IDE と Orca の資料の参照先がある', () => {
    const s1 = step(1)
    for (const ide of IDES) assert.ok(s1.includes(ide), `手順 1 に ${ide} がない`)
    assert.ok(s1.includes('docs/orca.md'), '手順 1 に docs/orca.md がない')
  })

  it('agy-adapter.md にも同じ決まりがあり、Orca の資料を指している', () => {
    const line = agyAdapter.split('\n').find((l) => l.includes('docs/orca.md'))
    assert.ok(line, 'agy-adapter.md に docs/orca.md を含む行がない')
    for (const ide of IDES) assert.ok(line.includes(ide), `agy-adapter.md の行に ${ide} がない`)
  })
})
