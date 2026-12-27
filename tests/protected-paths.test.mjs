import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'
import { DEFAULT_PROTECTED_PATHS, findProtectedMatch, judgeCommand, loadProtectionConfig } from '../scripts/policy/guard-command.mjs'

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

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** config: .sfk/config.json の内容（文字列ならそのまま書く）。undefined なら作らない */
function makeRepo({ config, manifest } = {}) {
  const dir = makeTempDir('sfk-pp-test-')
  const env = cleanEnv()
  execFileSync('git', ['init', '-b', 'feature/issue47'], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: dir, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: dir, env, stdio: 'pipe' })
  fs.mkdirSync(path.join(dir, '.sfk'), { recursive: true })
  if (config !== undefined) {
    fs.writeFileSync(path.join(dir, '.sfk/config.json'), typeof config === 'string' ? config : JSON.stringify(config))
  }
  if (manifest !== undefined) fs.writeFileSync(path.join(dir, '.sfk/.manifest'), manifest)
  return dir
}

function policyRepo(policy, extra = {}) {
  return makeRepo({ config: { policy }, ...extra })
}

function dispatch(tool, event, payload, cwd) {
  return execFileSync('bash', [DISPATCH, tool, event], {
    cwd,
    env: cleanEnv({ SFK_PROJECT_ROOT: cwd, CLAUDE_PROJECT_DIR: cwd }),
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })
}

/** 'allow' | 'deny'。ツール 4 種（claude / agy × ファイル / シェル）で同じ判定になることも別テストで確かめる */
function writeDecision(tool, repo, rel) {
  const file = path.join(repo, rel)
  if (tool === 'claude') {
    const out = dispatch('claude', 'pre-write', { tool_input: { file_path: file } }, repo)
    if (out.trim() === '') return 'allow'
    return JSON.parse(out).hookSpecificOutput.permissionDecision
  }
  const out = JSON.parse(dispatch('agy', 'pre-write', { cwd: repo, toolCall: { name: 'write_file', args: { Path: file } } }, repo))
  return out.decision
}

function bashDecision(tool, repo, command) {
  if (tool === 'claude') {
    const out = dispatch('claude', 'pre-bash', { tool_input: { command } }, repo)
    if (out.trim() === '') return 'allow'
    return JSON.parse(out).hookSpecificOutput.permissionDecision
  }
  const out = JSON.parse(dispatch('agy', 'pre-command', { cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: command } } }, repo))
  return out.decision
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

const TOOLS = ['claude', 'agy']

