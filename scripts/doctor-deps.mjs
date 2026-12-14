#!/usr/bin/env node
/**
 * 依存ディレクトリ（worktree 共有）の健全性診断。
 *
 * 依存ディレクトリを worktree へ共有する処理そのものは Orca の `orca.yaml` の
 * `worktree.sharedDirectories` に委譲し（#35）、ここでは次の 4 点の「検知」だけを行う。
 *
 * - D1: `deps.sharedDirs` のいずれかが無い（依存が未インストール＝初期化が未了）。
 * - D2: `orca.yaml` の `worktree.sharedDirectories` が `deps.sharedDirs` を含まない。
 * - D3: 共有リンクの元と `deps.manifests` の内容が食い違っている。
 * - D4: 共有リンクの配下に `deps.cachePaths` が実在する（worktree 間でキャッシュが競合しうる）。
 *
 * 出力は 1 行 1 件の `<LEVEL>\t<メッセージ>`（LEVEL は OK / WARN / NG）。
 * `--brief` では D1 に該当するときだけ、エージェント向けの 1 行を出力する。
 *
 * 外部依存ゼロ（Node.js 標準モジュールのみ）。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadConfig, resolveProjectRoot } from './config.mjs'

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
        const inner = inline.slice(1, inline.lastIndexOf(']') >= 0 ? inline.lastIndexOf(']') : undefined)
        return inner.split(',').map(s => unquote(s.trim())).filter(s => s !== '')
      }
      items = []
      continue
    }

    if (indent <= keyIndent && !body.startsWith('- ')) break
    if (body.startsWith('- ')) items.push(unquote(body.slice(2).trim()))
  }

  return items
}

/**
 * YAML スカラーの引用符を外す。
 * @param {string} value
 */
function unquote(value) {
  const stripped = value.replace(/\s+#.*$/, '').trim()
  if (/^"(.*)"$/.test(stripped)) return stripped.slice(1, -1)
  if (/^'(.*)'$/.test(stripped)) return stripped.slice(1, -1)
  return stripped
}

/**
 * パス文字列を `/` 区切りの相対パスに正規化する（前後のスラッシュと `./` を除去）。
 * `orca.yaml` 由来の値や、比較のための相対パスに使う。
 * @param {string} rel
 */
function normalizeRel(rel) {
  return String(rel).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
}

/**
 * `deps.*` の設定値を相対パスの一覧として検証・正規化する。
 * 配列でない値（文字列を直接書いた等）や、リポジトリの外を指す危険なパスは
 * 無言で捨てずに理由を返し、呼び出し側が所見として知らせられるようにする。
 * @param {unknown} value
 * @param {string} key 設定キー名（メッセージ用）
 * @returns {{ values: string[], problems: string[] }}
 */
export function normalizeDepsPaths(value, key) {
  if (value === undefined || value === null) return { values: [], problems: [] }
  if (!Array.isArray(value)) {
    return { values: [], problems: [`deps.${key} は配列で書いてください（今の値: ${JSON.stringify(value)}）`] }
  }
  const values = []
  const problems = []
  for (const entry of value) {
    if (typeof entry !== 'string') {
      problems.push(`deps.${key} の要素は文字列で書いてください（今の値: ${JSON.stringify(entry)}）`)
      continue
    }
    const raw = entry.replace(/\\/g, '/').trim()
    if (raw === '') continue
    if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
      problems.push(`deps.${key} には PJ ルートからの相対パスを書いてください（絶対パス: ${entry}）`)
      continue
    }
    const rel = raw.replace(/^\.\//, '').replace(/\/+$/, '')
    const segments = rel.split('/')
    if (segments.some(seg => seg === '' || seg === '.' || seg === '..' || seg === '.git')) {
      problems.push(`deps.${key} のパスが不正です（.. や .git は使えません: ${entry}）`)
      continue
    }
    values.push(rel)
  }
  return { values, problems }
}

/**
 * ファイルの内容ハッシュを返す。存在しなければ null。
 * @param {string} file
 */
function hashFile(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  }
  catch {
    return null
  }
}

/**
 * 共有リンクの解決先から、リンク元チェックアウトのルートを割り出す。
 * `<srcRoot>/<rel>` という同じ相対位置に張られている場合のみ返し、
 * それ以外のレイアウトでは null を返す（設定での指定は要らない）。
 * @param {string} realPath シンボリックリンクの解決先
 * @param {string} rel 共有ディレクトリの相対パス
 * @returns {string | null}
 */
