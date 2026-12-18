// #93 R9 作成時の同期（作成の合図: post-checkout の第 1 引数がゼロハッシュ）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  LIVE_PID,
  SHA_B,
  ZERO,
  calls,
  deadPid,
  git,
  lockExists,
  lockText,
  mkRepo,
  mkTmp,
  readLock,
  sleep,
  spawnHook,
  writeLock,
} from './helpers/hook-relay.mjs'

const now = () => Math.floor(Date.now() / 1000)
const create = (repo, extra = {}) => spawnHook(repo, 'post-checkout', [ZERO, SHA_B, '1'], { extra })

describe('#93 R9 作成時の同期', { concurrency: true }, () => {
  it('#93 R9: git worktree add は、同期（SFK_WORKTREE_CREATED=1・新しい worktree のルート）が終わってから終わる', () => {
    const repo = mkRepo()
    const wt = path.join(mkTmp('sfk93-wt-'), 'wt')
    git(repo, ['worktree', 'add', '-q', '-b', 'created', wt, 'other'], { FAKE_SLEEP: '1' })
    const cs = calls(repo)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].ended, true, '入口が終わるまで git worktree add は待つ')
    assert.equal(cs[0].env.SFK_WORKTREE_CREATED, '1')
    assert.equal(cs[0].cwd, fs.realpathSync(wt))
    assert.equal(cs[0].env.SFK_PROJECT_ROOT, fs.realpathSync(wt))
  })

  it('#93 R9: 作成時の同期も、ロックを取って同期し、終わると消す', async () => {
    const repo = mkRepo()
    const r = await create(repo).done
    assert.equal(r.status, 0)
    const cs = calls(repo)
    assert.equal(cs.length, 1)
    assert.match(cs[0].lock, /^pid=\d+\nstarted=\d+\n$/)
    assert.equal(lockExists(repo), false)
  })

  it('#93 R9: ロックがあり古くなくて待っても空かない（待ち 0 秒）→ 待たずに、ロックを取らずに同期する（ロックは触らない）', async () => {
    const repo = mkRepo()
    const text = lockText(LIVE_PID, now())
    writeLock(repo, text)
    const r = await create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '0' }).done
    assert.equal(r.status, 0)
    assert.ok(r.elapsed < 15000, `待ち 0 秒なのに ${r.elapsed}ms`)
    const cs = calls(repo)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].lock, text, '同期の間も、他人のロックのまま')
    assert.equal(readLock(repo), text)
  })

  it('#93 R9: 待ちが 1 秒でロックが空かないとき、1 秒待ってから、ロックを取らずに同期する', async () => {
    const repo = mkRepo()
    const text = lockText(LIVE_PID, now())
    writeLock(repo, text)
    const r = await create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '1' }).done
    assert.ok(r.elapsed >= 800, `待った時間 ${r.elapsed}ms`)
    assert.ok(r.elapsed < 15000)
    const cs = calls(repo)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].lock, text)
    assert.equal(readLock(repo), text, '他人のロックを消さない')
  })

  it('#93 R9: 待っている間にロックが空いたら、そのロックを取って同期し、終わると消す', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(LIVE_PID, now()))
    const h = create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '30' })
    await sleep(800)
    assert.equal(calls(repo).length, 0, '待っている間は同期しない')
    fs.rmSync(path.join(repo.common, 'sfk-sync.lock'))
    const r = await h.done
    assert.ok(r.elapsed < 20000, `空いたらすぐ進む（${r.elapsed}ms）`)
    const cs = calls(repo)
    assert.equal(cs.length, 1)
    assert.ok(cs[0].lock.includes('pid='))
    assert.ok(!cs[0].lock.includes(`pid=${LIVE_PID}\n`), '空いたあとは自分のロックを取る')
    assert.equal(lockExists(repo), false)
  })

  it('#93 R9: 古いロック（pid が死んでいる）なら待たずに取り直して同期する', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(deadPid(), now()))
    const r = await create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '60' }).done
    assert.ok(r.elapsed < 25000, `${r.elapsed}ms`)
    assert.equal(calls(repo).length, 1)
    assert.equal(lockExists(repo), false)
  })

  for (const [label, value] of [['未設定', null], ['空', ''], ['整数でない', 'abc'], ['負', '-1'], ['小数', '1.5']]) {
    it(`#93 R9: SFK_HOOK_LOCK_WAIT_SECONDS が${label}のときは既定（30 秒）で、0 の「待たない」ではない`, async () => {
      const repo = mkRepo()
      writeLock(repo, lockText(LIVE_PID, now()))
      const h = create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: value })
      await sleep(1800)
      assert.equal(calls(repo).length, 0, '既定の待ちの間はまだ同期していない')
      fs.rmSync(path.join(repo.common, 'sfk-sync.lock'))
      const r = await h.done
      assert.equal(r.status, 0)
      assert.equal(calls(repo).length, 1)
    })
  }

  it('#93 R9: 作成時の同期の入口が失敗しても、フックの終了コードは 0・ロックは残らない', async () => {
    const repo = mkRepo()
    const r = await create(repo, { FAKE_EXIT: '4' }).done
    assert.equal(r.status, 0)
    assert.equal(lockExists(repo), false)
  })
})

