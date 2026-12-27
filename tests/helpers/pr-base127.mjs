// #127 pr-base の判定を、一時ディレクトリの実リポジトリで流すための下準備。
// origin は手元の bare リポジトリ。親プロセスの GIT_*・SFK_* は除く。
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const KIT_ROOT = path.resolve(import.meta.dirname, '../..')
const SCRIPT = path.join(KIT_ROOT, 'scripts/pr-base.mjs')

function env() {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) e[k] = v
  return Object.assign(e, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  })
}

export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function commit(cwd, subject) {
  git(cwd, 'commit', '-q', '--allow-empty', '--no-verify', '-m', subject)
  return git(cwd, 'rev-parse', '--short', 'HEAD')
}

/**
 * 起点（origin/main）が宛先（origin/<defaultBase>）より 1 コミット進んだ構成を作る。
 * @returns {{ dir: string, work: string, fromOnly: string, cleanup: () => void }}
 */
export function setupRepo({ branchFrom = 'origin/main', defaultBase = 'stg', aheadSubject = 'sfk を入れる' } = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sfk127-'))
  const origin = path.join(dir, 'origin.git')
  const work = path.join(dir, 'work')
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
  git(dir, 'init', '-q', '-b', 'main', work)
  git(work, 'remote', 'add', 'origin', origin)
  commit(work, 'はじめ')
  git(work, 'push', '-q', 'origin', 'main')
  if (defaultBase !== 'main') git(work, 'push', '-q', 'origin', `main:refs/heads/${defaultBase}`)
  const fromOnly = commit(work, aheadSubject)
  git(work, 'push', '-q', 'origin', 'main')
  git(work, 'fetch', '-q', 'origin')
  fs.mkdirSync(path.join(work, '.sfk'), { recursive: true })
  fs.writeFileSync(path.join(work, '.sfk/config.json'), JSON.stringify({ git: { branchFrom, defaultBaseBranch: defaultBase } }))
  fs.writeFileSync(path.join(work, '.git/info/exclude'), '.sfk/\n')
  return { dir, work, fromOnly, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

/** 起点から issue ブランチを切る */
export function branch(work, name, from = 'origin/main') {
  git(work, 'switch', '-q', '-c', name, '--no-track', from)
}

/** pr-base を流す */
export function prBase(work, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: work, env: env(), encoding: 'utf8', timeout: 60000 })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** pr-base を流し、標準出力と標準エラーを 1 つのファイルにまとめて読む（`2>&1` と同じ） */
export function prBaseMerged(work, ...args) {
  const out = path.join(work, '..', 'merged.txt')
  const fd = fs.openSync(out, 'w')
  try {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: work, env: env(), stdio: ['ignore', fd, fd], timeout: 60000 })
    return { status: r.status, output: fs.readFileSync(out, 'utf8') }
  } finally {
    fs.closeSync(fd)
  }
}
