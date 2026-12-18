// #60: テスト計画の段階と、実装・テストの並列化がハーネス文書に書かれていることを確かめる。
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

describe('#60 R1 unit-tester はテストを書く前にテスト計画だけを出す', () => {
  it('計画の段階があり、その段階ではテストを書かない', () => {
    assert.match(unitTester, /## テスト計画を出す/)
    assert.match(unitTester, /テストコードを書かない/)
  })

  it('計画に R1 の項目がすべて含まれる', () => {
    for (const item of [
      '要件ごとの観点とケースの一覧',
      '単体か結合かの区別と、それぞれの件数',
      '重い準備',
      '想定する実行時間',
      '単体テストの対象外とする要件と、その確かめ方',
      '並列化の計画',
      '一番重い単位',
    ]) {
      assert.ok(unitTester.includes(item), `unit-tester.md に「${item}」がない`)
    }
  })
})

describe('#60 R2 計画は仕様だけから作り、実装と並行して作る', () => {
  it('unit-tester は計画の段階で実装を読まない', () => {
    assert.match(unitTester, /実装のコード・差分・ブランチは読まない/)
  })

  it('process.md の手順 2 で実装とテスト計画を並行して進める', () => {
    assert.match(processMd, /2\. \*\*実装とテスト計画\*\*（並行して進める）/)
  })
})

describe('#60 R3 計画の置き場所は issue の 1 つのコメントで、同じコメントを更新する', () => {
  it('unit-tester に置き場所と更新の手段が書かれている', () => {
    assert.ok(unitTester.includes('`## テスト計画` で始まる 1 つのコメント'))
    assert.ok(unitTester.includes('issue 本文は仕様担当のものなので書かない'))
    assert.match(unitTester, /gh api -X PATCH repos\/\{owner\}\/\{repo\}\/issues\/comments\/<ID>/)
  })
})

describe('#60 R4・R5 メインが計画を確かめ、承認を待つかを作業ごとに決める', () => {
  it('process.md に確認・判断・1 行の伝え方・目安・例文がある', () => {
    for (const text of [
      '**計画を確かめる**',
      '**ユーザーの承認を待つかを決める**',
      'ユーザーの指定があればそれに従う',
      '1 行で伝えます',
      '計算・判定ロジックの変更',
      '文言の直しなので、計画だけ示してテストを始めます',
    ]) {
      assert.ok(processMd.includes(text), `process.md に「${text}」がない`)
    }
  })

  it('承認を待たないときも計画を issue のコメントに残す（R5）', () => {
    assert.ok(processMd.includes('どちらのときも、計画は issue のコメントに残します'))
  })
})

describe('#60 R6 手順と担当の定義に計画の段階が書かれている', () => {
  it('役割分担の表に unit-tester のテスト計画がある', () => {
    assert.match(processMd, /\| テスト \| `unit-tester` \| テスト計画/)
  })

  it('AGY の読み替えも計画の段階に合っている', () => {
    assert.ok(agyAdapter.includes('テスト計画'))
    assert.ok(agyAdapter.includes('並列'))
  })
})

describe('#60 R7 計画と実際の差分を報告し、コメントも更新する', () => {
  it('unit-tester の報告の形に計画との差分がある', () => {
    assert.ok(unitTester.includes('計画との差分'))
    assert.ok(processMd.includes('計画のコメントも更新します'))
  })
})

describe('#60 R8 実装の計画にも並列化を入れる', () => {
  it('process.md で要件を独立／順番が要るに分け、implementer を並列に動かし、直列なら理由を残す', () => {
    assert.ok(processMd.includes('「互いに独立していて同時に進められるもの」と「順番が要るもの」に分けます'))
    assert.ok(processMd.includes('`implementer` を複数並列に動かします'))
    assert.ok(processMd.includes('直列にするときは、理由を 1 行'))
  })

  it('implementer は受け持つファイルの外を直さない', () => {
    assert.ok(implementer.includes('複数の実装担当が並列に受け持つ'))
    assert.ok(implementer.includes('その外のファイルを変更しない'))
  })
})

describe('#60 R9 テストは並列に流れる構成で書く', () => {
  it('unit-tester にファイルを分ける・状態を共有しない・細かい分岐は単体で、が書かれている', () => {
    assert.ok(unitTester.includes('**並列に流れる構成で書く**'))
    assert.ok(unitTester.includes('ファイルを分ける'))
    assert.ok(unitTester.includes('状態（一時ディレクトリ・環境変数・ポートなど）を共有せず'))
    assert.ok(unitTester.includes('結合テストは代表ケースに絞る'))
  })
})

describe('#60 R10 code-reviewer の観点に並列化の余地がある', () => {
  it('並列にできるのにしていないものは「推奨」以上で指摘する', () => {
    assert.match(codeReviewer, /### 並列化の余地/)
    assert.ok(codeReviewer.includes('並列にできるのにしていないものは「推奨」以上で指摘する'))
  })
})
