// #134: implementer・unit-tester が報告の前に git status --short で残り物を確かめ、
// 写しを残す置換コマンドやファイルに書くレポーターを使わない決まりが、担当の定義に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・コマンド・ファイル名の形）だけを固定し、
// 否定は「その語を含む文に否定語があるか」程度にゆるく見る。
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

const unitTester = read('harness/agents/unit-tester.md')
const implementer = read('harness/agents/implementer.md')

// 担当ごとの「報告の前に残り物を確かめる」が入る段と、置換・レポーターの決まりが入る範囲
const agents = {
  implementer: {
    check: numbered(section(implementer, '## 手順'), 4),
    rules: numbered(section(implementer, '## 手順'), 4),
    report: section(implementer, '## 報告の形'),
  },
  'unit-tester': {
    check: numbered(section(unitTester, '## 手順（テストを書く段階）'), 6),
    rules: section(unitTester, '## 手順（テストを書く段階）'),
    report: section(unitTester, '## 報告の形'),
  },
}

for (const [name, { check, rules, report }] of Object.entries(agents)) {
  describe(`#134 R1 ${name} は報告の前に git status --short で残り物を確かめる`, () => {
    it('報告の前の段に、git status --short で未追跡のファイルを見る段がある', () => {
      assert.ok(check.includes('**報告の前に残り物を確かめる**'))
      assert.ok(sentences(check, '`git status --short`', '未追跡').length > 0)
    })

    it('成果物でないもの（ツールの出力・置換やエディタの残り物・一時ファイル）を挙げている', () => {
      const hits = sentences(check, '成果物でないもの')
      assert.ok(hits.length > 0)
      for (const word of ['ツールの出力', '置換', 'エディタ', '一時ファイル', '`*-E`']) {
        assert.ok(hits.some((s) => s.includes(word)), `「${word}」がない`)
      }
    })

    it('自分が作ったと分かるものは消し、分からないものは消さずに報告に書く', () => {
      assert.ok(sentences(check, '自分が作ったと分かるもの', '消す').length > 0)
      assertNegatedSentence(check, '分からないもの', '報告')
    })

    it('報告の形に、消さなかった残り物の項目がある', () => {
      assert.ok(sentences(report, '作ったか分からない', '消さなかった').length > 0)
    })
  })

  describe(`#134 R2 ${name} は写しを残す置換コマンドとファイルに書くレポーターを使わない`, () => {
    it('置換は編集用のツールで行う', () => {
      assert.ok(sentences(rules, '置換', '編集用のツール').length > 0)
    })

    it('写しを残す置換コマンド（sed -i に接尾辞が付く呼び方）を使わない', () => {
      assertNegatedSentence(rules, '写しを残す', '置換コマンド')
      assert.ok(rules.includes('`sed -i`'))
    })

    it('出力をファイルに書くレポーターは使わず、使うなら一時フォルダに出す', () => {
      assertNegatedSentence(rules, 'ファイルに書くレポーター')
      assert.ok(sentences(rules, '一時フォルダ', '`$TMPDIR`').some((s) => s.includes('出力先')))
    })
  })
}
