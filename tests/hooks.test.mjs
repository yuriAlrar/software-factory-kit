import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')

const tempDirs = []

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) env[k] = v
  }
  return { ...env, SFK_KIT_DIR: KIT_ROOT, ...extra }
}

function makeTempRepo(branch, { hooksPath, config, relay } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-hooks-test-'))
  tempDirs.push(dir)
  const env = cleanEnv()
  execFileSync('git', ['init', '-b', branch], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, env, stdio: 'pipe' })
  if (hooksPath) {
    execFileSync('git', ['config', 'core.hooksPath', hooksPath], { cwd: dir, env, stdio: 'pipe' })
  }
  if (relay) {
    // #57 R8: 共通フック置き場に sfk の中継（templates/sfk/hook-relay の写し）を置く
    const hookFile = path.join(dir, '.git/hooks/commit-msg')
    fs.copyFileSync(path.join(KIT_ROOT, 'templates/sfk/hook-relay'), hookFile)
    fs.chmodSync(hookFile, 0o755)
  }
  if (config) {
    fs.mkdirSync(path.join(dir, '.sfk'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.sfk/config.json'), JSON.stringify(config, null, 2))
  }
  return dir
}

function runDispatch(tool, event, payload, { cwd, extraEnv = {} }) {
  return execFileSync('bash', [DISPATCH, tool, event], {
    cwd,
    env: cleanEnv({ SFK_PROJECT_ROOT: cwd, CLAUDE_PROJECT_DIR: cwd, ...extraEnv }),
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Claude Code フック契約', () => {
  it('SessionStart が issue ブランチ外で案内と同期通知を返す', () => {
    const repo = makeTempRepo('main')
    const out = runDispatch('claude', 'session-start', {}, {
      cwd: repo,
      extraEnv: { SFK_SYNC_NOTICE: '[sfk] 更新しました' },
    })
    const json = JSON.parse(out)
    assert.equal(json.systemMessage, '[sfk] 更新しました')
    assert.equal(json.hookSpecificOutput.hookEventName, 'SessionStart')
    assert.match(json.hookSpecificOutput.additionalContext, /\[sfk\] 更新しました/)
    assert.match(json.hookSpecificOutput.additionalContext, /issue のブランチではない/)
  })

  it('#57 R8 / #62 R1: pre-bash が git commit を引数・フックの有無を問わず deny し、決まった形の .sfk/sfk commit -F は allow する', () => {
    const repo = makeTempRepo('feature/issue10', { relay: true })
    const denyOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'git commit --no-verify -m "skip"' },
    }, { cwd: repo })
    const denyJson = JSON.parse(denyOut)
    assert.equal(denyJson.hookSpecificOutput.permissionDecision, 'deny')

    // 中継があっても、通常の引数の git commit は止める（コミットは .sfk/sfk commit -F に一本化）
    const normalJson = JSON.parse(runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'git commit -m "通常のコミット"' },
    }, { cwd: repo }))
    assert.equal(normalJson.hookSpecificOutput.permissionDecision, 'deny')
    assert.ok(normalJson.hookSpecificOutput.permissionDecisionReason.includes('.sfk/sfk commit -F'))

    const allowOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: '.sfk/sfk commit -F /tmp/git/msg.txt' },
    }, { cwd: repo })
    assert.equal(allowOut.trim(), '')

    const repoNoHooks = makeTempRepo('feature/issue10')
    const noHooksOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'git commit -m "hooksPath 未設定"' },
    }, { cwd: repoNoHooks })
    assert.equal(JSON.parse(noHooksOut).hookSpecificOutput.permissionDecision, 'deny')
  })

  it('pre-bash が gh pr create 本文の #N 欠落を deny し、記載済みを allow する', () => {
    const repo = makeTempRepo('feature/issue77', { hooksPath: '.githooks' })
    const denyOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'gh pr create --title "test" --body "no issue ref"' },
    }, { cwd: repo })
    assert.equal(JSON.parse(denyOut).hookSpecificOutput.permissionDecision, 'deny')

    const allowOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'gh pr create --title "test" --body "issue: #77\nsfk: unknown"' },
    }, { cwd: repo })
    assert.equal(allowOut.trim(), '')
  })

  it('pre-write が表に無い仕様書を deny し、登録済み保守仕様書を allow する', () => {
    const repo = makeTempRepo('feature/issue10', {
      config: { policy: { maintainedSpecs: ['core-api'] } },
    })
    const denyOut = runDispatch('claude', 'pre-write', {
      tool_input: { file_path: path.join(repo, 'docs/specs/feature-x/R1.md') },
    }, { cwd: repo })
    assert.equal(JSON.parse(denyOut).hookSpecificOutput.permissionDecision, 'deny')

    const allowOut = runDispatch('claude', 'pre-write', {
      tool_input: { file_path: path.join(repo, 'docs/specs/core-api/R1.md') },
    }, { cwd: repo })
    assert.equal(allowOut.trim(), '')
  })

  it('pre-write が sfk 管理ファイルへの書き込みを deny し、.sfk/config.json と通常ファイルを allow する', () => {
    const repo = makeTempRepo('feature/issue10')
    for (const target of [
      '.sfk/kit/harness/hooks/lib/guard-sfk-write.sh',
      '.sfk/sync.sh',
      '.sfk/run-hook.sh',
      '.sfk/sfk',
      '.githooks/pre-commit',
      '.agents/hooks.json',
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.claude/CLAUDE.md',
      '.claude/agents/implementer.md',
      '.claude/skills/harness-issues/SKILL.md',
      '.worktreeinclude',
      'orca.yaml',
      '.vscode/tasks.json',
      '.github/workflows/sfk-policy.yml',
    ]) {
      const out = runDispatch('claude', 'pre-write', {
        tool_input: { file_path: path.join(repo, target) },
      }, { cwd: repo })
      const json = JSON.parse(out)
      assert.equal(json.hookSpecificOutput.permissionDecision, 'deny', target)
      assert.match(json.hookSpecificOutput.permissionDecisionReason, /sfk が管理するファイル/)
    }

    for (const target of ['.sfk/config.json', 'CLAUDE.md', 'src/app.ts', 'docs/agents/domain.md', '.github/ISSUE_TEMPLATE/feature.yml', '.claude/skills/my-custom/SKILL.md']) {
      const out = runDispatch('claude', 'pre-write', {
        tool_input: { file_path: path.join(repo, target) },
      }, { cwd: repo })
      assert.equal(out.trim(), '', target)
    }
  })

  it('pre-write が protectedPathsAllow の例外を allow し、protectedPaths: [] でもガードを止めない（#47 R2）', () => {
    const allowRepo = makeTempRepo('feature/issue10', {
      config: { policy: { protectedPathsAllow: ['orca.yaml'] } },
    })
    const allowOut = runDispatch('claude', 'pre-write', {
      tool_input: { file_path: path.join(allowRepo, 'orca.yaml') },
    }, { cwd: allowRepo })
    assert.equal(allowOut.trim(), '')

    const stillDenied = runDispatch('claude', 'pre-write', {
      tool_input: { file_path: path.join(allowRepo, '.githooks/pre-commit') },
    }, { cwd: allowRepo })
    assert.equal(JSON.parse(stillDenied).hookSpecificOutput.permissionDecision, 'deny')

    const offRepo = makeTempRepo('feature/issue10', { config: { policy: { protectedPaths: [] } } })
    const offOut = runDispatch('claude', 'pre-write', {
      tool_input: { file_path: path.join(offRepo, '.githooks/pre-commit') },
    }, { cwd: offRepo })
    assert.equal(JSON.parse(offOut).hookSpecificOutput.permissionDecision, 'deny')
  })

  it('pre-bash がシェル経由の sfk 管理ファイル改ざんを deny し、読み取りや .sfk/config.json 編集を allow する', () => {
    const repo = makeTempRepo('feature/issue10', { hooksPath: '.githooks' })
    for (const cmd of [
      'echo "hack" > .claude/CLAUDE.md',
      'sed -i "" "s/a/b/" .githooks/commit-msg',
      'rm orca.yaml',
      'node -e "fs.writeFileSync(\'.agents/hooks.json\', \'{}\')"',
    ]) {
      const out = runDispatch('claude', 'pre-bash', { tool_input: { command: cmd } }, { cwd: repo })
      assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, 'deny', cmd)
    }

    for (const cmd of [
      'cat .claude/CLAUDE.md',
      'grep -n "IDD" .claude/agents/implementer.md',
      'echo "{}" > .sfk/config.json',
      './.sfk/sfk status',
      `sed -i '' -e 's#old#.claude/CLAUDE.md#' CLAUDE.md`,
      'git rm --cached .claude/CLAUDE.md',
      'rm /tmp/wiki-copy/a.md && ./.sfk/sfk wiki push "レビュー更新"',
    ]) {
      const out = runDispatch('claude', 'pre-bash', { tool_input: { command: cmd } }, { cwd: repo })
      assert.equal(out.trim(), '', cmd)
    }

    // policy.protectedPathsAllow が pre-bash でも一貫して効くこと（#21）
    const allowRepo = makeTempRepo('feature/issue10', {
      hooksPath: '.sfk/.githooks',
      config: { policy: { protectedPathsAllow: ['orca.yaml'] } },
    })
    const allowOut = runDispatch('claude', 'pre-bash', { tool_input: { command: 'rm orca.yaml' } }, { cwd: allowRepo })
    assert.equal(allowOut.trim(), '')
  })
})

