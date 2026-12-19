// #33 R3: init のときに pyright が見つからなければ、typecheck を空にする
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { cleanupTempDirs, initRepo, isolatedEnv, makeTempDir, readConfig, runInit } from './helpers/preset-init.mjs'
import { pathWithoutPython } from './helpers/python-path.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

function setup() {
  const base = makeTempDir(tempDirs, 'sfk-py-r3-')
  const home = path.join(base, 'home')
  const repo = path.join(base, 'proj')
  const extra = path.join(base, 'extra-bin')
  for (const d of [home, repo, extra]) fs.mkdirSync(d)
  const env = isolatedEnv(home)
  env.PATH = pathWithoutPython(path.join(base, 'bin'), [extra])
  initRepo(repo, env)
  return { repo, extra, env }
}

describe('#33 R3 init のときの typecheck', () => {
  it('pyright が見つからなければ typecheck を空にする', () => {
    const { repo, env } = setup()
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readConfig(repo).commands.typecheck, '')
    assert.match(r.stdout, /pyright が見つからない/)
  })

  it('pyright が PATH にあれば typecheck は pyright のまま', () => {
    const { repo, extra, env } = setup()
    fs.writeFileSync(path.join(extra, 'pyright'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readConfig(repo).commands.typecheck, 'pyright')
  })

  it('既にある .sfk/config.json の typecheck は書き換えない', () => {
    const { repo, env } = setup()
    fs.mkdirSync(path.join(repo, '.sfk'))
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), `${JSON.stringify({ commands: { typecheck: 'pyright' } }, null, 2)}\n`)
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readConfig(repo).commands.typecheck, 'pyright')
  })

  it('pyright 以外の typecheck（nuxt プリセットの npm run typecheck）は触らない', () => {
    const { repo, env } = setup()
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readConfig(repo).commands.typecheck, 'npm run typecheck')
  })
})
