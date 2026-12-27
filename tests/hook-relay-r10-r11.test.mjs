// #93 R10 途中の操作の間は待つ / R11 同期の入口の呼び方
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  SHA_A,
  SHA_B,
  addWorktree,
  calls,
  commit,
  envFor,
  git,
  lockExists,
  lockPath,
  mkRepo,
  mkTmp,
  runHook,
  settle,
  sleep,
  waitCalls,
  waitUntil,
} from './helpers/hook-relay.mjs'

const MARKERS = [
  ['rebase-merge', 'dir'],
  ['rebase-apply', 'dir'],
  ['MERGE_HEAD', 'file'],
  ['CHERRY_PICK_HEAD', 'file'],
  ['REVERT_HEAD', 'file'],
  ['BISECT_LOG', 'file'],
]
function putMarker(gitDir, [name, kind]) {
  const p = path.join(gitDir, name)
  if (kind === 'dir') fs.mkdirSync(p, { recursive: true })
  else fs.writeFileSync(p, `${SHA_A}\n`)
  return p
}
const rmMarker = (p) => fs.rmSync(p, { recursive: true, force: true })

/**
 * ロックを別プロセスで見張る（このプロセスの他のテストが同期的に子プロセスを待っても、観測が止まらない）。
 * 戻り値の result は { seen: <最初にロックを見たミリ秒>, gone: <消えたのを見たミリ秒> }（timeoutMs までに見えない・消えなければ 0）。
 * seen は取った時刻より遅れることがあり、gone - seen は持っていた時間を少なめに見積もる。
 * stop() で見張りを止める（assert が落ちた経路でも finally で呼ぶ）。見張りが起動しない・ready が来ないときは例外
 */
