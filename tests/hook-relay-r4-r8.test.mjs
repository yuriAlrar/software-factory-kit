// #93 R4 同時に 1 本だけ（ロック） / R8 古いロック
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, it } from 'node:test'
import {
  LIVE_PID,
  SHA_A,
  SHA_B,
  addWorktree,
  alignSecond,
  calls,
  deadPid,
  lockExists,
  lockText,
  mkRepo,
  readLock,
  runHook,
  settle,
  sleep,
  waitCalls,
  waitUntil,
  writeLock,
} from './helpers/hook-relay.mjs'

const now = () => Math.floor(Date.now() / 1000)

describe('#93 R4 同時に 1 本だけ', { concurrency: true }, () => {
  it('#93 R4: 同期の前にロックを取る（共通 git ディレクトリの sfk-sync.lock に pid=<数> と started=<UNIX 秒> の 2 行）。終わると消える', async () => {
    const repo = mkRepo()
    const t0 = now()
    runHook(repo, 'post-merge', ['0'], { extra: { FAKE_SLEEP: '1' } })
    const cs = await waitCalls(repo, 1)
    const t1 = now()
    assert.equal(cs.length, 1)
    const lines = cs[0].lock.trim().split('\n')
    assert.equal(lines.length, 2)
    assert.match(lines[0], /^pid=\d+$/)
    assert.match(lines[1], /^started=\d+$/)
    const started = Number(lines[1].slice('started='.length))
    assert.ok(started >= t0 - 1 && started <= t1 + 1, `started=${started} は ${t0}〜${t1} の間`)
    assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
  })

  it('#93 R4: 生きているプロセスの新しいロックがあれば、同期せずに抜ける（待たない。ロックはそのまま）', async () => {
    const repo = mkRepo()
    const text = lockText(LIVE_PID, now())
    writeLock(repo, text)
    const r = runHook(repo, 'post-merge', ['0'])
    assert.equal(r.status, 0)
    assert.ok(r.elapsed < 15000)
    assert.equal((await settle(repo)).length, 0)
    assert.equal(readLock(repo), text)
  })

  it('#93 R4: 同期が失敗（終了コード 3）しても終わるときにロックを消す', async () => {
    const repo = mkRepo()
    runHook(repo, 'post-merge', ['0'], { extra: { FAKE_EXIT: '3' } })
    await waitCalls(repo, 1)
    assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
  })

  it('#93 R4: 他の同期が取り直したロック（pid が自分でない）は消さない', async () => {
    const repo = mkRepo()
    const other = lockText(LIVE_PID, now())
    runHook(repo, 'post-merge', ['0'], { extra: { FAKE_STEAL: other.replace(/\n/g, '\\n') } })
    await waitCalls(repo, 1)
    await sleep(1500)
    assert.equal(lockExists(repo), true, '他人のロックが残る')
    assert.equal(readLock(repo), other)
  })

  it('#93 R4: ロックを作れない（書き込めない共通 git ディレクトリ）なら同期せずに抜ける。終了コード 0・出力なし', async (t) => {
    if (process.getuid && process.getuid() === 0) return t.skip('root は書き込み権限を無視する')
    const repo = mkRepo()
    fs.chmodSync(repo.common, 0o555)
    try {
      const r = runHook(repo, 'post-merge', ['0'])
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
      assert.equal((await settle(repo)).length, 0)
    } finally {
      fs.chmodSync(repo.common, 0o755)
    }
  })

  it('#93 R4: rebase の途中の post-checkout と終わりの post-rewrite が続けて来ても、同期は 1 回だけ（後から来た方は同期しない）', async () => {
    const repo = mkRepo()
    runHook(repo, 'post-checkout', [SHA_A, SHA_B, '1'], { extra: { FAKE_SLEEP: '10' } })
    runHook(repo, 'post-rewrite', ['rebase'], { extra: { FAKE_SLEEP: '10' } })
    await waitCalls(repo, 1)
    const cs = await settle(repo, 1500)
    assert.equal(cs.length, 1)
  })

  it('#93 R4: worktree A で同期が走っている間に worktree B で同じきっかけが来ても、B では同期しない（ロックは共有）', async () => {
    const repo = mkRepo()
    const wt = addWorktree(repo)
    runHook(repo, 'post-merge', ['0'], { extra: { FAKE_SLEEP: '20' } })
    assert.equal(await waitUntil(() => calls(repo).length >= 1, 15000), true)
    const r = runHook(wt, 'post-merge', ['0'], { cwd: wt.root, extra: { FAKE_SLEEP: '20' } })
    assert.equal(r.status, 0)
    const cs = await settle(repo, 1500)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].cwd, fs.realpathSync(repo.root))
  })

  it('#93 R4: ロックが空いたあとは、別の worktree でも同期する', async () => {
    const repo = mkRepo()
    const wt = addWorktree(repo)
    runHook(repo, 'post-merge', ['0'])
    await waitCalls(repo, 1)
    assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
    runHook(wt, 'post-merge', ['0'], { cwd: wt.root })
    const cs = await waitCalls(repo, 2)
    assert.equal(cs.filter((c) => c.cwd === wt.root).length, 1)
  })

  it('#93 R3: フックの側は取得の間隔を持たない（終わったあと続けて来たきっかけは、そのたびに同期の入口を呼ぶ）', async () => {
    const repo = mkRepo()
    for (let i = 1; i <= 3; i++) {
      runHook(repo, 'post-merge', ['0'])
      await waitCalls(repo, i)
      assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
    }
    assert.equal(calls(repo).length, 3)
  })
})

