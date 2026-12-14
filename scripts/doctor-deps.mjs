#!/usr/bin/env node
/**
 * worktree の依存ディレクトリが初期化済みかを診断する。
 *
 * 依存ディレクトリを worktree へ共有する処理そのものは Orca の `orca.yaml` の
 * `worktree.sharedDirectories` に委譲し（#35）、ここでは
 * 「依存が未インストールのまま作業しようとしている」ことの検知だけを行う。
 *
 * 設定の正本は `orca.yaml` の `worktree.sharedDirectories` ただ 1 か所とする
 * （`.sfk/config.json` に同じ一覧を持たせると二重管理になり、片方の書き忘れで
 * 診断が黙って無効になるため）。
 *
 * 判定は worktree でのみ行い、共有元（メインチェックアウト）に実体がある
 * ディレクトリだけを対象にする。これにより、テンプレートが全プリセット共通で
 * 配る `node_modules` が、使わない PJ で誤検知にならない。
 *
 * 出力は 1 行 1 件の `<LEVEL>\t<メッセージ>`（LEVEL は OK / WARN / NG）。
 * `--brief` では未初期化のときだけ、エージェント向けの 1 行を出力する。
 *
 * 外部依存ゼロ（Node.js 標準モジュールのみ）。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveProjectRoot } from './config.mjs'

/** @typedef {{ level: 'OK' | 'WARN' | 'NG', message: string, code?: string, missing?: string[] }} Finding */

/**
 * `orca.yaml` から `worktree.sharedDirectories` の一覧だけを読み取る最小パーサ。
 * 完全な YAML パーサではなく、sfk が配るテンプレートの形（2 段インデントの
 * ブロックシーケンス、またはフロー表記 `[a, b]`）だけを解釈する。
 * キー自体が無いときは null、空リストのときは空配列を返す。
 * @param {string} text
 * @returns {string[] | null}
 */
export function parseOrcaSharedDirectories(text) {
  const lines = text.split(/\r?\n/)
  let worktreeIndent = null
  let keyIndent = null
  let items = null

  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ')
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const body = line.trim()

    // worktree ブロックの外に出たら終了（同じか浅いインデントの別キー）
    if (worktreeIndent !== null && indent <= worktreeIndent && !body.startsWith('- ')) {
      if (items !== null) break
      worktreeIndent = null
      keyIndent = null
    }

    if (worktreeIndent === null) {
      if (indent === 0 && /^worktree\s*:/.test(body)) worktreeIndent = indent
      continue
    }

    if (keyIndent === null) {
      const m = body.match(/^sharedDirectories\s*:(.*)$/)
      if (!m) continue
      keyIndent = indent
      const inline = m[1].trim()
      if (inline.startsWith('[')) {
        const close = inline.lastIndexOf(']')
        const inner = close >= 0 ? inline.slice(1, close) : inline.slice(1)
        return inner.split(',').map(s => unquote(s)).filter(s => s !== '')
      }
      items = []
      continue
    }

    if (indent <= keyIndent && !body.startsWith('- ')) break
    if (body.startsWith('- ')) items.push(unquote(body.slice(2)))
  }

  return items
}

/**
 * YAML スカラーの引用符と行末コメントを外す。
 * @param {string} value
 */
