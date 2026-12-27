// #135 R3 process.md の「テストを流す時機」に、マージのコミットでの扱いを書く。
// 期待値は issue #135 の本文（R3）だけから決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT } from './helpers/merge135.mjs'

function section(file, heading) {
  const text = fs.readFileSync(path.join(KIT_ROOT, file), 'utf8')
  const start = text.indexOf(`## ${heading}`)
  assert.notEqual(start, -1, `${file} に「${heading}」の節がある`)
  const rest = text.slice(start + heading.length + 3)
  const end = rest.search(/^## /m)
  return end === -1 ? rest : rest.slice(0, end)
}

describe('#135 R3 テストを流す時機にマージのコミットの扱いがある', () => {
  it('#135 R3: ぶつかりを直したマージでは全件テストを流し、ぶつかりの無いマージでは流さず 1 行出すことが書いてある', () => {
    const s = section('harness/rules/process.md', 'テストを流す時機')
    assert.match(s, /マージのコミット/)
    assert.match(s, /ぶつかりを直したマージ[^\n]*全件テストを流/)
    assert.match(s, /ぶつかりの無いマージ[^\n]*流さず/)
    assert.match(s, /マージのコミットなので、全件テストは流していません/)
  })
})