describe('#47 R1 protectedPaths を既定とのマージにする（フック結合）', () => {
  for (const tool of TOOLS) {
    it(`#47 R1 (${tool}): 1 件だけ追加しても既定と追加の両方が拒否され、無関係は許可される`, () => {
      const repo = policyRepo({ protectedPaths: ['shared/vendor/'] })
      assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
      assert.equal(writeDecision(tool, repo, '.claude/agents/x.md'), 'deny')
      assert.equal(writeDecision(tool, repo, 'shared/vendor/a.ts'), 'deny')
      assert.equal(writeDecision(tool, repo, 'src/a.ts'), 'allow')
      assert.equal(bashDecision(tool, repo, 'echo x > .sfk/kit/VERSION'), 'deny')
      assert.equal(bashDecision(tool, repo, 'echo x > shared/vendor/a.ts'), 'deny')
      assert.equal(bashDecision(tool, repo, 'rm -rf shared/vendor'), 'deny')
      assert.equal(bashDecision(tool, repo, 'echo x > src/a.ts'), 'allow')
    })

    it(`#47 R1 (${tool}): 要素の先頭 ./ は無視される`, () => {
      const repo = policyRepo({ protectedPaths: ['./shared/vendor/'] })
      assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
      assert.equal(writeDecision(tool, repo, 'shared/vendor/a.ts'), 'deny')
      assert.equal(writeDecision(tool, repo, 'src/a.ts'), 'allow')
      assert.equal(bashDecision(tool, repo, 'echo x > shared/vendor/a.ts'), 'deny')
      assert.equal(bashDecision(tool, repo, 'rm -rf shared/vendor'), 'deny')
      assert.equal(bashDecision(tool, repo, 'echo x > src/a.ts'), 'allow')
    })

    it(`#47 R1 (${tool}): protectedPathsAllow は既定・追加のどちらにも優先する`, () => {
      const repo = policyRepo({ protectedPaths: ['shared/vendor/'], protectedPathsAllow: ['shared/vendor/README.md', 'orca.yaml'] })
      assert.equal(writeDecision(tool, repo, 'shared/vendor/README.md'), 'allow')
      assert.equal(writeDecision(tool, repo, 'shared/vendor/a.ts'), 'deny')
      assert.equal(writeDecision(tool, repo, 'orca.yaml'), 'allow')
      assert.equal(bashDecision(tool, repo, 'echo x > orca.yaml'), 'allow')
      assert.equal(writeDecision(tool, repo, '.claude/agents/x.md'), 'deny')
    })

    it(`#47 R1 (${tool}): 例外は同期ファイルの保護にも優先する`, () => {
      const repo = policyRepo({ protectedPathsAllow: ['docs/x.md'] }, { manifest: 'docs/x.md\n' })
      assert.equal(writeDecision(tool, repo, 'docs/x.md'), 'allow')
    })

    it(`#47 R1 (${tool}): .sfk/config.json を追加すると拒否され、既定も効く`, () => {
      const repo = policyRepo({ protectedPaths: ['.sfk/config.json'] })
      assert.equal(writeDecision(tool, repo, '.sfk/config.json'), 'deny')
      assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
    })

    for (const [label, policy] of [['キー無し', {}], ['null', { protectedPaths: null }]]) {
      it(`#47 R1 (${tool}): protectedPaths が ${label} なら既定だけが効く`, () => {
        const repo = policyRepo(policy)
        assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
        assert.equal(writeDecision(tool, repo, '.sfk/config.json'), 'allow')
      })
    }

    it(`#47 R1 (${tool}): 同期ファイルの保護は追加の有無にかかわらず効く`, () => {
      for (const policy of [{}, { protectedPaths: ['shared/vendor/'] }]) {
        const repo = policyRepo(policy, { manifest: 'docs/x.md\n' })
        assert.equal(writeDecision(tool, repo, 'docs/x.md'), 'deny')
        assert.equal(writeDecision(tool, repo, 'docs/y.md'), 'allow')
      }
    })
  }

  it('#47 R1: 拒否理由に保護対象として追加の要素が出る', () => {
    const repo = policyRepo({ protectedPaths: ['shared/vendor/'] })
    const out = JSON.parse(dispatch('claude', 'pre-write', { tool_input: { file_path: path.join(repo, 'shared/vendor/a.ts') } }, repo))
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /sfk が管理するファイル（shared\/vendor\/）/)
    const out2 = JSON.parse(dispatch('claude', 'pre-write', { tool_input: { file_path: path.join(repo, '.sfk/kit/VERSION') } }, repo))
    assert.match(out2.hookSpecificOutput.permissionDecisionReason, /sfk が管理するファイル（\.sfk\/kit\/）/)
  })

  it('#47 R1: 追加の保護パスだけを対象にしたシェルコマンドも高速パスで取りこぼさない（既定の断片を含まないコマンド）', () => {
    const repo = policyRepo({ protectedPaths: ['zzz-custom-dir/'] })
    for (const tool of TOOLS) {
      assert.equal(bashDecision(tool, repo, 'touch zzz-custom-dir/f'), 'deny')
      assert.equal(bashDecision(tool, repo, 'rm -rf zzz-custom-dir'), 'deny')
      assert.equal(bashDecision(tool, repo, 'touch other/f'), 'allow')
    }
  })
})

describe('#47 R1・R6 正規化すると同じになる別表記への書き込み（高速パスの取りこぼし防止）', () => {
  const variants = ['shared//vendor/a.ts', 'shared/./vendor/a.ts', "shared/'vendor'/a.ts", '"shared"/vendor/a.ts', './shared/vendor/a.ts']
  for (const tool of TOOLS) {
    for (const v of variants) {
      it(`#47 R1 (${tool}): シェルで ${v} への書き込みを拒否する`, () => {
        const repo = policyRepo({ protectedPaths: ['shared/vendor/'] })
        assert.equal(bashDecision(tool, repo, `echo x > ${v}`), 'deny')
      })
    }
    for (const v of ['shared//vendor/a.ts', 'shared/./vendor/a.ts', './shared/vendor/a.ts']) {
      it(`#47 R1 (${tool}): ファイル編集で ${v} を拒否する`, () => {
        const repo = policyRepo({ protectedPaths: ['shared/vendor/'] })
        assert.equal(writeDecision(tool, repo, v), 'deny')
      })
    }
  }
})

