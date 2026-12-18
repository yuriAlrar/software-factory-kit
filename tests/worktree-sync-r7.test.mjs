// #57 r7（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { planAndApply } from '../scripts/upgrade-templates.mjs'
import {
  ENV_DIR,
  KIT_ROOT,
  cloneRepo,
  commonDir,
  env,
  git,
  isExec,
  localHooksPath,
  mkTmp,
  nextSeq,
  runSfk,
  runSync,
  writeFile,
  setupWorktreeSync,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R7 既存の core.hooksPath の扱い', () => {
  it('#57 R7-1: ローカル core.hooksPath=.sfk/.githooks は同期で外れ、共通フック置き場に中継が置かれる', () => {
    const repo = cloneRepo()
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) fs.rmSync(path.join(commonDir(repo), 'hooks', h))
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    const r = runSync(repo, ['--quiet'])
    assert.equal(r.status, 0)
    assert.equal(localHooksPath(repo), '')
    assert.match(fs.readFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-1: sfk update でも同じく外れる', () => {
    const repo = cloneRepo()
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    const r = runSfk(repo, ['update'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(localHooksPath(repo), '')
  })

  it('#57 R7-1: 旧式の .githooks（post-checkout が無いもの）も外れ、post-checkout があるものは触れない', () => {
    const legacy = cloneRepo()
    writeFile(legacy, '.githooks/commit-msg', '#!/bin/sh\nexit 0\n', 0o755)
    git(legacy, ['config', '--local', 'core.hooksPath', '.githooks'])
    runSync(legacy, ['--quiet'])
    assert.equal(localHooksPath(legacy), '')

    const withPc = cloneRepo()
    writeFile(withPc, '.githooks/commit-msg', '#!/bin/sh\nexit 0\n', 0o755)
    writeFile(withPc, '.githooks/post-checkout', '#!/bin/sh\nexit 0\n', 0o755)
    git(withPc, ['config', '--local', 'core.hooksPath', '.githooks'])
    runSync(withPc, ['--quiet'])
    assert.equal(localHooksPath(withPc), '.githooks')
  })

  it('#57 R7-2: .husky のような別の core.hooksPath には触れない（中継は置く）', () => {
    const repo = cloneRepo()
    fs.rmSync(path.join(commonDir(repo), 'hooks/commit-msg'))
    git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    runSync(repo, ['--quiet'])
    assert.equal(localHooksPath(repo), '.husky')
    assert.match(fs.readFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-3: 共通フック置き場に sfk の中継でない同名ファイルがあれば、書き換えず消さず、そのフックの中継は置かない', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'commit-msg'))
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.writeFileSync(path.join(hooks, 'commit-msg'), '#!/bin/sh\necho custom\n', { mode: 0o755 })
    runSync(repo, ['--quiet'])
    runSync(repo, ['--quiet', '--force'])
    assert.equal(fs.readFileSync(path.join(hooks, 'commit-msg'), 'utf8'), '#!/bin/sh\necho custom\n')
    assert.match(fs.readFileSync(path.join(hooks, 'pre-commit'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-4: グローバル設定にだけ core.hooksPath があるとき、ローカルに共通フック置き場の絶対パスを書く', () => {
    const globalCfg = path.join(ENV_DIR, `global-${nextSeq()}`)
    fs.writeFileSync(globalCfg, '[user]\n\tname = T\n\temail = t@e\n[core]\n\thooksPath = /nonexistent/global-hooks\n')
    const repo = cloneRepo()
    assert.equal(localHooksPath(repo), '')
    runSync(repo, ['--quiet'], { GIT_CONFIG_GLOBAL: globalCfg })
    assert.equal(localHooksPath(repo), path.join(commonDir(repo), 'hooks'))
  })

  it('#57 R7-4: リポジトリを動かしても次の同期で絶対パスが直る', () => {
    const globalCfg = path.join(ENV_DIR, `global-${nextSeq()}`)
    fs.writeFileSync(globalCfg, '[user]\n\tname = T\n\temail = t@e\n[core]\n\thooksPath = /nonexistent/global-hooks\n')
    const repo = cloneRepo()
    runSync(repo, ['--quiet'], { GIT_CONFIG_GLOBAL: globalCfg })
    const moved = path.join(mkTmp('sfk57-moved-'), 'moved')
    fs.renameSync(repo, moved)
    runSync(moved, ['--quiet'], { GIT_CONFIG_GLOBAL: globalCfg })
    assert.equal(localHooksPath(moved), path.join(commonDir(moved), 'hooks'))
  })

  it('#57 R7: init.sh は core.hooksPath を .sfk/.githooks に書かず、中継を置く', () => {
    const repo = path.join(mkTmp('sfk57-init-'), 'repo')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'])
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], { cwd: repo, env: env(), stdio: 'pipe' })
    assert.equal(localHooksPath(repo), '')
    assert.match(fs.readFileSync(path.join(commonDir(repo), 'hooks/commit-msg'), 'utf8').split('\n')[1], /sfk-hook-relay:/)
  })

  it('#57 R7-4: init.sh もグローバルにだけ core.hooksPath があるときは同じ扱い', () => {
    const globalCfg = path.join(ENV_DIR, `global-${nextSeq()}`)
    fs.writeFileSync(globalCfg, '[user]\n\tname = T\n\temail = t@e\n[core]\n\thooksPath = /nonexistent/global-hooks\n')
    const repo = path.join(mkTmp('sfk57-init-'), 'repo')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'], { GIT_CONFIG_GLOBAL: globalCfg })
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], {
      cwd: repo,
      env: env({ GIT_CONFIG_GLOBAL: globalCfg }),
      stdio: 'pipe',
    })
    assert.equal(localHooksPath(repo), path.join(commonDir(repo), 'hooks'))
  })

  it('#57 R7: planAndApply が git:hooks-relay と git:core.hooksPath の変更を返し、適用後は差分ゼロ', () => {
    const repo = cloneRepo()
    for (const h of ['commit-msg', 'pre-commit', 'post-checkout']) fs.rmSync(path.join(commonDir(repo), 'hooks', h))
    git(repo, ['config', '--local', 'core.hooksPath', '.sfk/.githooks'])
    const kitDir = path.join(repo, '.sfk/kit')
    const plan = JSON.stringify(planAndApply({ projectRoot: repo, kitDir, apply: false }))
    assert.match(plan, /git:hooks-relay/)
    assert.match(plan, /git:core\.hooksPath/)
    assert.equal(localHooksPath(repo), '.sfk/.githooks', '--check では変えない')
    planAndApply({ projectRoot: repo, kitDir, apply: true })
    assert.equal(localHooksPath(repo), '')
    assert.equal(isExec(path.join(commonDir(repo), 'hooks/commit-msg')), true)
    assert.deepEqual(planAndApply({ projectRoot: repo, kitDir, apply: false }), [])
  })
})
