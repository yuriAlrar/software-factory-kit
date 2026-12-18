// #57 r8-r9（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  KIT_ROOT,
  addWorktree,
  cloneRepo,
  commitQuiet,
  commonDir,
  env,
  git,
  mkTmp,
  runSfk,
  writeFile,
  setupWorktreeSync,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R8 コミットのガードは、実際に git が使うフックで判定する', () => {
  const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')
  const relaySrc = path.join(KIT_ROOT, 'templates/sfk/hook-relay')
  const sfkHookSrc = path.join(KIT_ROOT, 'templates/githooks/commit-msg')

  function guard(cwd, command) {
    const r = spawnSync('bash', [DISPATCH, 'claude', 'pre-bash'], {
      cwd,
      env: env({ SFK_KIT_DIR: KIT_ROOT, SFK_PROJECT_ROOT: cwd, CLAUDE_PROJECT_DIR: cwd }),
      input: JSON.stringify({ cwd, tool_input: { command } }),
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    if (r.stdout.trim() === '') return { decision: 'allow', reason: '' }
    const o = JSON.parse(r.stdout).hookSpecificOutput
    return { decision: o.permissionDecision, reason: o.permissionDecisionReason ?? '' }
  }

  function plainRepo() {
    const dir = mkTmp('sfk57-guard-')
    git(dir, ['init', '-q', '-b', 'feature/issue57'])
    git(dir, ['config', 'user.email', 't@e'])
    git(dir, ['config', 'user.name', 't'])
    return dir
  }
  function putHook(file, src, mode = 0o755) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.copyFileSync(src, file)
    fs.chmodSync(file, mode)
  }
  const COMMIT = 'git commit -m "msg"'

  // #62: コミットは .sfk/sfk commit に一本化された。ガードは git commit を引数を問わず止め、
  // フックを通すことは sfk commit が .sfk/.githooks を直接確かめて行う（共通フック置き場の中継には頼らない）。
  function stageAndMsg(root, name = 'new.txt') {
    // sfk commit は GIT_CONFIG* を外すので、作者はグローバル設定や GIT_CONFIG_* に頼らずリポジトリのローカル設定で決める
    git(root, ['config', '--local', 'user.name', 'Test'])
    git(root, ['config', '--local', 'user.email', 'test@example.com'])
    writeFile(root, name, `${name}\n`)
    git(root, ['add', name])
    writeFile(root, 'msg.txt', '#57 R8 の確認\n')
  }
  const headOf = root => git(root, ['rev-parse', 'HEAD'])

  it('#57 R8: 共通フック置き場に中継があっても git commit は止める。決まった形の .sfk/sfk commit -F は通す（親でも worktree でも）', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc)
    writeFile(dir, 'a.txt', 'a')
    commitQuiet(dir)
    assert.equal(guard(dir, COMMIT).decision, 'deny')
    assert.ok(guard(dir, COMMIT).reason.includes('.sfk/sfk commit -F'))
    assert.equal(guard(dir, '.sfk/sfk commit -F msg.txt').decision, 'allow')
    const wt = addWorktree(dir)
    assert.equal(guard(wt, COMMIT).decision, 'deny')
    assert.equal(guard(wt, '.sfk/sfk commit -F msg.txt').decision, 'allow')
  })

  it('#57 R8: sfk commit は、親のチェックアウトでも、リンクされた worktree でも、その .sfk/.githooks の sfk のフックを通る（commit-msg が止めればコミットは増えない）', () => {
    const repo = cloneRepo()
    const wt = addWorktree(repo)
    for (const root of [repo, wt]) {
      stageAndMsg(root)
      const before = headOf(root)
      const r = runSfk(root, ['commit', '-F', 'msg.txt'])
      // sfk のフック（commit-msg）が止める。R3・R4 の終了コード 2 ではなく git の終了コード
      assert.notEqual(r.status, 0, `${root}\n${r.stdout}\n${r.stderr}`)
      assert.notEqual(r.status, 2, `${root}\n${r.stderr}`)
      assert.ok(`${r.stdout}${r.stderr}`.includes('決まりの確かめ'), `sfk の commit-msg フックの出力が無い: ${r.stderr}`)
      assert.equal(headOf(root), before, `${root}: コミットが増えた`)
    }
  })

  it('#57 R8: sfk の .sfk/.githooks が欠けているときは、sfk commit が終了コード 2 で止まり、理由に確かめたパスと ./.sfk/sfk update が出る', () => {
    const repo = cloneRepo()
    stageAndMsg(repo)
    fs.rmSync(path.join(repo, '.sfk/.githooks/commit-msg'))
    const before = headOf(repo)
    const r = runSfk(repo, ['commit', '-F', 'msg.txt'])
    assert.equal(r.status, 2, r.stderr)
    assert.equal(headOf(repo), before)
    assert.ok(r.stderr.includes(path.join(repo, '.sfk/.githooks/commit-msg')), r.stderr)
    assert.ok(r.stderr.includes('./.sfk/sfk update'), r.stderr)
  })

  it('#57 R8: 中継が実行できない（権限無し）なら止める', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc, 0o644)
    assert.equal(guard(dir, COMMIT).decision, 'deny')
  })

  it('#57 R8: sfk の中継でも sfk のフックでもない commit-msg なら止める', () => {
    const dir = plainRepo()
    fs.mkdirSync(path.join(dir, '.git/hooks'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.git/hooks/commit-msg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    assert.equal(guard(dir, COMMIT).decision, 'deny')
  })

  it('#57 R8: ローカル core.hooksPath=.sfk/.githooks（移行前）でも sfk commit は .sfk/.githooks を使う。その worktree に sfk のフックが無ければ止まる', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    stageAndMsg(repo)
    const before = headOf(repo)
    const r = runSfk(repo, ['commit', '-F', 'msg.txt'])
    assert.notEqual(r.status, 0, r.stderr)
    assert.notEqual(r.status, 2, '.sfk/.githooks は揃っているので R4 では止まらない')
    assert.equal(headOf(repo), before)

    const wt = addWorktree(repo)
    fs.rmSync(path.join(wt, '.sfk/.githooks'), { recursive: true, force: true })
    stageAndMsg(wt)
    const wtBefore = headOf(wt)
    const r2 = runSfk(wt, ['commit', '-F', 'msg.txt'])
    assert.equal(r2.status, 2, r2.stderr)
    assert.equal(headOf(wt), wtBefore)
    assert.ok(r2.stderr.includes('./.sfk/sfk update'), r2.stderr)
  })

  it('#57 R8: core.hooksPath=.husky で .husky/commit-msg が別物でも、sfk commit は .husky のフックを動かさず .sfk/.githooks のフックを通す', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    const mark = path.join(repo, 'husky-ran.txt')
    writeFile(repo, '.husky/commit-msg', `#!/bin/sh\necho ran > ${JSON.stringify(mark)}\nexit 0\n`, 0o755)
    putHook(path.join(repo, '.git/hooks/commit-msg'), relaySrc)
    stageAndMsg(repo)
    const before = headOf(repo)
    const r = runSfk(repo, ['commit', '-F', 'msg.txt'])
    assert.notEqual(r.status, 0, '.sfk/.githooks の commit-msg が止めるはず')
    assert.notEqual(r.status, 2, r.stderr)
    assert.equal(headOf(repo), before)
    assert.equal(fs.existsSync(mark), false, '.husky のフックが動いた')
  })

  it('#57 R8: --no-verify・-n・core.hooksPath を含むコマンドは、フックが正しくても止める', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc)
    for (const cmd of [
      'git commit --no-verify -m x',
      'git commit -n -m x',
      'git commit -nm x',
      'git -c core.hooksPath=/dev/null commit -m x',
    ]) {
      assert.equal(guard(dir, cmd).decision, 'deny', cmd)
    }
  })

  it('#57 R8: git commit 以外のコマンドは、フックが無くても通す', () => {
    const dir = plainRepo()
    for (const cmd of ['git status', 'ls -la', 'git log --oneline']) assert.equal(guard(dir, cmd).decision, 'allow', cmd)
  })
})

