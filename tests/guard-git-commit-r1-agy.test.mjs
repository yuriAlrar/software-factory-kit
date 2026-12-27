// #62 R1（AGY の pre-command を dispatch.sh 経由で実際に起動する結合テスト）
// 期待値は issue #62 の本文（R1・用語・失敗・例外のとき）だけから決めている。
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { R1_CASES, cleanupTmp, dispatch, noJqPath, plainRepo, show } from './helpers/commit-guard.mjs'

cleanupTmp()
const repo = plainRepo()

describe('#62 R1 コミットのコマンドを止める（AGY pre-command）', () => {
  for (const [command, expected, group] of R1_CASES) {
    it(`#62 R1 ${group}: ${show(command)} → ${expected === 'deny' ? '止める' : '通す'}`, () => {
      const r = dispatch('agy', command, repo)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.decision, expected, r.reason)
    })
  }

  it('#62 R1 空のコマンドは通す', () => {
    assert.equal(dispatch('agy', '', repo).decision, 'allow')
  })
  it('#62 R1 CommandLine が無いペイロードは通す', () => {
    assert.equal(dispatch('agy', undefined, repo).decision, 'allow')
  })
  it('#62 R1 CommandLine が文字列でない（数値）ときは通す', () => {
    assert.equal(dispatch('agy', 123, repo).decision, 'allow')
  })
  it('#62 R1 jq が無い環境は今までどおりフェイルオープン（止めるはずの入力でも通す）', () => {
    const r = dispatch('agy', 'git commit -m x', repo, { path: noJqPath() })
    assert.equal(r.decision, 'allow')
  })
})
