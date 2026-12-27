// #83: 並列に動かす担当が資源を食い尽くさないための決まりが、ハーネス文書に書かれていることを確かめる。
// 言い換えで壊れないよう、置き換えの効かない語（見出し・コマンド・数の目安）だけを固定する。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

const AGENTS = ['code-reviewer', 'implementer', 'unit-tester']

describe('#83 R1 重い・止まらない処理を試すときの決まりが担当の定義にある', () => {
  for (const name of AGENTS) {
    const doc = read(`harness/agents/${name}.md`)

    it(`${name}: 時間上限（timeout と、timeout が無いときの perl の alarm）を付けると書かれている`, () => {
      const sec = section(doc, '## 重い処理・止まらない処理を試すとき')
      assert.match(sec, /時間上限/)
      assert.match(sec, /timeout \d+/)
      assert.match(sec, /perl -e 'alarm \d+; exec @ARGV'/)
      assert.match(sec, /macOS/)
    })

    it(`${name}: バックグラウンドに処理を残さないと書かれている`, () => {
      const sec = section(doc, '## 重い処理・止まらない処理を試すとき')
      assert.match(sec, /バックグラウンドに処理を残さない/)
    })

    it(`${name}: 止められない処理を起こしたら報告に書くと書かれ、報告の形にも項目がある`, () => {
      const sec = section(doc, '## 重い処理・止まらない処理を試すとき')
      assert.match(sec, /止められない処理[^。]*報告に書く/)
      assert.match(section(doc, '## 報告の形'), /止められなかった処理/)
    })
  }
})

describe('#83 R2 process.md の並列化の原則に同時に動かす数の目安と全件テストを重ねない工夫がある', () => {
  const processMd = read('harness/rules/process.md')
  const start = processMd.indexOf('**並列にできる部分は並列にします**')
  assert.ok(start >= 0, '並列化の原則がない')
  const principle = processMd.slice(start, processMd.indexOf('\n---', start))

  it('同時に動かす担当は 2 本までが目安で、重いものは 1〜2 本と書かれている', () => {
    assert.match(principle, /2 本まで/)
    assert.match(principle, /全件テスト[^。]*1〜2 本/)
  })

  it('全件テストを流す担当が重ならないよう、メインがコミットの順番を決めると書かれている', () => {
    assert.match(principle, /コミットする担当/)
    assert.match(principle, /メインがコミットの順番を決め/)
    assert.match(principle, /タイミングをずらす/)
  })
})