describe('#47 R1 判定本体（guard-command.mjs）', () => {
  it('#47 R1: loadProtectionConfig が既定に追加を足した一覧と例外を返す', () => {
    const repo = policyRepo({ protectedPaths: ['shared/vendor/'], protectedPathsAllow: ['orca.yaml'] })
    const cfg = loadProtectionConfig(repo)
    for (const d of DEFAULT_PROTECTED_PATHS) assert.ok(cfg.protectedPaths.includes(d), d)
    assert.ok(cfg.protectedPaths.includes('shared/vendor/'))
    assert.deepEqual(cfg.allowPaths, ['orca.yaml'])
  })

  it('#47 R1: 追加を足した設定で judgeCommand / findProtectedMatch が両方を拒否する', () => {
    const repo = policyRepo({ protectedPaths: ['shared/vendor/'] })
    const cfg = loadProtectionConfig(repo)
    assert.equal(judgeCommand('echo x > .sfk/kit/VERSION', cfg).decision, 'deny')
    assert.equal(judgeCommand('echo x > shared/vendor/a.ts', cfg).decision, 'deny')
    assert.equal(judgeCommand('rm -rf shared/vendor', cfg).decision, 'deny')
    assert.equal(judgeCommand('echo x > src/a.ts', cfg).decision, 'allow')
    assert.equal(findProtectedMatch('shared/vendor/a.ts', cfg), 'shared/vendor/')
    assert.equal(findProtectedMatch('.sfk/kit/VERSION', cfg), '.sfk/kit/')
    assert.equal(findProtectedMatch('src/a.ts', cfg), null)
  })

  it('#47 R1: ./ 付きの追加要素は書かれたままの文字列でマッチを返す', () => {
    const cfg = loadProtectionConfig(policyRepo({ protectedPaths: ['./shared/vendor/'] }))
    assert.equal(findProtectedMatch('shared/vendor/a.ts', cfg), './shared/vendor/')
  })

  it('#47 R1: 要素が末尾 / 無しなら完全一致かその配下だけ（前方一致の誤爆なし）', () => {
    const cfg = loadProtectionConfig(policyRepo({ protectedPaths: ['shared/vendor'] }))
    assert.notEqual(findProtectedMatch('shared/vendor', cfg), null)
    assert.notEqual(findProtectedMatch('shared/vendor/a.ts', cfg), null)
    assert.equal(findProtectedMatch('shared/vendor2/a.ts', cfg), null)
  })

  it('#47 R1: config.json が無い・壊れているときは既定だけが効く', () => {
    for (const config of [undefined, '{ broken']) {
      const cfg = loadProtectionConfig(makeRepo({ config }))
      assert.notEqual(findProtectedMatch('.sfk/kit/VERSION', cfg), null)
      assert.equal(findProtectedMatch('.sfk/config.json', cfg), null)
    }
  })
})

describe('#47 R2 protectedPaths: [] は追加なしの意味', () => {
  for (const tool of TOOLS) {
    it(`#47 R2 (${tool}): [] でも既定の保護が効き、.sfk/config.json と通常ファイルは許可`, () => {
      const repo = policyRepo({ protectedPaths: [] })
      assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
      assert.equal(bashDecision(tool, repo, 'echo x > .sfk/kit/VERSION'), 'deny')
      assert.equal(writeDecision(tool, repo, '.githooks/pre-commit'), 'deny')
      assert.equal(writeDecision(tool, repo, '.sfk/config.json'), 'allow')
      assert.equal(writeDecision(tool, repo, 'src/a.ts'), 'allow')
    })

    it(`#47 R2 (${tool}): [] でも同期ファイルの保護が効く`, () => {
      const repo = policyRepo({ protectedPaths: [] }, { manifest: 'docs/x.md\n' })
      assert.equal(writeDecision(tool, repo, 'docs/x.md'), 'deny')
    })
  }

  it('#47 R2: 判定本体でも [] は既定を無効にしない', () => {
    const cfg = loadProtectionConfig(policyRepo({ protectedPaths: [] }))
    assert.equal(judgeCommand('rm .claude/CLAUDE.md', cfg).decision, 'deny')
  })
})

