import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  briefMessage,
  diagnose,
  parseOrcaSharedDirectories,
  resolveMainCheckout,
} from '../scripts/doctor-deps.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPT = path.join(KIT_ROOT, 'scripts/doctor-deps.mjs')
const tempDirs = []

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v
  }
  return { ...env, ...extra }
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' })
}

const ORCA_YAML = 'worktree:\n  sharedDirectories:\n    - node_modules\n'

/**
 * メインチェックアウトと、そこから切った worktree の組を作る。
 * @param {{ orcaYaml?: string, mainDirs?: string[], worktreeDirs?: string[] }} options
 */
function makeWorktreePair({ orcaYaml = ORCA_YAML, mainDirs = [], worktreeDirs = [] } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-'))
  tempDirs.push(base)
  const main = path.join(base, 'main')
  fs.mkdirSync(main)
  git(['init', '-b', 'main'], main)
  git(['config', 'user.email', 'test@example.com'], main)
  git(['config', 'user.name', 'Test'], main)
  if (orcaYaml !== null) fs.writeFileSync(path.join(main, 'orca.yaml'), orcaYaml)
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n')
  git(['add', '-A'], main)
  git(['commit', '-m', 'init'], main)

  const worktree = path.join(base, 'wt')
  git(['worktree', 'add', '-b', 'feature/issue35', worktree], main)

  for (const rel of mainDirs) fs.mkdirSync(path.join(main, ...rel.split('/')), { recursive: true })
  for (const rel of worktreeDirs) fs.mkdirSync(path.join(worktree, ...rel.split('/')), { recursive: true })
  return { main, worktree }
}

