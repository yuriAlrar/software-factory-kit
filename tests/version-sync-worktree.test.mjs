// #73 R6 worktree で親のチェックアウトから引き継いで展開するとき、親の version= の値をそのまま写す。
// 経路は 3 つ: git の中継（hook-relay）・導入先の .githooks/post-checkout・キット側の post-checkout.sh。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanEnv, cleanup, git, mkTmp, spawnAsync } from './helpers/version.mjs'
import { copyDir, installProject, lastDeploy, makeKitCopy, versionLine } from './helpers/version-sync.mjs'

after(cleanup)

const ZERO = '0'.repeat(40)
let tpl
before(() => {
  const kit = makeKitCopy()
  tpl = installProject(kit)
  git(tpl, ['add', '-A'])
  git(tpl, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'init\n\nNo-Issue: test'])
})

const offline = (extra = {}) => ({ SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1', SFK_CACHE_DIR: mkTmp('sfk73-emptycache-'), ...extra })

/** 親の .last-deploy を text にした導入済みプロジェクト（null なら .last-deploy 無し） */
function parentWith(text) {
  const parent = copyDir(tpl)
  const p = path.join(parent, '.sfk/.last-deploy')
  if (text === null) fs.rmSync(p, { force: true })
  else fs.writeFileSync(p, text)
  return parent
}
const PL1 = 'acme/kit-fixture@main@aaaaaaaaaaaa'
const ld = (ver) => `${PL1}\n${ver === null ? '' : `version=${ver}\n`}deployed_at=2026-12-19T00:00:00Z\n`

async function viaRelay(parent) {
  const wt = path.join(mkTmp('sfk73-wt-'), 'wt')
  const r = await spawnAsync('git', ['-C', parent, 'worktree', 'add', '-q', '-b', `b${Date.now()}`, wt], {
    env: cleanEnv({ HOME: parent, ...offline() }),
  })
  assert.equal(r.status, 0, r.stderr)
  return wt
}
async function viaScript(parent, rel) {
  const wt = path.join(mkTmp('sfk73-wt-'), 'wt')
  git(parent, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '-b', `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`, wt])
  assert.equal(fs.existsSync(path.join(wt, '.sfk/.last-deploy')), false, '前提: 引き継ぎ前')
  const r = await spawnAsync('bash', [path.join(parent, rel), ZERO, 'deadbeef', '1'], {
    cwd: wt,
    env: cleanEnv({ HOME: parent, ...offline() }),
  })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return wt
}

const routes = [
  ['git の中継（hook-relay）', (parent) => viaRelay(parent)],
  ['導入先の .sfk/.githooks/post-checkout（templates/githooks/post-checkout）', (parent) => viaScript(parent, '.sfk/.githooks/post-checkout')],
  ['キット側の post-checkout.sh（harness/hooks/git/post-checkout.sh）', (parent) => viaScript(parent, '.sfk/kit/harness/hooks/git/post-checkout.sh')],
]

for (const [label, go] of routes) {
  describe(`#73 R6 worktree の引き継ぎ: ${label}`, { concurrency: 5 }, () => {
    it('#73 R6 K01 親が version=v0.2.0 → 同じ値が写る（1 行目も親のまま）', async () => {
      const wt = await go(parentWith(ld('v0.2.0')))
      assert.equal(versionLine(wt), 'v0.2.0')
      assert.equal(lastDeploy(wt).split('\n')[0], PL1)
    })
    it('#73 R6 K03 親に version= の行が無い → unknown', async () => {
      const wt = await go(parentWith(ld(null)))
      assert.equal(versionLine(wt), 'unknown')
    })
    it('#73 R6 K04 親に .last-deploy が無い → unknown', async () => {
      const wt = await go(parentWith(null))
      assert.equal(versionLine(wt), 'unknown')
    })
    it('#73 R6 K05 親が更新前の version=0.1.0 → 形を確かめずそのまま写す', async () => {
      const wt = await go(parentWith(ld('0.1.0')))
      assert.equal(versionLine(wt), '0.1.0')
    })
    it('#73 R6 K06 親が version=unknown → unknown（vunknown にならない）', async () => {
      const wt = await go(parentWith(ld('unknown')))
      assert.equal(versionLine(wt), 'unknown')
      assert.ok(!/vunknown/.test(lastDeploy(wt)))
    })
  })
}
