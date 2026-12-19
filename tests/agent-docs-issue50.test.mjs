// #50: spec-writer が issue 本文の「例」「案」「〜など」を確定扱いにせず、未決事項として
// 「作らない」を含む選択肢付きで確かめることが、ハーネス文書に書かれているかで確かめる。
// 言い換えで壊れないよう、置き換えの効かない語だけを固定する。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const specWriter = fs.readFileSync(path.join(root, 'harness/agents/spec-writer.md'), 'utf8')

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

describe('#50 R1 例示された値・機能は確定扱いにせず未決事項で確かめる', () => {
  const rules = section(specWriter, '## 書き方の決まり')

  it('「例」「案」「〜など」で示されたものを確定扱いにしないと書かれている', () => {
    const hits = sentences(rules, '「例」', '「案」', '「〜など」', '確定扱いにしない')
    assert.ok(hits.length > 0, '例示を確定扱いにしない文がない')
  })

  it('未決事項として、採用・別案・作らないの選択肢付きで確かめると書かれている', () => {
    const hits = sentences(rules, '未決事項', '採用', '別案', '作らない', '確かめる')
    assert.ok(hits.length > 0, '選択肢（採用 / 別案 / 作らない）付きの未決事項にする文がない')
  })
})

describe('#50 R2 未決事項の選択肢に「その機能を作らない」を含める', () => {
  it('書き方の決まりに「その機能を作らない」を選択肢に含めると書かれている', () => {
    const rules = section(specWriter, '## 書き方の決まり')
    assert.ok(sentences(rules, '選択肢', 'その機能を作らない').length > 0)
  })

  it('issue 本文の書式の未決事項の選択肢に「作らない」が書かれている', () => {
    // 書式はコードブロックの中に「## 未決事項」の見出しを含むので、その見出しから後ろを見る。
    const start = specWriter.indexOf('## 未決事項\n- Q1')
    assert.ok(start >= 0, '書式の未決事項の節がない')
    assert.ok(sentences(specWriter.slice(start), '選択肢:', '作らない').length > 0)
  })
})
