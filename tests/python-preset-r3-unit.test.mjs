// #33 R3: init のときに pyright が見つからなければ typecheck を空にする（scripts/init-typecheck.mjs の単体）
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { findOnPath, shouldClearTypecheck, usesPyright } from '../scripts/init-typecheck.mjs'
import { KIT_ROOT, cleanupTempDirs, isolatedEnv, makeTempDir } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

describe('#33 R3 init-typecheck.mjs', () => {
  it('#33 R3: usesPyright は先頭が pyright のコマンドだけを真にする', () => {
    assert.equal(usesPyright('pyright'), true)
    assert.equal(usesPyright('  pyright src'), true)
    assert.equal(usesPyright('pyright-langserver'), false)
    assert.equal(usesPyright('npm run typecheck'), false)
    assert.equal(usesPyright('mypy .'), false)
    assert.equal(usesPyright(''), false)
    assert.equal(usesPyright(undefined), false)
  })

  it('#33 R3: shouldClearTypecheck は pyright を使い、pyright が無いときだけ真', () => {
    assert.equal(shouldClearTypecheck({ commands: { typecheck: 'pyright' } }, { hasPyright: false }), true)
    assert.equal(shouldClearTypecheck({ commands: { typecheck: 'pyright' } }, { hasPyright: true }), false)
    assert.equal(shouldClearTypecheck({ commands: { typecheck: 'npm run typecheck' } }, { hasPyright: false }), false)
    assert.equal(shouldClearTypecheck({}, { hasPyright: false }), false)
    assert.equal(shouldClearTypecheck(null, { hasPyright: false }), false)
  })

  it('#33 R3: findOnPath は PATH の実行できるファイルだけを見つける', () => {
    const dir = makeTempDir(tempDirs, 'sfk-tc-')
    const a = path.join(dir, 'a')
    const b = path.join(dir, 'b')
    fs.mkdirSync(a)
    fs.mkdirSync(b)
    fs.writeFileSync(path.join(a, 'pyright'), '', { mode: 0o644 })
    fs.mkdirSync(path.join(a, 'pyright-dir'))
    assert.equal(findOnPath('pyright', { PATH: [a, b].join(path.delimiter) }), null)
    fs.writeFileSync(path.join(b, 'pyright'), '#!/bin/sh\n', { mode: 0o755 })
    assert.equal(findOnPath('pyright', { PATH: ['', a, b].join(path.delimiter) }), path.join(b, 'pyright'))
    assert.equal(findOnPath('pyright-dir', { PATH: a }), null)
    assert.equal(findOnPath('pyright', {}), null)
  })

  it('#33 R3: CLI は config に書き込めなければ 1 行知らせ、0 で終わる', { skip: process.getuid?.() === 0 }, () => {
    const root = makeTempDir(tempDirs, 'sfk-tc-')
    const home = makeTempDir(tempDirs, 'sfk-tc-home-')
    fs.mkdirSync(path.join(root, '.sfk'))
    const file = path.join(root, '.sfk/config.json')
    fs.writeFileSync(file, JSON.stringify({ commands: { typecheck: 'pyright' } }))
    fs.chmodSync(file, 0o444)
    const env = { ...isolatedEnv(home), PATH: path.dirname(process.execPath) }
    const r = spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts/init-typecheck.mjs'), root], { env, encoding: 'utf8' })
    assert.equal(r.status, 0)
    assert.equal(r.stderr.trim().split('\n').length, 1)
    assert.match(r.stderr, /typecheck を空にできませんでした/)
  })
})
