// #62 R1（Claude の pre-bash を dispatch.sh 経由で実際に起動する結合テスト）
// 期待値は issue #62 の本文（R1・用語・失敗・例外のとき）だけから決めている。
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { R1_CASES, cleanupTmp, dispatch, noJqPath, plainRepo, show } from './helpers/commit-guard.mjs'

cleanupTmp()
const repo = plainRepo()

describe('#62 R1 コミットのコマンドを止める（Claude pre-bash）', () => {
  for (const [command, expected, group] of R1_CASES) {
    it(`#62 R1 ${group}: ${show(command)} → ${expected === 'deny' ? '止める' : '通す'}`, () => {
      const r = dispatch('claude', command, repo)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.decision, expected, r.reason)
    })
  }

  it('#62 R1 空のコマンドは通す', () => {
    assert.equal(dispatch('claude', '', repo).decision, 'allow')
  })
  it('#62 R1 command が無いペイロードは通す', () => {
    assert.equal(dispatch('claude', undefined, repo).decision, 'allow')
  })
  it('#62 R1 command が文字列でない（数値）ときは通す', () => {
    assert.equal(dispatch('claude', 123, repo).decision, 'allow')
  })
  it('#62 R1 jq が無い環境は今までどおりフェイルオープン（止めるはずの入力でも通す）', () => {
    const r = dispatch('claude', 'git commit -m x', repo, { path: noJqPath() })
    assert.equal(r.decision, 'allow')
  })
})
