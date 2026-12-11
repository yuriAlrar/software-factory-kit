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
    if (!k.startsWith('GIT_')) env[k] = v
  }
  return { ...env, SFK_KIT_DIR: KIT_ROOT, ...extra }
}

function makeTempRepo(branch, { hooksPath, config } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-hooks-test-'))
  tempDirs.push(dir)
  const env = cleanEnv()
  execFileSync('git', ['init', '-b', branch], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, env, stdio: 'pipe' })
  if (hooksPath) {
    execFileSync('git', ['config', 'core.hooksPath', hooksPath], { cwd: dir, env, stdio: 'pipe' })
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

  it('pre-bash が --no-verify と未設定 hooksPath を deny し、正常コミットを allow する', () => {
    const repo = makeTempRepo('feature/issue10', { hooksPath: '.githooks' })
    const denyOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'git commit --no-verify -m "skip"' },
    }, { cwd: repo })
    const denyJson = JSON.parse(denyOut)
    assert.equal(denyJson.hookSpecificOutput.permissionDecision, 'deny')

    const allowOut = runDispatch('claude', 'pre-bash', {
      tool_input: { command: 'git commit -m "通常のコミット"' },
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
      tool_input: { command: 'gh pr create --title "test" --body "issue: #77"' },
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

  it('pre-write が protectedPathsAllow の例外を allow し、protectedPaths: [] でガードを止める', () => {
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
    assert.equal(offOut.trim(), '')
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
    ]) {
      const out = runDispatch('claude', 'pre-bash', { tool_input: { command: cmd } }, { cwd: repo })
      assert.equal(out.trim(), '', cmd)
    }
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
