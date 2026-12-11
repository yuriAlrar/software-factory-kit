import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildSidebar, buildToc, buildTopPage, parseItems, repoSlugOf, resolveUnion } from '../scripts/review-knowledge.mjs'

describe('review-knowledge.mjs', () => {
  it('HTTPS / SSH リモート URL からプロジェクトごとの安全なスラッグを生成する', () => {
    assert.equal(repoSlugOf('https://github.com/org/my-app.git', 'fallback'), 'org-my-app')
    assert.equal(repoSlugOf('git@github.com:org/Verdana-api.git', 'fallback'), 'org-Verdana-api')
    assert.equal(repoSlugOf(null, 'local-repo'), 'local-repo')
  })

  it('項目をパースしトップページとサイドバーを生成する', () => {
    const items = parseItems('### GN-001\n**エラーを握りつぶさない**\n\n本文\n\n### GN-002\n**`any` を使わない**\n')
    assert.deepEqual(items, [
      { id: 'GN-001', title: 'エラーを握りつぶさない' },
      { id: 'GN-002', title: '`any` を使わない' },
    ])
    const sections = [{ key: 'general', title: '一般的なコーディング規則', items }]
    assert.match(buildToc(sections), /GN-001/)
    assert.match(buildTopPage(sections), /目次（2 項目）/)
    assert.match(buildSidebar(sections), /Review-knowledge-general#gn-001/)
  })

  it('history 衝突を両方残す形で解消する', () => {
    const text = 'line0\n<<<<<<< HEAD\n- A\n=======\n- B\n>>>>>>> origin/master\nline1'
    assert.equal(resolveUnion(text), 'line0\n- A\n- B\nline1')
  })
})
