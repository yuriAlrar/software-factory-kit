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
  it('#73 R6 L10 同じコミットのまま版だけ変わったら、version= の行だけを書き換える（1 行目・deployed_at は不変）', () => {
    clearTags()
    const repo = copyDir(tpl)
    sync(repo)
    const before1 = lastDeploy(repo).split('\n')
    assert.equal(before1[1], 'version=unknown')
    git(kit, ['tag', 'v0.4.0'])
    execWait(1100)
    sync(repo)
    const after1 = lastDeploy(repo).split('\n')
    assert.equal(after1[1], 'version=v0.4.0')
    assert.equal(after1[0], before1[0])
    assert.equal(after1[2], before1[2], 'deployed_at は変わらない（展開し直さない）')
    assert.equal(after1.length, before1.length)
  })

  it('#73 R6 L11 逆: タグが消えたら version=unknown に書き換え、ほかの行は不変', () => {
    clearTags()
    git(kit, ['tag', 'v0.4.0'])
    const repo = copyDir(tpl)
    sync(repo)
    assert.equal(versionLine(repo), 'v0.4.0')
    const b = lastDeploy(repo).split('\n')
    git(kit, ['tag', '-d', 'v0.4.0'])
    execWait(1100)
    sync(repo)
    const a = lastDeploy(repo).split('\n')
    assert.equal(a[1], 'version=unknown')
    assert.equal(a[0], b[0])
    assert.equal(a[2], b[2])
  })
})

function execWait(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    /* busy wait を避け、Atomics で眠る */
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, end - Date.now()))
  }
}
