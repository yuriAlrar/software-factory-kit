// #88 R1 ブランチを切ったあと、保護パスに差分が残っていないかを確かめる手順（正本と AGY 向け資料）。
// 期待値は issue #88 の本文の R1 から決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT } from './helpers/version.mjs'

const read = rel => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')
const processMd = read('harness/rules/process.md')
const agyAdapter = read('harness/rules/agy-adapter.md')
const commonSh = read('harness/hooks/lib/common.sh')

// common.sh の sfk_default_protected_paths の一覧（末尾 / を外した形）
const defaults = commonSh
  .match(/sfk_default_protected_paths\(\) \{\n\s*cat <<'EOF'\n([\s\S]*?)\nEOF/)[1]
  .split('\n')
  .map(l => l.trim().replace(/\/$/, ''))
  .filter(Boolean)

// 「issue 駆動とブランチ・コミット」の節（次の ## の手前まで）
function section(md) {
  const start = md.indexOf('## issue 駆動とブランチ・コミット')
  assert.ok(start >= 0)
  const end = md.indexOf('\n## ', start + 3)
  return md.slice(start, end < 0 ? undefined : end)
}

describe('#88 R1 process.md', () => {
  const sec = section(processMd)
  const branchAt = sec.indexOf('git switch -c feature/issue<N> --no-track <git.branchFrom>')
  const statusAt = sec.indexOf('git status --short --')

  it('#88 R1 ブランチ作成コマンドのあとに git status --short -- <保護パス> の手順がある', () => {
    assert.ok(branchAt >= 0)
    assert.ok(statusAt > branchAt, 'git status はブランチ作成のあと')
  })

  it('#88 R1 git status に並べたパスは、どれも既定の保護パスの一覧にある', () => {
    const line = sec.slice(statusAt).split('\n')[0]
    const paths = line.replace(/^.*git status --short --\s*/, '').trim().split(/\s+/)
    assert.ok(paths.length >= 5, line)
    for (const p of paths) assert.ok(defaults.includes(p.replace(/\/$/, '')), `${p} は既定の保護パスにない`)
    for (const must of ['.claude/settings.json', '.sfk/sync.sh']) assert.ok(paths.includes(must), `${must} が無い`)
  })

  it('#88 R1 残っていたら人に伝え、同期の取り込みとしてコミットするか起点の版に戻すかを決めてもらう', () => {
    const after = sec.slice(statusAt)
    assert.match(after, /人に伝え/)
    assert.match(after, /同期の取り込み/)
    assert.match(after, /起点の版に戻す/)
  })

  it('#88 R1 policy.protectedPaths の追加分も含めた確かめ方（sfk doctor）に触れている', () => {
    const after = sec.slice(statusAt)
    assert.match(after, /policy\.protectedPaths/)
    assert.match(after, /\.sfk\/sfk doctor/)
  })
})

describe('#88 R1 agy-adapter.md', () => {
  const sec = section(agyAdapter)
  it('#88 R1 ブランチを切ったあとの保護パスの確かめと、人に決めてもらう 2 択がある', () => {
    const at = sec.indexOf('git status --short --')
    assert.ok(at > sec.indexOf('feature/issue<N>'))
    const after = sec.slice(at)
    assert.match(after, /人に伝え/)
    assert.match(after, /同期の取り込み/)
    assert.match(after, /起点の版に戻す/)
  })
})
