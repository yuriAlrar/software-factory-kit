// #33 R4: python プリセットの testWatchPaths は src・test・tests・pyproject.toml にし、init のときに実在するものだけを残す
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { KIT_ROOT, cleanupTempDirs, initRepo, isolatedEnv, makeTempDir, readConfig, runInit, touch } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/presets/python.json'), 'utf8'))

function setup(files) {
  const home = makeTempDir(tempDirs, 'sfk-py-r4-home-')
  const repo = makeTempDir(tempDirs, 'sfk-py-r4-proj-')
  const env = isolatedEnv(home)
  initRepo(repo, env)
  for (const f of files) touch(repo, f)
  return { repo, env }
}

describe('#33 R4 python プリセットの testWatchPaths', () => {
  it('プリセットの候補は src・test・tests・pyproject.toml（特定の PJ の構成を持たない）', () => {
    assert.deepEqual(preset.commands.testWatchPaths, ['src', 'test', 'tests', 'pyproject.toml'])
  })

  it('init のときに実在するものだけを残す', () => {
    const { repo, env } = setup(['src/', 'tests/', 'pyproject.toml'])
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).commands.testWatchPaths, ['src', 'tests', 'pyproject.toml'])
  })

  it('1 つも実在しなければ空にする（全変更で preCommitTest を流す）', () => {
    const { repo, env } = setup(['app/'])
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).commands.testWatchPaths, [])
  })
})
