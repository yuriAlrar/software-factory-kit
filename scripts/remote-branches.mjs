#!/usr/bin/env node
/**
 * init のときに、`.sfk/config.json` の `git.defaultBaseBranch`・`git.releaseBranches` が
 * origin に実在するかを `git ls-remote --heads origin` で確かめ、無いブランチ名があれば確認を促す警告を出す（#3 R4）。
 *
 * - 設定は書き換えない（警告だけ）。
 * - SFK_OFFLINE=1・origin が無い・時間切れ・ls-remote の失敗・origin にブランチが 1 つも無い（push 前）ときは、確かめずに飛ばす（フェイルオープン）。
 * - ls-remote は時間上限（既定 5 秒）付きで、時間切れのときは子プロセス（git-remote-https・ssh など）ごと止める。
 *   新しいセッションで動かすため、端末から認証を聞くこともない。
 *
 * 使い方: node remote-branches.mjs <導入先のルート>
 * 終了コードは常に 0（init を止めない）。警告は標準エラーに出す。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_TIMEOUT_MS = 5000

/**
 * 親から受け継いだ、リポジトリの場所を決める変数だけを外した環境。
 * GIT_CONFIG_PARAMETERS・GIT_CONFIG_COUNT/KEY_n/VALUE_n・GIT_SSH_COMMAND・GIT_ASKPASS などは残す
 * （プロキシ・safe.directory・認証の設定を消さないため）。
 */
const GIT_LOCATION_VARS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_PREFIX',
])

export function cleanGitEnv(env) {
  const out = {}
  for (const [key, value] of Object.entries(env)) {
    if (!GIT_LOCATION_VARS.has(key)) out[key] = value
  }
  return out
}

/**
 * 設定から確かめるブランチ名の一覧（重複を除く）を出す。
 * 名前の取り出しと比べ方は doctor（doctor-config.mjs の checkBranches）にそろえる（空文字だけを除き、trim しない）。
 * 確かめ方は doctor と分けている。doctor は手元の追跡ブランチ（refs/remotes/origin/*）で見るが、
 * init の時点ではまだ git fetch していないことがあるため、ここでは git ls-remote で origin に直接聞く。
 * @param {unknown} git config.git
 * @returns {string[]}
 */
export function configuredBranches(git) {
  const names = []
  const add = (v) => {
    if (typeof v === 'string' && v !== '' && !names.includes(v)) names.push(v)
  }
  if (git && typeof git === 'object') {
    add(git.defaultBaseBranch)
    if (Array.isArray(git.releaseBranches)) git.releaseBranches.forEach(add)
  }
  return names
}

/**
 * `git ls-remote --heads` の出力からブランチ名の集合を出す。
 * @param {string} output
 * @returns {Set<string>}
 */
export function parseHeads(output) {
  const heads = new Set()
  for (const line of String(output).split('\n')) {
    const ref = line.split('\t')[1]
    if (ref && ref.startsWith('refs/heads/')) heads.add(ref.slice('refs/heads/'.length).replace(/\r$/, ''))
  }
  return heads
}

/**
 * 時間上限付きで `git ls-remote --heads origin` を流す。
 * @returns {Promise<{ ok: boolean, stdout: string, reason?: string }>}
 */
function lsRemoteHeads(root, env, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('git', ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=5', 'ls-remote', '--heads', 'origin'], {
        cwd: root,
        env: { ...cleanGitEnv(env), GIT_TERMINAL_PROMPT: '0' },
        stdio: ['ignore', 'pipe', 'ignore'],
        // 新しいプロセスグループ（セッション）で動かし、時間切れのときにグループごと止める
        detached: true,
      })
    }
    catch {
      resolve({ ok: false, stdout: '', reason: 'git を起動できなかった' })
      return
    }
    let stdout = ''
    let done = false
    const finish = (result) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      }
      catch {
        try {
          child.kill('SIGKILL')
        }
        catch {}
      }
      finish({ ok: false, stdout: '', reason: '時間切れ' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.on('error', () => finish({ ok: false, stdout: '', reason: 'git を起動できなかった' }))
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true, stdout })
      else finish({ ok: false, stdout: '', reason: 'ls-remote が失敗した（ネットワーク不通・未認証など）' })
    })
  })
}

/**
 * 確かめた結果を返す。
 * @param {string} root
 * @param {{ env?: NodeJS.ProcessEnv, timeoutMs?: number }} [options]
 * @returns {Promise<{ status: 'skipped' | 'ok' | 'missing', reason?: string, missing?: string[] }>}
 */
export async function checkRemoteBranches(root, options = {}) {
  const env = options.env ?? process.env
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let config
  try {
    config = JSON.parse(fs.readFileSync(path.join(root, '.sfk', 'config.json'), 'utf8'))
  }
  catch {
    return { status: 'skipped', reason: '.sfk/config.json を読めない' }
  }
  const names = configuredBranches(config?.git)
  if (names.length === 0) return { status: 'skipped', reason: '確かめるブランチ名が無い' }
  if (env.SFK_OFFLINE === '1') return { status: 'skipped', reason: 'SFK_OFFLINE=1' }
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', env: cleanGitEnv(env), timeout: timeoutMs })
  if (remote.error || remote.status !== 0) return { status: 'skipped', reason: 'origin が無い' }
  const result = await lsRemoteHeads(root, env, timeoutMs)
  if (!result.ok) return { status: 'skipped', reason: result.reason }
  const heads = parseHeads(result.stdout)
  if (heads.size === 0) return { status: 'skipped', reason: 'origin にブランチがまだ無い' }
  const missing = names.filter(n => !heads.has(n))
  return missing.length > 0 ? { status: 'missing', missing } : { status: 'ok' }
}

async function main(argv) {
  const root = argv[0]
  if (!root) return
  // SFK_INIT_LS_REMOTE_TIMEOUT_MS はテスト用（時間切れの扱いを短い時間で確かめるため）。ふだんは設定しない
  const timeoutMs = Number(process.env.SFK_INIT_LS_REMOTE_TIMEOUT_MS) > 0 ? Number(process.env.SFK_INIT_LS_REMOTE_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS
  const r = await checkRemoteBranches(root, { timeoutMs })
  if (r.status === 'missing') {
    process.stderr.write(
      `[sfk init] 警告: .sfk/config.json の git.defaultBaseBranch・git.releaseBranches に、origin に無いブランチがあります: ${r.missing.join(', ')}\n`
      + '  PJ のブランチ名（例: staging / stg）と合っているかを確かめ、違えば .sfk/config.json を直してください（init は書き換えません）。\n',
    )
  }
  else if (r.status === 'skipped') {
    process.stdout.write(`  確認を飛ばしました: 宛先・リリースブランチが origin にあるか（${r.reason}）\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {}).finally(() => {
    process.exitCode = 0
  })
}
