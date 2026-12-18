// #94 シムを最新のキットに委譲する: テスト共通部（ネットワーク無し。取得は PATH 上の偽の curl で置き換える）
// 期待値は issue #94 の本文（R1〜R9）だけから決めている。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { cleanEnv, cleanup, mkTmp } from './version.mjs'
import { copyDir, installProject, makeKitCopy, makeNet } from './version-sync.mjs'

export { cleanEnv, cleanup, copyDir, makeNet, mkTmp }

export const readF = (p) => fs.readFileSync(p, 'utf8')

/** キットの写しを返す。instrument すると、同期の本体と deploy.sh の先頭で RUN_LOG・DEPLOY_LOG に 1 行足すようにする */
export function makeKit({ instrument = true } = {}) {
  const kit = makeKitCopy()
  if (instrument) {
    insertAfterShebang(path.join(kit, 'sync/sync.sh'), 'if [ -n "${RUN_LOG:-}" ]; then echo "run:$0" >> "$RUN_LOG"; fi')
    insertAfterShebang(path.join(kit, 'sync/deploy.sh'), 'if [ -n "${DEPLOY_LOG:-}" ]; then echo "deploy" >> "$DEPLOY_LOG"; fi')
  }
  return kit
}

export function insertAfterShebang(file, line) {
  const lines = readF(file).split('\n')
  lines.splice(1, 0, line)
  fs.writeFileSync(file, lines.join('\n'))
}

/** キットの別の版（コピー）を作って編集する */
export function variantKit(kit, edit) {
  const dest = path.join(mkTmp('sfk94-var-'), 'kit')
  fs.cpSync(kit, dest, { recursive: true, filter: (s) => !s.endsWith(`${path.sep}.git`) })
  edit(dest)
  return dest
}

/** 導入済みの一時プロジェクト（.sfk/kit も展開済み）を返す */
export function makeTemplateProject(kit) {
  return installProject(kit)
}

/** プロジェクトを写す */
export const cloneProject = copyDir

/** シム（<repo>/.sfk/sync.sh）を流す。extra の値が null のキーは環境から外す。cwd・シムの場所は opts で変えられる */
export function runShim(repo, args = [], extra = {}, opts = {}) {
  const env = cleanEnv({ HOME: repo, TMPDIR: process.env.TMPDIR || '/tmp', ...extra })
  const r = spawnSync('bash', [opts.shim || path.join(repo, '.sfk/sync.sh'), ...args], {
    cwd: opts.cwd || repo,
    env,
    input: opts.input,
    encoding: 'utf8',
    timeout: 120000,
  })
  return r
}

/** .sfk/sfk を流す */
export function runSfk(repo, args = [], extra = {}, opts = {}) {
  const env = cleanEnv({ HOME: repo, TMPDIR: process.env.TMPDIR || '/tmp', ...extra })
  return spawnSync(path.join(repo, '.sfk/sfk'), args, { cwd: opts.cwd || repo, env, encoding: 'utf8', timeout: 120000 })
}

/** 呼び出しを記録するだけの「使える同期の本体」。STUB_LOG に 1 呼び出し 1 ブロックで書く */
export function stubScript(id, { exit = 0, body = '' } = {}) {
  return `#!/bin/bash
LOG="\${STUB_LOG:-/dev/null}"
{
  echo "ID:${id}"
  echo "N:$#"
  for a in "$@"; do echo "A:$a"; done
  echo "ROOT:\${SFK_PROJECT_ROOT-<unset>}"
  echo "WC:\${SFK_WORKTREE_CREATED-<unset>}"
  echo "OFF:\${SFK_OFFLINE-<unset>}"
  echo "CACHE:\${SFK_CACHE_DIR-<unset>}"
  echo "LOCAL:\${SFK_LOCAL_SOURCE-<unset>}"
  echo "CUSTOM:\${CUSTOM_VAR-<unset>}"
  echo "PWD:$(pwd -P)"
  echo "---"
} >> "$LOG"
if [ -n "\${STUB_STDIN:-}" ]; then cat > "$STUB_STDIN"; fi
${body}
exit ${exit}
`
}

export function writeStub(file, id, opts) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, stubScript(id, opts), { mode: 0o755 })
}

