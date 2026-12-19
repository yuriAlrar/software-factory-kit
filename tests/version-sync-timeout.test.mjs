// #73 R11 版のタグの取得で、同期にかかる時間が 5 秒より長く延びない（取得が止まっても同期は続く）。
// 負荷に強くするため、同期の所要時間ではなく偽 git が残す印で判定する（#101）:
//   - 止まる側: 偽 git を STALL_SECONDS（12 秒）眠らせ、「眠り切った印が無い」（眠り切る前に打ち切りで止められた）ことで確かめる。
//     打ち切り（5 秒）と眠り（12 秒）の比べなので、負荷で同期全体が延びても揺れない。打ち切りが 12 秒以上に延びる退行（30 秒・打ち切り無しなど）は眠り切った印で分かる。
//     あわせて、同期が戻ったときに眠っていたプロセスが残っていない（子ごと止めた）ことを見る。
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
  // 眠りの長さ。打ち切り（5 秒）の 2 倍以上を取り、負荷で打ち切りの刻みが延びても眠り切らないようにする
  const STALL_SECONDS = 12

  /** 止まる同期を流し、眠り切る前に打ち切られたことを印で見る */
  async function stalledSync(stalled) {
    try {
      const rs = await syncRemoteAsync(stalled.repo, stalled.net, stalled.cache)
      assert.equal(rs.status, 0, rs.stdout + rs.stderr)
      assert.ok(stalled.net.started(), '偽 git が呼ばれた')
      assert.equal(stalled.net.slept(), false, `眠っていた偽 git は ${STALL_SECONDS} 秒眠り切る前に打ち切られた（${rs.elapsed}ms）`)
      assert.equal(stalled.net.sleeperAlive(), false, '眠っていた偽 git は打ち切りで止められた（同期が戻ったときに残っていない）')
      return rs
    } finally {
      stalled.net.killSleeper()
    }
  }

  it('#73 R11 X01 取得が止まる（12 秒眠る）なら、眠り切る前に打ち切りで戻り、unknown のまま同期は成功する', async () => {
    const s = setup()
    s.net.tags([['v0.3.1', C]])
    s.net.tagsSleep(STALL_SECONDS)
    await stalledSync(s)
    assert.equal(versionLine(s.repo), 'unknown')
    assert.match(lastDeploy(s.repo).split('\n')[0], /^acme\/kit-fixture@main@c{12}$/, '展開は行われた')
  })

  it('#73 R11 X02 取得が止まっても、同じコミットの前の結果があればそれを使う', async () => {
    const s = setup()
    s.net.tags([['v0.3.1', C]])
    assert.equal((await syncRemoteAsync(s.repo, s.net, s.cache)).status, 0)
    assert.equal(versionLine(s.repo), 'v0.3.1')
    seedCache(s.cache, kit, { sha: C, fetchedAt: 0 })
    s.net.tagsSleep(STALL_SECONDS)
    await stalledSync(s)
    assert.equal(versionLine(s.repo), 'v0.3.1')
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
    assert.equal(versionLine(fail.repo), 'unknown')
    assert.equal(versionLine(ok.repo), 'v0.3.1')
    assert.ok(rf.elapsed < ro.elapsed + 4000, `失敗: ${rf.elapsed}ms / 成功: ${ro.elapsed}ms`)
  })
})
