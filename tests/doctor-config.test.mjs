import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'

import { diagnoseConfig } from '../scripts/doctor-config.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const SFK_BIN = path.join(KIT_ROOT, 'bin/sfk')
const tempDirs = []
const seedDirs = []

/** 親の GIT_*・SFK_*・CLAUDE_* を除いた環境 */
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

function git(args, cwd) {
  return execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' })
}

function which(name) {
  const r = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { env: cleanEnv(), encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}

/**
 * 偽の gh を置いたディレクトリを作る。
 * wiki: 'true' | 'false'（hasWikiEnabled の答え）/ 'fail'（未認証などで失敗）
 * 呼ばれたら calls ファイルに引数を書く。
 */
function fakeGhDir(wiki) {
  const dir = makeTempDir('sfk-cfg-bin-')
  const calls = path.join(dir, 'calls')
  const body = wiki === 'fail'
    ? `#!/bin/sh\necho "$@" >> '${calls}'\necho 'not logged in' >&2\nexit 1\n`
    : `#!/bin/sh\necho "$@" >> '${calls}'\necho '${wiki}'\n`
  fs.writeFileSync(path.join(dir, 'gh'), body, { mode: 0o755 })
  return { dir, calls }
}

/** gh を含まない PATH（git・node・jq と /bin・/usr/bin だけ） */
function pathWithoutGh() {
  const dir = makeTempDir('sfk-cfg-nogh-')
  for (const name of ['git', 'jq']) {
    const real = which(name)
    if (real) fs.symlinkSync(real, path.join(dir, name))
  }
  fs.symlinkSync(process.execPath, path.join(dir, 'node'))
  const parts = [dir, '/bin', '/usr/bin'].filter(p => !fs.existsSync(path.join(p, 'gh')) || p === dir)
  return parts.join(path.delimiter)
}

/**
 * origin の形ごとの種のリポジトリ（git の起動が遅いため、1 回だけ作ってテストごとに写す）。
 * key: 'main' | 'main,staging' | 'none'（origin なし） | 'unfetched'（origin はあるが追跡ブランチなし）
 */
const seeds = new Map()

function makeSeed(key) {
  const base = makeTempDir('sfk-cfg-seed-')
  const repo = path.join(base, 'repo')
  fs.mkdirSync(repo)
  git(['init', '-b', 'main'], repo)
  git(['config', 'user.email', 't@example.com'], repo)
  git(['config', 'user.name', 'T'], repo)
  fs.writeFileSync(path.join(repo, 'README'), 'x\n')
  git(['add', '-A'], repo)
  git(['commit', '-m', 'init'], repo)
  if (key !== 'none') {
    const bare = path.join(base, 'origin.git')
    git(['init', '--bare', '-b', 'main', bare], base)
    git(['remote', 'add', 'origin', bare], repo)
    const branches = key === 'unfetched' ? ['main'] : key.split(',')
    for (const b of branches) git(['push', '-q', 'origin', `HEAD:refs/heads/${b}`], repo)
    if (key === 'unfetched') {
      for (const ref of git(['for-each-ref', '--format=%(refname)', 'refs/remotes/'], repo).split('\n').filter(Boolean)) git(['update-ref', '-d', ref], repo)
    }
    else {
      git(['fetch', '-q', 'origin'], repo)
    }
  }
  return repo
}

before(() => {
  for (const key of ['main', 'main,staging', 'none', 'unfetched']) seeds.set(key, makeSeed(key))
  // 種は afterEach で消さない
  seedDirs.push(...tempDirs.splice(0))
})

after(() => {
  while (seedDirs.length > 0) fs.rmSync(seedDirs.pop(), { recursive: true, force: true })
})

/**
 * 導入先に見立てたリポジトリを作る（種を写す）。
 * @param {{ config?: object | string, origin?: 'main' | 'main,staging' | 'none' | 'unfetched', files?: Record<string, string>, dirs?: string[] }} options
 */
function makeRepo({ config = {}, origin = 'main', files = {}, dirs = [] } = {}) {
  const repo = path.join(makeTempDir('sfk-cfg-'), 'repo')
  fs.cpSync(seeds.get(origin), repo, { recursive: true })
  fs.mkdirSync(path.join(repo, '.sfk'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.sfk/config.json'), typeof config === 'string' ? config : JSON.stringify(config, null, 2))
  for (const d of dirs) fs.mkdirSync(path.join(repo, d), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    fs.writeFileSync(path.join(repo, rel), content)
  }
  return repo
}

/** 既定は Wiki を見ない（wiki.enabled: false）設定に、渡したものを重ねる */
function cfg(over = {}) {
  return { wiki: { enabled: false }, ...over }
}

function run(repo, env = {}) {
  return diagnoseConfig(repo, { env: cleanEnv(env) })
}

function warns(findings, code) {
  return findings.filter(f => f.level === 'WARN' && f.code === code)
}
function infos(findings, code) {
  return findings.filter(f => f.level === 'INFO' && f.code === code)
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

describe('#4 R1 宛先・リリースブランチが origin にあるか', () => {
  it('#4 R1: origin に無い releaseBranches の要素を WARN にし、あるものは名前に出さない', () => {
    const repo = makeRepo({ config: cfg({ git: { defaultBaseBranch: 'main', releaseBranches: ['main', 'staging'] } }) })
    const w = warns(run(repo), 'R1')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /staging/)
    assert.doesNotMatch(w[0].message, /\bmain\b/)
  })

  it('#4 R1: origin に無い defaultBaseBranch を WARN にする', () => {
    const repo = makeRepo({ config: cfg({ git: { defaultBaseBranch: 'develop', releaseBranches: ['main'] } }) })
    const w = warns(run(repo), 'R1')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /develop/)
  })

  it('#4 R1: どれも origin にあれば WARN を出さない', () => {
    const repo = makeRepo({ origin: 'main,staging', config: cfg({ git: { defaultBaseBranch: 'staging', releaseBranches: ['main', 'staging'] } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R1').length, 0)
    assert.ok(f.some(x => x.level === 'OK' && x.code === 'R1'))
  })

  it('#4 R1 R8: origin が無いときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ origin: 'none', config: cfg({ git: { defaultBaseBranch: 'develop' } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R1').length, 0)
    assert.equal(infos(f, 'R1').length, 1)
  })

  it('#4 R1 R8: origin の追跡ブランチが手元に無い（未取得）ときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ origin: 'unfetched', config: cfg({ git: { defaultBaseBranch: 'develop' } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R1').length, 0)
    assert.equal(infos(f, 'R1').length, 1)
  })
})

