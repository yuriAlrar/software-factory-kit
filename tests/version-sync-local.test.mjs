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
  const cases = [
    ['L01 HEAD に v0.3.1', ['v0.3.1'], 'v0.3.1'],
    ['L02 v0.3.1 と v0.3.2 の両方 → 大きいほう', ['v0.3.1', 'v0.3.2'], 'v0.3.2'],
    ['L03 v0.9.9 と v0.10.0 → v0.10.0（数の比較）', ['v0.9.9', 'v0.10.0'], 'v0.10.0'],
    ['L04 版のタグが無い', [], 'unknown'],
    ['L06 版でないタグだけ', ['v0.2', 'release-1', 'v0.2.0-rc1', 'v0.02.0'], 'unknown'],
    ['L06b 版でないタグと版のタグが混在', ['v0.2', 'v0.2.0-rc1', 'v0.4.0'], 'v0.4.0'],
  ]
  for (const [name, tags, want] of cases) {
    it(`#73 R6 ${name} → version=${want}`, () => {
      clearTags()
      for (const t of tags) git(kit, ['tag', t])
      const repo = copyDir(tpl)
      sync(repo)
      assert.equal(versionLine(repo), want)
      const ld = lastDeploy(repo).split('\n')
      assert.match(ld[0], /^[^@]+@[^@]+@[^@]+$/, '1 行目は <repo>@<ref>@<コミット> の形のまま')
      assert.match(ld[1], /^version=/)
      assert.match(ld[2], /^deployed_at=/)
    })
  }
})

function execWait(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    /* busy wait を避け、Atomics で眠る */
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, end - Date.now()))
  }
}
