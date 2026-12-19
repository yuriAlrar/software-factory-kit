// #33 R4: python プリセットの testWatchPaths は src・test・tests・pyproject.toml と *.py のパターンにし、init のときに実在するものだけを残す
//         （パターンは実在の判定に数えない。flat レイアウトでパッケージだけを直してもテストが流れるように *.py を残す）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, it } from 'node:test'
import { KIT_ROOT, cleanupTempDirs, git, initRepo, isolatedEnv, makeTempDir, readConfig, runInit, touch } from './helpers/preset-init.mjs'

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
  it('プリセットの候補は src・test・tests・pyproject.toml と *.py（特定の PJ の構成を持たない）', () => {
    assert.deepEqual(preset.commands.testWatchPaths, ['src', 'test', 'tests', 'pyproject.toml', '*.py'])
  })

  it('init のときに実在するものだけを残す', () => {
    const { repo, env } = setup(['src/', 'tests/', 'pyproject.toml'])
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).commands.testWatchPaths, ['src', 'tests', 'pyproject.toml', '*.py'])
  })

  it('パスが 1 つも実在しなければ、*.py のパターンがあっても空にする（全変更で preCommitTest を流す）', () => {
    const { repo, env } = setup(['app/'])
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).commands.testWatchPaths, [])
  })

  it('flat レイアウト（パッケージがルート直下）でパッケージのコードだけを直しても、pre-commit がテストを流す', () => {
    const { repo, env } = setup(['mypkg/__init__.py', 'mypkg/core.py', 'tests/test_core.py', 'pyproject.toml', 'main.py'])
    const r = runInit(repo, 'python', env)
    assert.equal(r.status, 0, r.stderr)
    const cfg = readConfig(repo)
    assert.deepEqual(cfg.commands.testWatchPaths, ['tests', 'pyproject.toml', '*.py'])
    const marker = path.join(repo, 'ran.marker')
    cfg.commands.preCommitTest = `echo ran >> '${marker}'; exit 1`
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), JSON.stringify(cfg))
    const hook = path.join(KIT_ROOT, 'harness/hooks/git/pre-commit.sh')
    for (const file of ['mypkg/core.py', 'main.py']) {
      git(repo, ['add', '-A'], env)
      git(repo, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'base'], env)
      fs.writeFileSync(path.join(repo, file), 'x = 1\n')
      fs.rmSync(marker, { force: true })
      const h = spawnSync('bash', [hook], { cwd: repo, env, encoding: 'utf8', timeout: 60000 })
      assert.equal(h.status, 1, `${file} を直したら preCommitTest が流れること`)
      assert.ok(fs.existsSync(marker), `${file} を直したら preCommitTest が流れること`)
    }
  })
})