describe('#4 R2 npm スクリプトが package.json にあるか', () => {
  const pkg = JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .' } })

  it('#4 R2: npm run <x> の x が scripts に無ければ WARN にする', () => {
    const repo = makeRepo({ files: { 'package.json': pkg }, config: cfg({ commands: { typecheck: 'npm run typecheck', lint: 'npm run lint' } }) })
    const w = warns(run(repo), 'R2')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.typecheck/)
    assert.match(w[0].message, /typecheck/)
  })

  it('#4 R2: scripts にあれば WARN を出さない', () => {
    const repo = makeRepo({ files: { 'package.json': pkg }, config: cfg({ commands: { test: 'npm run test', lint: 'npm run lint -- --fix' } }) })
    assert.equal(warns(run(repo), 'R2').length, 0)
  })

  it('#4 R2: npm test は npm run test と同じに扱う', () => {
    const repo = makeRepo({ files: { 'package.json': JSON.stringify({ scripts: { lint: 'x' } }) }, config: cfg({ commands: { preCommitTest: 'npm test' } }) })
    const w = warns(run(repo), 'R2')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.preCommitTest/)
  })

  it('#4 R2: package.json が無いのに npm run を使っていれば WARN にする', () => {
    const repo = makeRepo({ config: cfg({ commands: { testChanged: 'npm run test:changed' } }) })
    const w = warns(run(repo), 'R2')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /package\.json/)
  })

  it('#4 R2: npm run の形でないコマンドは package.json を見ない', () => {
    const repo = makeRepo({ config: cfg({ commands: { test: 'node --test' } }) })
    assert.equal(warns(run(repo), 'R2').length, 0)
  })

  it('#4 R2 R8: 別のディレクトリの package.json を使う形（cd・--prefix）は WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ files: { 'package.json': pkg }, config: cfg({ commands: { test: 'cd web && npm run nothing', lint: 'npm --prefix web run nothing' } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R2').length, 0)
    assert.equal(infos(f, 'R2').length, 2)
  })
})

