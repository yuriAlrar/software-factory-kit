// #41 R2 足す相手の決め方（git.prReviewers → リポジトリのオーナー）と、設定キー git.prReviewers の 4 か所の一致。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { DEFAULT_CONFIG } from '../scripts/config.mjs'
import { CONFIG_SCHEMA } from '../scripts/doctor-config.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const read = (rel) => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')
const RR = read('harness/agents/review-requester.md')
const TEMPLATES = [
  'templates/sfk/config.json',
  'templates/sfk/presets/nuxt.json',
  'templates/sfk/presets/python.json',
  'templates/sfk/presets/monorepo.json',
]

describe('#41 R2 review-requester.md: 足す相手の決め方', () => {
  it('#41 R2: git.prReviewers を先に見て、無ければ gh repo view のオーナーを使う（この順）', () => {
    const cfg = RR.indexOf('`git.prReviewers`')
    const owner = RR.indexOf('gh repo view --json owner --jq .owner.login')
    assert.ok(cfg >= 0, 'git.prReviewers の記述が無い')
    assert.ok(owner >= 0, 'gh repo view --json owner --jq .owner.login の記述が無い')
    assert.ok(cfg < owner, 'git.prReviewers より先にオーナーを見ている')
  })
})

describe('#41 R2 設定キー git.prReviewers がそろっている', () => {
  it('#41 R2: DEFAULT_CONFIG の既定値は空の配列', () => {
    assert.deepEqual(DEFAULT_CONFIG.git.prReviewers, [])
  })

  it('#41 R2: CONFIG_SCHEMA で string[] として扱う', () => {
    assert.equal(CONFIG_SCHEMA['git.prReviewers'], 'string[]')
  })

  for (const rel of TEMPLATES) {
    it(`#41 R2: ${rel} の git.prReviewers は空の配列`, () => {
      assert.deepEqual(JSON.parse(read(rel)).git.prReviewers, [])
    })
  }

  it('#41 R2: docs/config-reference.md の git の表に prReviewers（string[]・[]）がある', () => {
    const row = read('docs/config-reference.md').split('\n').find((l) => l.startsWith('| `prReviewers` |'))
    assert.ok(row, 'prReviewers の行が無い')
    assert.match(row, /\| `string\[\]` \| `\[\]` \|/)
  })
})
