// #31 R2: docs/onboarding.md（移行ガイド）に、参照を外したあとの旧フックの整理手順が書かれている。
// 期待値は issue #31 の本文（R2）から決めている。文の言い回しではなく、言い換えの効かない語（パス・コマンド）と、その順序で確かめる。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const onboarding = fs.readFileSync(path.join(KIT_ROOT, 'docs/onboarding.md'), 'utf8')

/** 「## 4.」の移行チェックリストの節の中の、「参照を外したあとの旧フックの整理」の小節（次のチェックリストの項目「N. **」の手前まで） */
function migrationSection() {
  const m = onboarding.match(/^## 4\. .*$/m)
  assert.ok(m, '## 4. の節があること')
  const next = onboarding.indexOf('\n## ', m.index + 1)
  const sec = onboarding.slice(m.index, next < 0 ? undefined : next)
  const start = sec.indexOf('参照を外したあとの旧フックの整理')
  assert.ok(start >= 0, '旧フックの整理の小節があること')
  const rest = sec.slice(start)
  const endM = rest.match(/\n\d+\. \*\*/)
  return endM ? rest.slice(0, endM.index) : rest
}

/** text の中で、word を含む文（前の「。」の後ろから、次の「。」まで）をすべて返す */
function sentencesWith(text, word) {
  const out = []
  let i = text.indexOf(word)
  while (i >= 0) {
    const from = text.lastIndexOf('。', i) + 1
    const to = text.indexOf('。', i)
    out.push(text.slice(from, to < 0 ? undefined : to + 1))
    i = text.indexOf(word, i + word.length)
  }
  return out
}

/** 節の中で、語を順に探す。見つかった位置の配列を返す（見つからなければ -1 を入れる） */
function positionsInOrder(text, words) {
  const pos = []
  let from = 0
  for (const w of words) {
    const i = text.indexOf(w, from)
    pos.push(i)
    if (i < 0) break
    from = i + w.length
  }
  return pos
}

describe('#31 R2 移行ガイドの旧フックの整理手順', () => {
  it('#31 R2: 移行の節に、3 つの旧フックの置き場が、doctor → git rm -r → もう一度 doctor の順の手順とともに書かれている', () => {
    const sec = migrationSection()
    // doctor で見つける → 3 つの置き場 → git rm -r で消す → もう一度 doctor、の順に並んでいること
    const words = [
      './.sfk/sfk doctor',
      '.claude/hooks/*.sh',
      '.agents/hooks/*.sh',
      '.githooks/',
      'git rm -r --',
      './.sfk/sfk doctor',
    ]
    const pos = positionsInOrder(sec, words)
    assert.ok(pos.length === words.length && pos.every(p => p >= 0), `順に見つかること: ${JSON.stringify(pos)}`)
  })

  it('#31 R2: 手順が、doctor が見る 4 つの設定ファイルと、確かめる先（package.json・CI）を挙げている', () => {
    const sec = migrationSection()
    for (const w of ['.claude/settings.local.json', '.agents/hooks.json', '.sfk/config.json', 'package.json', 'CI']) assert.ok(sec.includes(w), w)
  })

  it('#31 R2: 案内のコマンドの形（:(literal)）が書かれている', () => {
    assert.ok(migrationSection().includes(":(literal)"))
  })

  it('#31 R2 対象外: ./.sfk/sfk update を含む文の文末の述語が否定（旧フックを自動では消さない）になっている', () => {
    const sents = sentencesWith(migrationSection(), './.sfk/sfk update')
    assert.ok(sents.length > 0, '小節の中に ./.sfk/sfk update があること')
    // 従属節（「消さないよう」など）ではなく、文末の述語（「。」の直前）が否定であること
    const NEG_END = /(?:消しません|消さない|削除しません|削除しない|消すことはしません)(?:です)?。$/
    assert.ok(sents.some(t => NEG_END.test(t.trim())), JSON.stringify(sents))
  })
})
