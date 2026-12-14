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
  resolveLinkSourceRoot,
} from '../scripts/doctor-deps.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const tempDirs = []

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v
  }
  return { ...env, ...extra }
}

/** 一時ディレクトリに擬似チェックアウトを作る。 */
function makeCheckout(name, { deps, manifests = {}, orcaYaml } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sfk-deps-${name}-`))
  tempDirs.push(dir)
  fs.mkdirSync(path.join(dir, '.sfk'), { recursive: true })
  if (deps !== undefined) {
    fs.writeFileSync(path.join(dir, '.sfk/config.json'), `${JSON.stringify({ deps }, null, 2)}\n`)
  }
  for (const [rel, content] of Object.entries(manifests)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), content)
  }
  if (orcaYaml !== undefined) fs.writeFileSync(path.join(dir, 'orca.yaml'), orcaYaml)
  return dir
}

function levels(findings, level) {
  return findings.filter(f => f.level === level)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('parseOrcaSharedDirectories', () => {
  it('#35 R3 D2: ブロックシーケンスの一覧を読み取る', () => {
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

  it('#35 R3 D2: フロー表記の一覧を読み取る', () => {
    const yaml = 'worktree:\n  sharedDirectories: ["node_modules", \'.venv\']\n'
    assert.deepEqual(parseOrcaSharedDirectories(yaml), ['node_modules', '.venv'])
  })

  it('#35 R3 D2: 空リストは空配列、キーが無ければ null を返す', () => {
    assert.deepEqual(parseOrcaSharedDirectories('worktree:\n  sharedDirectories: []\n'), [])
    assert.equal(parseOrcaSharedDirectories('worktree:\n  include:\n    - .env\n'), null)
    assert.equal(parseOrcaSharedDirectories('scripts:\n  setup: |\n    echo hi\n'), null)
  })

  it('#35 R3 D2: worktree ブロックの外の同名キーは拾わない', () => {
    const yaml = 'other:\n  sharedDirectories:\n    - wrong\n'
    assert.equal(parseOrcaSharedDirectories(yaml), null)
  })
})

describe('resolveLinkSourceRoot', () => {
  it('#35 R3 D3: 同じ相対位置に張られたリンクからリンク元ルートを割り出す', () => {
    const real = path.join('/main', 'repo', 'apps', 'web', 'node_modules')
    assert.equal(resolveLinkSourceRoot(real, 'apps/web/node_modules'), path.join('/main', 'repo'))
  })

  it('#35 R3 D3: 相対位置が一致しないレイアウトでは null を返す', () => {
    assert.equal(resolveLinkSourceRoot(path.join('/elsewhere', 'shared-modules'), 'node_modules'), null)
  })
})

describe('diagnose', () => {
  it('#35 R3: deps.sharedDirs が未設定なら診断を省略する', () => {
    const root = makeCheckout('empty', { deps: { sharedDirs: [], manifests: [], cachePaths: [] } })
    const findings = diagnose(root)
    assert.equal(findings.length, 1)
    assert.equal(findings[0].level, 'OK')
    assert.match(findings[0].message, /未設定/)
  })

  it('#35 R3 D1: 依存ディレクトリが無ければ NG を出す', () => {
    const root = makeCheckout('d1', { deps: { sharedDirs: ['node_modules'] } })
    const ng = levels(diagnose(root), 'NG')
    assert.equal(ng.length, 1)
    assert.match(ng[0].message, /揃っていません/)
    assert.match(ng[0].message, /node_modules/)
  })

  it('#35 R3 D1: 壊れたシンボリックリンクも未インストールとして扱う', () => {
    const root = makeCheckout('d1-broken', { deps: { sharedDirs: ['node_modules'] } })
    fs.symlinkSync(path.join(root, 'does-not-exist'), path.join(root, 'node_modules'))
    const ng = levels(diagnose(root), 'NG')
    assert.equal(ng.length, 1)
    assert.match(ng[0].message, /node_modules/)
  })

  it('#35 R3 D1: 実体のディレクトリがあれば NG を出さない', () => {
    const root = makeCheckout('d1-ok', { deps: { sharedDirs: ['node_modules'] } })
    fs.mkdirSync(path.join(root, 'node_modules'))
    assert.equal(levels(diagnose(root), 'NG').length, 0)
  })

  it('#35 R3 D2: orca.yaml に worktree.sharedDirectories が無ければ警告する', () => {
    const root = makeCheckout('d2-missing', {
      deps: { sharedDirs: ['node_modules'] },
      orcaYaml: 'scripts:\n  setup: |\n    bash .sfk/sync.sh\n',
    })
    fs.mkdirSync(path.join(root, 'node_modules'))
    const warns = levels(diagnose(root), 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /worktree\.sharedDirectories がありません/)
  })

  it('#35 R3 D2: 一覧に含まれていない sharedDirs を警告する', () => {
    const root = makeCheckout('d2-uncovered', {
      deps: { sharedDirs: ['node_modules', 'apps/web/node_modules'] },
      orcaYaml: 'worktree:\n  sharedDirectories:\n    - node_modules\n',
    })
    fs.mkdirSync(path.join(root, 'node_modules'))
    fs.mkdirSync(path.join(root, 'apps/web/node_modules'), { recursive: true })
    const warns = levels(diagnose(root), 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /apps\/web\/node_modules/)
  })

  it('#35 R3 D2: 網羅していれば OK を出す', () => {
    const root = makeCheckout('d2-ok', {
      deps: { sharedDirs: ['node_modules'] },
      orcaYaml: 'worktree:\n  sharedDirectories:\n    - node_modules\n',
    })
    fs.mkdirSync(path.join(root, 'node_modules'))
    assert.equal(levels(diagnose(root), 'WARN').length, 0)
    assert.ok(levels(diagnose(root), 'OK').some(f => /網羅/.test(f.message)))
  })

  it('#35 R3 D2: orca.yaml が無い PJ では判定しない', () => {
    const root = makeCheckout('d2-absent', { deps: { sharedDirs: ['node_modules'] } })
    fs.mkdirSync(path.join(root, 'node_modules'))
    assert.equal(levels(diagnose(root), 'WARN').length, 0)
  })

  it('#35 R3 D3: リンク元と依存定義が食い違えば警告する', () => {
    const source = makeCheckout('d3-src', { manifests: { 'package.json': '{"name":"a"}\n' } })
    fs.mkdirSync(path.join(source, 'node_modules'))
    const root = makeCheckout('d3-wt', {
      deps: { sharedDirs: ['node_modules'], manifests: ['package.json'] },
      manifests: { 'package.json': '{"name":"b"}\n' },
    })
    fs.symlinkSync(path.join(source, 'node_modules'), path.join(root, 'node_modules'))
    const warns = levels(diagnose(root), 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /食い違って/)
    assert.match(warns[0].message, /package\.json/)
  })

  it('#35 R3 D3: 依存定義が一致していれば OK を出す', () => {
    const source = makeCheckout('d3-src-ok', { manifests: { 'package.json': '{"name":"a"}\n' } })
    fs.mkdirSync(path.join(source, 'node_modules'))
    const root = makeCheckout('d3-wt-ok', {
      deps: { sharedDirs: ['node_modules'], manifests: ['package.json'] },
      manifests: { 'package.json': '{"name":"a"}\n' },
    })
    fs.symlinkSync(path.join(source, 'node_modules'), path.join(root, 'node_modules'))
    assert.equal(levels(diagnose(root), 'WARN').length, 0)
    assert.ok(levels(diagnose(root), 'OK').some(f => /一致/.test(f.message)))
  })

  it('#35 R3 D3: 実体のディレクトリ（リンクでない）なら判定しない', () => {
    const root = makeCheckout('d3-real', {
      deps: { sharedDirs: ['node_modules'], manifests: ['package.json'] },
      manifests: { 'package.json': '{"name":"b"}\n' },
    })
    fs.mkdirSync(path.join(root, 'node_modules'))
    const findings = diagnose(root)
    assert.equal(levels(findings, 'WARN').length, 0)
    assert.ok(!findings.some(f => /一致/.test(f.message)))
  })

  it('#35 R3 D4: 共有リンク配下のキャッシュを警告する', () => {
    const source = makeCheckout('d4-src')
    fs.mkdirSync(path.join(source, 'node_modules/.cache'), { recursive: true })
    const root = makeCheckout('d4-wt', {
      deps: { sharedDirs: ['node_modules'], cachePaths: ['node_modules/.cache', '.nuxt'] },
    })
    fs.symlinkSync(path.join(source, 'node_modules'), path.join(root, 'node_modules'))
    fs.mkdirSync(path.join(root, '.nuxt'))
    const warns = levels(diagnose(root), 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /node_modules\/\.cache/)
    // 共有ディレクトリの外（.nuxt）は worktree ごとに独立するため対象外
    assert.ok(!/\.nuxt/.test(warns[0].message))
  })

  it('#35 R3 D4: キャッシュが無ければ警告しない', () => {
    const source = makeCheckout('d4-src-ok')
    fs.mkdirSync(path.join(source, 'node_modules'), { recursive: true })
    const root = makeCheckout('d4-wt-ok', {
      deps: { sharedDirs: ['node_modules'], cachePaths: ['node_modules/.cache'] },
    })
    fs.symlinkSync(path.join(source, 'node_modules'), path.join(root, 'node_modules'))
    assert.equal(levels(diagnose(root), 'WARN').length, 0)
  })
})

describe('briefMessage', () => {
  it('#35 R4: 未初期化ならテストの不備と取り違えないよう促す 1 行を返す', () => {
    const message = briefMessage([{ level: 'NG', code: 'D1', missing: ['node_modules'], message: 'ここは表示用の文章' }])
    assert.match(message, /初期化が未了/)
    assert.match(message, /node_modules/)
    assert.match(message, /テストを直そうとせず/)
  })

  it('#35 R4: 未初期化でなければ空文字列を返す', () => {
    assert.equal(briefMessage([{ level: 'WARN', message: 'x' }]), '')
    assert.equal(briefMessage([{ level: 'NG', code: 'D1', missing: [], message: 'x' }]), '')
  })
})

describe('CLI', () => {
  it('#35 R3: 通常モードは LEVEL\\tメッセージ を 1 行ずつ出力する', () => {
    const root = makeCheckout('cli', { deps: { sharedDirs: ['node_modules'] } })
    const out = execFileSync('node', [path.join(KIT_ROOT, 'scripts/doctor-deps.mjs')], {
      env: cleanEnv({ SFK_PROJECT_ROOT: root }),
      encoding: 'utf8',
    })
    const lines = out.trimEnd().split('\n')
    assert.equal(lines.length, 1)
    const [level, message] = lines[0].split('\t')
    assert.equal(level, 'NG')
    assert.match(message, /node_modules/)
  })

  it('#35 R4: --brief は未初期化のときだけ 1 行を出力し、常に終了コード 0 を返す', () => {
    const missing = makeCheckout('cli-brief', { deps: { sharedDirs: ['node_modules'] } })
    const out = execFileSync('node', [path.join(KIT_ROOT, 'scripts/doctor-deps.mjs'), '--brief'], {
      env: cleanEnv({ SFK_PROJECT_ROOT: missing }),
      encoding: 'utf8',
    })
    assert.match(out, /初期化が未了/)

    const ok = makeCheckout('cli-brief-ok', { deps: { sharedDirs: ['node_modules'] } })
    fs.mkdirSync(path.join(ok, 'node_modules'))
    const quiet = execFileSync('node', [path.join(KIT_ROOT, 'scripts/doctor-deps.mjs'), '--brief'], {
      env: cleanEnv({ SFK_PROJECT_ROOT: ok }),
      encoding: 'utf8',
    })
    assert.equal(quiet, '')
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

  it('#35 R1/R2: orca.yaml テンプレートの共有対象が、いずれかのプリセットの deps.sharedDirs と対応する', () => {
    const shared = parseOrcaSharedDirectories(
      fs.readFileSync(path.join(KIT_ROOT, 'templates/orca/orca.yaml'), 'utf8'),
    )
    const presetDirs = new Set()
    for (const name of ['nuxt', 'python', 'monorepo']) {
      const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, `templates/sfk/presets/${name}.json`), 'utf8'))
      for (const dir of preset.deps.sharedDirs) presetDirs.add(dir)
    }
    for (const dir of shared) {
      assert.ok(presetDirs.has(dir), `orca.yaml が共有する ${dir} に対応するプリセットの deps.sharedDirs が無い`)
    }
  })

  it('#35 R2: DEFAULT_CONFIG の deps は 3 キーすべてが空配列', async () => {
    const { DEFAULT_CONFIG } = await import('../scripts/config.mjs')
    assert.deepEqual(DEFAULT_CONFIG.deps, { sharedDirs: [], manifests: [], cachePaths: [] })
  })

  it('#35 R2: テンプレートと全プリセットが deps の 3 キーを持つ', () => {
    const files = [
      'templates/sfk/config.json',
      'templates/sfk/presets/nuxt.json',
      'templates/sfk/presets/python.json',
      'templates/sfk/presets/monorepo.json',
    ]
    for (const rel of files) {
      const cfg = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8'))
      assert.ok(cfg.deps, `${rel} に deps が無い`)
      for (const key of ['sharedDirs', 'manifests', 'cachePaths']) {
        assert.ok(Array.isArray(cfg.deps[key]), `${rel} の deps.${key} が配列でない`)
      }
    }
  })

  it('#35 R2: プリセットごとの deps 既定値が仕様どおり', () => {
    const read = name => JSON.parse(fs.readFileSync(path.join(KIT_ROOT, `templates/sfk/presets/${name}.json`), 'utf8')).deps
    const nuxt = read('nuxt')
    assert.deepEqual(nuxt.sharedDirs, ['node_modules'])
    assert.deepEqual(nuxt.manifests, ['package.json', 'package-lock.json'])
    assert.ok(nuxt.cachePaths.every(c => c.startsWith('node_modules/')), 'cachePaths が共有ディレクトリ配下でない')

    // python の .venv は絶対パスを埋め込むため既定では共有しない（検知だけ効かせる）
    const python = read('python')
    assert.deepEqual(python.sharedDirs, [])
    assert.ok(python.manifests.includes('pyproject.toml'))

    // monorepo は共有対象を PJ ごとに列挙する前提のため既定は空
    const monorepo = read('monorepo')
    assert.deepEqual(monorepo.sharedDirs, [])
    assert.ok(monorepo.manifests.includes('package.json'))
  })

  it('#35 R2: 既定テンプレート（config.json）は共有対象を持たない', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/config.json'), 'utf8'))
    assert.deepEqual(cfg.deps.sharedDirs, [])
  })
})

describe('診断の取りこぼし防止', () => {
  it('#35 R3 D3: リンク元を割り出せないときは「一致」と報告しない', () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-store-'))
    tempDirs.push(store)
    fs.mkdirSync(path.join(store, 'shared-modules'))
    const root = makeCheckout('d3-unresolvable', {
      deps: { sharedDirs: ['node_modules'], manifests: ['package.json'] },
      manifests: { 'package.json': '{"name":"a"}\n' },
    })
    // <リンク元>/<同じ相対パス> ではない場所（中央ストア）へのリンク
    fs.symlinkSync(path.join(store, 'shared-modules'), path.join(root, 'node_modules'))
    const findings = diagnose(root)
    // 判定できなかったことを警告として知らせ、「一致」とは報告しない
    const warns = levels(findings, 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /割り出せないため/)
    assert.ok(!findings.some(f => /一致しています/.test(f.message)), '比較していないのに一致と報告している')
  })

  it('#35 R3/R4: パスに空白や非 ASCII が含まれても直接実行の診断が働く', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-path-'))
    tempDirs.push(base)
    const scriptDir = path.join(base, 'ス ペース/scripts')
    fs.mkdirSync(scriptDir, { recursive: true })
    for (const name of ['doctor-deps.mjs', 'config.mjs']) {
      fs.copyFileSync(path.join(KIT_ROOT, 'scripts', name), path.join(scriptDir, name))
    }
    const root = makeCheckout('path-quirks', { deps: { sharedDirs: ['node_modules'] } })
    const script = path.join(scriptDir, 'doctor-deps.mjs')

    const out = execFileSync('node', [script], { env: cleanEnv({ SFK_PROJECT_ROOT: root }), encoding: 'utf8' })
    assert.match(out, /^NG\t/, '空白・非 ASCII を含むパスから実行すると診断が消える')

    const brief = execFileSync('node', [script, '--brief'], { env: cleanEnv({ SFK_PROJECT_ROOT: root }), encoding: 'utf8' })
    assert.match(brief, /初期化が未了/)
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
    const root = makeCheckout('doctor-ng', {
      deps: { sharedDirs: ['node_modules'] },
      orcaYaml: 'worktree:\n  sharedDirectories:\n    - node_modules\n',
    })
    const { status, stdout } = runDoctor(root)
    assert.match(stdout, /\[NG\] {3}依存ディレクトリが揃っていません/)
    assert.notEqual(status, 0, '[NG] なのに終了コードが 0')
  })

  it('#35 R3: 依存が揃っていれば [OK] を出して終了コード 0 を返す', () => {
    const root = makeCheckout('doctor-ok', {
      deps: { sharedDirs: ['node_modules'] },
      orcaYaml: 'worktree:\n  sharedDirectories:\n    - node_modules\n',
    })
    fs.mkdirSync(path.join(root, 'node_modules'))
    const { status, stdout } = runDoctor(root)
    assert.match(stdout, /\[OK\] {3}依存ディレクトリは揃っています/)
    assert.equal(status, 0)
  })

  it('#35 R5: 依存以外の [NG]（壊れた設定 JSON）も非ゼロ終了する', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-broken-'))
    tempDirs.push(root)
    fs.mkdirSync(path.join(root, '.sfk'), { recursive: true })
    fs.writeFileSync(path.join(root, '.sfk/config.json'), '{ "deps": ')
    const { status, stdout, stderr } = runDoctor(root)
    assert.match(stdout, /\[NG\] {3}\.sfk\/config\.json の JSON が壊れています/)
    assert.notEqual(status, 0, '[NG] なのに終了コードが 0')
    // まとめの 1 行は原因に依らない文であること（依存固有の案内を出さない）
    assert.ok(!/初期化/.test(stderr), 'NG の原因と無関係な案内が出ている')
  })

  it('#35 R3 D2: orca.yaml の設定漏れは [WARN] にとどめ、終了コードは 0 のまま', () => {
    const root = makeCheckout('doctor-warn', {
      deps: { sharedDirs: ['node_modules'] },
      orcaYaml: 'scripts:\n  setup: |\n    bash .sfk/sync.sh\n',
    })
    fs.mkdirSync(path.join(root, 'node_modules'))
    const { status, stdout } = runDoctor(root)
    assert.match(stdout, /\[WARN\] orca\.yaml に worktree\.sharedDirectories がありません/)
    assert.equal(status, 0)
  })
})

describe('設定の書き間違いと取りこぼし', () => {
  it('#35 R3: deps.sharedDirs が配列でなければ無言で終わらず警告する', () => {
    const root = makeCheckout('bad-type', { deps: { sharedDirs: 'node_modules' } })
    const findings = diagnose(root)
    const warns = levels(findings, 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /配列で書いてください/)
    // 「診断対象なし」と取り違えさせない
    assert.ok(!findings.some(f => /診断対象なし/.test(f.message)))
  })

  it('#35 R3: 要素が文字列でなければ警告する', () => {
    const root = makeCheckout('bad-elem', { deps: { sharedDirs: ['node_modules', 42] } })
    const warns = levels(diagnose(root), 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /文字列で書いてください/)
  })

  it('#35 R3: PJ ルートの外を指すパスは使わず警告する', () => {
    const root = makeCheckout('escape', { deps: { sharedDirs: ['../shared/node_modules', '/abs/node_modules'] } })
    const warns = levels(diagnose(root), 'WARN')
    assert.equal(warns.length, 2)
    assert.ok(warns.some(w => /\.\. や \.git は使えません/.test(w.message)))
    assert.ok(warns.some(w => /絶対パス/.test(w.message)))
  })

  it('#35 R3: CLI でも設定の書き間違いが 1 行として出る', () => {
    const root = makeCheckout('bad-type-cli', { deps: { sharedDirs: 'node_modules' } })
    const out = execFileSync('node', [path.join(KIT_ROOT, 'scripts/doctor-deps.mjs')], {
      env: cleanEnv({ SFK_PROJECT_ROOT: root }),
      encoding: 'utf8',
    })
    assert.match(out, /^WARN\t/)
  })

  it('#35 R3 D4: 実体のディレクトリ配下のキャッシュは警告しない（worktree ごとに独立するため）', () => {
    const root = makeCheckout('d4-real', {
      deps: { sharedDirs: ['node_modules'], cachePaths: ['node_modules/.cache'] },
    })
    fs.mkdirSync(path.join(root, 'node_modules/.cache'), { recursive: true })
    assert.equal(levels(diagnose(root), 'WARN').length, 0)
  })

  it('#35 R3 D3: 一部のリンクだけ割り出せたときも「一致」とは報告しない', () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-store2-'))
    tempDirs.push(store)
    fs.mkdirSync(path.join(store, 'shared-modules'))
    const source = makeCheckout('d3-partial-src', { manifests: { 'package.json': '{"name":"a"}\n' } })
    fs.mkdirSync(path.join(source, 'apps/web/node_modules'), { recursive: true })
    const root = makeCheckout('d3-partial-wt', {
      deps: { sharedDirs: ['node_modules', 'apps/web/node_modules'], manifests: ['package.json'] },
      manifests: { 'package.json': '{"name":"a"}\n' },
    })
    fs.mkdirSync(path.join(root, 'apps/web'), { recursive: true })
    fs.symlinkSync(path.join(store, 'shared-modules'), path.join(root, 'node_modules'))
    fs.symlinkSync(path.join(source, 'apps/web/node_modules'), path.join(root, 'apps/web/node_modules'))
    const findings = diagnose(root)
    assert.ok(!findings.some(f => /一致しています/.test(f.message)), '割り出せないリンクを伏せて一致と報告している')
    assert.ok(levels(findings, 'WARN').some(f => /割り出せないため/.test(f.message)))
  })
})

describe('判定不能と不一致の切り分け', () => {
  it('#35 R3: deps ブロック自体が配列・文字列でも「診断対象なし」にしない', () => {
    for (const bad of ['node_modules', ['node_modules'], 42]) {
      const root = makeCheckout('deps-not-object', { deps: bad })
      const findings = diagnose(root)
      const warns = levels(findings, 'WARN')
      assert.equal(warns.length, 1, `deps=${JSON.stringify(bad)} で警告が出ていない`)
      assert.match(warns[0].message, /オブジェクトで書いてください/)
      assert.ok(!findings.some(f => /診断対象なし/.test(f.message)), '書き間違いが「診断対象なし」に見えている')
    }
  })

  it('#35 R3 D3: リンク元にマニフェストが無いだけなら「不一致」ではなく「判定できない」と報告する', () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-deps-store3-'))
    tempDirs.push(store)
    // サフィックスは一致するが、依存定義を持たない中央ストア
    fs.mkdirSync(path.join(store, 'node_modules'))
    const root = makeCheckout('d3-no-source-manifest', {
      deps: { sharedDirs: ['node_modules'], manifests: ['package.json'] },
      manifests: { 'package.json': '{"name":"a"}\n' },
    })
    fs.symlinkSync(path.join(store, 'node_modules'), path.join(root, 'node_modules'))
    const findings = diagnose(root)
    const warns = levels(findings, 'WARN')
    assert.equal(warns.length, 1)
    assert.match(warns[0].message, /割り出せないため/)
    assert.ok(!/食い違って/.test(warns[0].message), '原因と違う案内（依存が変わった）になっている')
  })

  it('#35 R3 D3: 双方にマニフェストが無ければ警告しない', () => {
    const source = makeCheckout('d3-none-src')
    fs.mkdirSync(path.join(source, 'node_modules'))
    const root = makeCheckout('d3-none-wt', {
      deps: { sharedDirs: ['node_modules'], manifests: ['package.json'] },
    })
    fs.symlinkSync(path.join(source, 'node_modules'), path.join(root, 'node_modules'))
    assert.equal(levels(diagnose(root), 'WARN').length, 0)
  })
})