describe('Antigravity (AGY) フック契約', () => {
  it('session-start が厳密な injectSteps JSON を返す', () => {
    const repo = makeTempRepo('main')
    const out = runDispatch('agy', 'session-start', { cwd: repo }, {
      cwd: repo,
      extraEnv: { SFK_SYNC_NOTICE: '[sfk] 初回展開' },
    })
    const json = JSON.parse(out)
    assert.equal(Array.isArray(json.injectSteps), true)
    assert.equal(json.injectSteps.length, 2)
    assert.equal(json.injectSteps[0].systemMessage.metadata.user_markdown, '[sfk] 初回展開')
    assert.match(json.injectSteps[1].systemMessage.systemMessage, /issue のブランチではない/)
  })

  it('pre-command が allow / deny を protojson 形式で返す', () => {
    const repo = makeTempRepo('feature/issue55', { hooksPath: '.githooks' })
    const denied = JSON.parse(runDispatch('agy', 'pre-command', {
      cwd: repo,
      toolCall: { name: 'run_command', args: { CommandLine: 'git commit -nm "x"' } },
    }, { cwd: repo }))
    assert.equal(denied.decision, 'deny')
    assert.ok(denied.reason)

    const allowed = JSON.parse(runDispatch('agy', 'pre-command', {
      cwd: repo,
      toolCall: { name: 'run_command', args: { CommandLine: 'git status' } },
    }, { cwd: repo }))
    assert.deepEqual(allowed, { decision: 'allow' })
  })

  it('pre-write が未登録仕様書と history.md を deny し、通常ファイルを allow する', () => {
    const repo = makeTempRepo('feature/issue55', {
      config: { policy: { maintainedSpecs: ['core-api'] } },
    })
    const denyUnknown = JSON.parse(runDispatch('agy', 'pre-write', {
      cwd: repo,
      toolCall: { name: 'write_file', args: { Path: path.join(repo, 'docs/specs/unlisted.md') } },
    }, { cwd: repo }))
    assert.equal(denyUnknown.decision, 'deny')

    const denyHistory = JSON.parse(runDispatch('agy', 'pre-write', {
      cwd: repo,
      toolCall: { name: 'write_file', args: { Path: path.join(repo, 'docs/specs/core-api/history.md') } },
    }, { cwd: repo }))
    assert.equal(denyHistory.decision, 'deny')

    const allowNormal = JSON.parse(runDispatch('agy', 'pre-write', {
      cwd: repo,
      toolCall: { name: 'write_file', args: { Path: path.join(repo, 'src/app.ts') } },
    }, { cwd: repo }))
    assert.deepEqual(allowNormal, { decision: 'allow' })
  })

  it('pre-write が sfk 管理ファイルへの書き込みを deny し、.sfk/config.json を allow する', () => {
    const repo = makeTempRepo('feature/issue55')
    for (const target of ['orca.yaml', '.agents/hooks.json', '.sfk/run-hook.sh', '.claude/CLAUDE.md']) {
      const denied = JSON.parse(runDispatch('agy', 'pre-write', {
        cwd: repo,
        toolCall: { name: 'write_file', args: { Path: path.join(repo, target) } },
      }, { cwd: repo }))
      assert.equal(denied.decision, 'deny', target)
      assert.match(denied.reason, /sfk が管理するファイル/)
    }

    const allowedCfg = JSON.parse(runDispatch('agy', 'pre-write', {
      cwd: repo,
      toolCall: { name: 'edit_file', args: { Path: path.join(repo, '.sfk/config.json') } },
    }, { cwd: repo }))
    assert.deepEqual(allowedCfg, { decision: 'allow' })
  })

  it('pre-command がシェル経由の sfk 管理ファイル改ざんを deny し、読み取りや .sfk/config.json 編集を allow する', () => {
    const repo = makeTempRepo('feature/issue55', { hooksPath: '.githooks' })
    for (const cmd of [
      'echo "x" >> .agents/hooks.json',
      'rm -f .claude/CLAUDE.md',
      'tee .githooks/pre-commit <<< "exit 0"',
    ]) {
      const res = JSON.parse(runDispatch('agy', 'pre-command', {
        cwd: repo,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      }, { cwd: repo }))
      assert.equal(res.decision, 'deny', cmd)
    }

    for (const cmd of [
      'cat .agents/hooks.json',
      'echo "{}" > .sfk/config.json',
      './.sfk/sfk doctor',
    ]) {
      const res = JSON.parse(runDispatch('agy', 'pre-command', {
        cwd: repo,
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      }, { cwd: repo }))
      assert.deepEqual(res, { decision: 'allow' }, cmd)
    }
  })

  it('Claude / AGY 権限テンプレートが .sfk/config.json と Read をブロックしていない', () => {
    const claude = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/claude/settings.json'), 'utf8'))
    const denyWrite = claude.sandbox.filesystem.denyWrite
    const denyPerms = claude.permissions.deny
    assert.ok(denyWrite.includes('.sfk/kit'))
    assert.ok(denyWrite.includes('.claude/settings.json'))
    assert.equal(denyWrite.includes('.sfk'), false)
    assert.equal(denyWrite.includes('.sfk/config.json'), false)
    assert.equal(denyPerms.some(r => r.startsWith('Read(')), false)
    assert.equal(denyPerms.some(r => r.includes('.sfk/config.json')), false)
    assert.ok(claude.sandbox.network.allowedDomains.includes('registry.npmjs.org'))
    assert.ok(claude.sandbox.network.allowedDomains.includes('pypi.org'))

    const agy = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/agents/permissions-snippet.json'), 'utf8'))
    assert.equal(agy.permissions.deny.some(r => r.startsWith('read_file(')), false)
    assert.equal(agy.permissions.deny.some(r => r.includes('.sfk/config.json')), false)
  })
})