describe('#4 R3 testWatchPaths の実在', () => {
  it('#4 R3: 実在しないものだけを WARN に挙げる', () => {
    const repo = makeRepo({ dirs: ['src'], config: cfg({ commands: { testWatchPaths: ['src', 'app/', 'package.json'] } }) })
    const w = warns(run(repo), 'R3')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /app\//)
    assert.match(w[0].message, /package\.json/)
    assert.doesNotMatch(w[0].message, /\bsrc\b/)
  })

  it('#4 R3: すべて実在すれば WARN を出さない（末尾 / 付きのディレクトリ・ファイルを含む）', () => {
    const repo = makeRepo({ dirs: ['src', 'tests'], config: cfg({ commands: { testWatchPaths: ['src/', './tests', 'README'] } }) })
    assert.equal(warns(run(repo), 'R3').length, 0)
  })
})

describe('#4 R4 GitHub 側で Wiki が有効か', () => {
  it('#4 R4: wiki.enabled が true で GitHub 側の Wiki が無効なら WARN にする', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}` })
    assert.equal(warns(f, 'R4').length, 1)
    assert.match(fs.readFileSync(gh.calls, 'utf8'), /hasWikiEnabled/)
  })

  it('#4 R4: GitHub 側の Wiki が有効なら WARN を出さない', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('true')
    const f = run(repo, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}` })
    assert.equal(warns(f, 'R4').length, 0)
    assert.ok(f.some(x => x.level === 'OK' && x.code === 'R4'))
  })

  it('#4 R4: wiki.enabled が false なら gh を呼ばない', () => {
    const repo = makeRepo({ config: { wiki: { enabled: false } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}` })
    assert.equal(f.filter(x => x.code === 'R4').length, 0)
    assert.ok(!fs.existsSync(gh.calls))
  })

  it('#4 R4 R8: gh が失敗する（未認証・不通）ときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('fail')
    const f = run(repo, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}` })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
  })

  it('#4 R4 R8: gh が無いときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const f = run(repo, { PATH: pathWithoutGh() })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
  })

  it('#4 R4 R8: SFK_OFFLINE=1 のときは gh を呼ばず INFO で飛ばす', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}`, SFK_OFFLINE: '1' })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
    assert.ok(!fs.existsSync(gh.calls))
  })

  it('#4 R4 R8: origin が無いときは gh を呼ばず INFO で飛ばす', () => {
    const repo = makeRepo({ origin: 'none', config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}` })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
    assert.ok(!fs.existsSync(gh.calls))
  })
})

describe('#4 R5 commands.* の先頭のコマンドが見つかるか', () => {
  it('#4 R5: 見つからないコマンドを WARN にする', () => {
    const repo = makeRepo({ config: cfg({ commands: { typecheck: 'sfk-no-such-command-4 --strict', test: 'node --test' } }) })
    const w = warns(run(repo), 'R5')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.typecheck/)
    assert.match(w[0].message, /sfk-no-such-command-4/)
  })

  it('#4 R5: 先頭の環境変数の代入を飛ばしてコマンドを見る', () => {
    const repo = makeRepo({ config: cfg({ commands: { test: 'CI=1 node --test', lint: 'FOO=bar sfk-no-such-command-4' } }) })
    const w = warns(run(repo), 'R5')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.lint/)
  })

  it('#4 R5: 空のコマンドは見ない', () => {
    const repo = makeRepo({ config: cfg({ commands: { test: '', lint: '', typecheck: '', testChanged: '', preCommitTest: '' } }) })
    assert.equal(run(repo).filter(x => x.code === 'R5').length, 0)
  })
})

describe('#4 R6 docsDir の実在', () => {
  it('#4 R6: project.docsDir のディレクトリが無ければ WARN にする', () => {
    const repo = makeRepo({ config: cfg({ project: { docsDir: '_doc' } }) })
    const w = warns(run(repo), 'R6')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /_doc/)
  })

  it('#4 R6: あれば WARN を出さない', () => {
    const repo = makeRepo({ dirs: ['docs'], config: cfg({ project: { docsDir: 'docs/' } }) })
    assert.equal(warns(run(repo), 'R6').length, 0)
  })
})

