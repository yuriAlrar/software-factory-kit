// #123: レビューの Wiki に足す件数を増分（+1）で案に書き、書く前の pull に合わせて足すことが
// ハーネス文書に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、決まった語（担当名・コマンド・「+1」など）だけを固定し、節の範囲を絞って見る。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const codeReviewer = read('harness/agents/code-reviewer.md')
const processMd = read('harness/rules/process.md')

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

// process.md の手順 n の本文（次の手順の番号の手前まで）を返す。
function step(n) {
  const start = processMd.search(new RegExp(`\\n${n}\\. \\*\\*`))
  assert.ok(start >= 0, `手順 ${n} がない`)
  const rest = processMd.slice(start + 1)
  const next = rest.search(new RegExp(`\\n${n + 1}\\. \\*\\*`))
  return next < 0 ? rest : rest.slice(0, next)
}

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

function assertSentence(text, where, ...words) {
  assert.ok(sentences(text, ...words).length > 0, `${where}に「${words.join('・')}」を含む文がない`)
}

const knowledge = section(codeReviewer, '## ナレッジ')

describe('#123 R1 code-reviewer は Wiki に足す案の件数を増分で書く', () => {
  it('ナレッジの節に、件数の案を「+1」のような増分で書く決まりがある', () => {
    assertSentence(knowledge, 'ナレッジの節', '件数', '+1', '増分')
  })

  it('ナレッジの節に、数値で書かないことが書かれている', () => {
    const hits = sentences(knowledge, '数値で書かない')
    assert.ok(hits.length > 0, 'ナレッジの節に「数値で書かない」がない')
  })

  it('確認日は「書く日の日付」とする', () => {
    assertSentence(knowledge, 'ナレッジの節', '確認日', '書く日の日付')
  })

  it('報告の形のナレッジの行も増分で書く', () => {
    const report = section(codeReviewer, '## 報告の形')
    assertSentence(report, '報告の形', '件数', '増分')
  })
})

describe('#123 R2 書き込みの始めに pull し、増分を今の値に足す', () => {
  it('ナレッジの節に、写しを直す前に `.sfk/sfk wiki pull` することが書かれている', () => {
    assertSentence(knowledge, 'ナレッジの節', '`.sfk/sfk wiki pull`', '直す')
  })

  it('pull したあとの今の値に増分を足して書く', () => {
    assertSentence(knowledge, 'ナレッジの節', '今の値', '増分', '足')
  })

  it('値が変わっていたら「案の時点の値 → 書いた値」を報告に書く', () => {
    assertSentence(knowledge, 'ナレッジの節', '報告', '案の時点の値 → 書いた値')
    assertSentence(section(codeReviewer, '## 報告の形'), '報告の形', '案の時点の値 → 書いた値')
  })
})

describe('#123 R3 メインが書き込みを頼む文も増分で伝える', () => {
  const s5 = step(5)

  it('process.md の手順 5 で、`code-reviewer` への書き込みの依頼を増分で伝える', () => {
    assertSentence(s5, '手順 5', '`code-reviewer`', '書き込み', '増分')
    assertSentence(s5, '手順 5', '+1')
  })

  it('手順 5 で、確認日を「書く日の日付」と伝える', () => {
    assertSentence(s5, '手順 5', '確認日', '書く日の日付')
  })
})