describe('#57 R9 status・doctor に入口の状態を出す', () => {
  const warnLines = out => out.split('\n').filter(l => /\[WARN\]/.test(l))

  it('#57 R9: status の git hooks: 行に、共通フック置き場のパスと「sfk 中継」が出る', () => {
    const repo = cloneRepo()
    const out = runSfk(repo, ['status']).stdout
    const line = out.split('\n').find(l => l.startsWith('git hooks:'))
    assert.ok(line, out)
    assert.ok(line.includes(path.join(commonDir(repo), 'hooks')), line)
    assert.match(line, /（sfk 中継）/)
  })

  it('#57 R9: status は core.hooksPath=.husky のとき「.husky（sfk 以外）」を出す', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    assert.match(runSfk(repo, ['status']).stdout, /git hooks:\s+\.husky（sfk 以外）/)
  })

  it('#57 R9: status は共通フック置き場に sfk 以外の commit-msg があるとき「sfk 以外」と出す', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    assert.match(runSfk(repo, ['status']).stdout, /git hooks:\s+\S*\.git\/hooks（sfk 以外）/)
  })

  it('#57 R9: doctor は中継があれば WARN を出さない（hooksPath の判定は OK）', () => {
    const repo = cloneRepo()
    const out = runSfk(repo, ['doctor']).stdout
    assert.deepEqual(warnLines(out), [], out)
    assert.match(out, /\[OK\]\s+\.sfk\/\.githooks\/post-checkout/)
  })

  it('#57 R9: doctor は sfk 以外の hooksPath（.husky）を WARN で示す', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.some(l => l.includes('.husky')), w.join('\n'))
  })

  it('#57 R9: doctor は共通フック置き場の sfk 以外のファイルを、そのパスつきで WARN する', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.some(l => l.includes(path.join(commonDir(repo), 'hooks/commit-msg'))), w.join('\n'))
  })

  it('#57 R9: doctor は中継が無いとき WARN する', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(commonDir(repo), 'hooks/commit-msg'))
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.length >= 1)
  })

  it('#57 R9: 「core.hooksPath が .githooks なら OK」はやめる（実際のフックが無ければ WARN）', () => {
    const repo = cloneRepo()
    writeFile(repo, '.githooks/post-checkout', '#!/bin/sh\n', 0o755)
    git(repo, ['config', '--local', 'core.hooksPath', '.githooks'])
    const w = warnLines(runSfk(repo, ['doctor']).stdout)
    assert.ok(w.length >= 1)
  })

  it('#57 R9: doctor の .sfk/.githooks/* の有無の確かめは残る（無ければ OK にならない）', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(repo, '.sfk/.githooks/post-checkout'))
    const lines = runSfk(repo, ['doctor']).stdout.split('\n').filter(l => l.includes('.sfk/.githooks/post-checkout'))
    assert.ok(lines.length >= 1)
    assert.ok(lines.every(l => !/\[OK\]/.test(l)), lines.join('\n'))
  })
})