describe('#93 R9 作成時の同期: 失敗・例外と 0 以上の整数の境界', { concurrency: true }, () => {
  it('#93 R9: 共通 git ディレクトリが書けないとき、作成の合図でも標準エラーは空・待ちの上限より明らかに早く終わり、入口は 1 回呼ばれる', async (t) => {
    if (process.getuid && process.getuid() === 0) return t.skip('root は書き込み権限を無視する')
    const repo = mkRepo()
    fs.chmodSync(repo.common, 0o555)
    try {
      const r = await create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '60' }).done
      assert.equal(r.status, 0)
      assert.equal(r.stderr, '')
      assert.equal(r.stdout, '')
      assert.ok(r.elapsed < 30000, `待ちの上限 60 秒より早く終わる（${r.elapsed}ms）`)
      assert.equal(calls(repo).length, 1)
      assert.equal(calls(repo)[0].env.SFK_WORKTREE_CREATED, '1')
    } finally {
      fs.chmodSync(repo.common, 0o755)
    }
  })

  // 先頭 0 の値は 10 進として読む（08 は 8、010 は 10、00 は 0、01 は 1）。8 進として読んで算術エラーになったり、既定に戻ったりしない
  it('#93 R9: SFK_HOOK_LOCK_WAIT_SECONDS=00 は 0 秒（待たずにロック無しで同期）・標準エラーは空', async () => {
    const repo = mkRepo()
    const text = lockText(LIVE_PID, now())
    writeLock(repo, text)
    const r = await create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '00' }).done
    assert.equal(r.stderr, '')
    assert.ok(r.elapsed < 15000, `${r.elapsed}ms`)
    assert.equal(calls(repo).length, 1)
    assert.equal(readLock(repo), text)
  })

  it('#93 R9: SFK_HOOK_LOCK_WAIT_SECONDS=01 は 1 秒待って、ロック無しで同期する・標準エラーは空', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(LIVE_PID, now()))
    const r = await create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: '01' }).done
    assert.equal(r.stderr, '')
    assert.ok(r.elapsed >= 800, `1 秒は待つ（${r.elapsed}ms）`)
    assert.equal(calls(repo).length, 1)
  })

  for (const value of ['08', '010']) {
    it(`#93 R9: SFK_HOOK_LOCK_WAIT_SECONDS=${value} は 10 進（${Number(value)} 秒）。0 や既定ではなく、待っている間に空けば取って同期する・標準エラーは空`, async () => {
      const repo = mkRepo()
      writeLock(repo, lockText(LIVE_PID, now()))
      const h = create(repo, { SFK_HOOK_LOCK_WAIT_SECONDS: value })
      await sleep(1800)
      assert.equal(calls(repo).length, 0, '0 秒ではないので、まだ待っている')
      fs.rmSync(path.join(repo.common, 'sfk-sync.lock'))
      const r = await h.done
      assert.equal(r.stderr, '')
      assert.equal(r.status, 0)
      assert.ok(r.elapsed < Number(value) * 1000 + 5000)
      const cs = calls(repo)
      assert.equal(cs.length, 1)
      assert.ok(!cs[0].lock.includes(`pid=${LIVE_PID}\n`), '空いたあとは自分のロックを取る')
    })
  }
})
