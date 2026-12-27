// #52: implementer が仕様に無い「許可側に緩める」例外を自分で実装せず、報告の判断を 2 つに分けることを、
// ハーネス文書に書かれているかで確かめる。言い換えで壊れないよう、置き換えの効かない語だけを固定する。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const implementer = read('harness/agents/implementer.md')
const processMd = read('harness/rules/process.md')
const agyAdapter = read('harness/rules/agy-adapter.md')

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

describe('#52 R1 仕様に無い許可側への緩和は実装せず報告して止まる', () => {
  const steps = section(implementer, '## 手順')

  it('許可側へ緩める例外・除外を実装しないと書かれている', () => {
    const hits = sentences(steps, '許可側', '実装しない')
    assert.ok(hits.length > 0, '「許可側」と「実装しない」を含む文がない')
  })

  it('仕様との食い違いとして報告して止まると書かれている', () => {
    assert.ok(sentences(steps, '食い違い', '止まる').length > 0)
  })

  it('拒否側へ倒す判断は報告したうえで進めてよいと書かれている', () => {
    assert.ok(sentences(steps, '拒否側', '進めてよい').length > 0)
  })
})

describe('#52 R2 報告の「判断したところ」を緩める判断と倒す判断に分ける', () => {
  const report = section(implementer, '## 報告の形')

  it('報告の形に「判断したところ」がある', () => {
    assert.ok(report.includes('判断したところ'))
  })

  it('許可側に緩める判断と拒否側に倒す判断が分けて書かれている', () => {
    assert.ok(report.includes('許可側に緩める判断'))
    assert.ok(report.includes('拒否側に倒す判断'))
  })

  it('process.md と agy-adapter.md で、緩める判断があれば手順 1 に戻すと書かれている', () => {
    for (const [name, text] of [['process.md', processMd], ['agy-adapter.md', agyAdapter]]) {
      assert.ok(sentences(text, '許可側に緩める判断', '手順 1').length > 0, `${name} に記述がない`)
    }
  })
})
