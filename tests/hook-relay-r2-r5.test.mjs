// #93 R2 裏で走らせ git を待たせない / R5 出力と終了コード
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  SHA_A,
  SHA_B,
  calls,
  envFor,
  git,
  lockExists,
  mkRepo,
  runHook,
  spawnHook,
  waitCalls,
  waitUntil,
  writeLock,
  lockText,
  LIVE_PID,
} from './helpers/hook-relay.mjs'

describe('#93 R2 裏で走らせ、git の操作を待たせない', { concurrency: true }, () => {
  it('#93 R2: 入口が 15 秒かかっても git switch ... 2>&1 | cat は終わりを待たない（10 秒未満）で終わり、その時点で同期は走っていて、最後まで走る', async () => {
    const repo = mkRepo()
    const t0 = Date.now()
    const child = spawn('bash', ['-c', 'git switch -q other 2>&1 | cat'], {
      cwd: repo.root,
      env: envFor(repo, { FAKE_SLEEP: '15' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    await new Promise((resolve) => child.on('close', resolve))
    const elapsed = Date.now() - t0
    assert.ok(elapsed < 10000, `パイプの読み終わりまで ${elapsed}ms（入口は 15 秒かかる）`)
    assert.equal(out.includes('FAKE-'), false, '同期の出力が git の出力に混ざらない')
    // その時点で同期はまだ終わっていない（走っている最中か、これから始まる）
    assert.equal(
      calls(repo).some((c) => c.ended),
      false,
    )
    // そのあと最後まで走る
    const cs = await waitCalls(repo, 1, 40000)
    assert.equal(cs.filter((c) => c.ended).length, 1)
    assert.ok(cs[0].endSec - cs[0].start >= 14, `偽の入口が最後まで眠った ${JSON.stringify(cs[0])}`)
  })

  it('#93 R2: 裏の同期は標準入力を引き継がない（開けたままの標準入力でも EOF になる）・出力はフックに現れない', async () => {
    const repo = mkRepo()
    const { child, done } = spawnHook(repo, 'post-merge', ['0'], { keepStdin: true, extra: { FAKE_READ_STDIN: '1' } })
    const r = await done
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.equal(r.stderr, '')
    const cs = await waitCalls(repo, 1, 10000)
    child.stdin.end()
    assert.equal(cs.length, 1)
    assert.equal(cs[0].stdinRc, 1, '標準入力は /dev/null（read が EOF の 1 を返す）')
  })

  it('#93 R2: フックは同期の終わりを待たずに終わる（入口 15 秒でもフックは 10 秒未満・ロックは同期が終わるまで残る）', async () => {
    const repo = mkRepo()
    const r = runHook(repo, 'post-merge', ['0'], { extra: { FAKE_SLEEP: '15' } })
    assert.equal(r.status, 0)
    assert.ok(r.elapsed < 10000, `フックに ${r.elapsed}ms`)
    assert.equal(calls(repo).some((c) => c.ended), false)
    await waitCalls(repo, 1, 40000)
    assert.equal(await waitUntil(() => !lockExists(repo), 5000), true)
  })
})

describe('#93 R5 出力と終了コード', { concurrency: true }, () => {
  function twin() {
    // 中継あり・なしの同じ状態のリポジトリ（git の出力を比べる）
    const a = mkRepo({ relay: true })
    const b = mkRepo({ relay: false })
    return { a, b }
  }

  it('#93 R5: git switch の標準出力・標準エラーは、中継を置かない場合と同じ', async () => {
    const { a, b } = twin()
    const run = (repo) => {
      const r = spawn('bash', ['-c', 'git switch other 2>&1; echo "rc=$?"'], { cwd: repo.root, env: envFor(repo, {}) })
      return new Promise((resolve) => {
        let o = ''
        r.stdout.on('data', (d) => (o += d))
        r.on('close', () => resolve(o))
      })
    }
    const [outA, outB] = [await run(a), await run(b)]
    assert.equal(outA, outB)
    assert.ok(outA.endsWith('rc=0\n'))
    await waitCalls(a, 1)
  })

  it('#93 R5: git merge（早送り）の出力も、中継を置かない場合と同じ', async () => {
    const { a, b } = twin()
    for (const repo of [a, b]) git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'nosfk'])
    const run = (repo) => git(repo, ['merge', '--ff-only', 'other'])
    const outA = run(a)
    const outB = run(b)
    assert.equal(outA.replace(/[0-9a-f]{7,}/g, 'H'), outB.replace(/[0-9a-f]{7,}/g, 'H'))
    await waitCalls(a, 1)
  })

  it('#93 R5: フックの標準出力・標準エラーは空で、終了コード 0（同期の入口が失敗するとき・構文エラーのとき）', async () => {
    const repo = mkRepo()
    for (const [label, extra] of [['終了コード 3', { FAKE_EXIT: '3' }]]) {
      for (const [name, args] of [
        ['post-checkout', [SHA_A, SHA_B, '1']],
        ['post-merge', ['0']],
        ['post-rewrite', ['rebase']],
      ]) {
        const r = runHook(repo, name, args, { extra })
        assert.equal(r.status, 0, `${name} ${label}`)
        assert.equal(r.stdout, '', name)
        assert.equal(r.stderr, '', name)
        await waitCalls(repo, 1)
        await waitUntil(() => !lockExists(repo))
        fs.rmSync(repo.out, { recursive: true, force: true })
        fs.mkdirSync(repo.out)
      }
    }
    // 構文エラーの入口
    fs.writeFileSync(path.join(repo.root, '.sfk/sync.sh'), 'if then fi (((\n')
    const r = runHook(repo, 'post-merge', ['0'])
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.equal(r.stderr, '')
    assert.equal(await waitUntil(() => !lockExists(repo), 8000), true, '失敗してもロックは残らない')
  })

  it('#93 R5: .sfk/sync.sh が無い・ロックが取れない・途中の操作が終わらないときも、フックの終了コードは 0 で出力も空', async () => {
    const repo = mkRepo()
    // 入口なし
    fs.rmSync(path.join(repo.root, '.sfk/sync.sh'))
    let r = runHook(repo, 'post-checkout', [SHA_A, SHA_B, '1'])
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
    // ロックが取れない（生きているプロセスの新しいロック）
    const repo2 = mkRepo()
    writeLock(repo2, lockText(LIVE_PID, Math.floor(Date.now() / 1000)))
    r = runHook(repo2, 'post-merge', ['0'])
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
    // 途中の操作が終わらない
    const repo3 = mkRepo()
    fs.writeFileSync(path.join(repo3.gitDir, 'MERGE_HEAD'), `${SHA_A}\n`)
    r = runHook(repo3, 'post-rewrite', ['rebase'], { extra: { SFK_HOOK_SYNC_WAIT_SECONDS: '0' } })
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
    await waitUntil(() => !lockExists(repo3), 5000)
    assert.equal(calls(repo3).length, 0)
  })

  it('#93 R5: 同期の入口が失敗しても git switch の終了コードは 0', async () => {
    const repo = mkRepo()
    const r = spawn('bash', ['-c', 'git switch -q other; echo "rc=$?"'], { cwd: repo.root, env: envFor(repo, { FAKE_EXIT: '9' }) })
    let out = ''
    r.stdout.on('data', (d) => (out += d))
    await new Promise((resolve) => r.on('close', resolve))
    assert.equal(out.trim(), 'rc=0')
    await waitCalls(repo, 1)
  })
})