function unquote(value) {
  const stripped = String(value).replace(/\s+#.*$/, '').trim()
  if (/^"(.*)"$/.test(stripped)) return stripped.slice(1, -1)
  if (/^'(.*)'$/.test(stripped)) return stripped.slice(1, -1)
  return stripped
}

/**
 * パス文字列を `/` 区切りの相対パスに正規化する。
 * リポジトリの外を指すものや不正なものは null を返して対象から外す。
 * @param {string} value
 * @returns {string | null}
 */
function safeRel(value) {
  if (typeof value !== 'string') return null
  const raw = value.replace(/\\/g, '/').trim()
  if (raw === '' || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null
  const rel = raw.replace(/^\.\//, '').replace(/\/+$/, '')
  const segments = rel.split('/')
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..' || seg === '.git')) return null
  return rel
}

/**
 * 共有元（メインチェックアウト）のルートを返す。worktree でなければ null。
 * `git rev-parse --git-common-dir` の親がメインチェックアウトになる
 * （`harness/hooks/git/post-checkout.sh` と同じ手口）。
 * @param {string} root
 * @returns {string | null}
 */
export function resolveMainCheckout(root) {
  // git フック（pre-commit・post-checkout 等）から呼ばれると GIT_DIR / GIT_WORK_TREE /
  // GIT_INDEX_FILE が継承され、rev-parse がフック側のリポジトリを指してしまう。
  // 既存フック（harness/hooks/git/post-checkout.sh）と同様にこれらを除いて実行する。
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value
  }
  const run = args => spawnSync('git', args, { cwd: root, encoding: 'utf8', env })
  const gitDir = run(['rev-parse', '--git-dir'])
  const commonDir = run(['rev-parse', '--git-common-dir'])
  if (gitDir.status !== 0 || commonDir.status !== 0) return null
  const resolve = out => path.resolve(root, out.stdout.trim())
  // worktree では git-dir（.git/worktrees/<name>）と git-common-dir（.git）が異なる
  if (resolve(gitDir) === resolve(commonDir)) return null
  const main = path.dirname(resolve(commonDir))
  return main === root ? null : main
}

/**
 * ディレクトリとして実在するか（シンボリックリンクは解決先で判定）。
 * @param {string} dir
 */
function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory()
  }
  catch {
    return false
  }
}

/**
 * 診断を実行して所見の一覧を返す。
 * @param {string} [projectRoot]
 * @returns {Finding[]}
 */
export function diagnose(projectRoot) {
  const root = resolveProjectRoot(projectRoot)

  const orcaPath = path.join(root, 'orca.yaml')
  if (!fs.existsSync(orcaPath)) return []

  let declared = null
  try {
    declared = parseOrcaSharedDirectories(fs.readFileSync(orcaPath, 'utf8'))
  }
  catch {
    return []
  }
  if (declared === null) return []

  const sharedDirs = declared.map(safeRel).filter(rel => rel !== null)
  if (sharedDirs.length === 0) return []

  // 判定は worktree でのみ行う（メインチェックアウトには共有元が無い）
  const mainCheckout = resolveMainCheckout(root)
  if (mainCheckout === null) return []

  const missing = []
  const present = []
  for (const rel of sharedDirs) {
    const segments = rel.split('/')
    // 共有元に実体が無いディレクトリは、この PJ では使っていないものとして対象外にする
    if (!isDirectory(path.join(mainCheckout, ...segments))) continue
    if (isDirectory(path.join(root, ...segments))) present.push(rel)
    else missing.push(rel)
  }

  if (missing.length > 0) {
    return [{
      level: 'NG',
      code: 'D1',
      missing,
      message: `依存ディレクトリが揃っていません（初期化が未了であり、テストの失敗ではありません）: ${missing.join(', ')} → Lint・型チェック・テストを実行する前に初期化してください`,
    }]
  }

  if (present.length > 0) {
    return [{ level: 'OK', message: `依存ディレクトリは揃っています（${present.join(', ')}）` }]
  }

  return []
}

/**
 * セッション開始フック向けの 1 行メッセージ。未初期化でなければ空文字列。
 * @param {Finding[]} findings
 */
export function briefMessage(findings) {
  const d1 = findings.find(f => f.code === 'D1')
  if (!d1 || !d1.missing || d1.missing.length === 0) return ''
  return `依存の初期化が未了: ${d1.missing.join(', ')} が無い。Lint・型チェック・テストはこのままでは実行できない。失敗はテストの不備ではなく初期化の未了なので、テストを直そうとせず、利用者に初期化（依存の共有またはインストール）を依頼する。`
}

function main(argv) {
  const brief = argv.includes('--brief')
  let findings = []
  try {
    findings = diagnose()
  }
  catch (error) {
    // フェイルオープン: 診断自体の失敗で開発を止めない。
    // ただし doctor 経路では「診断できなかった」ことを必ず 1 行出す（無言で消さない）。
    if (!brief) {
      const reason = error instanceof Error ? error.message : String(error)
      process.stdout.write(`WARN\t依存ディレクトリの診断に失敗しました: ${reason}\n`)
    }
    return 0
  }

  if (brief) {
    const message = briefMessage(findings)
    if (message) process.stdout.write(`${message}\n`)
    return 0
  }

  for (const f of findings) process.stdout.write(`${f.level}\t${f.message}\n`)
  return 0
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2))
}
