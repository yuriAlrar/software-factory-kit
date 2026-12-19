// #3 R2: nuxt プリセットの testChanged は追加のスクリプトが要らないもの（npx --no vitest run --changed）を既定にする
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT } from './helpers/preset-init.mjs'

const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/presets/nuxt.json'), 'utf8'))

describe('#3 R2 nuxt プリセットの testChanged', () => {
  it('testChanged が npx --no vitest run --changed', () => {
    assert.equal(preset.commands.testChanged, 'npx --no vitest run --changed')
  })

  it('PJ に無いことが多い npm スクリプト（test:changed など）に頼らない', () => {
    assert.doesNotMatch(preset.commands.testChanged, /npm run/)
  })

  it('npx はパッケージを勝手に入れない（--no）', () => {
    for (const key of ['test', 'testChanged', 'preCommitTest']) assert.match(preset.commands[key], /^npx --no vitest /)
  })
})
