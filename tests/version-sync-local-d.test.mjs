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
  it('#73 R6 L12 ログと .sync-status に出る版は同じ値で、v を重ねない・unknown を vunknown にしない', () => {
    const logOf = (repo) => {
      const sf = path.join(repo, 'status-out')
      const r = sync(repo, {}, ['--force', '--status-file', sf])
      return r.stdout + r.stderr + (fs.existsSync(sf) ? fs.readFileSync(sf, 'utf8') : '')
    }
    clearTags()
    git(kit, ['tag', 'v0.6.0'])
    const all = logOf(copyDir(tpl))
    assert.ok(!/vv0\.6\.0/.test(all), all)
    assert.ok(/v0\.6\.0/.test(all), `ログか .sync-status に版が出る: ${all}`)
    clearTags()
    const all2 = logOf(copyDir(tpl))
    assert.ok(!/vunknown/.test(all2), all2)
    assert.ok(/unknown/.test(all2), `unknown と出す: ${all2}`)
  })

  it('#73 R6 L13 version= の行が無い旧形式の .last-deploy でも、同じコミットの同期で正しい 3 行になる', () => {
    clearTags()
    git(kit, ['tag', 'v0.5.0'])
    const repo = copyDir(tpl)
    sync(repo)
    const [l1, , l3] = lastDeploy(repo).split('\n')
    fs.writeFileSync(path.join(repo, '.sfk/.last-deploy'), `${l1}\n${l3}\n`)
    sync(repo)
    const out = lastDeploy(repo).split('\n')
    assert.equal(out[0], l1)
    assert.equal(out[1], 'version=v0.5.0')
    assert.equal(out[2], l3)
  })
})

function execWait(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    /* busy wait を避け、Atomics で眠る */
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, end - Date.now()))
  }
}
