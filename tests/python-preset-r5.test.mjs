// #33 R5: pre-commit が失敗したとき、絞り込みに当たる行が無ければ、ログの末尾（30 行）をそのまま出す
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { KIT_ROOT, cleanupTempDirs, git, initRepo, isolatedEnv, makeTempDir, touch } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

const HOOK = path.join(KIT_ROOT, 'harness/hooks/git/pre-commit.sh')

function setup(preCommitTest) {
  const home = makeTempDir(tempDirs, 'sfk-py-r5-home-')
  const repo = makeTempDir(tempDirs, 'sfk-py-r5-proj-')
  const env = isolatedEnv(home)
  initRepo(repo, env)
  fs.mkdirSync(path.join(repo, '.sfk'))
  fs.writeFileSync(path.join(repo, '.sfk/config.json'), JSON.stringify({ commands: { preCommitTest, testWatchPaths: [] } }))
  touch(repo, 'x.txt')
  git(repo, ['add', 'x.txt'], env)
  return { repo, env }
}

const runHook = (repo, env) => spawnSync('bash', [HOOK], { cwd: repo, env, encoding: 'utf8', timeout: 60000 })

describe('#33 R5 pre-commit の失敗の表示', () => {
  it('絞り込みに当たる行が無ければ、ログの末尾 30 行をそのまま出す', () => {
    const { repo, env } = setup('i=1; while [ $i -le 40 ]; do echo "line-$i"; i=$((i+1)); done; exit 3')
    const r = runHook(repo, env)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /コミットを止めました/)
    assert.match(r.stderr, /ログの末尾 30 行/)
    for (let i = 11; i <= 40; i++) assert.match(r.stderr, new RegExp(`^line-${i}$`, 'm'))
    for (let i = 1; i <= 10; i++) assert.doesNotMatch(r.stderr, new RegExp(`^line-${i}$`, 'm'))
  })

  it('command not found のような 1 行も表示される', () => {
    const { repo, env } = setup('sfk-no-such-command-xyz -m pytest')
    const r = runHook(repo, env)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /sfk-no-such-command-xyz.*not found/)
  })

  it('絞り込みに当たる行があれば、その行だけを出す（末尾はそのまま出さない）', () => {
    const { repo, env } = setup('echo "noise-1"; echo "FAIL tests/a.test.ts"; echo "noise-2"; exit 1')
    const r = runHook(repo, env)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /FAIL tests\/a\.test\.ts/)
    assert.doesNotMatch(r.stderr, /^noise-/m)
    assert.doesNotMatch(r.stderr, /ログの末尾/)
  })
})
