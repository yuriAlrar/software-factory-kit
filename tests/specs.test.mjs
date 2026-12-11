import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildSpecChanges,
  judgePrSpecSection,
  judgeRequirementCollisions,
  judgeSpecIndexTexts,
  nextRequirementNumber,
  parseRequirementPath,
  requirementTitle,
} from '../scripts/policy/specs.mjs'

describe('policy/specs.mjs', () => {
  it('既定およびカスタム specsDir の要件パスを解析できる', () => {
    assert.deepEqual(parseRequirementPath('docs/specs/core-api/R12.md'), { spec: 'core-api', number: 12 })
    assert.deepEqual(parseRequirementPath('_doc/specs/auth/R3.md', '_doc/specs/'), { spec: 'auth', number: 3 })
    assert.equal(parseRequirementPath('docs/specs/core-api.md'), null)
    assert.equal(requirementTitle('# R12 認証トークン\n本文'), '認証トークン')
  })

  it('buildSpecChanges は保守対象仕様書の変更一覧を生成し、未設定時は空を返す', () => {
    const empty = buildSpecChanges([{ status: 'A', file: 'docs/specs/foo/R1.md', title: '新規' }], [])
    assert.equal(empty, '')

    const md = buildSpecChanges(
      [
        { status: 'A', file: 'docs/specs/core-api/R5.md', title: '追加要件' },
        { status: 'M', file: 'docs/specs/core-api/R2.md', title: '変更要件' },
        { status: 'M', file: 'docs/specs/core-api.md' },
      ],
      ['core-api'],
    )
    assert.match(md, /## 仕様の変更点/)
    assert.match(md, /- 変える: core-api R2 変更要件/)
    assert.match(md, /- 足す: core-api R5 追加要件/)
    assert.match(md, /目次・付属のファイル: core-api\.md/)

    assert.equal(judgePrSpecSection(md, '本文\n## 仕様の変更点\n- ...'), null)
    assert.notEqual(judgePrSpecSection(md, '本文のみ'), null)
  })

  it('次要件番号・衝突判定・目次更新日チェックが機能する', () => {
    const next = nextRequirementNumber('core-api', [
      ['docs/specs/core-api/R1.md', 'docs/specs/core-api/R4.md'],
      ['docs/specs/core-api/R7.md'],
    ])
    assert.equal(next, 8)

    const collisions = judgeRequirementCollisions(
      ['docs/specs/core-api/R7.md'],
      file => file === 'docs/specs/core-api/R7.md',
      'origin/main',
    )
    assert.equal(collisions.length, 1)

    const badIndex = judgeSpecIndexTexts([{ file: 'docs/specs/core-api.md', text: '# 目次\n- 更新日: 2026-12-11\n' }])
    assert.equal(badIndex.length, 1)

    const okIndex = judgeSpecIndexTexts([{ file: 'docs/specs/core-api.md', text: '# 目次\n- R1\n' }])
    assert.equal(okIndex.length, 0)
  })
})
