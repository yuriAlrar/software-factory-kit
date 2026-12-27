// #124: unit-tester が報告の前に全件を 1 回流し、件数と「いつの状態か」を報告に書く決まりが
// ハーネス文書に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・設定の名前・担当名）だけを固定する。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const unitTester = read('harness/agents/unit-tester.md')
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

const writing = section(unitTester, '## 手順（テストを書く段階）')
const run = numbered(writing, 4)
const report = section(unitTester, '## 報告の形')
const timing = section(processMd, '## テストを流す時機')

describe('#124 R1 unit-tester は報告の前に全件を 1 回流し、件数を報告に書く', () => {
  it('「実行する」の段に、報告の前に全件を 1 回流すことが書かれている', () => {
    assert.ok(sentences(run, '報告の前', '全件', '1 回').length > 0, '報告の前に全件を 1 回流す文がない')
  })

  it('全件のコマンドとして commands.test と commands.preCommitTest を挙げている', () => {
    assert.ok(run.includes('`commands.test`'))
    assert.ok(run.includes('`commands.preCommitTest`'))
  })

  it('「実行する」の段で、全件の件数を報告に書かせている', () => {
    assert.ok(sentences(run, '件数', '報告').length > 0)
  })

  it('報告の形に全件の結果（件数と失敗）がある', () => {
    assert.ok(sentences(report, '全件', '件数', '失敗').length > 0)
  })

  it('「実行する」の段で、全件テストを git フックに任せる書き方が残っていない', () => {
    assert.ok(!run.includes('全件テストはコミット直前の git フックが流す'))
  })

  it('process.md の「テストを流す時機」に、unit-tester の報告前の 1 回を例外として書いている', () => {
    const hits = sentences(timing, '例外', '`unit-tester`', '1 回')
    assert.ok(hits.length > 0, '「テストを流す時機」に unit-tester の例外がない')
    assert.ok(sentences(timing, '報告', '全件').length > 0)
  })

  it('process.md の「作業中は関係するテストだけ」の決まりはそのまま残っている', () => {
    assert.ok(timing.includes('**作業中は、直した所に関係するテストだけを流します**'))
  })
})

describe('#124 R2 全件の結果がいつの状態かを書く', () => {
  it('「実行する」の段で、流し直したときも全件の結果がいつの状態か（コミット・変更）を書かせている', () => {
    const hits = sentences(run, '全件', 'いつの状態')
    assert.ok(hits.length > 0, '全件の結果がいつの状態かを書く文がない')
    assert.ok(hits.some((s) => s.includes('コミット') && s.includes('変更')))
    assert.ok(sentences(run, '直し', '流し直').length > 0, '実装の直しのあとに流し直したときの文がない')
  })

  it('報告の形の全件の結果に、いつの状態か（コミット・変更）がある', () => {
    const hits = sentences(report, '全件', 'いつの状態')
    assert.ok(hits.length > 0)
    assert.ok(hits.some((s) => s.includes('コミット') && s.includes('変更')))
  })

  it('process.md の例外の行にも、いつの状態かを書くことがある', () => {
    assert.ok(sentences(timing, '全件', 'いつの状態').length > 0)
  })
})
