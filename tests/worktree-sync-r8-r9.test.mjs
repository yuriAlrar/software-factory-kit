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

  it('#57 R8: hooksPath 無し・共通フック置き場に中継 → 親のチェックアウトでも、リンクされた worktree でも通す', () => {
    const dir = plainRepo()
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc)
    writeFile(dir, 'a.txt', 'a')
    commitQuiet(dir)
    assert.equal(guard(dir, COMMIT).decision, 'allow')
    const wt = addWorktree(dir)
    assert.equal(guard(wt, COMMIT).decision, 'allow')
  })

  it('#57 R8: フックが何も無いなら止める。理由に確かめた置き場のパスと ./.sfk/sfk update が出る', () => {
    const dir = plainRepo()
    const r = guard(dir, COMMIT)
    assert.equal(r.decision, 'deny')
    assert.ok(r.reason.includes(path.join(dir, '.git/hooks')), r.reason)
    assert.ok(r.reason.includes('./.sfk/sfk update'), r.reason)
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

  it('#57 R8: ローカル core.hooksPath=.sfk/.githooks（移行前）で、その worktree に sfk のフックがあれば通し、無い worktree は止める', () => {
    const dir = plainRepo()
    fs.writeFileSync(path.join(dir, '.gitignore'), '.sfk/.githooks/\n')
    git(dir, ['config', 'core.hooksPath', '.sfk/.githooks'])
    assert.equal(guard(dir, COMMIT).decision, 'deny', '無い')
    putHook(path.join(dir, '.sfk/.githooks/commit-msg'), sfkHookSrc)
    assert.equal(guard(dir, COMMIT).decision, 'allow')
    writeFile(dir, 'a.txt', 'a')
    commitQuiet(dir)
    git(dir, ['add', '-f', '.sfk/.githooks/commit-msg']) // 追跡して worktree にも出るようにしない（無い worktree を作る）
    git(dir, ['reset', '-q', '.sfk/.githooks/commit-msg'])
    const wt = addWorktree(dir, { hooks: false })
    assert.equal(fs.existsSync(path.join(wt, '.sfk/.githooks/commit-msg')), false)
    assert.equal(guard(wt, COMMIT).decision, 'deny')
  })

  it('#57 R8: core.hooksPath=.husky で .husky/commit-msg が sfk のものでないなら止める。理由に .husky が出る', () => {
    const dir = plainRepo()
    git(dir, ['config', 'core.hooksPath', '.husky'])
    writeFile(dir, '.husky/commit-msg', '#!/bin/sh\nnpx commitlint\n', 0o755)
    putHook(path.join(dir, '.git/hooks/commit-msg'), relaySrc) // 共通フック置き場に中継があっても、git は使わない
    const r = guard(dir, COMMIT)
    assert.equal(r.decision, 'deny')
    assert.ok(r.reason.includes('.husky'), r.reason)
    assert.ok(r.reason.includes('./.sfk/sfk update'), r.reason)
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
