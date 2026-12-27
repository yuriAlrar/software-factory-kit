// #41 R3 PR を作った本人は静かに飛ばし、--add-reviewer の失敗で PR を失敗にしない。置き換えの効かない語だけで確かめる。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const RR = fs.readFileSync(path.join(KIT_ROOT, 'harness/agents/review-requester.md'), 'utf8')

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

describe('#41 R3 review-requester.md: 本人の除外と失敗の扱い', () => {
  it('#41 R3: gh api user --jq .login と同じ相手は静かに飛ばす', () => {
    const line = REV.split('\n').find((l) => l.includes('gh api user --jq .login'))
    assert.ok(line, 'gh api user --jq .login の行が無い')
    assert.match(line, /静かに飛ばす/)
  })

  it('#41 R3: 本人を除いてから --add-reviewer を流す（この順）', () => {
    const self = REV.indexOf('gh api user --jq .login')
    const add = REV.indexOf('gh pr edit <PR 番号> --add-reviewer')
    assert.ok(self >= 0 && add > self)
  })

  it('#41 R3: --add-reviewer が失敗しても PR は閉じず、報告に 1 行書くだけ', () => {
    const line = REV.split('\n').find((l) => l.includes('失敗') && l.includes('`--add-reviewer`'))
    assert.ok(line, '--add-reviewer の失敗の扱いの行が無い')
    assert.match(line, /閉じない/)
    assert.match(line, /報告/)
  })
})
