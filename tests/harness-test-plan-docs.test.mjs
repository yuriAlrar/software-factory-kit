// #60: テスト計画の段階と、実装・テストの並列化がハーネス文書に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・コマンド・担当名）だけを固定し、
// 否定・条件は「その語を含む文に否定語があるか」程度にゆるく見る。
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
const codeReviewer = read('harness/agents/code-reviewer.md')
const processMd = read('harness/rules/process.md')
const agyAdapter = read('harness/rules/agy-adapter.md')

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

const NEGATION = /ない|ず[にへ、。）]|禁止/

function assertNegatedSentence(text, ...words) {
  const hits = sentences(text, ...words)
  assert.ok(hits.length > 0, `「${words.join('・')}」を含む文がない`)
  assert.ok(
    hits.some((s) => NEGATION.test(s)),
    `「${words.join('・')}」を含む文に否定がない: ${hits.join(' / ')}`,
  )
}

describe('#60 R1 unit-tester はテストを書く前にテスト計画だけを出す', () => {
  const plan = section(unitTester, '## テスト計画を出す')

  it('計画の節で、テストコードを書かないことが書かれている', () => {
    assertNegatedSentence(plan, 'テストコード')
  })

  it('計画の節に R1 の項目がすべて含まれる', () => {
    for (const item of ['要件ごと', '単体', '結合', '件数', '重い準備', '実行時間', '対象外', '並列化の計画', '一番重い']) {
      assert.ok(plan.includes(item), `計画の節に「${item}」がない`)
    }
  })
})

describe('#60 R2 計画は仕様だけから作り、実装と並行して作る', () => {
  it('unit-tester は計画の段階で実装を読まない', () => {
    assertNegatedSentence(section(unitTester, '## テスト計画を出す'), '実装', '読')
  })

  it('process.md の手順 2 で implementer と unit-tester のテスト計画を並行して進める', () => {
    const s2 = step(2)
    for (const word of ['`implementer`', '`unit-tester`', 'テスト計画', '並行']) {
      assert.ok(s2.includes(word), `手順 2 に「${word}」がない`)
    }
  })
})

describe('#60 R3 計画の置き場所は issue の 1 つのコメントで、同じコメントを更新する', () => {
  const plan = section(unitTester, '## テスト計画を出す')

  it('unit-tester に置き場所と更新の手段が書かれている', () => {
    assert.ok(plan.includes('`## テスト計画`'))
    assert.ok(plan.includes('gh issue comment'))
    assert.match(plan, /gh api -X PATCH repos\/\{owner\}\/\{repo\}\/issues\/comments\//)
    assertNegatedSentence(plan, 'issue 本文')
  })

  it('同じ gh アカウントの別のコメントを上書きしうる --edit-last を使わない', () => {
    assert.ok(!unitTester.includes('--edit-last'))
  })
})

describe('#60 R4・R5 メインが計画を確かめ、承認を待つかを作業ごとに決める', () => {
  it('手順 3 の中で「計画を確かめる → 承認を待つかを決める → テストを書かせる」の順に現れる', () => {
    const s3 = step(3)
    const order = ['計画を確かめる', '承認を待つか', 'テストを書かせる'].map((w) => s3.indexOf(w))
    assert.ok(order.every((i) => i >= 0), `手順 3 に欠けている段がある: ${order}`)
    assert.ok(order[0] < order[1] && order[1] < order[2], `手順 3 の順が違う: ${order}`)
  })

  it('手順 3 にユーザーの指定・1 行で伝えること・承認を待たないときがある', () => {
    const s3 = step(3)
    assert.ok(s3.includes('ユーザーの指定'))
    assert.ok(s3.includes('1 行'))
    assertNegatedSentence(s3, '承認', 'テスト')
  })

  it('承認を待たないときも計画を issue のコメントに残す（R5）', () => {
    assert.ok(sentences(step(3), '計画', 'コメント', '残').length > 0)
  })
})

describe('#60 R6 手順と担当の定義に計画の段階が書かれている', () => {
  it('役割分担の表に unit-tester のテスト計画がある', () => {
    assert.match(processMd, /\| `unit-tester` \|[^\n]*テスト計画/)
  })

  it('AGY の読み替えも計画の段階に合っている', () => {
    assert.ok(agyAdapter.includes('テスト計画'))
    assert.ok(agyAdapter.includes('並列'))
  })
})

describe('#60 R7 計画と実際の差分を報告し、コメントも更新する', () => {
  it('unit-tester と process.md に計画との差分と、コメントの更新がある', () => {
    assert.ok(unitTester.includes('計画との差分'))
    assert.ok(sentences(step(3), '計画', 'コメント', '更新').length > 0)
  })
})

describe('#60 R8 実装の計画にも並列化を入れる', () => {
  it('process.md の手順 2 で implementer を並列に動かし、直列なら理由を残す', () => {
    const s2 = step(2)
    assert.ok(sentences(s2, '`implementer`', '並列').length > 0)
    assert.ok(sentences(s2, '直列', '理由').length > 0)
  })

  it('implementer は受け持ち範囲の外を直さない', () => {
    assertNegatedSentence(implementer, '範囲の外')
  })
})

describe('#60 R9 テストは並列に流れる構成で書く', () => {
  it('unit-tester にファイルを分ける・状態を共有しない・結合は代表ケースに絞る、が書かれている', () => {
    assert.ok(unitTester.includes('**並列に流れる構成で書く**'))
    assert.ok(sentences(unitTester, '並列', '分け').length > 0)
    assertNegatedSentence(unitTester, '状態', '共有')
    assert.ok(sentences(unitTester, '結合', '代表').length > 0)
  })
})

describe('#60 R10 code-reviewer の観点に並列化の余地がある', () => {
  it('並列にできるのにしていないものは「推奨」以上で指摘する', () => {
    const sec = section(codeReviewer, '### 並列化の余地')
    assert.ok(sentences(sec, '並列', '「推奨」').length > 0)
  })
})
