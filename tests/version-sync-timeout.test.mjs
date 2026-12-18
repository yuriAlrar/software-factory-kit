// #73 R11 版のタグの取得で、同期にかかる時間が 5 秒より長く延びない（取得が止まっても同期は続く）。
// 負荷に強くするため、時間の値ではなく偽 git が残す印で判定する:
//   - 止まる側: 偽 git を 60 秒眠らせ、「眠り切った印が無い」（打ち切りで止められた）ことで確かめる。時間は 60 秒待っていない程度の緩い上限だけ。
//   - すぐ失敗する側: 偽 git が自分で終わった印を確かめ、同時に流した「すぐ成功する」同期との差（相対）で、5 秒の打ち切りを待っていないことを見る。
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { cleanup, mkTmp } from './helpers/version.mjs'
import { installProject, lastDeploy, makeKitCopy, makeNet, remoteProject, seedCache, syncRemoteAsync, versionLine } from './helpers/version-sync.mjs'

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

describe('#73 R11 版のタグの取得が止まったとき', { concurrency: 3 }, () => {
  it('#73 R11 X01 取得が 60 秒眠るなら、打ち切りで止められ（眠り切らない）、unknown のまま同期は成功する', async () => {
    const { net, cache, repo } = setup()
    net.tags([['v0.3.1', C]])
    net.tagsSleep(60)
    const r = await syncRemoteAsync(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(net.started(), '偽 git が呼ばれた')
    assert.equal(net.done(), false, '偽 git は眠り切る前に止められた（打ち切りで戻った）')
    assert.ok(r.elapsed < 45000, `60 秒の眠りを待っていない（${r.elapsed}ms）`)
    assert.equal(versionLine(repo), 'unknown')
    assert.match(lastDeploy(repo).split('\n')[0], /^acme\/kit-fixture@main@c{12}$/, '展開は行われた')
  })

  it('#73 R11 X02 取得が止まっても、同じコミットの前の結果があればそれを使う', async () => {
    const { net, cache, repo } = setup()
    net.tags([['v0.3.1', C]])
    assert.equal((await syncRemoteAsync(repo, net, cache)).status, 0)
    assert.equal(versionLine(repo), 'v0.3.1')
    seedCache(cache, kit, { sha: C, fetchedAt: 0 })
    net.tagsSleep(60)
    const r = await syncRemoteAsync(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(net.done(), false, '打ち切りで戻った')
    assert.ok(r.elapsed < 45000, `${r.elapsed}ms`)
    assert.equal(versionLine(repo), 'v0.3.1')
  })

  it('#73 R11 X03 取得がすぐ失敗するときは、5 秒の打ち切りを待たずに終わる', async () => {
    const fail = setup()
    fail.net.tagsFail()
    const ok = setup()
    ok.net.tags([['v0.3.1', C]])
    // 同じ負荷の下で同時に流し、「すぐ成功する同期」との差で見る（5 秒の待ちが入れば差は 5 秒以上になる）
    const [rf, ro] = await Promise.all([syncRemoteAsync(fail.repo, fail.net, fail.cache), syncRemoteAsync(ok.repo, ok.net, ok.cache)])
    assert.equal(rf.status, 0, rf.stdout + rf.stderr)
    assert.equal(ro.status, 0, ro.stdout + ro.stderr)
    assert.ok(fail.net.exitMs() !== null, '偽 git は自分で失敗終了した（打ち切りで止められていない）')
    assert.equal(fail.net.done(), false)
    assert.equal(versionLine(fail.repo), 'unknown')
    assert.equal(versionLine(ok.repo), 'v0.3.1')
    assert.ok(rf.elapsed < ro.elapsed + 4000, `失敗: ${rf.elapsed}ms / 成功: ${ro.elapsed}ms`)
  })
})
