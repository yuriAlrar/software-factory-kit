// #128（と #124 R3）: テストの外部送信の確かめを SDK の送信層で行うことが、
// unit-tester と code-reviewer の定義に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、決まった語（見出し・関数名・担当名など）だけを固定し、節の範囲を絞って見る。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const unitTester = read('harness/agents/unit-tester.md')
const codeReviewer = read('harness/agents/code-reviewer.md')

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

function assertSentence(text, where, ...words) {
  assert.ok(sentences(text, ...words).length > 0, `${where}に「${words.join('・')}」を含む文がない`)
}

const NEGATION = /ない|ず[にへ、。）]|禁止/

const egress = section(unitTester, '## 外への送信を確かめる')
const testCode = section(codeReviewer, '### テストコード')

describe('#128 R1 外への送信は SDK の送信の層で止めて記録する', () => {
  it('unit-tester の節に、SDK の送信の層で止めて記録することが書かれている', () => {
    assertSentence(egress, '外への送信の節', 'SDK', '送信の層')
    assertSentence(egress, '外への送信の節', '記録')
  })

  it('例として botocore の `botocore.endpoint.Endpoint._send` を差し替える pytest プラグインがある', () => {
    assertSentence(egress, '外への送信の節', '`botocore.endpoint.Endpoint._send`', 'pytest')
  })

  it('moto のようなモックはこの層の手前で返し、記録に出ないことが書かれている', () => {
    assertSentence(egress, '外への送信の節', 'moto', '手前')
    assertSentence(egress, '外への送信の節', 'モック', '記録に出ない')
  })

  it('unit-tester の手順（テストを書く段階）から外への送信の節を参照する', () => {
    assertSentence(section(unitTester, '## 手順（テストを書く段階）'), '手順', '外への送信を確かめる')
  })

  it('code-reviewer のテストコードの観点に、SDK の送信の層で確かめているかがある', () => {
    assertSentence(testCode, 'code-reviewer のテストコードの観点', 'SDK', '送信の層')
  })
})

describe('#128 R2 socket の監視だけで「0 件」と書かない', () => {
  it('unit-tester の節で、socket の監視だけで「0 件」と書かないことと理由（プロキシ）が書かれている', () => {
    const hits = sentences(egress, 'socket', '0 件')
    assert.ok(hits.length > 0, '外への送信の節に「socket・0 件」を含む文がない')
    assert.ok(hits.some((s) => NEGATION.test(s)), `「socket・0 件」を含む文に否定がない: ${hits.join(' / ')}`)
    assertSentence(egress, '外への送信の節', 'サンドボックス', 'プロキシ')
  })

  it('code-reviewer の観点でも、socket の監視だけの「0 件」を根拠にしない', () => {
    const hits = sentences(testCode, 'socket', '0 件')
    assert.ok(hits.some((s) => NEGATION.test(s)), 'code-reviewer の観点に socket の「0 件」を根拠にしない旨がない')
    assertSentence(testCode, 'code-reviewer の観点', 'プロキシ')
  })
})

describe('#128 R3 わざと送るテストで、送信を拾えることを確かめる', () => {
  it('unit-tester の節に、わざと実在の API に送るテストで記録されることを確かめる手順がある', () => {
    assertSentence(egress, '外への送信の節', 'わざと', 'API')
    assertSentence(egress, '外への送信の節', '記録される')
  })

  it('報告の形に、拾えることを確かめたかを書く行がある', () => {
    assertSentence(section(unitTester, '## 報告の形'), '報告の形', '外への送信', 'わざと')
  })
})

describe('#124 R3 外部サービスへの要求を検知する仕組みを推奨として資料に置く', () => {
  it('仕組みは sfk に同梱せず、各プロジェクトのテストの準備に置くことを勧める', () => {
    const hits = sentences(egress, '同梱')
    assert.ok(hits.some((s) => NEGATION.test(s)), '外への送信の節に「同梱しない」がない')
    assertSentence(egress, '外への送信の節', '勧める')
  })

  it('code-reviewer もこの仕組みを使えることが書かれている', () => {
    assertSentence(egress, '外への送信の節', '`code-reviewer`')
  })
})
