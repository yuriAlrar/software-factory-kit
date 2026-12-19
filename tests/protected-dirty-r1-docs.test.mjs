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
  const doctorAt = sec.indexOf('.sfk/sfk doctor', branchAt)

  it('#88 R1 ブランチ作成コマンドのあとに、保護パスの差分を .sfk/sfk doctor で確かめる手順がある', () => {
    assert.ok(branchAt >= 0)
    assert.ok(doctorAt > branchAt, 'doctor の確かめはブランチ作成のあと')
    assert.match(sec.slice(doctorAt - 200, doctorAt + 200), /保護パス/)
  })

  it('#88 R1 git status --short -- <パス> は例として 1〜2 個だけ。並べたパスは既定の保護パスにある', () => {
    const at = sec.indexOf('git status --short --', branchAt)
    assert.ok(at > branchAt)
    const m = sec.slice(at).match(/^git status --short -- ([^`]*)`/)
    assert.ok(m, sec.slice(at, at + 120))
    const paths = m[1].trim().split(/\s+/)
    assert.ok(paths.length >= 1 && paths.length <= 2, m[1])
    for (const p of paths) assert.ok(defaults.includes(p.replace(/\/$/, '')), `${p} は既定の保護パスにない`)
  })

  it('#88 R1 一覧の出し方は .sfk/sfk status、doctor は policy.protectedPaths の追加分も確かめると書く', () => {
    const after = sec.slice(branchAt)
    assert.match(after, /\.sfk\/sfk status/)
    assert.match(after, /policy\.protectedPaths/)
  })

  it('#88 R1 差分が出たら人に伝え、同期の取り込みとしてコミットするか起点の版に戻すかを決めてもらう', () => {
    const after = sec.slice(branchAt)
    assert.match(after, /人に伝え/)
    assert.match(after, /同期の取り込み/)
    assert.match(after, /起点の版に戻す/)
  })
})

describe('#88 R1 agy-adapter.md', () => {
  const sec = section(agyAdapter)
  it('#88 R1 ブランチを切ったあとの保護パスの確かめと、人に決めてもらう 2 択がある', () => {
    const at = sec.indexOf('.sfk/sfk doctor')
    assert.ok(at > sec.indexOf('feature/issue<N>'))
    const after = sec.slice(at)
    assert.match(after, /人に伝え/)
    assert.match(after, /同期の取り込み/)
    assert.match(after, /起点の版に戻す/)
  })
})