describe('#93 R8 古いロック', { concurrency: true }, () => {
  async function expectSynced(repo, label) {
    const r = runHook(repo, 'post-merge', ['0'])
    assert.equal(r.status, 0, label)
    const cs = await waitCalls(repo, 1)
    assert.equal(cs.length, 1, `${label}: 古いロックは消して取り直し、同期する`)
    assert.equal(await waitUntil(() => !lockExists(repo), 5000), true, `${label}: 終わるとロックは消える`)
    return cs
  }
  async function expectNotSynced(repo, label) {
    const before = readLock(repo)
    const r = runHook(repo, 'post-merge', ['0'])
    assert.equal(r.status, 0, label)
    assert.equal((await settle(repo)).length, 0, `${label}: 古くないので同期しない`)
    assert.equal(readLock(repo), before, `${label}: ロックはそのまま`)
  }

  it('#93 R8: pid のプロセスが生きていない → 古い（started=今でも同期する）', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(deadPid(), now()))
    await expectSynced(repo, 'dead pid')
  })

  it('#93 R8: pid が生きていて started=今 − 10 → 古くない（同期しない）', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(LIVE_PID, now() - 10))
    await expectNotSynced(repo, 'live+10s')
  })

  /**
   * 599 秒の境界: 秒が切り替わる前後で 600 秒になってしまう揺れを避けるため、
   * 秒の切り替わり直後に仕込む。それでも同期されたときは、入口が呼ばれた秒が仕込んだ秒と同じ場合だけ失敗とし、
   * 違う場合（途中で秒をまたいだ）は仕込み直す。
   */
  async function expectNotSyncedAt599(label, make) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const repo = mkRepo()
      const t = await alignSecond()
      make(repo, t)
      const before = readLock(repo)
      assert.equal(runHook(repo, 'post-merge', ['0']).status, 0, label)
      const cs = await settle(repo, 1200)
      if (cs.length === 0) {
        assert.equal(readLock(repo), before, `${label}: ロックはそのまま`)
        return
      }
      assert.ok(cs[0].start > t, `${label}: 599 秒なのに古いとして同期した（仕込んだ秒 ${t} のうちに入口が呼ばれた）`)
    }
    assert.fail(`${label}: 秒をまたがずに確かめられなかった`)
  }

  it('#93 R8: pid が生きていて started=今 − 599 → 古くない（境界の内側）', async () => {
    await expectNotSyncedAt599('live+599s', (repo, t) => writeLock(repo, lockText(LIVE_PID, t - 599)))
  })

  it('#93 R8: pid が生きていて started=今 − 600 → 古い（境界）', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(LIVE_PID, now() - 600))
    await expectSynced(repo, 'live+600s')
  })

  it('#93 R8: pid が生きていて started=今 − 3000 → 古い（pid の使い回しに備える）', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(LIVE_PID, now() - 3000))
    await expectSynced(repo, 'live+3000s')
  })

  const MALFORMED = [
    ['空のファイル', ''],
    ['行が無い（文字列だけ）', 'garbage\n'],
    ['pid が数でない', 'pid=abc\nstarted=123\n'],
    ['started が数でない', `pid=${LIVE_PID}\nstarted=xyz\n`],
    ['started の行が無い', `pid=${LIVE_PID}\n`],
    ['pid の行が無い', `started=${now()}\n`],
  ]

  for (const [label, text] of MALFORMED) {
    it(`#93 R8: 中身が不正（${label}）で更新時刻が新しい → 書いている途中とみなして古いとしない`, async () => {
      const repo = mkRepo()
      writeLock(repo, text, now())
      await expectNotSynced(repo, label)
    })
  }

  it('#93 R8: 中身が不正で更新時刻が 599 秒前 → 古くない（境界の内側）', async () => {
    await expectNotSyncedAt599('mtime 599', (repo, t) => writeLock(repo, 'garbage\n', t - 599))
  })

  it('#93 R8: 中身が不正で更新時刻が 600 秒前 → 古い（境界）', async () => {
    const repo = mkRepo()
    writeLock(repo, 'garbage\n', now() - 600)
    await expectSynced(repo, 'mtime 600')
  })

  it('#93 R8: 空のファイルで更新時刻が 600 秒以上前 → 古い', async () => {
    const repo = mkRepo()
    writeLock(repo, '', now() - 4000)
    await expectSynced(repo, 'empty old')
  })

  it('#93 R8: 中身が正しい形なら、更新時刻が古くても pid と started で判定する（生きていて started=今 − 10 → 古くない）', async () => {
    const repo = mkRepo()
    writeLock(repo, lockText(LIVE_PID, now() - 10), now() - 4000)
    await expectNotSynced(repo, 'valid but old mtime')
  })
})
