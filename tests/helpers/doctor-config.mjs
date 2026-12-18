// #4 doctor の設定の診断（scripts/doctor-config.mjs）のテストで共有する道具。
// 結合の形（bin/sfk doctor を流す）は別ファイルに分け、node --test がファイル単位で並列に流せるようにしている。
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach } from 'node:test'

import { diagnoseConfig } from '../../scripts/doctor-config.mjs'

export const KIT_ROOT = path.resolve(import.meta.dirname, '../..')
export const SFK_BIN = path.join(KIT_ROOT, 'bin/sfk')
const tempDirs = []
const seedDirs = []

/** 親の GIT_*・SFK_*・CLAUDE_*・GH_*・GITHUB_TOKEN を除いた環境（本物の gh の認証やリポジトリ指定を引き継がない） */
export function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|GH_|GITHUB_TOKEN$)/.test(k)) env[k] = v
  }
  return { ...env, ...extra }
}

export function makeTempDir(prefix) {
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
export function fakeGhDir(wiki) {
  const dir = makeTempDir('sfk-cfg-bin-')
  const calls = path.join(dir, 'calls')
  const body = wiki === 'fail'
    ? `#!/bin/sh\necho "$@" >> '${calls}'\necho 'not logged in' >&2\nexit 1\n`
    : `#!/bin/sh\necho "$@" >> '${calls}'\necho '${wiki}'\n`
  fs.writeFileSync(path.join(dir, 'gh'), body, { mode: 0o755 })
  return { dir, calls }
}

/** 偽の gh を先頭に置いた PATH */
export function pathWithGh(gh) {
  return `${gh.dir}${path.delimiter}${process.env.PATH}`
}

/**
 * gh だけを隠した PATH。
 * 標準のコマンド置き場（既定 /bin・/usr/bin）から gh 以外をすべて一時ディレクトリへリンクして使う。
 * gh が /usr/bin にある環境（ubuntu の runner）でも、bash・coreutils は見えたままにするため。
 * systemDirs は、gh が標準の置き場にある状態を手元で再現するためのもの。
 */
export function pathWithoutGh(systemDirs = ['/bin', '/usr/bin']) {
  const dir = makeTempDir('sfk-cfg-nogh-')
  const link = (name, target) => {
    if (name === 'gh') return
    const dest = path.join(dir, name)
    if (!fs.existsSync(dest) && !isDanglingLink(dest)) fs.symlinkSync(target, dest)
  }
  for (const name of ['git', 'jq']) {
    const real = which(name)
    if (real) link(name, real)
  }
  link('node', process.execPath)
  for (const sys of systemDirs) {
    let names = []
    try { names = fs.readdirSync(sys) } catch { continue }
    for (const name of names) link(name, path.join(sys, name))
  }
  return dir
}

function isDanglingLink(p) {
  try { fs.lstatSync(p); return true } catch { return false }
}

/**
 * origin の形ごとの種のリポジトリ（git の起動が遅いため、形ごとに初めて使うときに 1 回だけ作ってテストごとに写す）。
 * key: 'main' | 'main,staging' | 'none'（origin なし） | 'unfetched'（origin はあるが追跡ブランチなし）
 */
const seeds = new Map()

function makeSeed(key) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-cfg-seed-'))
  seedDirs.push(base)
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

function seed(key) {
  if (!seeds.has(key)) seeds.set(key, makeSeed(key))
  return seeds.get(key)
}

after(() => {
  while (seedDirs.length > 0) fs.rmSync(seedDirs.pop(), { recursive: true, force: true })
})

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

function writeFiles(repo, { config, files, dirs }) {
  fs.mkdirSync(path.join(repo, '.sfk'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.sfk/config.json'), typeof config === 'string' ? config : JSON.stringify(config, null, 2))
  for (const d of dirs) fs.mkdirSync(path.join(repo, d), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    fs.writeFileSync(path.join(repo, rel), content)
  }
}

/**
 * 導入先に見立てたリポジトリを作る（種を写す）。
 * @param {{ config?: object | string, origin?: 'main' | 'main,staging' | 'none' | 'unfetched', files?: Record<string, string>, dirs?: string[] }} options
 */
export function makeRepo({ config = {}, origin = 'main', files = {}, dirs = [] } = {}) {
  const repo = path.join(makeTempDir('sfk-cfg-'), 'repo')
  fs.cpSync(seed(origin), repo, { recursive: true })
  writeFiles(repo, { config, files, dirs })
  return repo
}

/** git のリポジトリでない導入先（git を使わない項目だけを確かめる軽いテスト用） */
export function makePlainDir({ config = {}, files = {}, dirs = [] } = {}) {
  const dir = makeTempDir('sfk-cfg-plain-')
  writeFiles(dir, { config, files, dirs })
  return dir
}

/** 既定は Wiki を見ない（wiki.enabled: false）設定に、渡したものを重ねる */
export function cfg(over = {}) {
  return { wiki: { enabled: false }, ...over }
}

export function run(repo, env = {}) {
  return diagnoseConfig(repo, { env: cleanEnv(env) })
}

export function warns(findings, code) {
  return findings.filter(f => f.level === 'WARN' && f.code === code)
}
export function infos(findings, code) {
  return findings.filter(f => f.level === 'INFO' && f.code === code)
}
