// プリセットの init（nuxt #3・python #33）のテストで共通に使う道具。
// 一時ディレクトリで動かし、HOME・キャッシュも一時ディレクトリにする。親の GIT_*・SFK_*・CLAUDE_* は外す。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const KIT_ROOT = path.resolve(import.meta.dirname, '..', '..')

export function makeTempDir(tempDirs, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

export function cleanupTempDirs(tempDirs) {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
}

/** 親の GIT_*・SFK_*・CLAUDE_* を外し、HOME・キャッシュを home に向けた環境 */
export function isolatedEnv(home, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) env[k] = v
  }
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    SFK_LOCAL_SOURCE: KIT_ROOT,
    SFK_CACHE_DIR: path.join(home, '.cache', 'sfk'),
    SFK_OFFLINE: '1',
    ...extra,
  }
}

export function git(dir, args, env) {
  const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} が失敗: ${r.stderr}`)
  return r.stdout
}

export function initRepo(dir, env) {
  git(dir, ['init', '-q', '-b', 'main'], env)
  git(dir, ['config', 'user.email', 'test@example.com'], env)
  git(dir, ['config', 'user.name', 'Test'], env)
}

/** sync/init.sh を流す（既定は --skip-sync） */
export function runInit(dir, preset, env, { skipSync = true } = {}) {
  const args = [path.join(KIT_ROOT, 'sync', 'init.sh'), '--preset', preset, '--target', dir]
  if (skipSync) args.push('--skip-sync')
  return spawnSync('bash', args, { cwd: dir, env, encoding: 'utf8', timeout: 120000 })
}

export function readConfig(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, '.sfk', 'config.json'), 'utf8'))
}

export function touch(dir, rel) {
  const full = path.join(dir, rel)
  if (rel.endsWith('/')) {
    fs.mkdirSync(full, { recursive: true })
    return
  }
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, '')
}