describe('#47 失敗・例外のとき', () => {
  for (const [label, value] of [['文字列', 'shared/vendor/'], ['数値', 5], ['オブジェクト', { a: 'shared/vendor/' }], ['真偽値', true]]) {
    it(`#47 protectedPaths が配列でない（${label}）: 追加 0 件で既定が効く`, () => {
      const repo = policyRepo({ protectedPaths: value })
      for (const tool of TOOLS) {
        assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
        assert.equal(writeDecision(tool, repo, 'shared/vendor/a.ts'), 'allow')
      }
    })
  }

  it('#47 要素に文字列でないもの・空文字列があっても、その要素だけ無視され他は効く', () => {
    const repo = policyRepo({ protectedPaths: [1, null, {}, '', 'shared/vendor/'] })
    for (const tool of TOOLS) {
      assert.equal(writeDecision(tool, repo, 'shared/vendor/a.ts'), 'deny')
      assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
      assert.equal(writeDecision(tool, repo, 'src/a.ts'), 'allow')
      assert.equal(bashDecision(tool, repo, 'echo x > src/a.ts'), 'allow')
    }
  })

  it('#47 protectedPathsAllow が配列でないとき例外 0 件', () => {
    const repo = policyRepo({ protectedPathsAllow: 'orca.yaml' })
    assert.equal(writeDecision('claude', repo, 'orca.yaml'), 'deny')
  })

  it('#47 config.json が無い・壊れているとき既定と同期ファイルの保護が効く', () => {
    for (const config of [undefined, '{ broken']) {
      const repo = makeRepo({ config, manifest: 'docs/x.md\n' })
      for (const tool of TOOLS) {
        assert.equal(writeDecision(tool, repo, '.sfk/kit/VERSION'), 'deny')
        assert.equal(writeDecision(tool, repo, 'docs/x.md'), 'deny')
        assert.equal(writeDecision(tool, repo, 'src/a.ts'), 'allow')
        assert.equal(bashDecision(tool, repo, 'echo x > .sfk/kit/VERSION'), 'deny')
        assert.equal(bashDecision(tool, repo, 'echo x > src/a.ts'), 'allow')
      }
    }
  })
})

describe('#47 R6 AGY の出力は厳密な protojson', () => {
  it('#47 R6: AGY pre-write / pre-command の stdout が allow / deny の JSON だけ', () => {
    const repo = policyRepo({ protectedPaths: ['shared/vendor/'] })
    const w = dispatch('agy', 'pre-write', { cwd: repo, toolCall: { name: 'write_file', args: { Path: path.join(repo, 'src/a.ts') } } }, repo)
    assert.deepEqual(JSON.parse(w), { decision: 'allow' })
    const c = dispatch('agy', 'pre-command', { cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf shared/vendor' } } }, repo)
    const j = JSON.parse(c)
    assert.equal(j.decision, 'deny')
    assert.ok(j.reason)
    assert.deepEqual(Object.keys(j).sort(), ['decision', 'reason'])
  })

  it('#47 R6: Claude と AGY で同じ入力に同じ判定（例の網羅）', () => {
    const repo = policyRepo({ protectedPaths: ['shared/vendor/'], protectedPathsAllow: ['orca.yaml'] })
    for (const rel of ['.sfk/kit/VERSION', 'shared/vendor/a.ts', 'src/a.ts', 'orca.yaml', '.claude/agents/x.md']) {
      assert.equal(writeDecision('claude', repo, rel), writeDecision('agy', repo, rel), rel)
    }
    for (const cmd of ['echo x > shared/vendor/a.ts', 'rm -rf shared/vendor', 'echo x > orca.yaml', 'echo x > src/a.ts']) {
      assert.equal(bashDecision('claude', repo, cmd), bashDecision('agy', repo, cmd), cmd)
    }
  })
})

// ---- R3 / R4: CLI 出力 ----

function createInstalledRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-pp-cli-'))
  const env = cleanEnv()
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo, env, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo, env, stdio: 'pipe' })
  execFileSync('bash', [path.join(KIT_ROOT, 'install.sh'), '--preset', 'python', '--target', repo], {
    cwd: repo,
    env: cleanEnv({ SFK_LOCAL_SOURCE: KIT_ROOT }),
    stdio: 'pipe',
  })
  return repo
}

