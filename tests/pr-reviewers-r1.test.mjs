// #41 R1 review-requester.md: PR を作ったあとに reviewers を足す手順。置き換えの効かない語（コマンド・節の名前）と順序だけで確かめる。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const RR = fs.readFileSync(path.join(KIT_ROOT, 'harness/agents/review-requester.md'), 'utf8')
const AGY = fs.readFileSync(path.join(KIT_ROOT, 'harness/rules/agy-adapter.md'), 'utf8')

/** 見出しに heading を含む節の本文 */
function section(text, heading) {
  const ls = text.split('\n')
  const i = ls.findIndex((l) => /^#{1,6}\s/.test(l) && l.includes(heading))
  if (i < 0) return ''
  const level = ls[i].match(/^#+/)[0].length
  const out = []
  for (let j = i + 1; j < ls.length; j++) {
    const m = ls[j].match(/^(#{1,6})\s/)
    if (m && m[1].length <= level) break
    out.push(ls[j])
  }
  return out.join('\n')
}

const REV = section(RR, 'レビュワーの足し方')

describe('#41 R1 review-requester.md: PR を作ったあとにレビュワーを足す', () => {
  it('#41 R1: 「レビュワーの足し方」の節があり、gh pr edit --add-reviewer を使う', () => {
    assert.notEqual(REV, '')
    assert.match(REV, /gh pr edit <PR 番号> --add-reviewer <login>/)
  })

  it('#41 R1: 手順の中で、gh pr create のあとにその節を参照する', () => {
    const steps = section(RR, '手順')
    const create = steps.indexOf('gh pr create --base')
    const ref = steps.indexOf('「レビュワーの足し方」')
    assert.ok(create >= 0, 'gh pr create の行が無い')
    assert.ok(ref > create, 'gh pr create のあとに「レビュワーの足し方」を参照していない')
  })

  it('#41 R1: オーナーが組織（Organization）のときは足さず、報告する', () => {
    const line = REV.split('\n').find((l) => l.includes('Organization'))
    assert.ok(line, 'Organization を判定する行が無い')
    assert.match(line, /gh api users\/<login> --jq \.type/)
    assert.match(line, /足さない/)
    assert.match(line, /報告/)
  })

  it('#41 R1: 報告の形に、足したレビュワーを書く項目がある', () => {
    assert.match(section(RR, '報告の形'), /レビュワー/)
  })

  it('#41 R1: agy-adapter.md も --add-reviewer の手順にそろえている', () => {
    assert.match(AGY, /--add-reviewer/)
    assert.match(AGY, /レビュワーの足し方/)
  })
})
