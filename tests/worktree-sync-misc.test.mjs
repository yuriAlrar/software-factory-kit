// #57 misc（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  KIT_ROOT,
  SECRET,
  TEMPLATE,
  addWorktree,
  cloneRepo,
  commonDir,
  editConfig,
  env,
  git,
  isExec,
  mkTmp,
  readConfig,
  runSfk,
  runSync,
  setInclude,
  syncState,
  writeFile,
  setupWorktreeSync,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R3 .worktreeinclude のひな形', () => {
  const tpl = fs.readFileSync(path.join(KIT_ROOT, 'templates/claude/worktreeinclude'), 'utf8')

  it('#57 R3: sfk の一覧が 9 行（この順）', () => {
    const lines = tpl.split('\n').map(l => l.trim()).filter(l => l !== '' && !l.startsWith('#'))
    assert.deepEqual(lines, [
      '.sfk/kit/',
      '.sfk/.manifest',
      '.sfk/.last-deploy',
      '.sfk/.githooks/',
      '.claude/CLAUDE.md',
      '.claude/agents/',
      '.claude/skills/harness-issues/',
      '.agents/plugins/sfk/',
      '.agents/rules/sfk-process.md',
    ])
  })
})

describe('#57 R4 セッション開始の同期でも完全さを確かめる', () => {
  function sessionStart(repo, tool) {
    return spawnSync('bash', [path.join(repo, '.sfk/run-hook.sh'), tool, 'session-start'], {
      cwd: repo,
      env: env({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo }),
      input: tool === 'agy' ? JSON.stringify({ cwd: repo }) : '{}',
      encoding: 'utf8',
    })
  }

  it('#57 R4: Claude のセッション開始で欠けたファイルが戻り、redeployed の知らせは出ない（欠けていないときと同じ出力）', () => {
    const repo = cloneRepo()
    const before = sessionStart(repo, 'claude')
    assert.equal(before.status, 0, before.stderr)
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    fs.rmSync(path.join(repo, '.sfk/.githooks'), { recursive: true })
    const after = sessionStart(repo, 'claude')
    assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), true)
    assert.equal(isExec(path.join(repo, '.sfk/.githooks/commit-msg')), true)
    assert.equal(after.stdout, before.stdout)
  })

  it('#57 R4: AGY のセッション開始でも戻り、標準出力は厳密な JSON だけ（同期・写しのログを混ぜない）', () => {
    const repo = cloneRepo()
    setInclude(repo, ['.env'])
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo, { hooks: false })
    fs.rmSync(path.join(wt, '.claude'), { recursive: true, force: true })
    const r = sessionStart(wt, 'agy')
    assert.equal(r.status, 0, r.stderr)
    const json = JSON.parse(r.stdout) // 例外なら JSON 以外が混ざっている
    assert.ok(json !== null && typeof json === 'object')
    assert.deepEqual(Object.keys(json).filter(k => k !== 'injectSteps'), [])
    assert.equal(r.stdout.includes(SECRET), false)
    assert.equal(fs.existsSync(path.join(wt, '.claude/CLAUDE.md')), true)
  })
})

