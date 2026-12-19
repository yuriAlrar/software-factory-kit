// #3 R3: nuxt プリセットの testWatchPaths は Nuxt 3 と Nuxt 4 の両方の候補を持ち、init のときに実在するパスだけを残す
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { KIT_ROOT, cleanupTempDirs, initRepo, isolatedEnv, makeTempDir, readConfig, runInit, touch } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/presets/nuxt.json'), 'utf8'))
const PATTERNS = preset.commands.testWatchPaths.filter(e => /[*?[]/.test(e))

function setup(files) {
  const home = makeTempDir(tempDirs, 'sfk-nuxt3-home-')
  const repo = makeTempDir(tempDirs, 'sfk-nuxt3-proj-')
  const env = isolatedEnv(home)
  initRepo(repo, env)
  for (const f of files) touch(repo, f)
  return { repo, env }
}

describe('#3 R3 nuxt プリセットの testWatchPaths', () => {
  it('プリセットは Nuxt 4（app・shared）と Nuxt 3（ルート直下の components・pages）の両方の候補を持つ', () => {
    for (const p of ['app', 'shared', 'server', 'components', 'pages', 'nuxt.config.ts', 'package.json']) {
      assert.ok(preset.commands.testWatchPaths.includes(p), `${p} が候補にあること`)
    }
  })

  it('Nuxt 3 構成の PJ に init すると、実在するパスとパターンだけが残る', () => {
    const { repo, env } = setup(['components/', 'pages/', 'server/', 'nuxt.config.ts', 'package.json'])
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    const paths = readConfig(repo).commands.testWatchPaths
    assert.deepEqual(paths, ['server', 'components', 'pages', 'nuxt.config.ts', 'package.json', ...PATTERNS])
    for (const p of ['app', 'shared', 'vitest.config.mts', 'eslint.config.mjs']) assert.ok(!paths.includes(p), `${p} が残らないこと`)
  })

  it('Nuxt 4 構成の PJ に init すると、app・shared が残り Nuxt 3 の候補は外れる', () => {
    const { repo, env } = setup(['app/', 'shared/', 'server/', 'tests/', 'nuxt.config.ts', 'vitest.config.mts', 'package.json'])
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    const paths = readConfig(repo).commands.testWatchPaths
    assert.deepEqual(paths, ['app', 'server', 'shared', 'tests', 'nuxt.config.ts', 'vitest.config.mts', 'package.json', ...PATTERNS])
  })

  it('候補が 1 つも実在しないときは空にする（全変更で preCommitTest を流す側に倒す）', () => {
    const { repo, env } = setup([])
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).commands.testWatchPaths, [])
    assert.match(r.stdout, /testWatchPaths/)
  })

  it('既にある .sfk/config.json の testWatchPaths は書き換えない', () => {
    const { repo, env } = setup(['package.json'])
    fs.mkdirSync(path.join(repo, '.sfk'), { recursive: true })
    const mine = { ...preset, commands: { ...preset.commands, testWatchPaths: ['not-here', 'package.json'] } }
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), `${JSON.stringify(mine, null, 2)}\n`)
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).commands.testWatchPaths, ['not-here', 'package.json'])
  })
})
