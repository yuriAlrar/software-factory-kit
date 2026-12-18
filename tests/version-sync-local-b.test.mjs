// #73 R6 同期で版を記録する（SFK_LOCAL_SOURCE の経路）と R4 の VERSION を版として出さないこと。（local, local-b..d は並列に流すための分割）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanup, git, mkTmp } from './helpers/version.mjs'
import { copyDir, installProject, lastDeploy, makeKitCopy, runSync, versionLine } from './helpers/version-sync.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKitCopy()
  tpl = installProject(kit)
})

const clearTags = () => {
  for (const t of git(kit, ['tag', '-l']).split('\n').filter(Boolean)) git(kit, ['tag', '-d', t])
}
const sync = (repo, extra = {}, args = ['--quiet']) => {
  const r = runSync(repo, args, { SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: path.join(repo, '.cache-x'), ...extra })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return r
}

describe('#73 R6 SFK_LOCAL_SOURCE の版（HEAD を指す版のタグ）', () => {
  it('#73 R6 L05 HEAD ではなく 1 つ前のコミットにだけ版のタグ → unknown', () => {
    clearTags()
    git(kit, ['tag', 'v0.2.0'])
    fs.writeFileSync(path.join(kit, 'NEWFILE-L05'), 'x\n')
    git(kit, ['add', '-A'])
    git(kit, ['commit', '-q', '-m', 'next'])
    const repo = copyDir(tpl)
    sync(repo)
    assert.equal(versionLine(repo), 'unknown')
    git(kit, ['reset', '-q', '--hard', 'HEAD~1'])
  })

  it('#73 R6 L07 SFK_LOCAL_SOURCE が git リポジトリでない → unknown で同期は成功', () => {
    const plain = mkTmp('sfk73-plain-')
    fs.cpSync(kit, plain, { recursive: true })
    fs.rmSync(path.join(plain, '.git'), { recursive: true, force: true })
    const repo = copyDir(tpl)
    const r = runSync(repo, ['--quiet'], { SFK_LOCAL_SOURCE: plain, SFK_CACHE_DIR: path.join(repo, '.cache-x') })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(versionLine(repo), 'unknown')
  })

  it('#73 R4・R6 L08 VERSION が 0.1.0 でも version= に 0.1.0 を出さない（ログ・.sync-status にも）', () => {
    clearTags()
    assert.equal(fs.readFileSync(path.join(kit, 'VERSION'), 'utf8').trim(), '0.1.0')
    const repo = copyDir(tpl)
    const r = sync(repo, {}, [])
    assert.equal(versionLine(repo), 'unknown')
    assert.ok(!/version=0\.1\.0/.test(lastDeploy(repo)))
    const st = path.join(repo, '.sfk/.sync-status')
    const statusText = fs.existsSync(st) ? fs.readFileSync(st, 'utf8') : ''
    assert.ok(!/\b0\.1\.0\b/.test(r.stdout + r.stderr + statusText), `0.1.0 を版として出さない: ${r.stdout}${statusText}`)
  })

  it('#73 R6 L07 SFK_LOCAL_SOURCE が git リポジトリでない → unknown で同期は成功', () => {
    const plain = mkTmp('sfk73-plain-')
    fs.cpSync(kit, plain, { recursive: true })
    fs.rmSync(path.join(plain, '.git'), { recursive: true, force: true })
    const repo = copyDir(tpl)
    const r = runSync(repo, ['--quiet'], { SFK_LOCAL_SOURCE: plain, SFK_CACHE_DIR: path.join(repo, '.cache-x') })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(versionLine(repo), 'unknown')
  })

  it('#73 R4・R6 L08 VERSION が 0.1.0 でも version= に 0.1.0 を出さない（ログ・.sync-status にも）', () => {
    clearTags()
    assert.equal(fs.readFileSync(path.join(kit, 'VERSION'), 'utf8').trim(), '0.1.0')
    const repo = copyDir(tpl)
    const r = sync(repo, {}, [])
    assert.equal(versionLine(repo), 'unknown')
    assert.ok(!/version=0\.1\.0/.test(lastDeploy(repo)))
    const st = path.join(repo, '.sfk/.sync-status')
    const statusText = fs.existsSync(st) ? fs.readFileSync(st, 'utf8') : ''
    assert.ok(!/\b0\.1\.0\b/.test(r.stdout + r.stderr + statusText), `0.1.0 を版として出さない: ${r.stdout}${statusText}`)
  })

  it('#73 R6 L14 sync/deploy.sh を直接流して版を渡さなければ unknown（版を決める経路は 3 つだけ）', async () => {
    const { spawnSync } = await import('node:child_process')
    const { cleanEnv } = await import('./helpers/version.mjs')
    clearTags()
    git(kit, ['tag', 'v0.7.0'])
    const target = mkTmp('sfk73-deploy-direct-')
    const r = spawnSync('bash', [path.join(kit, 'sync/deploy.sh'), kit, target, 'x@y@z'], { cwd: target, encoding: 'utf8', env: cleanEnv({ HOME: target }) })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(fs.readFileSync(path.join(target, '.sfk/.last-deploy'), 'utf8'), /^version=unknown$/m)
    const r2 = spawnSync('bash', [path.join(kit, 'sync/deploy.sh'), kit, target, 'x@y@w', 'v0.9.9'], { cwd: target, encoding: 'utf8', env: cleanEnv({ HOME: target }) })
    assert.equal(r2.status, 0, r2.stdout + r2.stderr)
    assert.match(fs.readFileSync(path.join(target, '.sfk/.last-deploy'), 'utf8'), /^version=v0\.9\.9$/m, '第 4 引数の版がそのまま書かれる')
  })
})

function execWait(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    /* busy wait を避け、Atomics で眠る */
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, end - Date.now()))
  }
}
