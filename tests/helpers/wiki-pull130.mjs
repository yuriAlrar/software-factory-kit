// #130 の試験の共通部品。Wiki の clone 元は手元の bare リポジトリ（ネットワークに頼らない）。
// プロジェクトの origin を <一時>/proj.git にすると、review-knowledge.mjs は <一時>/proj.wiki.git を Wiki とみなす。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const IDENTITY = {
  GIT_AUTHOR_NAME: 'sfk-test',
  GIT_AUTHOR_EMAIL: 'sfk-test@example.invalid',
  GIT_COMMITTER_NAME: 'sfk-test',
  GIT_COMMITTER_EMAIL: 'sfk-test@example.invalid',
}

/** 親の GIT_* などを除いた環境変数 */
export function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|REVIEW_KNOWLEDGE_DIR$)/.test(k)) env[k] = v
  }
  return { ...env, SFK_OFFLINE: '1', GIT_CONFIG_NOSYSTEM: '1', ...IDENTITY, ...extra }
}

export function git(cwd, args, extraEnv = {}) {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: cleanEnv(extraEnv) })
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} (${cwd}): ${res.stderr}`)
  return res.stdout.trim()
}

/**
 * 一時フォルダに、プロジェクト（root）・Wiki の bare リポジトリ（bare）・写しの場所（wiki）を作る。
 * 写しはまだ作らない。
 */
export function makeFixture(tmpDirs) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-wiki130-')))
  tmpDirs.push(base)
  const root = path.join(base, 'proj')
  fs.mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['remote', 'add', 'origin', path.join(base, 'proj.git')])
  git(root, ['commit', '-q', '--allow-empty', '-m', 'init'])

  const bare = path.join(base, 'proj.wiki.git')
  const seed = path.join(base, 'seed')
  fs.mkdirSync(seed)
  git(seed, ['init', '-q', '-b', 'master'])
  fs.writeFileSync(path.join(seed, 'Review-knowledge-general.md'), '# 一般的なコーディング規則\n\n### GN-001\n**最初の項目**\n')
  git(seed, ['add', '-A'])
  git(seed, ['commit', '-q', '-m', 'seed'])
  spawnSync('git', ['clone', '-q', '--bare', seed, bare], { env: cleanEnv() })
  fs.rmSync(seed, { recursive: true, force: true })

  const wiki = path.join(base, 'cache', 'wiki')
  return { base, root, bare, wiki }
}

/** bin/sfk wiki <args> を流す */
export function runWiki(fx, args, extraEnv = {}) {
  const res = spawnSync('bash', [path.join(KIT_ROOT, 'bin/sfk'), 'wiki', ...args], {
    cwd: fx.root,
    env: cleanEnv({ SFK_PROJECT_ROOT: fx.root, REVIEW_KNOWLEDGE_DIR: fx.wiki, ...extraEnv }),
    encoding: 'utf8',
    timeout: 60000,
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', output: `${res.stdout ?? ''}${res.stderr ?? ''}` }
}

/** Wiki の bare に、別の人の変更を 1 つ入れる（写しを通さない） */
export function pushRemoteChange(fx, file, text) {
  const other = path.join(fx.base, `other-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  spawnSync('git', ['clone', '-q', fx.bare, other], { env: cleanEnv() })
  fs.writeFileSync(path.join(other, file), text)
  git(other, ['add', '-A'])
  git(other, ['commit', '-q', '-m', `add ${file}`])
  git(other, ['push', '-q', 'origin', 'HEAD:master'])
  fs.rmSync(other, { recursive: true, force: true })
}

/**
 * 写しの .git の中のファイルを全部消し、フォルダだけを残す（OS の掃除で起きた形）。
 */
export function emptyGitFiles(wiki) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else fs.rmSync(full, { force: true })
    }
  }
  walk(path.join(wiki, '.git'))
}

/** 写しの隣にある <写し>.broken-* の一覧 */
export function brokenDirs(wiki) {
  const dir = path.dirname(wiki)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(name => name.startsWith(`${path.basename(wiki)}.broken-`)).map(name => path.join(dir, name))
}