/** STUB_LOG を読む */
export function readCalls(logFile) {
  if (!fs.existsSync(logFile)) return []
  return readF(logFile)
    .split('---\n')
    .filter((b) => b.trim())
    .map((b) => {
      const o = { args: [] }
      for (const line of b.split('\n')) {
        const m = line.match(/^([A-Z]+):(.*)$/)
        if (!m) continue
        if (m[1] === 'A') o.args.push(m[2])
        else if (m[1] === 'ID') o.id = m[2]
        else if (m[1] === 'ROOT') o.root = m[2]
        else if (m[1] === 'WC') o.wc = m[2]
        else if (m[1] === 'OFF') o.off = m[2]
        else if (m[1] === 'CACHE') o.cache = m[2]
        else if (m[1] === 'LOCAL') o.local = m[2]
        else if (m[1] === 'CUSTOM') o.custom = m[2]
        else if (m[1] === 'PWD') o.pwd = m[2]
      }
      return o
    })
}

export const lines = (file) => (fs.existsSync(file) ? readF(file).split('\n').filter(Boolean) : [])

/** 出力の「run:」「deploy」の行を数える補助 */
export const countLines = (file, re) => lines(file).filter((l) => re.test(l)).length

/** 取得（アーカイブ）の呼び出し回数 */
export const archiveCalls = (net) => net.calls().filter((c) => c.startsWith('curl ') && c.includes('/archive/'))

/** プロジェクトの設定（.sfk/config.json）を直す */
export function editConfig(repo, fn) {
  const p = path.join(repo, '.sfk/config.json')
  const c = JSON.parse(readF(p))
  fn(c)
  fs.writeFileSync(p, `${JSON.stringify(c, null, 2)}\n`)
}

/** 取得元を acme/kit-fixture@main にする */
export function pointRemote(repo, { repoName = 'acme/kit-fixture', ref = 'main' } = {}) {
  editConfig(repo, (c) => {
    c.kit = { ...(c.kit || {}), repo: repoName, ref }
  })
}

/** 必要な道具だけをリンクした PATH 用ディレクトリ（exclude の名前は入れない）。偽の mktemp を使うなら net を渡す */
const TOOLS = [
  'bash', 'sh', 'env', 'git', 'jq', 'tar', 'cp', 'mv', 'rm', 'mkdir', 'cat', 'chmod', 'ls', 'dirname', 'basename', 'sed', 'grep',
  'awk', 'tr', 'date', 'find', 'sort', 'head', 'tail', 'cut', 'wc', 'readlink', 'pwd', 'uname', 'touch', 'ln', 'diff', 'cmp', 'stat',
  'id', 'sleep', 'realpath', 'tee', 'xargs', 'shasum', 'sha256sum', 'md5sum', 'cksum', 'od', 'timeout', 'gtimeout', 'curl', 'node',
  'mktemp', 'rmdir', 'hostname', 'whoami', 'tty', 'mkfifo', 'expr', 'test', 'true', 'false', 'printf', 'echo', 'kill', 'ps', 'uniq',
  'comm', 'file', 'install', 'ln', 'gzip', 'gunzip', 'zcat', 'bzip2', 'xz',
]
export function toolsDir(exclude = [], net = null) {
  const dir = mkTmp('sfk94-bin-')
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const t of TOOLS) {
    if (exclude.includes(t)) continue
    if (t === 'mktemp' && net) {
      fs.symlinkSync(path.join(net.dir, 'bin/mktemp'), path.join(dir, t))
      continue
    }
    for (const d of dirs) {
      const p = path.join(d, t)
      try {
        fs.accessSync(p, fs.constants.X_OK)
        if (!fs.statSync(p).isFile()) continue
        fs.symlinkSync(p, path.join(dir, t))
        break
      } catch {
        /* 次の候補 */
      }
    }
  }
  return dir
}

/** 偽の curl が常に失敗する PATH（取得に失敗）を作る */
export function failingCurlDir() {
  const d = mkTmp('sfk94-failcurl-')
  fs.writeFileSync(path.join(d, 'curl'), '#!/bin/bash\nprintf "curl %s\\n" "$*" >> "${CURL_LOG:-/dev/null}"\nexit 22\n', { mode: 0o755 })
  return d
}