describe('#4 R7 既知のキーの型', () => {
  it('#4 R7: 配列のはずのキーが文字列なら WARN にしてキー名を出す', () => {
    const repo = makeRepo({ dirs: ['src'], config: cfg({ commands: { testWatchPaths: 'src' } }) })
    const w = warns(run(repo), 'R7')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.testWatchPaths/)
  })

  it('#4 R7: 真偽値・文字列・オブジェクト・配列の要素の型違いをまとめて挙げる', () => {
    const repo = makeRepo({ config: { wiki: { enabled: 'false' }, git: { defaultBaseBranch: 1, releaseBranches: ['main', 2] }, commands: [] } })
    const w = warns(run(repo), 'R7')
    assert.equal(w.length, 1)
    for (const key of ['wiki.enabled', 'git.defaultBaseBranch', 'git.releaseBranches', 'commands']) assert.ok(w[0].message.includes(key), key)
  })

  it('#4 R7: 表に無いキーと null は見ない', () => {
    const repo = makeRepo({ config: cfg({ deps: 'x', project: { docsDir: null }, extra: { a: 1 } }) })
    assert.equal(warns(run(repo), 'R7').length, 0)
  })

  it('#4 R7: 型がすべて合っていれば WARN を出さない', () => {
    const tpl = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/config.json'), 'utf8'))
    const repo = makeRepo({ config: tpl })
    assert.equal(warns(run(repo), 'R7').length, 0)
  })
})

describe('#4 R8 doctor から使う（フェイルオープン）', () => {
  function doctor(repo, env) {
    const r = spawnSync('bash', [SFK_BIN, 'doctor'], { cwd: repo, env: cleanEnv({ SFK_PROJECT_ROOT: repo, ...env }), encoding: 'utf8' })
    return { out: r.stdout, code: r.status }
  }

  it('#4 R1〜R4 R8: 4 つのずれを含む config で doctor を流すと、それぞれ WARN が出て、終了コードは変わらない', () => {
    const pkg = JSON.stringify({ scripts: { test: 'node --test' } })
    const drift = {
      git: { defaultBaseBranch: 'staging', releaseBranches: ['main'] },
      commands: { test: 'npm test', lint: 'npm run lint', testWatchPaths: ['nowhere/'] },
      wiki: { enabled: true },
    }
    const clean = {
      git: { defaultBaseBranch: 'main', releaseBranches: ['main'] },
      commands: { test: 'npm test', testWatchPaths: ['README'] },
      wiki: { enabled: true },
    }
    const bad = makeRepo({ files: { 'package.json': pkg }, config: drift })
    const good = makeRepo({ files: { 'package.json': pkg }, config: clean })
    const badGh = fakeGhDir('false')
    const goodGh = fakeGhDir('true')
    const b = doctor(bad, { PATH: `${badGh.dir}${path.delimiter}${process.env.PATH}` })
    const g = doctor(good, { PATH: `${goodGh.dir}${path.delimiter}${process.env.PATH}` })
    assert.match(b.out, /\[WARN\] git\.defaultBaseBranch・git\.releaseBranches のブランチが origin にありません: staging/)
    assert.match(b.out, /\[WARN\] commands\.lint の npm スクリプト lint が package\.json の scripts にありません/)
    assert.match(b.out, /\[WARN\] commands\.testWatchPaths に実在しないパスがあります: nowhere\//)
    assert.match(b.out, /\[WARN\] wiki\.enabled が true ですが、GitHub 側で Wiki が無効です/)
    assert.equal(b.code, g.code)
    assert.doesNotMatch(g.out, /origin にありません|scripts にありません|実在しないパス|Wiki が無効/)
  })

  it('#4 R8: origin も gh も無い環境でも doctor は最後まで流れ、確かめられない項目を [INFO] で示す', () => {
    const repo = makeRepo({ origin: 'none', config: { git: { defaultBaseBranch: 'develop' }, wiki: { enabled: true } } })
    const r = doctor(repo, { PATH: pathWithoutGh() })
    assert.match(r.out, /\[INFO\] origin が無いため、宛先・リリースブランチ/)
    assert.match(r.out, /\[INFO\] .*Wiki が有効か/)
    assert.match(r.out, /--- 結果: OK \d+ \/ WARN \d+ \/ NG 0 ---/)
    assert.equal(r.code, 0)
  })
})