function levels(findings, level) {
  return findings.filter(f => f.level === level)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('orca.yaml の読み取り（設定の正本）', () => {
  it('#35 R3: ブロックシーケンスの一覧を読み取る', () => {
    const yaml = [
      'scripts:',
      '  setup: |',
      '    bash .sfk/sync.sh',
      '',
      'setupAgentStartupPolicy: wait-for-setup',
      '',
      'worktree:',
      '  # コメントは無視する',
      '  sharedDirectories:',
      '    - node_modules',
      '    - apps/web/node_modules',
      '',
    ].join('\n')
    assert.deepEqual(parseOrcaSharedDirectories(yaml), ['node_modules', 'apps/web/node_modules'])
  })

  it('#35 R3: フロー表記の一覧を読み取る', () => {
    const yaml = 'worktree:\n  sharedDirectories: ["node_modules", \'.venv\']\n'
    assert.deepEqual(parseOrcaSharedDirectories(yaml), ['node_modules', '.venv'])
  })

  it('#35 R3: 空リストは空配列、キーが無ければ null を返す', () => {
    assert.deepEqual(parseOrcaSharedDirectories('worktree:\n  sharedDirectories: []\n'), [])
    assert.equal(parseOrcaSharedDirectories('worktree:\n  include:\n    - .env\n'), null)
    assert.equal(parseOrcaSharedDirectories('scripts:\n  setup: |\n    echo hi\n'), null)
  })

  it('#35 R3: worktree ブロックの外の同名キーは拾わない', () => {
    assert.equal(parseOrcaSharedDirectories('other:\n  sharedDirectories:\n    - wrong\n'), null)
  })
})

describe('共有元の割り出し', () => {
  it('#35 R3: worktree ではメインチェックアウトを返し、メインでは null を返す', () => {
    const { main, worktree } = makeWorktreePair()
    assert.equal(fs.realpathSync(resolveMainCheckout(worktree)), fs.realpathSync(main))
    assert.equal(resolveMainCheckout(main), null)
  })

  it('#35 R3: git リポジトリでなければ null を返す', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-nogit-'))
    tempDirs.push(dir)
    assert.equal(resolveMainCheckout(dir), null)
  })

  it('#35 R3: git フックから呼ばれても GIT_* 環境変数に引きずられない', () => {
    // pre-commit・post-checkout 等から実行されると GIT_DIR / GIT_INDEX_FILE が継承され、
    // rev-parse がフック側のリポジトリを指してしまう
    const { main, worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE }
    process.env.GIT_DIR = path.join(KIT_ROOT, '.git')
    process.env.GIT_INDEX_FILE = path.join(KIT_ROOT, '.git/index')
    try {
      assert.equal(fs.realpathSync(resolveMainCheckout(worktree)), fs.realpathSync(main))
      assert.equal(levels(diagnose(worktree), 'NG').length, 1)
    }
    finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})

describe('D1: 依存が未インストールであることの検知', () => {
  it('#35 R3 D1: 共有元にあって worktree に無ければ NG を出す', () => {
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    const ng = levels(diagnose(worktree), 'NG')
    assert.equal(ng.length, 1)
    assert.match(ng[0].message, /揃っていません/)
    assert.deepEqual(ng[0].missing, ['node_modules'])
  })

  it('#35 R3 D1: worktree にも実体があれば OK を出す', () => {
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'], worktreeDirs: ['node_modules'] })
    const findings = diagnose(worktree)
    assert.equal(levels(findings, 'NG').length, 0)
    assert.match(findings[0].message, /揃っています/)
  })

  it('#35 R3 D1: シンボリックリンクで共有されていれば OK を出す', () => {
    const { main, worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    fs.symlinkSync(path.join(main, 'node_modules'), path.join(worktree, 'node_modules'))
    assert.equal(levels(diagnose(worktree), 'NG').length, 0)
  })

  it('#35 R3 D1: 壊れたシンボリックリンクは未初期化として扱う', () => {
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    fs.symlinkSync(path.join(worktree, 'does-not-exist'), path.join(worktree, 'node_modules'))
    assert.equal(levels(diagnose(worktree), 'NG').length, 1)
  })

  it('#35 R3 D1: 共有元に無いディレクトリは PJ が使っていないものとして対象外にする', () => {
    // テンプレートは全プリセット共通で node_modules を配るため、使わない PJ で誤検知しないこと
    const { worktree } = makeWorktreePair({ mainDirs: [] })
    assert.deepEqual(diagnose(worktree), [])
  })

  it('#35 R3 D1: メインチェックアウトでは判定しない', () => {
    const { main } = makeWorktreePair({ mainDirs: [] })
    assert.deepEqual(diagnose(main), [])
  })

  it('#35 R3 D1: 複数のディレクトリのうち足りないものだけを挙げる', () => {
    const yaml = 'worktree:\n  sharedDirectories:\n    - node_modules\n    - apps/web/node_modules\n'
    const { worktree } = makeWorktreePair({
      orcaYaml: yaml,
      mainDirs: ['node_modules', 'apps/web/node_modules'],
      worktreeDirs: ['node_modules'],
    })
    const ng = levels(diagnose(worktree), 'NG')
    assert.deepEqual(ng[0].missing, ['apps/web/node_modules'])
  })

  it('#35 R3: orca.yaml が無い・空リスト・PJ ルート外のパスでは判定しない', () => {
    assert.deepEqual(diagnose(makeWorktreePair({ orcaYaml: null, mainDirs: ['node_modules'] }).worktree), [])
    assert.deepEqual(
      diagnose(makeWorktreePair({ orcaYaml: 'worktree:\n  sharedDirectories: []\n', mainDirs: ['node_modules'] }).worktree),
      [],
    )
    assert.deepEqual(
      diagnose(makeWorktreePair({
        orcaYaml: 'worktree:\n  sharedDirectories:\n    - ../outside\n    - /abs/node_modules\n',
        mainDirs: ['node_modules'],
      }).worktree),
      [],
    )
  })
})

describe('R4: エージェント向けの 1 行', () => {
  it('#35 R4: 未初期化ならテストの不備と取り違えないよう促す', () => {
    const message = briefMessage([{ level: 'NG', code: 'D1', missing: ['node_modules'], message: '表示用の文章' }])
    assert.match(message, /初期化が未了/)
    assert.match(message, /node_modules/)
    assert.match(message, /テストを直そうとせず/)
  })

  it('#35 R4: 未初期化でなければ空文字列を返す', () => {
    assert.equal(briefMessage([{ level: 'OK', message: 'x' }]), '')
    assert.equal(briefMessage([{ level: 'NG', code: 'D1', missing: [], message: 'x' }]), '')
  })
})

describe('CLI', () => {
  function run(root, args = []) {
    return execFileSync('node', [SCRIPT, ...args], { env: cleanEnv({ SFK_PROJECT_ROOT: root }), encoding: 'utf8' })
  }

  it('#35 R3: 通常モードは LEVEL\\tメッセージ を 1 行ずつ出力する', () => {
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    const [level, message] = run(worktree).trimEnd().split('\t')
    assert.equal(level, 'NG')
    assert.match(message, /node_modules/)
  })

  it('#35 R4: --brief は未初期化のときだけ 1 行を出力する', () => {
    const missing = makeWorktreePair({ mainDirs: ['node_modules'] })
    assert.match(run(missing.worktree, ['--brief']), /初期化が未了/)

    const ok = makeWorktreePair({ mainDirs: ['node_modules'], worktreeDirs: ['node_modules'] })
    assert.equal(run(ok.worktree, ['--brief']), '')
  })

  it('#35 R3/R4: パスに空白や非 ASCII が含まれても直接実行の診断が働く', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-path-'))
    tempDirs.push(base)
    const scriptDir = path.join(base, 'ス ペース/scripts')
    fs.mkdirSync(scriptDir, { recursive: true })
    for (const name of ['doctor-deps.mjs', 'config.mjs']) {
      fs.copyFileSync(path.join(KIT_ROOT, 'scripts', name), path.join(scriptDir, name))
    }
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    const script = path.join(scriptDir, 'doctor-deps.mjs')
    const out = execFileSync('node', [script], { env: cleanEnv({ SFK_PROJECT_ROOT: worktree }), encoding: 'utf8' })
    assert.match(out, /^NG\t/, '空白・非 ASCII を含むパスから実行すると診断が消える')
  })
})

describe('sfk doctor との統合', () => {
  function runDoctor(root) {
    const res = spawnSync('bash', [path.join(KIT_ROOT, 'bin/sfk'), 'doctor'], {
      env: cleanEnv({ SFK_PROJECT_ROOT: root }),
      encoding: 'utf8',
    })
    return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
  }

  it('#35 R3 D1: 依存が未インストールなら [NG] を出して非ゼロ終了する', () => {
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'] })
    const { status, stdout } = runDoctor(worktree)
    assert.match(stdout, /\[NG\] {3}依存ディレクトリが揃っていません/)
    assert.notEqual(status, 0, '[NG] なのに終了コードが 0')
  })

  it('#35 R3 D1: 依存が揃っていれば [OK] を出して終了コード 0 を返す', () => {
    const { worktree } = makeWorktreePair({ mainDirs: ['node_modules'], worktreeDirs: ['node_modules'] })
    const { status, stdout } = runDoctor(worktree)
    assert.match(stdout, /\[OK\] {3}依存ディレクトリは揃っています/)
    assert.equal(status, 0)
  })

  it('#35 R5: 依存以外の [NG]（壊れた設定 JSON）も非ゼロ終了する', () => {
    const { worktree } = makeWorktreePair()
    fs.mkdirSync(path.join(worktree, '.sfk'), { recursive: true })
    fs.writeFileSync(path.join(worktree, '.sfk/config.json'), '{ "git": ')
    const { status, stdout, stderr } = runDoctor(worktree)
    assert.match(stdout, /\[NG\] {3}\.sfk\/config\.json の JSON が壊れています/)
    assert.notEqual(status, 0, '[NG] なのに終了コードが 0')
    // まとめの 1 行は原因に依らない文であること
    assert.ok(!/初期化/.test(stderr), 'NG の原因と無関係な案内が出ている')
  })
})

describe('配布テンプレート', () => {
  it('#35 R1: orca.yaml テンプレートが worktree.sharedDirectories を含んで配られる', () => {
    const yaml = fs.readFileSync(path.join(KIT_ROOT, 'templates/orca/orca.yaml'), 'utf8')
    const shared = parseOrcaSharedDirectories(yaml)
    assert.notEqual(shared, null, 'worktree.sharedDirectories が無い')
    assert.ok(shared.includes('node_modules'), 'node_modules が共有対象に無い')
    // 既存の初期化（ハーネス展開）を壊していないこと
    assert.match(yaml, /setupAgentStartupPolicy:\s*wait-for-setup/)
    assert.match(yaml, /bash \.sfk\/sync\.sh/)
  })
})