// describe ごとに 1 回だけ install.sh を流し、各テストの冒頭で config / manifest を初期状態へ戻す
let shared = null
function useSharedInstalledRepo() {
  before(() => {
    const repo = createInstalledRepo()
    const manifestFile = path.join(repo, '.sfk/.manifest')
    shared = {
      repo,
      config: fs.readFileSync(path.join(repo, '.sfk/config.json'), 'utf8'),
      manifest: fs.existsSync(manifestFile) ? fs.readFileSync(manifestFile, 'utf8') : null,
    }
  })
  after(() => {
    fs.rmSync(shared.repo, { recursive: true, force: true })
    shared = null
  })
}

function installedRepo() {
  fs.writeFileSync(path.join(shared.repo, '.sfk/config.json'), shared.config)
  const manifestFile = path.join(shared.repo, '.sfk/.manifest')
  if (shared.manifest === null) fs.rmSync(manifestFile, { force: true })
  else fs.writeFileSync(manifestFile, shared.manifest)
  return shared.repo
}

function setPolicy(repo, policy) {
  const p = path.join(repo, '.sfk/config.json')
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'))
  cfg.policy = { ...(cfg.policy ?? {}), ...policy }
  for (const k of Object.keys(policy)) if (policy[k] === undefined) delete cfg.policy[k]
  fs.writeFileSync(p, JSON.stringify(cfg, null, 2))
}

function runSfk(repo, args, extraEnv = {}) {
  const r = spawnSync(path.join(repo, '.sfk/sfk'), args, { cwd: repo, env: cleanEnv(extraEnv), encoding: 'utf8' })
  return { out: r.stdout, code: r.status }
}

/** status 出力の「保護パス:」見出し以降の行 */
function protectionBlock(out) {
  const lines = out.split('\n')
  const i = lines.findIndex(l => l.startsWith('保護パス:'))
  assert.notEqual(i, -1, `保護パス行が無い:\n${out}`)
  return lines.slice(i).filter(l => l !== '')
}

