// #57 r2（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  ENV_DIR,
  KIT_ROOT,
  ZERO,
  addWorktree,
  cloneRepo,
  commonDir,
  env,
  git,
  isExec,
  mkTmp,
  nextSeq,
  runSync,
  setInclude,
  workingKitCopy,
  writeFile,
  setupWorktreeSync,
  waitRelayBg,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R2 中継（共通フック置き場）', () => {
  const kitHooks = fs.readdirSync(path.join(KIT_ROOT, 'templates/githooks'))

  it('#57 R2: kit の githooks と同じ名前の中継が、実行できる状態で共通フック置き場に置かれ、2 行目に印がある', () => {
    const repo = cloneRepo()
    for (const h of kitHooks) fs.rmSync(path.join(commonDir(repo), 'hooks', h), { force: true })
    runSync(repo, ['--quiet'])
    assert.ok(kitHooks.includes('commit-msg') && kitHooks.includes('pre-commit') && kitHooks.includes('post-checkout'))
    for (const h of kitHooks) {
      const p = path.join(commonDir(repo), 'hooks', h)
      assert.equal(isExec(p), true, h)
      assert.match(fs.readFileSync(p, 'utf8').split('\n')[1], /sfk-hook-relay:/, h)
    }
  })

  it('#57 R2: 中身が同じなら書き直さない', () => {
    const repo = cloneRepo()
    const p = path.join(commonDir(repo), 'hooks/commit-msg')
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(p, old, old)
    runSync(repo, ['--quiet'])
    assert.equal(fs.statSync(p).mtime.getTime(), old.getTime())
  })

  it('#57 R2: kit からフックが消えたら中継だけを消し、sfk の中継でないファイルは消さない', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
    const fakeKit = workingKitCopy()
    fs.copyFileSync(path.join(fakeKit, 'templates/githooks/pre-commit'), path.join(fakeKit, 'templates/githooks/post-merge'))
    runSync(repo, ['--quiet', '--force'], { SFK_LOCAL_SOURCE: fakeKit })
    assert.equal(isExec(path.join(hooks, 'post-merge')), true, '追加したフックの中継が置かれる')
    fs.rmSync(path.join(fakeKit, 'templates/githooks/post-merge'))
    runSync(repo, ['--quiet', '--force'], { SFK_LOCAL_SOURCE: fakeKit })
    assert.equal(fs.existsSync(path.join(hooks, 'post-merge')), false, 'kit から消えた中継は消える')
    assert.equal(fs.readFileSync(path.join(hooks, 'pre-push'), 'utf8'), '#!/bin/sh\necho mine\n')
    assert.equal(isExec(path.join(hooks, 'commit-msg')), true)
  })

  it('#57 R2: .sample で終わる別名は対象外（触れず、同名の中継は置かれる）', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'commit-msg'))
    fs.writeFileSync(path.join(hooks, 'commit-msg.sample'), 'sample-body\n')
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(hooks, 'commit-msg.sample'), 'utf8'), 'sample-body\n')
    assert.match(fs.readFileSync(path.join(hooks, 'commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  // ---- 中継の動き（1〜5） ----
  function relayRepo() {
    const dir = mkTmp('sfk57-relay-')
    git(dir, ['init', '-q', '-b', 'main'])
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) {
      const p = path.join(dir, '.git/hooks', h)
      fs.copyFileSync(path.join(KIT_ROOT, 'templates/sfk/hook-relay'), p)
      fs.chmodSync(p, 0o755)
    }
    return dir
  }
  const runRelay = (dir, hook, args = [], input = '', extra = {}) =>
    spawnSync('bash', [path.join(dir, '.git/hooks', hook), ...args], { cwd: dir, env: env(extra), input, encoding: 'utf8' })

  it('#57 R2-1: worktree の .sfk/.githooks/<フック名> が実行できれば、引数と標準入力をそのまま渡し、終了コードで終わる', () => {
    const dir = relayRepo()
    const out = path.join(dir, 'seen.txt')
    writeFile(dir, '.sfk/.githooks/pre-commit', `#!/bin/bash\nprintf '%s|' "$@" > '${out}'\ncat >> '${out}'\nexit 7\n`, 0o755)
    const r = runRelay(dir, 'pre-commit', ['a b', 'c'], 'STDIN-DATA')
    assert.equal(r.status, 7)
    assert.equal(fs.readFileSync(out, 'utf8'), 'a b|c|STDIN-DATA')
  })

  it('#57 R2-2: .sfk/.githooks/<フック名> が無く .sfk/sync.sh があれば、--quiet で 1 回流してから実行する', () => {
    const dir = relayRepo()
    const log = path.join(dir, 'sync-args.txt')
    writeFile(
      dir,
      '.sfk/sync.sh',
      `#!/bin/bash\necho "$@" >> '${log}'\nmkdir -p .sfk/.githooks\nprintf '#!/bin/bash\\nexit 3\\n' > .sfk/.githooks/commit-msg\nchmod +x .sfk/.githooks/commit-msg\n`,
      0o755,
    )
    const r = runRelay(dir, 'commit-msg', ['msgfile'])
    assert.equal(r.status, 3)
    assert.equal(fs.readFileSync(log, 'utf8').trim(), '--quiet')
  })

  it('#57 R2-4: 同期しても .sfk/.githooks/<フック名> が出来ないときは何もせず 0 で終わる（フェイルオープン）', () => {
    const dir = relayRepo()
    writeFile(dir, '.sfk/sync.sh', '#!/bin/bash\nexit 1\n', 0o755)
    for (const h of ['commit-msg', 'pre-commit']) assert.equal(runRelay(dir, h, ['x']).status, 0, h)
  })

  it('#57 R2-5: worktree に .sfk/sync.sh が無い（sfk 導入前）ときは何もせず 0 で終わる', () => {
    const dir = relayRepo()
    for (const h of ['commit-msg', 'pre-commit']) assert.equal(runRelay(dir, h, ['x']).status, 0, h)
    assert.equal(runRelay(dir, 'post-checkout', [ZERO, 'abc', '1']).status, 0)
    assert.equal(fs.existsSync(path.join(dir, '.sfk')), false)
  })

  it('#57 R2-3: post-checkout の第 1 引数がゼロハッシュのときだけ、親の kit から展開して引き継ぐ（それ以外は引き継がない）', () => {
    const parent = cloneRepo()
    const wt = addWorktree(parent, { hooks: false })
    assert.equal(fs.existsSync(path.join(wt, '.sfk/.githooks')), false, '前提: フックを通さない worktree には無い')
    const relay = path.join(commonDir(wt), 'hooks/post-checkout')
    const offline = { SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1', SFK_CACHE_DIR: mkTmp('sfk57-emptycache-') }
    const run = prev => spawnSync('bash', [relay, prev, 'deadbeef', '1'], { cwd: wt, env: env(offline), encoding: 'utf8' })

    const ordinary = run('1'.repeat(40))
    assert.equal(ordinary.status, 0)
    waitRelayBg(commonDir(wt)) // 中継が裏で走らせた同期が終わったあとの状態で確かめる（#100）
    assert.equal(fs.existsSync(path.join(wt, '.sfk/.githooks/post-checkout')), false, '通常のチェックアウトでは引き継がない')

    const created = run(ZERO)
    assert.equal(created.status, 0)
    assert.equal(isExec(path.join(wt, '.sfk/.githooks/post-checkout')), true, '作成の合図では親の kit から展開される')
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
  })
})

describe('#57 R2 結合: git worktree add で最新の sfk がそろい、コミットでフックが動く', () => {
  it('#57 R2: worktree add 直後に .sfk/.githooks/*・.claude/CLAUDE.md・.claude/agents/* がそろう', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/.githooks'), { recursive: true }) // 親側にも無い状態でも作成時に整う
    const wt = addWorktree(repo)
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) assert.equal(isExec(path.join(wt, '.sfk/.githooks', h)), true, h)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
    const agents = fs.readdirSync(path.join(wt, '.claude/agents')).filter(f => f.endsWith('.md'))
    assert.ok(agents.length >= 5)
  })

  it('#57 R2: worktree でのコミットで commit-msg が止め、pre-commit が動く', () => {
    const repo = cloneRepo()
    const marker = path.join(ENV_DIR, `pre-commit-ran-${nextSeq()}`)
    setInclude(repo, [], c => {
      c.commands = { ...(c.commands ?? {}), preCommitTest: `echo ran > '${marker}'`, testWatchPaths: ['src'] }
    })
    const wt = addWorktree(repo)
    writeFile(wt, 'src/a.txt', 'x\n')
    git(wt, ['add', 'src/a.txt'])
    const blocked = spawnSync('git', ['commit', '-m', '決まりに反するメッセージ'], { cwd: wt, env: env(), encoding: 'utf8' })
    assert.notEqual(blocked.status, 0)
    assert.match(blocked.stderr, /issue のブランチ/)

    const ok = spawnSync('git', ['commit', '-m', '通る\n\nNo-Issue: test'], { cwd: wt, env: env(), encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(fs.existsSync(marker), true, 'pre-commit が preCommitTest を流した')
  })

  it('#57 R2: オフラインでキャッシュ・ローカル元が無くても、作成時に親の kit から引き継がれる', () => {
    const repo = cloneRepo()
    const wt = addWorktree(repo, {
      extra: { SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1', SFK_CACHE_DIR: mkTmp('sfk57-emptycache-') },
    })
    assert.equal(isExec(path.join(wt, '.sfk/.githooks/commit-msg')), true)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
  })

  it('#57 R4: フックを通さずに作った worktree でも、同期（セッション開始と同じ入口）で欠けたファイルがそろう', () => {
    const repo = cloneRepo()
    const wt = addWorktree(repo, { hooks: false })
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), false)
    const r = spawnSync('bash', [path.join(wt, '.sfk/run-hook.sh'), 'claude', 'session-start'], {
      cwd: wt,
      env: env({ SFK_PROJECT_ROOT: wt, CLAUDE_PROJECT_DIR: wt }),
      input: '{}',
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
    assert.equal(isExec(path.join(wt, '.sfk/.githooks/commit-msg')), true)
  })
})
