import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { waitRelayBg } from './helpers/relay-bg.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const tempDirs = []

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) env[k] = v
  }
  return { ...env, ...extra }
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir, branch = 'main') {
  const env = cleanEnv()
  execFileSync('git', ['init', '-b', branch], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, env, stdio: 'pipe' })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('init / sync / sfk CLI / Worktree / Git hooks E2E', () => {
  it('init.sh がプリセット・シム・Orca/VSCode/Claude/AGY 設定を配置し、同期ファイルが gitignore される', () => {
    const repo = makeTempDir('sfk-e2e-proj-')
    initGitRepo(repo)
    // PJ 固有ファイルを事前に用意
    fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# PJ固有規約\n')
    fs.mkdirSync(path.join(repo, '.claude/skills/my-custom-skill'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.claude/skills/my-custom-skill/SKILL.md'), '# custom\n')

    execFileSync('bash', [path.join(KIT_ROOT, 'install.sh'), '--preset', 'python', '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })

    // 配置確認
    for (const rel of [
      '.sfk/config.json',
      '.sfk/sync.sh',
      '.sfk/run-hook.sh',
      '.sfk/sfk',
      '.sfk/kit/VERSION',
      '.sfk/.githooks/commit-msg',
      '.sfk/.githooks/pre-commit',
      '.sfk/.githooks/post-checkout',
      '.claude/settings.json',
      '.claude/CLAUDE.md',
      '.claude/agents/spec-writer.md',
      '.claude/agents/implementer.md',
      '.claude/agents/unit-tester.md',
      '.claude/agents/code-reviewer.md',
      '.claude/agents/review-requester.md',
      '.claude/skills/harness-issues/SKILL.md',
      '.agents/hooks.json',
      '.agents/skills.json',
      '.agents/plugins/sfk/plugin.json',
      '.agents/plugins/sfk/rules/AGENTS.md',
      '.vscode/tasks.json',
      'orca.yaml',
      '.worktreeinclude',
    ]) {
      assert.equal(fs.existsSync(path.join(repo, rel)), true, `${rel} が存在すること`)
    }

    // PJ 固有ファイルが保持されていること
    assert.equal(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8'), '# PJ固有規約\n')
    assert.equal(fs.existsSync(path.join(repo, '.claude/skills/my-custom-skill/SKILL.md')), true)

    // プリセット反映確認
    const cfg = JSON.parse(fs.readFileSync(path.join(repo, '.sfk/config.json'), 'utf8'))
    assert.equal(cfg.commands.lint, 'bash .sfk/kit/scripts/python-preset.sh ruff-changed')
    assert.equal(cfg.kit.feedbackRepo, 'yuriAlrar/software-factory-kit')

    // git status に自動同期ファイルが出ないこと
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.doesNotMatch(status, /\.sfk\/kit/)
    assert.doesNotMatch(status, /\.claude\/CLAUDE\.md/)
    assert.doesNotMatch(status, /\.claude\/agents\//)
    assert.doesNotMatch(status, /\.agents\/plugins\/sfk\//)
    // AGY の 24KB ルール上限に収まっていること（#18）
    const agyRulesSize = fs.statSync(path.join(repo, '.agents/plugins/sfk/rules/AGENTS.md')).size
    assert.ok(agyRulesSize > 0 && agyRulesSize < 24000, 'AGY ルールが 24KB 未満であること')

    // ./.sfk/sfk status / doctor / version が動作すること
    const ver = execFileSync(path.join(repo, '.sfk/sfk'), ['version'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' }).trim()
    // #73 R7: 版の表記は「<版>（<コミット>）」。VERSION の中身（0.1.0）は版として出さない
    assert.match(ver, /^(v\d+\.\d+\.\d+|unknown)（[0-9a-f]{12}）$/)
    assert.ok(!ver.includes(fs.readFileSync(path.join(KIT_ROOT, 'VERSION'), 'utf8').trim()))

    const sfkStatus = execFileSync(path.join(repo, '.sfk/sfk'), ['status'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    // #57 R9: git が使うフックの置き場（共通フック置き場）と、sfk の中継かどうかを出す
    assert.match(sfkStatus, /git hooks:\s+\S*\/\.git\/hooks（sfk 中継）/)

    const doctor = execFileSync(path.join(repo, '.sfk/sfk'), ['doctor'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.match(doctor, /\[OK\]\s+orca\.yaml/)
    assert.match(doctor, /\[OK\]\s+\.worktreeinclude/)
    assert.match(doctor, /\[OK\]\s+\.sfk\/\.githooks\/post-checkout/)
    assert.match(doctor, /\[OK\]\s+\.vscode\/tasks\.json/)
    assert.match(doctor, /\[OK\]\s+シム\/設定テンプレートは最新です/)
  })

  it('キット側のファイル削除時にマニフェスト管理で旧ファイルだけを掃除し、PJ 固有ファイルを保護する', () => {
    const fakeKit = makeTempDir('sfk-fake-kit-')
    fs.cpSync(KIT_ROOT, fakeKit, {
      recursive: true,
      filter: src => !src.includes(`${path.sep}.git`) && !src.includes(`${path.sep}tests`),
    })
    fs.writeFileSync(path.join(fakeKit, 'harness/agents/temp-agent.md'), '# temp\n')

    const repo = makeTempDir('sfk-manifest-proj-')
    initGitRepo(repo)
    fs.mkdirSync(path.join(repo, '.claude/agents'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.claude/agents/pj-custom.md'), '# keep me\n')

    execFileSync('bash', [path.join(fakeKit, 'sync/init.sh'), '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: fakeKit }),
      stdio: 'pipe',
    })
    assert.equal(fs.existsSync(path.join(repo, '.claude/agents/temp-agent.md')), true)
    assert.equal(fs.existsSync(path.join(repo, '.claude/agents/pj-custom.md')), true)

    // キット側から temp-agent.md を削除して update
    fs.rmSync(path.join(fakeKit, 'harness/agents/temp-agent.md'))
    execFileSync(path.join(repo, '.sfk/sfk'), ['update'], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: fakeKit }),
      stdio: 'pipe',
    })

    assert.equal(fs.existsSync(path.join(repo, '.claude/agents/temp-agent.md')), false, 'キットから消えたファイルが掃除されること')
    assert.equal(fs.existsSync(path.join(repo, '.claude/agents/pj-custom.md')), true, 'PJ 固有ファイルが残ること')
  })

  it('Orca 相当の新規 git worktree で sync.sh 実行によりハーネスが展開され、git commit-msg フックとカスタムチェックが機能する', () => {
    const repo = makeTempDir('sfk-wt-main-')
    initGitRepo(repo)

    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })

    // 初回コミット（No-Issue トレーラー付き）
    execFileSync('git', ['add', '-A'], { cwd: repo, env: cleanEnv(), stdio: 'pipe' })
    // No-Issue 無しは commit-msg フックで止まること
    const blocked = spawnSync('git', ['commit', '-m', '初回設定'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.notEqual(blocked.status, 0)
    assert.match(blocked.stderr, /issue のブランチ/)

    // No-Issue 付きなら通ること
    execFileSync('git', ['commit', '-m', '初回設定\n\nNo-Issue: sfk 導入'], { cwd: repo, env: cleanEnv(), stdio: 'pipe' })

    // git worktree add だけで .githooks/post-checkout が自動発火し、手動 sync 無しでハーネスが展開されること
    const wtDir = path.join(makeTempDir('sfk-wt-parent-'), 'wt-task1')
    execFileSync('git', ['worktree', 'add', '-b', 'feature/issue1', wtDir], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })
    assert.equal(fs.existsSync(path.join(wtDir, '.sfk/kit/VERSION')), true, 'post-checkout により .sfk/kit が自動展開されること')
    assert.equal(fs.existsSync(path.join(wtDir, '.claude/CLAUDE.md')), true, 'post-checkout により .claude/CLAUDE.md が自動展開されること')
    assert.equal(fs.existsSync(path.join(wtDir, '.claude/agents/implementer.md')), true, 'post-checkout によりエージェント定義が自動展開されること')
    assert.equal(fs.existsSync(path.join(wtDir, '.agents/plugins/sfk/rules/AGENTS.md')), true, 'post-checkout により AGY プラグインルールが自動展開されること')

    // 完全オフラインかつキャッシュ空でも、git worktree add だけで親リポの .sfk/kit から自動引き継ぎされること
    const emptyCache = makeTempDir('sfk-wt-empty-cache-')
    const wtOfflineDir = path.join(makeTempDir('sfk-wt-offline-parent-'), 'wt-offline')
    execFileSync('git', ['worktree', 'add', '-b', 'feature/issue2', wtOfflineDir], {
      cwd: repo,
      env: cleanEnv({ SFK_OFFLINE: '1', SFK_CACHE_DIR: emptyCache }),
      stdio: 'pipe',
    })
    assert.equal(fs.existsSync(path.join(wtOfflineDir, '.sfk/kit/VERSION')), true, 'オフライン時でも親リポから .sfk/kit を引き継ぐこと')
    assert.equal(fs.existsSync(path.join(wtOfflineDir, '.claude/CLAUDE.md')), true, 'オフライン時でも親リポから .claude/CLAUDE.md を引き継ぐこと')
    assert.equal(fs.existsSync(path.join(wtOfflineDir, '.agents/plugins/sfk/rules/AGENTS.md')), true, 'オフライン時でも親リポから AGY プラグインルールを引き継ぐこと')

    // 通常のブランチ切り替えでは post-checkout がゼロハッシュでないため即終了し問題なく切り替わること
    execFileSync('git', ['switch', '-c', 'feature/issue3'], {
      cwd: wtOfflineDir,
      env: cleanEnv({ SFK_OFFLINE: '1', SFK_CACHE_DIR: emptyCache }),
      stdio: 'pipe',
    })
    // 中継が裏で走らせた同期が終わるのを待つ（後片付けの前。#100）
    waitRelayBg(path.join(repo, '.git'))
  })

  it('オフラインかつキャッシュ無しでも sync.sh と AGY run-hook.sh がフェイルオープンする', () => {
    const repo = makeTempDir('sfk-offline-proj-')
    const emptyCache = makeTempDir('sfk-empty-cache-')
    initGitRepo(repo)
    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--skip-sync', '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })

    // オフライン同期でも exit 0
    execFileSync('bash', [path.join(repo, '.sfk/sync.sh'), '--quiet'], {
      cwd: repo,
      env: cleanEnv({ SFK_OFFLINE: '1', SFK_CACHE_DIR: emptyCache }),
      stdio: 'pipe',
    })

    // 未展開のまま AGY フックを呼んでも有効な JSON で allow を返す
    const agyOut = execFileSync('bash', [path.join(repo, '.sfk/run-hook.sh'), 'agy', 'pre-command'], {
      cwd: repo,
      env: cleanEnv({ SFK_OFFLINE: '1', SFK_CACHE_DIR: emptyCache }),
      input: JSON.stringify({ cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }),
      encoding: 'utf8',
    })
    assert.deepEqual(JSON.parse(agyOut), { decision: 'allow' })
  })

  it('#19: 既存の非 sfk .claude/CLAUDE.md を上書き前にバックアップ退避し、Git 追跡残存を init/doctor で検知する', () => {
    const repo = makeTempDir('sfk-migrate-proj-')
    initGitRepo(repo)

    // 既存ハーネス（Git 追跡済み）を事前に配置
    fs.mkdirSync(path.join(repo, '.claude/agents'), { recursive: true })
    const legacyClaudeMd = '# 旧 PJ 独自ルール\nこの内容は消えてはいけない。\n'
    fs.writeFileSync(path.join(repo, '.claude/CLAUDE.md'), legacyClaudeMd)
    fs.writeFileSync(path.join(repo, '.claude/agents/implementer.md'), '# legacy agent\n')
    execFileSync('git', ['add', '.claude/CLAUDE.md', '.claude/agents/implementer.md'], { cwd: repo, env: cleanEnv(), stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'legacy harness'], { cwd: repo, env: cleanEnv(), stdio: 'pipe' })

    // init.sh 実行: 既存 .claude/CLAUDE.md が .pre-sfk.bak へ退避され、追跡残存の警告が出ること
    const initRes = spawnSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      encoding: 'utf8',
    })
    assert.equal(initRes.status, 0, initRes.stderr)
    assert.match(initRes.stderr, /\.claude\/CLAUDE\.md\.pre-sfk\.bak/)
    assert.match(initRes.stderr, /git rm --cached/)

    // バックアップに旧内容がそのまま残っており、本体は sfk 管理版に差し替わっていること
    assert.equal(fs.readFileSync(path.join(repo, '.claude/CLAUDE.md.pre-sfk.bak'), 'utf8'), legacyClaudeMd)
    assert.match(fs.readFileSync(path.join(repo, '.claude/CLAUDE.md'), 'utf8'), /sfk（software-factory-kit）が自動同期で管理します/)

    // 2 回目の sfk update では sfk 管理済みのため新たなバックアップは増えないこと
    execFileSync(path.join(repo, '.sfk/sfk'), ['update'], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })
    const bakFiles = fs.readdirSync(path.join(repo, '.claude')).filter(f => f.startsWith('CLAUDE.md.pre-sfk'))
    assert.deepEqual(bakFiles, ['CLAUDE.md.pre-sfk.bak'])

    // sfk doctor が追跡残存を WARN で検知すること
    const doctorBefore = execFileSync(path.join(repo, '.sfk/sfk'), ['doctor'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.match(doctorBefore, /\[WARN\] 自動同期ファイルが Git 追跡されたまま残っています/)
    assert.match(doctorBefore, /git rm --cached/)

    // git rm --cached で追跡を解除すれば doctor が OK になること
    execFileSync('git', ['rm', '--cached', '.claude/CLAUDE.md', '.claude/agents/implementer.md'], { cwd: repo, env: cleanEnv(), stdio: 'pipe' })
    const doctorAfter = execFileSync(path.join(repo, '.sfk/sfk'), ['doctor'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.match(doctorAfter, /\[OK\]\s+自動同期ファイル（\.sfk\/\.manifest）に Git 追跡残存はありません/)
  })

  it('#20: .claude/settings.json や .agents/hooks.json に sfk 以外のフックが併存するとき doctor が WARN で案内する', () => {
    const repo = makeTempDir('sfk-legacy-hooks-proj-')
    initGitRepo(repo)

    // 既存の旧フックを事前に配置した状態で init.sh を実行（非破壊マージされる）
    fs.mkdirSync(path.join(repo, '.claude'), { recursive: true })
    fs.mkdirSync(path.join(repo, '.agents'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.claude/settings.json'), JSON.stringify({
      hooks: {
        SessionStart: [
          {
            hooks: [
              { type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/legacy-session.sh' },
            ],
          },
        ],
      },
    }, null, 2))
    fs.writeFileSync(path.join(repo, '.agents/hooks.json'), JSON.stringify({
      'legacy-guard': {
        PreToolUse: [
          {
            matcher: 'run_command',
            hooks: [
              { type: 'command', command: '../.agents/hooks/legacy-pre.sh' },
            ],
          },
        ],
      },
    }, null, 2))

    execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--target', repo], {
      cwd: repo,
      env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
      stdio: 'pipe',
    })

    // 併存フックが doctor で WARN として列挙されること
    const doctorWarn = execFileSync(path.join(repo, '.sfk/sfk'), ['doctor'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.match(doctorWarn, /\[WARN\] sfk 以外のフックが併存しています（2 件）/)
    assert.match(doctorWarn, /legacy-session\.sh/)
    assert.match(doctorWarn, /legacy-pre\.sh/)

    // 旧フックを整理した後は doctor が OK になること
    const claudeCfg = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8'))
    claudeCfg.hooks.SessionStart = claudeCfg.hooks.SessionStart.filter(
      e => !JSON.stringify(e).includes('legacy-session.sh'),
    )
    fs.writeFileSync(path.join(repo, '.claude/settings.json'), JSON.stringify(claudeCfg, null, 2))

    const agyCfg = JSON.parse(fs.readFileSync(path.join(repo, '.agents/hooks.json'), 'utf8'))
    delete agyCfg['legacy-guard']
    fs.writeFileSync(path.join(repo, '.agents/hooks.json'), JSON.stringify(agyCfg, null, 2))

    const doctorOk = execFileSync(path.join(repo, '.sfk/sfk'), ['doctor'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' })
    assert.match(doctorOk, /\[OK\]\s+\.claude\/settings\.json・\.agents\/hooks\.json に sfk 以外の併存フックはありません/)
  })
})