describe('#47 R3 status に実効の保護対象を表示する', () => {
  useSharedInstalledRepo()
  let repo

  it('#47 R3: 追加・例外なし・manifest なしのとき 既定 20 件のみ', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: undefined, protectedPathsAllow: undefined })
    fs.rmSync(path.join(repo, '.sfk/.manifest'), { force: true })
    const { out, code } = runSfk(repo, ['status'])
    assert.equal(code, 0)
    const block = protectionBlock(out)
    assert.equal(block[0], '保護パス:     既定 20 件 + 追加 0 件、例外 0 件')
    assert.deepEqual(block.slice(1), DEFAULT_PROTECTED_PATHS.map(d => `  [既定] ${d}`))
    // 末尾に出る（テンプレート行の後）
    const lines = out.split('\n').filter(l => l !== '')
    assert.equal(lines.at(-1), block.at(-1))
    const tplIdx = lines.findIndex(l => l.startsWith('テンプレート:'))
    const gitIdx = lines.findIndex(l => l.startsWith('git hooks:'))
    const protIdx = lines.findIndex(l => l.startsWith('保護パス:'))
    assert.ok(protIdx > Math.max(tplIdx, gitIdx))
  })

  it('#47 R3: 既定との重複と例外に当たる要素は除かれ、件数が合う', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['shared/vendor/', '.sfk/kit/'], protectedPathsAllow: ['orca.yaml', '.agents/hooks.json'] })
    const { out } = runSfk(repo, ['status'])
    const block = protectionBlock(out)
    assert.equal(block[0], '保護パス:     既定 19 件 + 追加 1 件、例外 2 件')
    assert.ok(!block.includes('  [既定] orca.yaml'))
    assert.ok(block.includes('  [既定] .agents/'))
    assert.ok(!block.includes('  [追加] .sfk/kit/'))
    assert.ok(block.includes('  [追加] shared/vendor/'))
    assert.ok(block.includes('  [例外] orca.yaml'))
    assert.ok(block.includes('  [例外] .agents/hooks.json'))
    assert.equal(block.filter(l => l.startsWith('  [既定]')).length, 19)
  })

  it('#47 R3: 行の順序は 既定 → 追加 → 例外 → 同期、追加は書かれたままの文字列と順序', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['./b/', 'a/'], protectedPathsAllow: ['x.md', 'y.md'] })
    fs.writeFileSync(path.join(repo, '.sfk/.manifest'), 'a.md\n\nb.md\nc.md\n')
    const block = protectionBlock(runSfk(repo, ['status']).out)
    assert.equal(block[0], '保護パス:     既定 20 件 + 追加 2 件、例外 2 件')
    const tail = block.slice(1 + 20)
    assert.deepEqual(tail, [
      '  [追加] ./b/',
      '  [追加] a/',
      '  [例外] x.md',
      '  [例外] y.md',
      '  [同期] .sfk/.manifest に記録された 3 件',
    ])
    assert.deepEqual(block.slice(1, 21), DEFAULT_PROTECTED_PATHS.map(d => `  [既定] ${d}`))
  })

  it('#47 R3: 追加どうしの正規化重複は最初の 1 つだけ。末尾 / 違いは別要素', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['s/', './s/', 'kit', '.sfk/kit'] })
    const block = protectionBlock(runSfk(repo, ['status']).out)
    assert.equal(block[0], '保護パス:     既定 20 件 + 追加 3 件、例外 0 件')
    assert.ok(block.includes('  [追加] s/'))
    assert.ok(!block.includes('  [追加] ./s/'))
    assert.ok(block.includes('  [追加] .sfk/kit'))
  })

  it('#47 R3: 例外の正規化重複は K に 1 件として数える', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPathsAllow: ['orca.yaml', './orca.yaml'] })
    const block = protectionBlock(runSfk(repo, ['status']).out)
    assert.match(block[0], /例外 1 件$/)
  })

  it('#47 R3: 追加要素そのものが例外に当たるなら行に出さず数えない', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['shared/vendor/', 'shared/ok/'], protectedPathsAllow: ['shared/ok'] })
    const block = protectionBlock(runSfk(repo, ['status']).out)
    assert.equal(block[0], '保護パス:     既定 20 件 + 追加 1 件、例外 1 件')
    assert.ok(!block.includes('  [追加] shared/ok/'))
  })

  it('#47 R3: 文字列でない・空の要素は表示も件数からも除く', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: [1, null, '', 'shared/vendor/'], protectedPathsAllow: [2, 'orca.yaml'] })
    const block = protectionBlock(runSfk(repo, ['status']).out)
    assert.equal(block[0], '保護パス:     既定 19 件 + 追加 1 件、例外 1 件')
  })

  it('#47 R3: protectedPaths: [] は追加 0 件', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: [] })
    assert.equal(protectionBlock(runSfk(repo, ['status']).out)[0], '保護パス:     既定 20 件 + 追加 0 件、例外 0 件')
  })

  it('#47 R3: config.json が壊れていても既定だけで表示する', () => {
    repo = installedRepo()
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), '{ broken')
    fs.rmSync(path.join(repo, '.sfk/.manifest'), { force: true })
    const { out } = runSfk(repo, ['status'])
    assert.equal(protectionBlock(out)[0], '保護パス:     既定 20 件 + 追加 0 件、例外 0 件')
  })

  it('#47 R3: jq が無いとき 1 行だけ「確認できません」', () => {
    repo = installedRepo()
    // jq を含まない PATH を作る
    const bin = makeTempDir('sfk-pp-bin-')
    const needed = ['bash', 'sh', 'git', 'node', 'dirname', 'basename', 'cat', 'grep', 'sed', 'awk', 'tr', 'head', 'tail', 'sort', 'cut', 'wc', 'date', 'mkdir', 'rm', 'ls', 'readlink', 'uname', 'env', 'printf', 'cp', 'mv', 'touch', 'find', 'xargs', 'tee', 'mktemp', 'pwd', 'expr', 'id', 'sleep', 'uniq', 'test', 'true', 'false']
    for (const name of needed) {
      const found = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
      if (found.startsWith('/')) fs.symlinkSync(found, path.join(bin, name))
    }
    const { out } = runSfk(repo, ['status'], { PATH: bin })
    const block = protectionBlock(out)
    assert.deepEqual(block, ['保護パス:     確認できません（jq が見つかりません）'])
  })

  it('#47 R3: 表示と書き込みガードの判定が食い違わない', () => {
    repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['shared/vendor/', '.sfk/kit/'], protectedPathsAllow: ['orca.yaml', '.agents/hooks.json'] })
    const block = protectionBlock(runSfk(repo, ['status']).out)
    for (const line of block.slice(1)) {
      const m = line.match(/^ {2}\[(既定|追加|例外)\] (.+)$/)
      if (!m) continue
      const target = m[2].replace(/^(\.\/)+/, '').replace(/\/$/, '')
      const decision = writeDecision('claude', repo, m[1] === '例外' ? target : `${target}${m[2].endsWith('/') ? '/x' : ''}`)
      if (m[1] === '例外') assert.equal(decision, 'allow', line)
      else assert.equal(decision, 'deny', line)
    }
  })
})