export function resolveLinkSourceRoot(realPath, rel) {
  const suffix = path.join(...normalizeRel(rel).split('/'))
  if (realPath === suffix) return null
  if (!realPath.endsWith(path.sep + suffix)) return null
  const root = realPath.slice(0, realPath.length - suffix.length - path.sep.length)
  return root === '' ? null : root
}

/**
 * 診断を実行して所見の一覧を返す。
 * @param {string} [projectRoot]
 * @returns {Finding[]}
 */
export function diagnose(projectRoot) {
  const root = resolveProjectRoot(projectRoot)
  const config = loadConfig(root)
  const rawDeps = config.deps
  const depsIsObject = rawDeps !== null && typeof rawDeps === 'object' && !Array.isArray(rawDeps)
  const deps = depsIsObject ? rawDeps : {}
  if (rawDeps !== undefined && rawDeps !== null && !depsIsObject) {
    // deps ブロック自体の書き間違いで、診断が「診断対象なし」に見えるのを防ぐ
    return [{
      level: 'WARN',
      message: `.sfk/config.json の設定を読めませんでした: deps は { sharedDirs, manifests, cachePaths } のオブジェクトで書いてください（今の値: ${JSON.stringify(rawDeps)}）`,
    }]
  }
  const shared = normalizeDepsPaths(deps.sharedDirs, 'sharedDirs')
  const manifestPaths = normalizeDepsPaths(deps.manifests, 'manifests')
  const cache = normalizeDepsPaths(deps.cachePaths, 'cachePaths')
  const sharedDirs = shared.values
  const manifests = manifestPaths.values
  const cachePaths = cache.values

  /** @type {Finding[]} */
  const findings = []

  // 設定の書き間違いを無言で捨てない（診断が黙って無効になるのを防ぐ）
  const problems = [...shared.problems, ...manifestPaths.problems, ...cache.problems]
  for (const problem of problems) {
    findings.push({ level: 'WARN', message: `.sfk/config.json の設定を読めませんでした: ${problem}` })
  }

  if (sharedDirs.length === 0) {
    if (problems.length > 0) return findings
    findings.push({
      level: 'OK',
      message: '共有する依存ディレクトリ（deps.sharedDirs）は未設定です（診断対象なし）',
    })
    return findings
  }

  // D1: 依存が未インストール（初期化が未了）
  const missing = []
  /** @type {{ rel: string, realPath: string }[]} */
  const linked = []
  for (const rel of sharedDirs) {
    const abs = path.join(root, ...rel.split('/'))
    let isLink = false
    try {
      isLink = fs.lstatSync(abs).isSymbolicLink()
    }
    catch {
      missing.push(rel)
      continue
    }
    // 壊れたシンボリックリンクも「未インストール」として扱う
    try {
      if (!fs.statSync(abs).isDirectory()) {
        missing.push(rel)
        continue
      }
    }
    catch {
      missing.push(rel)
      continue
    }
    if (isLink) linked.push({ rel, realPath: fs.realpathSync(abs) })
  }

  if (missing.length > 0) {
    findings.push({
      level: 'NG',
      code: 'D1',
      missing,
      message: `依存ディレクトリが揃っていません（初期化が未了であり、テストの失敗ではありません）: ${missing.join(', ')} → Lint・型チェック・テストを実行する前に初期化してください`,
    })
  }
  else {
    findings.push({
      level: 'OK',
      message: `依存ディレクトリは揃っています（${sharedDirs.join(', ')}）`,
    })
  }

  // D2: orca.yaml の worktree.sharedDirectories が deps.sharedDirs を含まない
  const orcaPath = path.join(root, 'orca.yaml')
  if (fs.existsSync(orcaPath)) {
    let declared = null
    try {
      declared = parseOrcaSharedDirectories(fs.readFileSync(orcaPath, 'utf8'))
    }
    catch {
      declared = null
    }
    if (declared === null) {
      findings.push({
        level: 'WARN',
        message: 'orca.yaml に worktree.sharedDirectories がありません（新しく作る worktree へ依存ディレクトリが共有されません）→ worktree.sharedDirectories に deps.sharedDirs と同じ一覧を追記してください',
      })
    }
    else {
      const declaredSet = new Set(declared.map(normalizeRel))
      const uncovered = sharedDirs.filter(rel => !declaredSet.has(rel))
      if (uncovered.length > 0) {
        findings.push({
          level: 'WARN',
          message: `orca.yaml の worktree.sharedDirectories に含まれていない deps.sharedDirs があります（新しく作る worktree へ共有されません）: ${uncovered.join(', ')}`,
        })
      }
      else {
        findings.push({
          level: 'OK',
          message: 'orca.yaml の worktree.sharedDirectories は deps.sharedDirs を網羅しています',
        })
      }
    }
  }

  // D3: リンク元と依存定義（manifests）の食い違い
  if (linked.length > 0 && manifests.length > 0) {
    // ローカル側のハッシュはリンクに依らないため、マニフェストごとに 1 回だけ求める
    const localHashes = new Map(
      manifests.map(manifest => [manifest, hashFile(path.join(root, ...manifest.split('/')))]),
    )
    const mismatched = new Set()
    const unresolved = []
    const judged = []
    for (const { rel, realPath } of linked) {
      const srcRoot = resolveLinkSourceRoot(realPath, rel)
      if (srcRoot === null) {
        // リンク先が <リンク元>/<同じ相対パス> の形でない（中央ストア等）。判定できない。
        unresolved.push(`${rel} → ${realPath}`)
        continue
      }
      // リンク元側にマニフェストが 1 つも無い場合は、依存定義が変わったのではなく
      // リンク元チェックアウトとして割り出せていない（中央ストア等）とみなす。
      const sourceHashes = new Map(
        manifests.map(manifest => [manifest, hashFile(path.join(srcRoot, ...manifest.split('/')))]),
      )
      const hasAnySource = [...sourceHashes.values()].some(h => h !== null)
      const hasAnyLocal = [...localHashes.values()].some(h => h !== null)
      if (!hasAnySource && hasAnyLocal) {
        unresolved.push(`${rel} → ${realPath}（リンク元に ${manifests.join(' / ')} が無い）`)
        continue
      }
      judged.push(rel)
      for (const manifest of manifests) {
        const here = localHashes.get(manifest)
        const there = sourceHashes.get(manifest)
        if (here === null && there === null) continue
        if (here !== there) mismatched.add(`${manifest}（リンク元: ${srcRoot}）`)
      }
    }
    if (mismatched.size > 0) {
      findings.push({
        level: 'WARN',
        message: `共有リンクの元と依存定義が食い違っています（リンクを張った後にどちらかのブランチで依存が変わっています）: ${[...mismatched].join(', ')}`,
      })
    }
    if (unresolved.length > 0) {
      // 判定できなかったリンクを伏せたまま「一致」とは報告しない（偽の安心を避ける）
      findings.push({
        level: 'WARN',
        message: `共有リンクの元を割り出せないため依存定義の一致を判定できていません（リンク先が <リンク元>/<同じ相対パス> の形ではありません）: ${unresolved.join(', ')}`,
      })
    }
    else if (mismatched.size === 0 && judged.length > 0) {
      findings.push({
        level: 'OK',
        message: `共有リンクの元と依存定義（deps.manifests）は一致しています（${judged.join(', ')}）`,
      })
    }
  }

  // D4: 共有リンク配下のビルド・テストキャッシュが worktree 間で競合しうる
  if (linked.length > 0 && cachePaths.length > 0) {
    const collisions = []
    for (const cache of cachePaths) {
      const underLink = linked.some(({ rel }) => cache === rel || cache.startsWith(`${rel}/`))
      if (!underLink) continue
      if (fs.existsSync(path.join(root, ...cache.split('/')))) collisions.push(cache)
    }
    if (collisions.length > 0) {
      findings.push({
        level: 'WARN',
        message: `共有している依存ディレクトリの中にビルド・テストのキャッシュがあります（複数 worktree で同時に実行すると別ブランチのコードのキャッシュが混ざりえます）: ${collisions.join(', ')}`,
      })
    }
  }

  return findings
}

/**
 * セッション開始フック向けの 1 行メッセージ。D1 に該当しなければ空文字列。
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
      process.stdout.write(`WARN\t依存ディレクトリの診断に失敗しました（設定を確認してください）: ${reason}\n`)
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