async function watchLock(file, timeoutMs, readyTimeoutMs = 15000) {
  const watcher = spawn(
    process.execPath,
    [
      '-e',
      `const fs=require('fs');const [f,to]=process.argv.slice(1);let seen=0;console.log('ready')
const done=(gone)=>{console.log(JSON.stringify({seen,gone}));process.exit(0)}
setTimeout(()=>done(0),Number(to))
setInterval(()=>{const e=fs.existsSync(f);if(e&&!seen)seen=Date.now();if(!e&&seen)done(Date.now())},20)`,
      file,
      String(timeoutMs),
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const stop = () => {
    if (watcher.exitCode === null && watcher.signalCode === null) watcher.kill('SIGKILL')
  }
  let out = ''
  let onReady
  let onFail
  const ready = new Promise((resolve, reject) => {
    onReady = resolve
    onFail = reject
  })
  const readyTimer = setTimeout(() => onFail(new Error(`見張りが ${readyTimeoutMs}ms 以内に起動しない`)), readyTimeoutMs)
  watcher.on('error', (e) => onFail(e))
  watcher.stdout.on('data', (d) => {
    out += d
    if (out.includes('ready')) onReady()
  })
  const result = new Promise((resolve) =>
    watcher.on('close', () => resolve(JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '{"seen":0,"gone":0}'))),
  )
  try {
    await ready
  } catch (e) {
    stop()
    throw e
  } finally {
    clearTimeout(readyTimer)
  }
  return { result, stop }
}

describe('#93 R10 途中の操作の間は待つ', { concurrency: true }, () => {
  for (const marker of MARKERS) {
    it(`#93 R10: ${marker[0]} がある間は同期せず（ロックは持ち続ける）、無くなると同期する`, async () => {
      const repo = mkRepo()
      const p = putMarker(repo.gitDir, marker)
      const r = runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '60' } })
      assert.equal(r.status, 0)
      assert.ok(r.elapsed < 25000, `フックは待ち（60 秒）に付き合わない（${r.elapsed}ms）`)
      assert.equal(await waitUntil(() => lockExists(repo), 10000), true, 'ロックを取った')
      assert.equal((await settle(repo, 1000)).length, 0, '途中の操作の間は入口を呼ばない')
      assert.equal(lockExists(repo), true, '待つ間もロックは持ち続ける')
      rmMarker(p)
      const cs = await waitCalls(repo, 1, 15000)
      assert.equal(cs.length, 1)
      assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
    })
  }

  it('#93 R10: 待っても終わらない（待ち 2 秒）ときは、同期せずにロックを消して抜ける', async () => {
    const repo = mkRepo()
    putMarker(repo.gitDir, MARKERS[0])
    const r = runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '2' } })
    assert.equal(r.status, 0)
    assert.equal(await waitUntil(() => !lockExists(repo), 12000), true, 'ロックが消える')
    assert.equal((await settle(repo, 1000)).length, 0)
  })

  it('#93 R10: 待ち 0 秒 → 途中の操作の状態なら待たず、同期せずにロックを消す', async () => {
    const repo = mkRepo()
    putMarker(repo.gitDir, MARKERS[2])
    const r = runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '0' } })
    assert.equal(r.status, 0)
    assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
    assert.equal((await settle(repo, 1000)).length, 0)
  })

  it('#93 R10: 待ち 0 秒でも、途中の操作でなければ同期する', async () => {
    const repo = mkRepo()
    runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '0' } })
    assert.equal((await waitCalls(repo, 1)).length, 1)
  })

  for (const [label, value] of [['未設定', null], ['空', ''], ['整数でない', 'abc'], ['負', '-1'], ['小数', '1.5']]) {
    it(`#93 R10: SFK_HOOK_SYNC_WAIT_SECONDS が${label}のときは既定（60 秒）で、0 の「待たない」ではない`, async () => {
      const repo = mkRepo()
      const p = putMarker(repo.gitDir, MARKERS[1])
      runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: value } })
      assert.equal(await waitUntil(() => lockExists(repo), 10000), true, 'ロックを取った')
      assert.equal((await settle(repo, 1000)).length, 0)
      assert.equal(lockExists(repo), true, '既定の待ちの間は、ロックを持って待っている')
      rmMarker(p)
      assert.equal((await waitCalls(repo, 1, 15000)).length, 1)
    })
  }

  // 先頭 0 の値は 10 進として読む（00 は 0、01 は 1、08 は 8、010 は 10）
  it('#93 R10: SFK_HOOK_SYNC_WAIT_SECONDS=00 は 0 秒（待たずにロックを消して抜ける）・標準エラーは空', async () => {
    const repo = mkRepo()
    putMarker(repo.gitDir, MARKERS[2])
    const r = runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '00' } })
    assert.deepEqual([r.status, r.stderr], [0, ''])
    assert.equal(await waitUntil(() => !lockExists(repo), 8000), true)
    assert.equal((await settle(repo, 1000)).length, 0)
  })

  it('#93 R10: SFK_HOOK_SYNC_WAIT_SECONDS=01 は 1 秒（0 ではない）。終わらない操作のもとで、ロックを 1 秒近く以上持って待ってから、同期せずにロックを消す・標準エラーは空', async () => {
    const repo = mkRepo()
    putMarker(repo.gitDir, MARKERS[2])
    // ロックを持っていた時間は、別プロセスで測る（同じプロセスの他のテストが同期的に子プロセスを待つと、こちらの観測が止まるため）
    const watcher = spawn(
      process.execPath,
      [
        '-e',
        `const fs=require('fs');const f=process.argv[1];console.log('ready');let seen=0;const to=setTimeout(()=>{console.log(JSON.stringify({seen,gone:0}));process.exit(0)},30000);const t=setInterval(()=>{const e=fs.existsSync(f);if(e&&!seen)seen=Date.now();if(!e&&seen){console.log(JSON.stringify({seen,gone:Date.now()}));clearInterval(t);clearTimeout(to)}},5)`,
        path.join(repo.common, 'sfk-sync.lock'),
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    let out = ''
    let onReady
    const ready = new Promise((resolve) => (onReady = resolve))
    watcher.stdout.on('data', (d) => {
      out += d
      if (out.includes('ready')) onReady()
    })
    const watched = new Promise((resolve) => watcher.on('close', resolve))
    await ready
    const r = runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '01' } })
    assert.deepEqual([r.status, r.stderr], [0, ''])
    await watched
    const { seen, gone } = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop())
    assert.ok(seen > 0 && gone > 0, 'ロックを取り、やがて消した')
    assert.ok(gone - seen >= 800, `ロックを持っていた時間 ${gone - seen}ms（1 秒待つ）`)
    assert.equal((await settle(repo, 800)).length, 0)
  })

  // 終わらない操作のもとで、ロックを持っていた時間を見る。中継は眠った回数で数えるので、負荷で遅れても実際に持つ時間は値の秒数より短くならない。
  // 下限: 見張りが最初に見た時刻から消えた時刻までで測る（少なめに見積もる）。見張りの起き遅れの分として 0.5 秒だけ差し引く（0 秒・1 秒とは十分に分かれる）。
  // 上限: 既定（60 秒）と分けるためだけに取り、値（8・10 秒）との間に十分な余裕を置く（負荷で延びても揺れない）
  for (const value of ['08', '010']) {
    const sec = Number(value)
    it(`#93 R10: SFK_HOOK_SYNC_WAIT_SECONDS=${value} は 10 進（${sec} 秒）。0 でも既定（60 秒）でもなく、終わらない操作のもとでロックを ${sec} 秒近く以上持って待ち、既定より前に同期せずにロックを消す・標準エラーは空`, async () => {
      const repo = mkRepo()
      putMarker(repo.gitDir, MARKERS[2])
      const { result, stop } = await watchLock(lockPath(repo), 50000)
      try {
        const r = runHook(repo, 'post-merge', ['0'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: value } })
        assert.deepEqual([r.status, r.stderr], [0, ''])
        const { seen, gone } = await result
        assert.ok(seen > 0, 'ロックを取った')
        assert.ok(gone > 0, 'フックから 50 秒以内にロックを消した（既定の 60 秒は待っていない）')
        const held = gone - seen
        assert.ok(held >= sec * 1000 - 500, `ロックを ${sec} 秒近く以上持って待った（0 秒ではない）: ${held}ms`)
        assert.ok(held < 45000, `既定（60 秒）ではない: ${held}ms`)
        assert.equal(lockExists(repo), false)
        assert.equal((await settle(repo, 800)).length, 0, '終わらない操作のもとでは同期しない')
      } finally {
        stop()
      }
    })
  }

  it('#93 R10: リンクされた worktree では、その worktree の git ディレクトリの途中の操作を見る（自分の MERGE_HEAD があれば待つ）', async () => {
    const repo = mkRepo()
    const wt = addWorktree(repo)
    const p = putMarker(wt.gitDir, ['MERGE_HEAD', 'file'])
    assert.notEqual(wt.gitDir, repo.gitDir)
    runHook(wt, 'post-merge', ['0'], { cwd: wt.root, extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '20' } })
    assert.equal((await settle(repo, 1500)).length, 0)
    rmMarker(p)
    const cs = await waitCalls(repo, 1, 15000)
    assert.equal(cs[0].cwd, wt.root)
  })

  it('#93 R10: 親のチェックアウトが途中の操作でも、リンクされた worktree の同期は待たない', async () => {
    const repo = mkRepo()
    const wt = addWorktree(repo)
    putMarker(repo.gitDir, ['MERGE_HEAD', 'file'])
    putMarker(repo.gitDir, ['rebase-merge', 'dir'])
    runHook(wt, 'post-merge', ['0'], { cwd: wt.root, extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '20' } })
    const cs = await waitCalls(repo, 1, 8000)
    assert.equal(cs.length, 1)
    assert.equal(cs[0].cwd, wt.root)
  })

  it('#93 R10: 結合: rebase が衝突で止まり、待ちのうちに続けなかったときは同期せず、git rebase --continue で終わったとき改めて同期する', async () => {
    const repo = mkRepo()
    const off = (args) => git(repo, ['-c', 'core.hooksPath=/dev/null', ...args])
    fs.writeFileSync(path.join(repo.root, 'c.txt'), 'base\n')
    commit(repo, 'base')
    off(['switch', '-q', '-c', 'feat'])
    fs.writeFileSync(path.join(repo.root, 'c.txt'), 'feat\n')
    commit(repo, 'feat')
    off(['switch', '-q', 'main'])
    fs.writeFileSync(path.join(repo.root, 'c.txt'), 'main\n')
    commit(repo, 'main')
    off(['switch', '-q', 'feat'])
    const r = spawnSync('git', ['rebase', 'main'], { cwd: repo.root, env: envFor(repo, { SFK_HOOK_SYNC_WAIT_SECONDS: '2' }), encoding: 'utf8' })
    assert.notEqual(r.status, 0, '衝突で止まる')
    assert.equal(fs.existsSync(path.join(repo.gitDir, 'rebase-merge')) || fs.existsSync(path.join(repo.gitDir, 'rebase-apply')), true)
    assert.equal(await waitUntil(() => !lockExists(repo), 12000), true, '待ちきれずにロックを消す')
    assert.equal(calls(repo).length, 0, '途中の間は同期しない')
    fs.writeFileSync(path.join(repo.root, 'c.txt'), 'resolved\n')
    git(repo, ['add', 'c.txt'])
    git(repo, ['rebase', '--continue'], { GIT_EDITOR: 'true' })
    assert.equal((await waitCalls(repo, 1, 15000)).length >= 1, true, '終わりの post-rewrite で改めて同期する')
  })
})