describe('#47 R4 doctor で移行を知らせる', () => {
  useSharedInstalledRepo()
  const dup = '[WARN] policy.protectedPaths に既定の保護パスと重複する要素があります'

  it('#47 R4: 既定と重複する要素を件数と書かれたままの要素で WARN する（./ 付き含む）', () => {
    const repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['.sfk/kit/', './orca.yaml', 'shared/vendor/'] })
    const { out, code } = runSfk(repo, ['doctor'])
    assert.ok(out.includes('  [WARN] policy.protectedPaths に既定の保護パスと重複する要素があります（2 件）。既定はキットが自動で保護するため、追加分だけに減らせます:'), out)
    assert.ok(out.includes('         - .sfk/kit/\n'))
    assert.ok(out.includes('         - ./orca.yaml\n'))
    assert.ok(!out.includes('         - shared/vendor/'))
    assert.ok(!out.includes('policy.protectedPaths は追加分だけです'))
    assert.ok(out.indexOf('- .sfk/kit/') < out.indexOf('- ./orca.yaml'))
    // WARN は終了コードを変えない（同条件で重複なしのときと同じ）
    setPolicy(repo, { protectedPaths: ['shared/vendor/'] })
    assert.equal(runSfk(repo, ['doctor']).code, code)
  })

  it('#47 R4: 追加分だけなら OK を出す', () => {
    const repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['shared/vendor/', 'a/'] })
    const { out } = runSfk(repo, ['doctor'])
    assert.match(out, /\[OK\] {3}policy\.protectedPaths は追加分だけです（2 件）/)
    assert.ok(!out.includes(dup))
  })

  it('#47 R4: 末尾 / 無しの .sfk/kit は重複にしない', () => {
    const repo = installedRepo()
    setPolicy(repo, { protectedPaths: ['.sfk/kit'] })
    const { out } = runSfk(repo, ['doctor'])
    assert.match(out, /\[OK\] {3}policy\.protectedPaths は追加分だけです（1 件）/)
    assert.ok(!out.includes(dup))
  })

  it('#47 R4: [] は WARN で案内する', () => {
    const repo = installedRepo()
    setPolicy(repo, { protectedPaths: [] })
    const { out } = runSfk(repo, ['doctor'])
    assert.ok(out.includes('  [WARN] policy.protectedPaths: [] は以前と違い、書き込みガードを無効にしません（既定の保護パスが効きます）。追加が無いならキーごと消してかまいません'), out)
  })

  for (const [label, value] of [['キー無し', undefined], ['null', null], ['文字列', 'a/'], ['オブジェクト', { a: 1 }], ['文字列要素 0 件', [1, null]]]) {
    it(`#47 R4: protectedPaths が ${label} のとき、この判定の行を出さない`, () => {
      const repo = installedRepo()
      setPolicy(repo, { protectedPaths: value })
      const { out } = runSfk(repo, ['doctor'])
      // この判定（重複・追加分だけ・[]）の行を出さない。型の違いは #4 R7 の別の判定が知らせる
      assert.doesNotMatch(out, /policy\.protectedPaths (に既定の保護パスと重複|は追加分だけです)|policy\.protectedPaths: \[\] は以前と違い/, out)
    })
  }

  it('#47 R4: config.json が壊れているとき、この判定の行を出さない', () => {
    const repo = installedRepo()
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), '{ broken')
    assert.ok(!runSfk(repo, ['doctor']).out.includes('policy.protectedPaths'))
  })

  it('#47 R4: doctor に保護パスの一覧は出さない（status だけ）', () => {
    const repo = installedRepo()
    assert.ok(!runSfk(repo, ['doctor']).out.includes('[既定]'))
  })
})

