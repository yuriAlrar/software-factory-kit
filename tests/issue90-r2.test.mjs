// #90 R2 テストに mktemp の包みが無い（同期のテストは本物の mktemp を使う）。
// 期待値は issue #90 の本文（R2・受け入れ条件「テストに mktemp の包みが無い」）だけから決めている。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { toolsDir } from './helpers/shim94.mjs'
import { KIT_ROOT, cleanup } from './helpers/version.mjs'
import { makeNet } from './helpers/version-sync.mjs'

after(cleanup)

const SELF = /issue90-/

function testFiles(dir = path.join(KIT_ROOT, 'tests')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return testFiles(p)
    return e.name.endsWith('.mjs') && !SELF.test(e.name) ? [p] : []
  })
}

describe('#90 R2 テストの mktemp の包みを外す', () => {
  it('#90 R2: テストの共通部・テストに、偽の mktemp を作る・置き換える記述が無い', () => {
    const hits = []
    for (const f of testFiles()) {
      const lines = fs.readFileSync(f, 'utf8').split('\n')
      lines.forEach((l, i) => {
        // 偽の mktemp の本体・本物の場所の受け渡し・PATH 上に mktemp という名前のファイルを置く記述
        if (/MKTEMP/.test(l) || /['"`](bin\/)?mktemp['"`]\s*\)/.test(l)) hits.push(`${path.relative(KIT_ROOT, f)}:${i + 1}: ${l.trim()}`)
      })
    }
    assert.deepEqual(hits, [], hits.join('\n'))
  })

  it('#90 R2: 偽の取得元（makeNet）の PATH に mktemp が無く、同期は本物の mktemp を使う', () => {
    const net = makeNet()
    assert.equal(fs.existsSync(path.join(net.dir, 'bin/mktemp')), false)
    const env = net.env()
    const found = execFileSync('bash', ['-c', 'command -v mktemp'], { encoding: 'utf8', env: { ...process.env, PATH: env.PATH } }).trim()
    const real = execFileSync('bash', ['-c', 'command -v mktemp'], { encoding: 'utf8' }).trim()
    assert.equal(fs.realpathSync(found), fs.realpathSync(real))
    assert.equal(Object.keys(env).some((k) => /MKTEMP/.test(k)), false)
  })

  it('#90 R2: 道具だけの PATH（toolsDir）の mktemp も本物', () => {
    const dir = toolsDir()
    const real = execFileSync('bash', ['-c', 'command -v mktemp'], { encoding: 'utf8' }).trim()
    assert.equal(fs.realpathSync(path.join(dir, 'mktemp')), fs.realpathSync(real))
  })
})
