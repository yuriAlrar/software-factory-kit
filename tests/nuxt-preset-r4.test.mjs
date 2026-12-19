// #3 R4: init のときに origin のブランチを確かめ、defaultBaseBranch・releaseBranches に無いブランチ名があれば確認を促す
//        （書き換えない。オフライン・origin が無い・時間切れのときは確認を飛ばす）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { cleanupTempDirs, git, initRepo, isolatedEnv, makeTempDir, readConfig, runInit, touch } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

/** origin（ローカルの bare リポジトリ）に branches を作った導入先を用意する */
function setup(branches, { offline = '0' } = {}) {
  const home = makeTempDir(tempDirs, 'sfk-r4-home-')
  const base = makeTempDir(tempDirs, 'sfk-r4-')
  const env = isolatedEnv(home, { SFK_OFFLINE: offline })
  const origin = path.join(base, 'origin.git')
  const repo = path.join(base, 'proj')
  fs.mkdirSync(repo)
  git(base, ['init', '-q', '--bare', origin], env)
  initRepo(repo, env)
  touch(repo, 'package.json')
  git(repo, ['add', 'package.json'], env)
  git(repo, ['commit', '-q', '-m', 'init'], env)
  git(repo, ['remote', 'add', 'origin', origin], env)
  for (const b of branches) git(repo, ['push', '-q', 'origin', `HEAD:refs/heads/${b}`], env)
  return { repo, env, base }
}

describe('#3 R4 init のときの宛先・リリースブランチの確認', () => {
  it('origin に無いブランチ名（staging）を警告し、config は書き換えない', () => {
    const { repo, env } = setup(['main', 'stg'])
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /警告/)
    assert.match(r.stderr, /origin に無いブランチ.*staging/)
    assert.doesNotMatch(r.stderr, /origin に無いブランチ[^\n]*main/)
    const cfg = readConfig(repo)
    assert.equal(cfg.git.defaultBaseBranch, 'staging')
    assert.deepEqual(cfg.git.releaseBranches, ['main', 'staging'])
  })

  it('全部 origin にあれば警告しない', () => {
    const { repo, env } = setup(['main', 'staging'])
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stderr, /origin に無いブランチ/)
  })

  it('既にある .sfk/config.json のブランチも確かめる（書き換えない）', () => {
    const { repo, env } = setup(['main'])
    fs.mkdirSync(path.join(repo, '.sfk'))
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), JSON.stringify({ git: { defaultBaseBranch: 'develop', releaseBranches: ['main'] } }))
    const before = fs.readFileSync(path.join(repo, '.sfk/config.json'), 'utf8')
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /origin に無いブランチ.*develop/)
    assert.equal(fs.readFileSync(path.join(repo, '.sfk/config.json'), 'utf8'), before)
  })

  it('SFK_OFFLINE=1 のときは確かめない', () => {
    const { repo, env } = setup(['main'], { offline: '1' })
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stderr, /origin に無いブランチ/)
    assert.match(r.stdout, /確認を飛ばしました.*SFK_OFFLINE/)
  })

  it('origin が無いときは確かめない', () => {
    const { repo, env } = setup([])
    git(repo, ['remote', 'remove', 'origin'], env)
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stderr, /origin に無いブランチ/)
    assert.match(r.stdout, /確認を飛ばしました.*origin が無い/)
  })

  it('origin にブランチがまだ 1 つも無い（push 前）ときは確かめない', () => {
    const { repo, env } = setup([])
    const r = runInit(repo, 'nuxt', env)
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stderr, /origin に無いブランチ/)
  })

  it('ls-remote が時間上限を超えたら打ち切って先へ進み、子プロセスを残さない', () => {
    const { repo, env, base } = setup(['main'])
    const pidFile = path.join(base, 'hang.pid')
    const hang = path.join(base, 'hang.sh')
    fs.writeFileSync(hang, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`, { mode: 0o755 })
    git(repo, ['config', 'remote.origin.uploadpack', hang], env)
    const started = Date.now()
    const r = runInit(repo, 'nuxt', { ...env, SFK_INIT_LS_REMOTE_TIMEOUT_MS: '1000' })
    const elapsed = Date.now() - started
    assert.equal(r.status, 0, r.stderr)
    assert.ok(elapsed < 15000, `打ち切られること（${elapsed}ms）`)
    assert.match(r.stdout, /確認を飛ばしました.*時間切れ/)
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    assert.throws(() => process.kill(pid, 0), /ESRCH/, '止まったまま残る子プロセスが無いこと')
  })
})