describe('#93 R11 同期の入口の呼び方', { concurrency: true }, () => {
  it('#93 R11: bash .sfk/sync.sh --quiet（引数は --quiet だけ）・作業ディレクトリは worktree のルート・SFK_PROJECT_ROOT は絶対パス', async () => {
    const repo = mkRepo()
    runHook(repo, 'post-merge', ['0'])
    const [c] = await waitCalls(repo, 1)
    assert.deepEqual(c.args, ['--quiet'])
    assert.equal(c.cwd, fs.realpathSync(repo.root))
    assert.equal(c.env.SFK_PROJECT_ROOT, fs.realpathSync(repo.root))
    assert.equal(path.isAbsolute(c.env.SFK_PROJECT_ROOT), true)
    assert.equal(c.env.SFK_WORKTREE_CREATED, '<unset>')
  })

  it('#93 R11: GIT_DIR・GIT_WORK_TREE・GIT_INDEX_FILE・GIT_PREFIX・GIT_COMMON_DIR は消して呼ぶ（フックの環境に有っても）', async () => {
    const repo = mkRepo()
    runHook(repo, 'post-merge', ['0'], {
      extra: {
        GIT_DIR: repo.gitDir,
        GIT_WORK_TREE: repo.root,
        GIT_INDEX_FILE: path.join(repo.gitDir, 'index'),
        GIT_PREFIX: '',
        GIT_COMMON_DIR: repo.gitDir,
      },
    })
    const [c] = await waitCalls(repo, 1)
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) assert.equal(c.env[k], '<unset>', k)
  })

  it('#93 R11: 実際の git switch から呼ばれたときも GIT_* は消えている', async () => {
    const repo = mkRepo()
    git(repo, ['switch', '-q', 'other'])
    const [c] = await waitCalls(repo, 1)
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) assert.equal(c.env[k], '<unset>', k)
    assert.deepEqual(c.args, ['--quiet'])
  })

  it('#93 R11: 作業ツリーのサブディレクトリでフックが呼ばれても、作業ディレクトリは worktree のルート', async () => {
    const repo = mkRepo()
    const sub = path.join(repo.root, 'sub/deep')
    fs.mkdirSync(sub, { recursive: true })
    runHook(repo, 'post-merge', ['0'], { cwd: sub, extra: { GIT_PREFIX: 'sub/deep/' } })
    const [c] = await waitCalls(repo, 1)
    assert.equal(c.cwd, fs.realpathSync(repo.root))
    assert.equal(c.env.SFK_PROJECT_ROOT, fs.realpathSync(repo.root))
    assert.equal(c.env.GIT_PREFIX, '<unset>')
  })

  it('#93 R11: リンクされた worktree では、その worktree の .sfk/sync.sh を、その worktree のルートで呼ぶ', async () => {
    const repo = mkRepo()
    const wt = addWorktree(repo)
    runHook(wt, 'post-merge', ['0'], { cwd: wt.root })
    const [c] = await waitCalls(repo, 1)
    assert.equal(c.cwd, fs.realpathSync(wt.root))
    assert.equal(c.env.SFK_PROJECT_ROOT, fs.realpathSync(wt.root))
  })

  it('#93 R11: その worktree に .sfk/sync.sh が無い（sfk 導入前のブランチ）なら、何もせずに抜ける（ロックも取らない）', async () => {
    const repo = mkRepo()
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'nosfk'])
    assert.equal(fs.existsSync(path.join(repo.root, '.sfk/sync.sh')), false)
    for (const [name, args] of [
      ['post-merge', ['0']],
      ['post-checkout', [SHA_A, SHA_B, '1']],
      ['post-rewrite', ['rebase']],
    ]) {
      const r = runHook(repo, name, args)
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], name)
    }
    assert.equal((await settle(repo, 1000)).length, 0)
    assert.equal(lockExists(repo), false)
  })

  it('#93 R11: 実際の git switch nosfk（入口の無いブランチへ）でも何も起きず、ロックも残らない', async () => {
    const repo = mkRepo()
    git(repo, ['switch', '-q', 'nosfk'])
    assert.equal((await settle(repo, 1000)).length, 0)
    assert.equal(lockExists(repo), false)
  })

  it('#93 R11: 作業ツリーの外（bare リポジトリ）では何もしない（終了コード 0・出力なし）', async () => {
    const repo = mkRepo()
    const bare = path.join(mkTmp('sfk93-bare-'), 'b.git')
    git(repo, ['clone', '-q', '--bare', repo.root, bare])
    fs.mkdirSync(path.join(bare, 'hooks'), { recursive: true })
    fs.copyFileSync(path.join(repo.common, 'hooks/post-merge'), path.join(bare, 'hooks/post-merge'))
    fs.chmodSync(path.join(bare, 'hooks/post-merge'), 0o755)
    const r = spawnSync(path.join(bare, 'hooks/post-merge'), ['0'], { cwd: bare, env: envFor(repo, { GIT_DIR: bare }), encoding: 'utf8' })
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
    assert.equal((await settle(repo, 1000)).length, 0)
  })
})
