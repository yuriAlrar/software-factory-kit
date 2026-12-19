// #3 R1: nuxt プリセットの preCommitTest・test は、1 回だけ流すコマンド（npx --no vitest run）を既定にする
//        （--no: vitest が入っていない PJ で npx が入れてよいかを聞いて止まる・黙って最新版を入れることを防ぐ）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT } from './helpers/preset-init.mjs'

const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/presets/nuxt.json'), 'utf8'))

describe('#3 R1 nuxt プリセットの全件テストは 1 回だけ流す', () => {
  it('test が npx --no vitest run', () => {
    assert.equal(preset.commands.test, 'npx --no vitest run')
  })

  it('preCommitTest が npx --no vitest run', () => {
    assert.equal(preset.commands.preCommitTest, 'npx --no vitest run')
  })

  it('監視モードに入る形（npm test・引数なしの vitest）を使わない', () => {
    for (const key of ['test', 'preCommitTest']) {
      assert.doesNotMatch(preset.commands[key], /^npm (run )?test\b/)
      assert.doesNotMatch(preset.commands[key], /vitest\s*$/)
    }
  })
})