describe('#57 R12 共通フック置き場 .git/hooks/ を既定の保護パスに足す', () => {
  const readJson = rel => JSON.parse(fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8'))

  it('#57 R12: guard-command.mjs の既定一覧に .git/hooks/ がある', () => {
    assert.ok(DEFAULT_PROTECTED_PATHS.includes('.git/hooks/'))
  })

  it('#57 R12: common.sh の sfk_default_protected_paths に .git/hooks/ がある', () => {
    const out = execFileSync('bash', ['-c', `. "${KIT_ROOT}/harness/hooks/lib/common.sh"; sfk_default_protected_paths`], {
      env: cleanEnv(),
      encoding: 'utf8',
    })
    assert.ok(out.split('\n').map(s => s.trim()).includes('.git/hooks/'), out)
  })

  it('#57 R12: 4 か所の一覧が一致する（common.sh と guard-command.mjs は同じ集合）', () => {
    const out = execFileSync('bash', ['-c', `. "${KIT_ROOT}/harness/hooks/lib/common.sh"; sfk_default_protected_paths`], {
      env: cleanEnv(),
      encoding: 'utf8',
    })
    const sh = out.split('\n').map(s => s.trim()).filter(Boolean)
    assert.deepEqual([...sh].sort(), [...DEFAULT_PROTECTED_PATHS].sort())
  })

  it('#57 R12: templates/claude/settings.json の denyWrite と permissions.deny に .git/hooks/ がある', () => {
    const claude = readJson('templates/claude/settings.json')
    const inDeny = claude.sandbox.filesystem.denyWrite.some(p => p.replace(/\/$/, '') === '.git/hooks')
    assert.ok(inDeny, 'denyWrite')
    const perm = claude.permissions.deny.filter(r => r.includes('.git/hooks'))
    assert.ok(perm.length >= 1, 'permissions.deny')
  })

  it('#57 R12: templates/agents/permissions-snippet.json の permissions.deny に .git/hooks/ がある', () => {
    const agy = readJson('templates/agents/permissions-snippet.json')
    assert.ok(agy.permissions.deny.some(r => r.includes('.git/hooks')))
  })

  for (const tool of TOOLS) {
    it(`#57 R12 (${tool}): .git/hooks/commit-msg への Write・Edit は拒否される`, () => {
      const repo = makeRepo({ config: {} })
      assert.equal(writeDecision(tool, repo, '.git/hooks/commit-msg'), 'deny')
      assert.equal(writeDecision(tool, repo, '.git/hooks/sub/x'), 'deny')
    })

    it(`#57 R12 (${tool}): 相対パスで .git/hooks/ 配下に書く・消すコマンドは拒否、読むだけは許可`, () => {
      const repo = makeRepo({ config: {} })
      assert.equal(bashDecision(tool, repo, 'rm .git/hooks/commit-msg'), 'deny')
      assert.equal(bashDecision(tool, repo, 'echo x > .git/hooks/pre-commit'), 'deny')
      assert.equal(bashDecision(tool, repo, 'cat .git/hooks/commit-msg'), 'allow')
    })

    it(`#57 R12 (${tool}): 隣り合う別の名前（.git/hooks-backup）は誤爆しない`, () => {
      const repo = makeRepo({ config: {} })
      assert.equal(writeDecision(tool, repo, '.git/hooks-backup/x'), 'allow')
    })

    for (const v of [
      '.git//hooks/commit-msg',
      '.git/./hooks/commit-msg',
      ".git/'hooks'/commit-msg",
      '".git"/hooks/commit-msg',
      ".g''it/hooks/commit-msg",
      '.gi\\t/hooks/commit-msg',
      '"."git/hooks/commit-msg',
    ]) {
      it(`#57 R12 (${tool}): 正規化すると同じになる別表記 rm ${v} を拒否する（フック経由）`, () => {
        const repo = makeRepo({ config: {} })
        assert.equal(bashDecision(tool, repo, `rm ${v}`), 'deny')
      })
    }

    for (const cmd of ['cat .gitignore', 'git status']) {
      it(`#57 R12 (${tool}): ${cmd} は誤検知せず許可する`, () => {
        const repo = makeRepo({ config: {} })
        assert.equal(bashDecision(tool, repo, cmd), 'allow')
      })
    }
  }

  it('#57 R12: sfk status の保護対象の一覧に .git/hooks/ が出る', () => {
    const repo = createInstalledRepo()
    tempDirs.push(repo)
    const out = spawnSync(path.join(repo, '.sfk/sfk'), ['status'], { cwd: repo, env: cleanEnv(), encoding: 'utf8' }).stdout
    assert.ok(protectionBlock(out).includes('  [既定] .git/hooks/'))
  })
})