describe('#57 R10・R11 フェイルオープンと git の外', () => {
  it('#57 R10: 中継の設置が失敗しても sync.sh は 0 で終わり、展開は続ける', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.rmSync(path.join(repo, '.claude/CLAUDE.md'))
    fs.chmodSync(hooks, 0o555)
    try {
      const r = syncState(repo)
      assert.equal(r.status, 0)
      assert.equal(r.state, 'redeployed')
      assert.equal(fs.existsSync(path.join(repo, '.claude/CLAUDE.md')), true)
    } finally {
      fs.chmodSync(hooks, 0o755)
    }
  })

  it('#57 R10: 失敗した対象のほかは処理を続ける（.worktreeinclude の作り直しも行われる）', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'pre-commit'))
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    fs.chmodSync(hooks, 0o555)
    try {
      assert.equal(runSync(repo, ['--quiet']).status, 0)
    } finally {
      fs.chmodSync(hooks, 0o755)
    }
    assert.ok(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8').split('\n').includes('.env'))
  })

  it('#57 R10: 中継は .sfk/.githooks/<フック> を実行できたとき、その終了コード（拒否）を返す', () => {
    const repo = cloneRepo()
    writeFile(repo, 'a.txt', 'a')
    git(repo, ['add', 'a.txt'])
    const r = spawnSync('git', ['commit', '-m', '拒否されるメッセージ'], { cwd: repo, env: env(), encoding: 'utf8' })
    assert.notEqual(r.status, 0)
  })

  it('#57 R10: AGY のセッション開始は、中継が置けなくても標準出力に protojson 以外を出さない', () => {
    const repo = cloneRepo()
    const hooks = path.join(commonDir(repo), 'hooks')
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.chmodSync(hooks, 0o555)
    try {
      const r = spawnSync('bash', [path.join(repo, '.sfk/run-hook.sh'), 'agy', 'session-start'], {
        cwd: repo,
        env: env({ SFK_PROJECT_ROOT: repo }),
        input: JSON.stringify({ cwd: repo }),
        encoding: 'utf8',
      })
      assert.equal(r.status, 0)
      JSON.parse(r.stdout)
    } finally {
      fs.chmodSync(hooks, 0o755)
    }
  })

  function nonGitCopy() {
    const dest = path.join(mkTmp('sfk57-nogit-'), 'proj')
    fs.cpSync(TEMPLATE, dest, { recursive: true, verbatimSymlinks: true, filter: s => path.basename(s) !== '.git' })
    return dest
  }

  it('#57 R11: git リポジトリでないとき、sync.sh は 0 で、R1 は働き、R5 の PJ 分・R6・R7 は何もしない', () => {
    const proj = nonGitCopy()
    editConfig(proj, c => { c.worktree = { include: ['.env'] } })
    fs.rmSync(path.join(proj, '.claude/CLAUDE.md'))
    const r = syncState(proj)
    assert.equal(r.status, 0)
    assert.equal(r.state, 'redeployed')
    assert.equal(fs.existsSync(path.join(proj, '.claude/CLAUDE.md')), true)
    assert.equal(fs.readFileSync(path.join(proj, '.worktreeinclude'), 'utf8').split('\n').includes('.env'), false)
    assert.equal(fs.existsSync(path.join(proj, '.git')), false)
  })

  it('#57 R11: git-entry.sh は git リポジトリでない場所では何もせず、どのモードでも終了コード 0', () => {
    const proj = nonGitCopy()
    for (const mode of ['hooks', 'include', 'copy', 'all']) {
      const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/git-entry.sh'), proj, mode, '--quiet'], { cwd: proj, env: env(), encoding: 'utf8' })
      assert.equal(r.status, 0, `${mode}: ${r.stderr}`)
    }
    assert.equal(fs.existsSync(path.join(proj, '.git')), false)
  })
})

describe('#57 R13 周辺の追随', () => {
  const read = rel => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')

  it('#57 R13: 設定のひな形とプリセット 3 つに "worktree": { "include": [] } がある', () => {
    for (const rel of [
      'templates/sfk/config.json',
      'templates/sfk/presets/nuxt.json',
      'templates/sfk/presets/python.json',
      'templates/sfk/presets/monorepo.json',
    ]) {
      const j = JSON.parse(read(rel))
      assert.deepEqual(j.worktree, { include: [] }, rel)
    }
  })

  it('#57 R13: init.sh で導入した設定に worktree.include の空配列が入る（プリセットごと）', () => {
    const j = readConfig(TEMPLATE)
    assert.deepEqual(j.worktree?.include, [])
  })

  it('#57 R13: sfk update は PJ が書いた worktree.include を壊さない', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env', 'secrets/'] } })
    const r = runSfk(repo, ['update'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readConfig(repo).worktree.include, ['.env', 'secrets/'])
  })

  it('#57 R13: docs/config-reference.md に worktree.include の説明がある', () => {
    const t = read('docs/config-reference.md')
    assert.match(t, /worktree/)
    assert.match(t, /`include`/)
    assert.match(t, /\.git\/hooks\//)
  })

  it('#57 R13: docs/architecture.md の保護パスの説明に .git/hooks/ があり、中継の説明がある', () => {
    const t = read('docs/architecture.md')
    assert.match(t, /\.git\/hooks\//)
    assert.match(t, /中継/)
  })

  it('#57 R13: docs/onboarding.md が core.hooksPath を設定するスクリプトを消す案内と、中継に触れている', () => {
    const t = read('docs/onboarding.md')
    assert.match(t, /core\.hooksPath/)
    assert.match(t, /中継/)
  })
})
