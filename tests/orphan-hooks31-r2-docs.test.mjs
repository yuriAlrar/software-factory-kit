// #31 R2: docs/onboarding.md（移行ガイド）に、参照を外したあとの旧フックの整理手順が書かれている。
// 期待値は issue #31 の本文（R2）から決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const onboarding = fs.readFileSync(path.join(KIT_ROOT, 'docs/onboarding.md'), 'utf8')

/** 「## 4. 既存ハーネスからの移行チェックリスト」の節 */
function migrationSection() {
  const start = onboarding.indexOf('## 4. 既存ハーネスからの移行チェックリスト')
  assert.ok(start >= 0, '移行チェックリストの節があること')
  const next = onboarding.indexOf('\n## ', start + 1)
  return onboarding.slice(start, next < 0 ? undefined : next)
}

describe('#31 R2 移行ガイドの旧フックの整理手順', () => {
  it('#31 R2: 移行チェックリストに、参照を外したあとの旧フックの整理の手順がある', () => {
    const sec = migrationSection()
    assert.match(sec, /参照を外したあとの旧フックの整理/)
  })

  it('#31 R2: 手順が、3 つの旧フックの置き場（.claude/hooks・.agents/hooks・.githooks）を扱う', () => {
    const sec = migrationSection()
    const i = sec.indexOf('参照を外したあとの旧フックの整理')
    const part = sec.slice(i)
    for (const p of ['.claude/hooks/*.sh', '.agents/hooks/*.sh', '.githooks/']) assert.ok(part.includes(p), `${p} に触れていること`)
  })

  it('#31 R2: 手順が、doctor で見つけ、git rm -r で消し、もう一度 doctor で確かめる流れになっている', () => {
    const sec = migrationSection()
    const part = sec.slice(sec.indexOf('参照を外したあとの旧フックの整理'))
    const iDoctor = part.indexOf('./.sfk/sfk doctor')
    const iRm = part.indexOf('git rm -r')
    const iAgain = part.indexOf('もう一度 `./.sfk/sfk doctor`')
    assert.ok(iDoctor >= 0 && iRm > iDoctor && iAgain > iRm, part)
  })

  it('#31 R2 対象外: sfk update が旧フックを自動では消さないことを書いている', () => {
    const part = migrationSection()
    assert.match(part, /sfk update` は[^\n]*消しません/)
  })
})
