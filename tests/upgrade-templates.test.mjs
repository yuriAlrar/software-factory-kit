import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  computeGitignorePatch,
  mergeAgyHooks,
  mergeAgySkills,
  mergeClaudeSettings,
  mergeVscodeTasks,
  planAndApply,
} from '../scripts/upgrade-templates.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const tempDirs = []

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v
  }
  return { ...env, ...extra }
}

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-upgrade-test-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, env: cleanEnv(), stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, env: cleanEnv(), stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, env: cleanEnv(), stdio: 'pipe' })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('upgrade-templates.mjs 単体', () => {
  it('mergeClaudeSettings が PJ 独自設定を壊さずに denyWrite / permissions.deny / hooks を非破壊マージする', () => {
    const template = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/claude/settings.json'), 'utf8'))
    const existing = {
      sandbox: {
        enabled: true,
        network: { allowedDomains: ['custom.example.com'] },
      },
      permissions: {
        allow: ['Bash(npm test)'],
        deny: ['Edit(.env)'],
      },
      enabledPlugins: { 'my-plugin@official': true },
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: './custom-hook.sh' }] },
        ],
      },
    }

    const first = mergeClaudeSettings(existing, template)
    assert.equal(first.changed, true)
    // PJ 独自設定がそのまま残ること
    assert.equal(first.value.enabledPlugins['my-plugin@official'], true)
    assert.deepEqual(first.value.permissions.allow, ['Bash(npm test)'])
    assert.ok(first.value.permissions.deny.includes('Edit(.env)'))
    assert.ok(first.value.sandbox.network.allowedDomains.includes('custom.example.com'))
    assert.ok(JSON.stringify(first.value.hooks.PreToolUse).includes('./custom-hook.sh'))
    // sfk 必須設定が追記されていること
    assert.ok(first.value.sandbox.filesystem.denyWrite.includes('.sfk/kit'))
    assert.ok(first.value.permissions.deny.includes('Edit(.claude/settings.json)'))
    assert.ok(JSON.stringify(first.value.hooks.SessionStart).includes('run-hook.sh claude session-start'))

    // 2 回目は冪等（changed: false）
    const second = mergeClaudeSettings(first.value, template)
    assert.equal(second.changed, false)
  })

  it('mergeAgyHooks / mergeAgySkills / mergeVscodeTasks が PJ 独自要素を保持しつつ不足分を足す', () => {
    const agyHooks = mergeAgyHooks({ custom: { Stop: [] } }, { 'sfk-session-start': { SessionStart: [] } })
    assert.equal(agyHooks.changed, true)
    assert.ok(agyHooks.value.custom)
    assert.ok(agyHooks.value['sfk-session-start'])

    const agySkills = mergeAgySkills({ entries: [{ path: 'custom/skills' }] }, { entries: [{ path: '.claude/skills' }] })
    assert.equal(agySkills.changed, true)
    assert.equal(agySkills.value.entries.length, 2)

    const vscode = mergeVscodeTasks(
      { version: '2.0.0', tasks: [{ label: 'Build App', type: 'shell', command: 'npm run build' }] },
      { version: '2.0.0', tasks: [{ label: 'sfk: Sync Harness', type: 'shell', command: 'bash .sfk/sync.sh' }] },
    )
    assert.equal(vscode.changed, true)
    assert.equal(vscode.value.tasks.length, 2)
    assert.equal(mergeVscodeTasks(vscode.value, { version: '2.0.0', tasks: [{ label: 'sfk: Sync Harness' }] }).changed, false)
  })

  it('computeGitignorePatch が不足行だけを追加し、.worktreeinclude 追跡有無を考慮する', () => {
    const p1 = computeGitignorePatch('node_modules/\n', { ignoreWorktreeInclude: true })
    assert.equal(p1.changed, true)
    assert.match(p1.content, /\.sfk\/\.githooks\//)
    assert.match(p1.content, /\.worktreeinclude/)

    const p2 = computeGitignorePatch('node_modules/\n', { ignoreWorktreeInclude: false })
    assert.doesNotMatch(p2.content, /\.worktreeinclude/)
  })
})

describe('テンプレート差分検知通知 → sfk update 一本化 E2E', () => {
  it('旧版 .claude/settings.json の差分を SessionStart（Claude / AGY）で通知し、sfk update 1 回で自動マージ完了する', () => {
    const repo = makeTempRepo()
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'nuxt', '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })

    // 旧版 .claude/settings.json（denyWrite / permissions.deny 無し、PJ 独自設定あり）を再現
    fs.writeFileSync(path.join(repo, '.claude/settings.json'), JSON.stringify({
      sandbox: { enabled: true, network: { allowedDomains: ['example.org'] } },
      enabledPlugins: { 'keep-me@local': true },
      hooks: {},
    }, null, 2))

    // --check が未反映を検知（exit 10）
    const checkBefore = spawnSync('node', [path.join(repo, '.sfk/kit/scripts/upgrade-templates.mjs'), '--check', '--brief'], {
      cwd: repo,
      env: cleanEnv({ SFK_PROJECT_ROOT: repo }),
      encoding: 'utf8',
    })
    assert.equal(checkBefore.status, 10)
    assert.match(checkBefore.stdout, /\.claude\/settings\.json/)

    // Claude SessionStart で systemMessage（画面通知）が出る
    const claudeOut = JSON.parse(execFileSync('bash', [path.join(repo, '.sfk/run-hook.sh'), 'claude', 'session-start'], {
      cwd: repo,
      env: cleanEnv({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo, SFK_LOCAL_SOURCE: KIT_ROOT }),
      input: '{}',
      encoding: 'utf8',
    }))
    assert.match(claudeOut.systemMessage, /シム\/設定テンプレートの更新があります/)
    assert.match(claudeOut.systemMessage, /\.\/\.sfk\/sfk update/)

    // AGY SessionStart で metadata.user_markdown 付き通知ステップが出る
    const agyOut = JSON.parse(execFileSync('bash', [path.join(repo, '.sfk/run-hook.sh'), 'agy', 'session-start'], {
      cwd: repo,
      env: cleanEnv({ SFK_PROJECT_ROOT: repo, SFK_LOCAL_SOURCE: KIT_ROOT }),
      input: JSON.stringify({ cwd: repo }),
      encoding: 'utf8',
    }))
    assert.match(agyOut.injectSteps[0].systemMessage.metadata.user_markdown, /シム\/設定テンプレートの更新があります/)

    // ./.sfk/sfk update 1 コマンドで非破壊自動マージ完了
    const updOut = execFileSync(path.join(repo, '.sfk/sfk'), ['update'], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      encoding: 'utf8',
    })
    assert.match(updOut, /\[merge\] \.claude\/settings\.json/)

    // PJ 独自設定が保持されつつ denyWrite / permissions.deny が入っていること
    const merged = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8'))
    assert.equal(merged.enabledPlugins['keep-me@local'], true)
    assert.ok(merged.sandbox.network.allowedDomains.includes('example.org'))
    assert.ok(merged.sandbox.filesystem.denyWrite.includes('.sfk/kit'))
    assert.ok(merged.permissions.deny.includes('Edit(.claude/settings.json)'))

    // 再チェックで差分ゼロ（exit 0）
    const checkAfter = planAndApply({ projectRoot: repo, kitDir: path.join(repo, '.sfk/kit'), apply: false })
    assert.deepEqual(checkAfter, [])
  })
})
