// #133: unit-tester が関数の宣言を確かめるときに実装の本体を読まずに済む手順（export の行だけ・型定義の出力）、
// implementer の対応表に引数と戻り値の型まで書くこと、本体が目に入ったら申告することが、担当の定義に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・コマンド・表の名前）だけを固定し、
// 否定は「その語を含む文に否定語があるか」程度にゆるく見る。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const unitTester = read('harness/agents/unit-tester.md')
const implementer = read('harness/agents/implementer.md')

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

// 番号付きの段 n（`n. **`）から、次の段の手前までを返す。
function numbered(text, n) {
  const start = text.search(new RegExp(`\\n${n}\\. \\*\\*`))
  assert.ok(start >= 0, `段 ${n} がない`)
  const rest = text.slice(start + 1)
  const next = rest.search(new RegExp(`\\n(${n + 1}\\. \\*\\*|## )`))
  return next < 0 ? rest : rest.slice(0, next)
}

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

const NEGATION = /ない|ず[にへ、。）]|禁止/

function assertNegatedSentence(text, ...words) {
  const hits = sentences(text, ...words)
  assert.ok(hits.length > 0, `「${words.join('・')}」を含む文がない`)
  assert.ok(
    hits.some((s) => NEGATION.test(s)),
    `「${words.join('・')}」を含む文に否定がない: ${hits.join(' / ')}`,
  )
}

const signature = numbered(section(unitTester, '## 手順（テストを書く段階）'), 2)
const testerReport = section(unitTester, '## 報告の形')
const implReport = section(implementer, '## 報告の形')

describe('#133 R1 unit-tester は宣言を、ファイルを丸ごと開かずに読む', () => {
  it('「呼び出し方だけを確かめる」の段に、宣言の読み方がある', () => {
    assert.ok(signature.includes('**呼び出し方だけを確かめる**'))
    assert.ok(signature.includes('**宣言の読み方**'))
  })

  it('実装のファイルを丸ごと開かない', () => {
    assertNegatedSentence(signature, 'ファイル', '丸ごと')
  })

  it('export の行だけを検索して読む方法がある', () => {
    assert.ok(sentences(signature, '`export` の行だけ', '検索').length > 0)
    assert.ok(signature.includes("grep -n '^export'"))
  })

  it('型定義の出力（宣言だけのもの）を読む方法がある', () => {
    assert.ok(sentences(signature, '型定義の出力', '宣言だけ').length > 0)
  })

  it('本体とコメントをテストを書き終えるまで読まない決まりはそのまま残っている', () => {
    assertNegatedSentence(signature, '本体', 'コメント', '読まない')
  })
})

describe('#133 R2 implementer の対応表に引数と戻り値の型まで書く', () => {
  it('報告の形の「要件と関数の対応表」に、引数と戻り値の型まで書くとある', () => {
    const hits = sentences(implReport, '**要件と関数の対応表**')
    assert.equal(hits.length, 1)
    assert.ok(/引数[^。]*型/.test(hits[0]) && hits[0].includes('戻り値の型'), hits[0])
  })

  it('テスト担当がファイルを開かずに書けるよう、型を省かないとある', () => {
    assertNegatedSentence(implReport, '型', '省')
    assert.ok(sentences(implReport, 'テスト担当', 'ファイルを開かず').length > 0)
  })
})

describe('#133 R3 本体が目に入ったら報告に申告する', () => {
  it('「呼び出し方だけを確かめる」の段に、目に入ったときの申告がある', () => {
    assert.ok(sentences(signature, '目に入', '申告').length > 0)
  })

  it('報告の形に、本体が目に入ったことの申告の項目がある', () => {
    assert.ok(sentences(testerReport, '本体', '目に入', '申告').length > 0)
  })
})
