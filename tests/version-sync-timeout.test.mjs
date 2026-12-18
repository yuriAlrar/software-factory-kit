// #73 R11 版のタグの取得で、同期にかかる時間が 5 秒より長く延びない（取得が止まっても同期は続く）。
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { cleanup, mkTmp } from './helpers/version.mjs'
import { installProject, lastDeploy, makeKitCopy, makeNet, remoteProject, seedCache, syncRemote, versionLine } from './helpers/version-sync.mjs'

after(cleanup)

const C = 'c'.repeat(40)
let kit
let tpl
before(() => {
  kit = makeKitCopy()
  tpl = installProject(kit)
})

function setup() {
  const net = makeNet()
  const cache = mkTmp('sfk73-cache-')
  seedCache(cache, kit, { sha: C, fetchedAt: 0 })
  net.apiSha(C)
  return { net, cache, repo: remoteProject(tpl) }
}

describe('#73 R11 版のタグの取得が止まったとき', () => {
  it('#73 R11 X01 取得が 14 秒眠っても、同期は 5 秒 + 余裕で終わり、unknown で成功する', () => {
    const { net, cache, repo } = setup()
    net.tags([['v0.3.1', C]])
    net.tagsSleep(14)
    const r = syncRemote(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(r.elapsed < 11000, `同期が ${r.elapsed}ms かかった（5 秒の打ち切りで 11 秒未満）`)
    assert.equal(versionLine(repo), 'unknown')
    assert.match(lastDeploy(repo).split('\n')[0], /^acme\/kit-fixture@main@c{12}$/, '展開は行われた')
  })

  it('#73 R11 X02 取得が止まっても、同じコミットの前の結果があればそれを使う（11 秒未満）', () => {
    const { net, cache, repo } = setup()
    net.tags([['v0.3.1', C]])
    assert.equal(syncRemote(repo, net, cache).status, 0)
    assert.equal(versionLine(repo), 'v0.3.1')
    seedCache(cache, kit, { sha: C, fetchedAt: 0 })
    net.tagsSleep(14)
    const r = syncRemote(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(r.elapsed < 11000, `${r.elapsed}ms`)
    assert.equal(versionLine(repo), 'v0.3.1')
  })

  it('#73 R11 X03 取得がすぐ失敗するときは、待たずに終わる（5 秒を使い切らない）', () => {
    const { net, cache, repo } = setup()
    net.tagsFail()
    const r = syncRemote(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(r.elapsed < 5000, `${r.elapsed}ms`)
  })
})
