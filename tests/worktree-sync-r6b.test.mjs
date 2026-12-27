// #57 r6b（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  ENV_DIR,
  KIT_ROOT,
  SECRET,
  addWorktree,
  assertNoMarks,
  cloneRepo,
  commonDir,
  env,
  git,
  nextSeq,
  runCreated,
  runSync,
  setInclude,
  syncState,
  writeFile,
  setupWorktreeSync,
  waitRelayBg,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R6 worktree を作った時点で 1 回だけ、PJ の写す一覧を親から写す', () => {
  function parentWithEnv(include = ['.env']) {
    const repo = cloneRepo()
    setInclude(repo, include)
    writeFile(repo, '.env', SECRET, 0o600)
    return repo
  }

  it('#57 R6: ファイルの要素なのに親ではディレクトリ、またはその逆のときは飛ばす', () => {
    const repo = cloneRepo()
    setInclude(repo, ['conf', 'd/'])
    writeFile(repo, 'conf/x.txt', 'X') // ファイルの要素 conf が親ではディレクトリ
    writeFile(repo, 'd', 'file-not-dir') // ディレクトリの要素 d/ が親ではファイル
    const wt = addWorktree(repo)
    assert.equal(fs.existsSync(path.join(wt, 'conf')), false)
    assert.equal(fs.existsSync(path.join(wt, 'd')), false)
    assert.equal(runCreated(wt, ['--quiet']).status, 0)
  })

  it('#57 R6: 親のパスがシンボリックリンクなら指す先の中身をファイルとして写す。指す先が無ければ飛ばす', () => {
    const repo = cloneRepo()
    setInclude(repo, ['link.env', 'broken.env', '.env'])
    writeFile(repo, 'real.env', SECRET, 0o600)
    fs.symlinkSync('real.env', path.join(repo, 'link.env'))
    fs.symlinkSync('does-not-exist', path.join(repo, 'broken.env'))
    writeFile(repo, '.env', 'plain')
    const wt = addWorktree(repo)
    const st = fs.lstatSync(path.join(wt, 'link.env'))
    assert.equal(st.isSymbolicLink(), false)
    assert.equal(st.isFile(), true)
    assert.equal(fs.readFileSync(path.join(wt, 'link.env'), 'utf8'), SECRET)
    assert.equal(fs.existsSync(path.join(wt, 'broken.env')), false)
    assert.equal(fs.lstatSync(path.join(wt, 'broken.env'), { throwIfNoEntry: false }), undefined)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), 'plain', '1 つ失敗・スキップしても残りは写す')
  })

  it('#57 R6: 写したことの知らせは標準エラーに [sfk] で始まる 1 行（パス列挙）。標準出力・状態ファイルに中身もパスも出さない', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env', '.env.local'])
    writeFile(repo, '.env', SECRET, 0o600)
    writeFile(repo, '.env.local', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    const statusFile = path.join(ENV_DIR, `st-${nextSeq()}`)
    const r = runCreated(wt, ['--status-file', statusFile])
    assert.equal(r.status, 0)
    assert.match(r.stderr, /^\[sfk\] worktree に写しました: .*\.env.*\.env\.local/m)
    for (const text of [r.stdout, r.stderr, fs.readFileSync(statusFile, 'utf8')]) assert.equal(text.includes(SECRET), false)
    assert.equal(r.stdout.includes('worktree に写しました'), false)
    assert.equal(fs.readFileSync(statusFile, 'utf8').includes('.env'), false)
  })

  it('#57 R6: --quiet のときは何も出さない（写しは行う）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'])
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    const r = runCreated(wt, ['--quiet'])
    assert.equal(r.status, 0)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
    assert.equal(r.stderr.includes('写しました'), false)
    assert.equal(r.stdout.includes('写しました'), false)
    assert.equal(r.stdout.includes(SECRET) || r.stderr.includes(SECRET), false)
  })

  it('#57 R6: kit.autoSync=false でも写しは行う（作成の合図）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'], c => { c.kit.autoSync = false })
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

  it('#57 R6: kit.autoSync=false でも、フックを通さない worktree の作成の合図の同期で写しは行う', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'], c => { c.kit.autoSync = false })
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    assert.equal(runCreated(wt, ['--quiet']).status, 0)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

  it('#57 R6: kit.autoSync=false のとき kit の同期・展開は行わない（--force 無し）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'], c => { c.kit.autoSync = false })
    const wt = addWorktree(repo, { hooks: false })
    const r = syncState(wt, [], { SFK_WORKTREE_CREATED: '1' })
    assert.equal(r.status, 0)
    assert.equal(r.state, 'skipped')
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), false)
  })

  it('#57 R6: Git フックを通らずに作った worktree では、sync.sh を流しても（何回でも）写さない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    assert.equal(runSync(wt, ['--quiet']).status, 0)
    assert.equal(runSync(wt, ['--quiet', '--force']).status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
    assertNoMarks(wt, repo)
  })

  it('#57 R6: 前の HEAD が全 0 でない post-checkout（通常のチェックアウト）では写さない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    const relay = path.join(commonDir(wt), 'hooks/post-checkout')
    const r = spawnSync('bash', [relay, '1'.repeat(40), 'deadbeef', '1'], { cwd: wt, env: env(), encoding: 'utf8' })
    assert.equal(r.status, 0)
    waitRelayBg(commonDir(wt)) // 中継が裏で走らせた同期が終わったあとの状態で確かめる（#100）
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: セッション開始の同期では写さない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo, { hooks: false })
    spawnSync('bash', [path.join(wt, '.sfk/run-hook.sh'), 'claude', 'session-start'], {
      cwd: wt, env: env({ SFK_PROJECT_ROOT: wt, CLAUDE_PROJECT_DIR: wt }), input: '{}', encoding: 'utf8',
    })
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: 作成の合図でも、親のチェックアウトでは何も写さず、worktree に .sfk/sync.sh が無いときも何もしない', () => {
    const repo = parentWithEnv()
    assert.equal(runCreated(repo, ['--quiet']).status, 0)
    assertNoMarks(repo, repo)
    const wt = addWorktree(repo, { hooks: false })
    fs.rmSync(path.join(wt, '.sfk/sync.sh'))
    const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/git-entry.sh'), wt, 'copy', '--quiet'], { cwd: wt, env: env({ SFK_WORKTREE_CREATED: '1' }), encoding: 'utf8' })
    assert.equal(r.status, 0)
    assert.equal(fs.existsSync(path.join(wt, '.env')), false)
  })

  it('#57 R6: 作成の合図がもう一度来ても、worktree 側にあるものを上書きしない', () => {
    const repo = parentWithEnv()
    const wt = addWorktree(repo)
    fs.writeFileSync(path.join(wt, '.env'), 'edited')
    runCreated(wt, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), 'edited')
  })

  it('#57 R10: 写しの途中で 1 つのパスが失敗しても、残りを写し、終了コード 0', () => {
    const repo = cloneRepo()
    setInclude(repo, ['locked/.env', '.env'])
    writeFile(repo, 'locked/.env', 'L')
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    fs.mkdirSync(path.join(wt, 'locked'))
    fs.chmodSync(path.join(wt, 'locked'), 0o555)
    const r = runCreated(wt, ['--quiet'])
    assert.equal(r.status, 0)
    assert.equal(fs.existsSync(path.join(wt, 'locked/.env')), false)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

})
