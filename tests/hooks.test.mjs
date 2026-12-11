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
    assert.match(json.injectSteps[0].systemMessage.systemMessage, /\[sfk\] 初回展開/)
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
})
