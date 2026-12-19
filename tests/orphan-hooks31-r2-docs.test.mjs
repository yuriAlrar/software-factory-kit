// #31 R2: docs/onboarding.md（移行ガイド）に、参照を外したあとの旧フックの整理手順が書かれている。
// 期待値は issue #31 の本文（R2）から決めている。文の言い回しではなく、言い換えの効かない語（パス・コマンド）と、その順序で確かめる。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const onboarding = fs.readFileSync(path.join(KIT_ROOT, 'docs/onboarding.md'), 'utf8')

/** 「## 4.」の移行チェックリストの節（見出しの番号で探し、次の「## 」まで） */
function migrationSection() {
  const m = onboarding.match(/^## 4\. .*$/m)
  assert.ok(m, '## 4. の節があること')
  const start = m.index
  const next = onboarding.indexOf('\n## ', start + 1)
  return onboarding.slice(start, next < 0 ? undefined : next)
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

  it('#31 R2 対象外: 手順の中で ./.sfk/sfk update に触れている（自動では消さないことの説明）', () => {
    const sec = migrationSection()
    const i = sec.indexOf('.githooks/')
    assert.ok(sec.indexOf('./.sfk/sfk update', i) >= 0 || sec.indexOf('`./.sfk/sfk update`') >= 0)
  })
})
