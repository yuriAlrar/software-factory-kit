import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chooseBase, findUnpushed } from '../scripts/pr-base.mjs'

describe('pr-base.mjs', () => {
  it('積み上げが無いときは指定された defaultBase を返す', () => {
    assert.deepEqual(chooseBase([], 'main'), { base: 'main', candidates: [] })
    assert.deepEqual(chooseBase([], 'staging'), { base: 'staging', candidates: [] })
    assert.deepEqual(chooseBase([], 'dev-x370'), { base: 'dev-x370', candidates: [] })
  })

  it('未マージの積み上げブランチのうち最も近いものを宛先にする', () => {
    const res = chooseBase([
      { name: 'feature/issue10', stacked: true, merged: true, distance: 1 },
      { name: 'feature/issue11', stacked: true, merged: false, distance: 4 },
      { name: 'feature/issue12', stacked: true, merged: false, distance: 2 },
      { name: 'feature/issue13', stacked: false, merged: false, distance: 1 },
    ], 'staging')
    assert.equal(res.base, 'feature/issue12')
    assert.equal(res.candidates.length, 2)
  })

  it('下に積まれた未 push ブランチを検出する', () => {
    const unpushed = findUnpushed([
      { name: 'feature/issue20', stacked: true, merged: false, pushed: false },
      { name: 'feature/issue21', stacked: true, merged: false, pushed: true },
      { name: 'feature/issue22', stacked: true, merged: true, pushed: false },
    ])
    assert.deepEqual(unpushed, ['feature/issue20'])
  })
})
