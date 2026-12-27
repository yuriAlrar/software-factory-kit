// #131: 並列に動く担当の一時ファイルを、担当ごとの一時フォルダに置かせることが
// 担当の定義とスキルの例に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、決まった語（見出し・コマンド）だけを固定し、節の範囲を絞って見る。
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

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

const NEGATION = /ない|ず[にへ、。）]|禁止/

const ROLES = ['implementer', 'unit-tester', 'code-reviewer']

describe('#131 R1 担当の一時ファイルは mktemp -d で作った自分だけのフォルダに置く', () => {
  for (const role of ROLES) {
    const tmp = section(read(`harness/agents/${role}.md`), '## 一時ファイル')

    it(`${role} の「一時ファイル」の節に mktemp -d "$TMPDIR/${role}.XXXXXX" がある`, () => {
      assert.ok(tmp.includes(`mktemp -d "$TMPDIR/${role}.XXXXXX"`), `${role} に mktemp -d の例がない`)
      assert.ok(sentences(tmp, '自分だけのフォルダ').length > 0, `${role} に「自分だけのフォルダ」がない`)
    })

    it(`${role} で、$TMPDIR の直下に決まった名前で置かないことが書かれている`, () => {
      const hits = sentences(tmp, '直下', '決まった名前')
      assert.ok(hits.some((s) => NEGATION.test(s)), `${role} に「直下に決まった名前で置かない」がない`)
    })
  }

  it('unit-tester の計画の段階の一時ファイルも、自分だけのフォルダに置く', () => {
    const plan = section(read('harness/agents/unit-tester.md'), '## テスト計画を出す')
    assert.ok(sentences(plan, '一時ファイル', '自分だけのフォルダ').length > 0)
  })
})

describe('#131 R2 フォルダのパスは作ったときに控え、次のコマンドでも使う', () => {
  for (const role of ROLES) {
    it(`${role} に、パスを控えて次のコマンドで使うことと、その理由が書かれている`, () => {
      const tmp = section(read(`harness/agents/${role}.md`), '## 一時ファイル')
      assert.ok(sentences(tmp, 'パス', '控え', '次のコマンド').length > 0, `${role} にパスを控える決まりがない`)
      assert.ok(sentences(tmp, 'シェルの変数', '残らない').length > 0, `${role} に理由（シェルの変数が残らない）がない`)
    })
  }

  it('スキル harness-issues にも、パスを控えて次のコマンドで使うことが書かれている', () => {
    const skill = read('harness/skills/harness-issues/SKILL.md')
    assert.ok(sentences(skill, '控え', '次のコマンド').length > 0)
  })
})

describe('#131 R3 スキルと資料の例を同じ形にそろえる', () => {
  // $TMPDIR の直下のファイル名を拾う。番号入り（<N>）と mktemp の雛形（.XXXXXX）は許す。
  // 「置かない」と書いた文の悪い例は数えない。
  function fixedNames(text) {
    const found = []
    for (const line of text.split(/[。\n]/)) {
      if (/置かない/.test(line)) continue
      for (const m of line.matchAll(/\$TMPDIR\/([^"`\s)）]+)/g)) {
        const name = m[1]
        if (name.includes('<N>') || name.endsWith('.XXXXXX')) continue
        found.push(name)
      }
    }
    return found
  }

  const files = [
    'harness/agents/implementer.md',
    'harness/agents/unit-tester.md',
    'harness/agents/code-reviewer.md',
    'harness/agents/spec-writer.md',
    'harness/agents/review-requester.md',
    'harness/skills/harness-issues/SKILL.md',
    'templates/docs/agents/issue-tracker.md',
  ]

  for (const rel of files) {
    it(`${rel} に $TMPDIR の直下の決まった名前（番号の入らないもの）が無い`, () => {
      assert.deepEqual(fixedNames(read(rel)), [], `${rel} に決まった名前が残っている`)
    })
  }

  it('スキル harness-issues は mktemp -d で自分だけのフォルダを作る', () => {
    const skill = read('harness/skills/harness-issues/SKILL.md')
    assert.ok(skill.includes('mktemp -d "$TMPDIR/harness-issues.XXXXXX"'))
  })
})