describe('worktree セッションでの cwd / --head / cd 解決（#7）', () => {
  function makeRepoWithWorktree(mainBranch, wtBranch) {
    const mainDir = makeTempRepo(mainBranch, { hooksPath: '.sfk/.githooks' })
    fs.mkdirSync(path.join(mainDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(mainDir, 'src/index.ts'), 'export const x = 1\n')
    execFileSync('git', ['add', '-A'], { cwd: mainDir, env: cleanEnv(), stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainDir, env: cleanEnv(), stdio: 'pipe' })

    const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-wt-hook-'))
    tempDirs.push(wtParent)
    const wtDir = path.join(wtParent, 'wt')
    execFileSync('git', ['worktree', 'add', '-b', wtBranch, wtDir], { cwd: mainDir, env: cleanEnv(), stdio: 'pipe' })
    return { mainDir, wtDir }
  }

  it('worktree の cwd から gh pr create するときメインではなく worktree の issue 番号で判定する', () => {
    const { mainDir, wtDir } = makeRepoWithWorktree('feature/issue135', 'feature/issue137')

    // CLAUDE_PROJECT_DIR / SFK_PROJECT_ROOT がメインチェックアウト（#135）でも、cwd が worktree（#137）なら #137 が許可される
    const okOut = runDispatch('claude', 'pre-bash', {
      cwd: wtDir,
      tool_input: { command: 'gh pr create --title "wt pr" --body "issue: #137\nsfk: unknown"' },
    }, { cwd: mainDir })
    assert.equal(okOut.trim(), '')

    // worktree 内のサブディレクトリが cwd でも同様に #137 を許可し、メインの #135 だけの本文は拒否する
    const subDir = path.join(wtDir, 'src')
    const okSubOut = runDispatch('claude', 'pre-bash', {
      cwd: subDir,
      tool_input: { command: 'gh pr create --title "wt pr" --body "issue: #137\nsfk: unknown"' },
    }, { cwd: mainDir })
    assert.equal(okSubOut.trim(), '')

    const ngOut = runDispatch('claude', 'pre-bash', {
      cwd: wtDir,
      tool_input: { command: 'gh pr create --title "wrong" --body "issue: #135"' },
    }, { cwd: mainDir })
    const ngJson = JSON.parse(ngOut)
    assert.equal(ngJson.hookSpecificOutput.permissionDecision, 'deny')
    assert.match(ngJson.hookSpecificOutput.permissionDecisionReason, /#137/)
  })

  it('gh pr create に --head が明示されていれば cwd に関わらず --head のブランチを最優先で判定する', () => {
    const { mainDir } = makeRepoWithWorktree('feature/issue135', 'feature/issue137')

    const okOut = runDispatch('claude', 'pre-bash', {
      cwd: mainDir,
      tool_input: { command: 'gh pr create --head feature/issue137 --title "t" --body "issue: #137\nsfk: unknown"' },
    }, { cwd: mainDir })
    assert.equal(okOut.trim(), '')

    const ngOut = runDispatch('claude', 'pre-bash', {
      cwd: mainDir,
      tool_input: { command: 'gh pr create --head feature/issue137 --title "t" --body "issue: #135"' },
    }, { cwd: mainDir })
    assert.equal(JSON.parse(ngOut).hookSpecificOutput.permissionDecision, 'deny')
    assert.match(JSON.parse(ngOut).hookSpecificOutput.permissionDecisionReason, /#137/)
  })

  it('コマンド中の cd <worktree> && gh pr create でも移動先のブランチで判定する', () => {
    const { mainDir, wtDir } = makeRepoWithWorktree('feature/issue135', 'feature/issue137')

    const okOut = runDispatch('claude', 'pre-bash', {
      cwd: mainDir,
      tool_input: { command: `cd "${wtDir}" && gh pr create --title "t" --body "issue: #137\nsfk: unknown"` },
    }, { cwd: mainDir })
    assert.equal(okOut.trim(), '')

    const ngOut = runDispatch('claude', 'pre-bash', {
      cwd: mainDir,
      tool_input: { command: `cd "${wtDir}" && gh pr create --title "t" --body "issue: #135"` },
    }, { cwd: mainDir })
    assert.equal(JSON.parse(ngOut).hookSpecificOutput.permissionDecision, 'deny')
    assert.match(JSON.parse(ngOut).hookSpecificOutput.permissionDecisionReason, /#137/)
  })

  it('worktree の SessionStart でメインチェックアウトの issue が誤注入されない', () => {
    const { mainDir, wtDir: nonIssueWt } = makeRepoWithWorktree('feature/issue135', 'claude/work-branch')

    const nonIssueOut = JSON.parse(runDispatch('claude', 'session-start', { cwd: nonIssueWt }, { cwd: mainDir }))
    assert.match(nonIssueOut.hookSpecificOutput.additionalContext, /claude\/work-branch/)
    assert.doesNotMatch(nonIssueOut.hookSpecificOutput.additionalContext, /#135/)

    const { mainDir: mainDir2, wtDir: issueWt } = makeRepoWithWorktree('feature/issue135', 'feature/issue137')
    const issueOut = JSON.parse(runDispatch('claude', 'session-start', { cwd: issueWt }, { cwd: mainDir2 }))
    assert.match(issueOut.hookSpecificOutput.additionalContext, /issue #137/)
    assert.doesNotMatch(issueOut.hookSpecificOutput.additionalContext, /issue #135/)
  })
})

describe('#35 R4: 依存の初期化が未了のときのセッション開始通知', () => {
  const ORCA_YAML = 'worktree:\n  sharedDirectories:\n    - node_modules\n'

  /** メインチェックアウトと worktree の組を作り、worktree のパスを返す。 */
  function makeWorktree({ sharedInMain = true, sharedInWorktree = false } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-hooks-wt-'))
    tempDirs.push(base)
    const main = path.join(base, 'main')
    fs.mkdirSync(main)
    const env = cleanEnv()
    const git = args => execFileSync('git', args, { cwd: main, env, stdio: 'pipe' })
    git(['init', '-b', 'main'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    fs.writeFileSync(path.join(main, 'orca.yaml'), ORCA_YAML)
    fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n')
    git(['add', '-A'])
    git(['commit', '-m', 'init'])
    const worktree = path.join(base, 'wt')
    git(['worktree', 'add', '-b', 'feature/issue35', worktree])
    if (sharedInMain) fs.mkdirSync(path.join(main, 'node_modules'))
    if (sharedInWorktree) fs.mkdirSync(path.join(worktree, 'node_modules'))
    return worktree
  }

  it('#35 R4: Claude Code の additionalContext に初期化未了の 1 行が入る', () => {
    const worktree = makeWorktree()
    const out = runDispatch('claude', 'session-start', { cwd: worktree }, { cwd: worktree })
    const context = JSON.parse(out).hookSpecificOutput.additionalContext
    assert.match(context, /依存の初期化が未了/)
    assert.match(context, /node_modules/)
    assert.match(context, /テストを直そうとせず/)
  })

  it('#35 R4: 依存が揃っていれば初期化未了の行は入らない', () => {
    const worktree = makeWorktree({ sharedInWorktree: true })
    const out = runDispatch('claude', 'session-start', { cwd: worktree }, { cwd: worktree })
    const context = JSON.parse(out).hookSpecificOutput.additionalContext
    assert.ok(!/初期化が未了/.test(context), '依存が揃っているのに未初期化の通知が出ている')
  })

  it('#35 R4: 共有元に依存が無い PJ では通知が出ない（使っていない PJ への誤検知防止）', () => {
    const worktree = makeWorktree({ sharedInMain: false })
    const out = runDispatch('claude', 'session-start', { cwd: worktree }, { cwd: worktree })
    const context = JSON.parse(out).hookSpecificOutput.additionalContext
    assert.ok(!/初期化が未了/.test(context))
  })

  it('#35 R4: orca.yaml が無い PJ では通知が出ない（既存 PJ への非破壊）', () => {
    const repo = makeTempRepo('main')
    const out = runDispatch('claude', 'session-start', { cwd: repo }, { cwd: repo })
    const context = JSON.parse(out).hookSpecificOutput.additionalContext
    assert.ok(!/初期化が未了/.test(context))
  })

  it('#35 R4: AGY の injectSteps にも同じ 1 行が入り、protojson が壊れない', () => {
    const worktree = makeWorktree()
    const out = runDispatch('agy', 'session-start', { cwd: worktree }, { cwd: worktree })
    const parsed = JSON.parse(out)
    assert.ok(Array.isArray(parsed.injectSteps), 'injectSteps が配列でない')
    assert.match(JSON.stringify(parsed.injectSteps), /初期化が未了/)
  })
})
