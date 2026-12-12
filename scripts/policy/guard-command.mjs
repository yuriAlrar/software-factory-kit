#!/usr/bin/env node
/**
 * Bash / run_command 経由の sfk 管理ファイル改ざん防止ガード本体（#1・#21）。
 * - .sfk/config.json の policy.protectedPaths / policy.protectedPathsAllow および .sfk/.manifest を参照
 * - ヒアドキュメント本文・引用符内文字列を除外し、サブコマンドごとの対象引数・リダイレクト先のみを判定
 * - `git rm --cached` は作業ツリーを消さないインデックス解除操作のため許可
 *
 * 使い方:
 *   node scripts/policy/guard-command.mjs <command>   または stdin からコマンド文字列を読む
 * 許可: 出力なし・exit 0 / 拒否: 理由を stdout に出力・exit 1
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, resolveProjectRoot } from '../config.mjs'

/** common.sh の sfk_default_protected_paths と一致する既定の保護パス一覧 */
export const DEFAULT_PROTECTED_PATHS = Object.freeze([
  '.sfk/kit/',
  '.sfk/.cache/',
  '.sfk/.githooks/',
  '.sfk/sync.sh',
  '.sfk/run-hook.sh',
  '.sfk/sfk',
  '.sfk/.manifest',
  '.sfk/.last-deploy',
  '.githooks/',
  '.agents/',
  '.worktreeinclude',
  'orca.yaml',
  '.vscode/tasks.json',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/CLAUDE.md',
  '.claude/agents/',
  '.claude/skills/harness-issues/',
  '.github/workflows/sfk-policy.yml',
])

/**
 * 保護対象パスの設定（protectedPaths / protectedPathsAllow / manifest）を読み込む。
 * @param {string} [projectRoot]
 */
export function loadProtectionConfig(projectRoot = resolveProjectRoot()) {
  const cfgPath = path.join(projectRoot, '.sfk/config.json')
  let raw = {}
  if (fs.existsSync(cfgPath)) {
    try {
      raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    }
    catch {
      raw = {}
    }
  }
  const hasCustom = raw?.policy && Object.prototype.hasOwnProperty.call(raw.policy, 'protectedPaths') && raw.policy.protectedPaths !== null
  const protectedPaths = hasCustom
    ? (Array.isArray(raw.policy.protectedPaths) ? raw.policy.protectedPaths.filter(x => typeof x === 'string') : [])
    : [...DEFAULT_PROTECTED_PATHS]

  const cfg = loadConfig(projectRoot)
  const allowPaths = Array.isArray(cfg?.policy?.protectedPathsAllow)
    ? cfg.policy.protectedPathsAllow.filter(x => typeof x === 'string')
    : []

  const manifestPaths = []
  if (protectedPaths.length > 0) {
    const manifestFile = path.join(projectRoot, '.sfk/.manifest')
    if (fs.existsSync(manifestFile)) {
      for (const line of fs.readFileSync(manifestFile, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) manifestPaths.push(trimmed)
      }
    }
  }

  return { projectRoot, protectedPaths, allowPaths, manifestPaths }
}

/**
 * 候補パス文字列をリポジトリ相対パスへ正規化する（リポジトリ外の絶対パスは null）。
 * @param {string} rawPath
 * @param {string} projectRoot
 */
export function normalizeToRelative(rawPath, projectRoot) {
  if (!rawPath) return null
  const cleaned = rawPath.trim()
  if (!cleaned || cleaned.startsWith('-')) return null
  if (cleaned.startsWith('/')) {
    const rootP = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : path.resolve(projectRoot)
    const rootL = path.resolve(projectRoot)
    const norm = path.posix.normalize(cleaned)
    for (const root of [rootP, rootL]) {
      const prefix = root.endsWith('/') ? root : `${root}/`
      if (norm.startsWith(prefix)) return norm.slice(prefix.length)
    }
    return null
  }
  let rel = path.posix.normalize(cleaned)
  while (rel.startsWith('./')) rel = rel.slice(2)
  if (rel === '.' || rel.startsWith('../')) return null
  return rel
}

/** パスが一覧にマッチするか（末尾 `/` はディレクトリ前方一致、それ以外は完全一致または配下） */
export function matchPathList(relative, list) {
  if (!relative || !Array.isArray(list) || list.length === 0) return null
  for (const rawEntry of list) {
    if (!rawEntry) continue
    const entry = rawEntry.replace(/^\.\//, '')
    if (entry.endsWith('/')) {
      const dirNoSlash = entry.slice(0, -1)
      if (relative === dirNoSlash || relative.startsWith(entry)) return rawEntry
    }
    else if (relative === entry || relative.startsWith(`${entry}/`)) {
      return rawEntry
    }
  }
  return null
}

/**
 * 相対パスが保護対象か判定する（allowPaths 優先）。
 * @returns {string | null} マッチした保護パターン（許可なら null）
 */
export function findProtectedMatch(rawPath, config, { includeAncestors = false } = {}) {
  if (config.protectedPaths.length === 0) return null
  const rel = normalizeToRelative(rawPath, config.projectRoot)
  if (!rel) return null
  if (matchPathList(rel, config.allowPaths) !== null) return null
  const hit = matchPathList(rel, config.protectedPaths)
  if (hit !== null) return hit
  if (config.manifestPaths.includes(rel)) return '.sfk/.manifest'
  if (includeAncestors) {
    const prefix = `${rel}/`
    for (const rawEntry of config.protectedPaths) {
      const entry = rawEntry.replace(/^\.\//, '')
      if (entry.startsWith(prefix)) return rawEntry
    }
    for (const m of config.manifestPaths) {
      if (m.startsWith(prefix)) return '.sfk/.manifest'
    }
  }
  return null
}

/**
 * シェルスクリプト文字列からヒアドキュメント本文（<<EOF ... EOF 等）を取り除く。
 * コマンド行自体は残すため、リダイレクトやコマンド構造は保たれる。
 * @param {string} input
 */
export function stripHeredocBodies(input) {
  const lines = input.split('\n')
  const out = []
  let activeDelimiters = []
  for (const line of lines) {
    if (activeDelimiters.length > 0) {
      const current = activeDelimiters[0]
      const trimmed = current.stripTabs ? line.replace(/^\t+/, '') : line
      if (trimmed === current.delimiter) {
        activeDelimiters.shift()
      }
      continue
    }
    out.push(line)
    // クォート外の << / <<- デリミタを収集（<<< here-string は除く）
    let inSingle = false
    let inDouble = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '\\' && !inSingle) {
        i++
        continue
      }
      if (ch === '\'' && !inDouble) {
        inSingle = !inSingle
        continue
      }
      if (ch === '"' && !inSingle) {
        inDouble = !inDouble
        continue
      }
      if (!inSingle && !inDouble && ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
        let j = i + 2
        let stripTabs = false
        if (line[j] === '-') {
          stripTabs = true
          j++
        }
        while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j++
        let delim = ''
        if (line[j] === '\'' || line[j] === '"') {
          const quote = line[j++]
          while (j < line.length && line[j] !== quote) delim += line[j++]
        }
        else {
          while (j < line.length && !/[\s;|&<>()]/.test(line[j])) {
            if (line[j] === '\\' && j + 1 < line.length) j++
            delim += line[j++]
          }
        }
        if (delim) activeDelimiters.push({ delimiter: delim, stripTabs })
        i = j
      }
    }
  }
  return out.join('\n')
}

/**
 * ヒアドキュメント除去済みのシェルコマンドをサブコマンド単位（&&, ||, ;, |, &, 改行区切り）に分解する。
 * 各サブコマンドは `{ words: string[], redirects: string[] }` を持つ。
 * @param {string} command
 */
export function parseSubcommands(command) {
  const cleaned = stripHeredocBodies(command)
  /** @type {{ type: 'word' | 'op' | 'redir', value: string }[]} */
  const tokens = []
  let i = 0
  const len = cleaned.length

  while (i < len) {
    const ch = cleaned[i]
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++
      continue
    }
    if (ch === '\n' || ch === ';') {
      tokens.push({ type: 'op', value: ';' })
      i++
      continue
    }
    if (ch === '&' && cleaned[i + 1] === '>') {
      tokens.push({ type: 'redir', value: cleaned[i + 2] === '>' ? '&>>' : '&>' })
      i += cleaned[i + 2] === '>' ? 3 : 2
      continue
    }
    if ((ch === '&' && cleaned[i + 1] === '&') || (ch === '|' && cleaned[i + 1] === '|')) {
      tokens.push({ type: 'op', value: cleaned.slice(i, i + 2) })
      i += 2
      continue
    }
    if (ch === '|' || ch === '&') {
      tokens.push({ type: 'op', value: ch })
      i++
      continue
    }
    if (ch === '>' || ((ch === '1' || ch === '2') && cleaned[i + 1] === '>')) {
      const start = i
      if (ch !== '>') i++
      if (cleaned[i + 1] === '>') i += 2
      else i++
      tokens.push({ type: 'redir', value: cleaned.slice(start, i) })
      continue
    }

    // 通常のワードトークン（クォート結合・エスケープ対応）
    let word = ''
    while (i < len) {
      const c = cleaned[i]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ';' || c === '|' || c === '&' || c === '>') break
      if (c === '\\' && i + 1 < len) {
        word += cleaned[i + 1]
        i += 2
        continue
      }
      if (c === '\'') {
        i++
        while (i < len && cleaned[i] !== '\'') word += cleaned[i++]
        if (i < len) i++
        continue
      }
      if (c === '"') {
        i++
        while (i < len && cleaned[i] !== '"') {
          if (cleaned[i] === '\\' && i + 1 < len) {
            word += cleaned[i + 1]
            i += 2
          }
          else {
            word += cleaned[i++]
          }
        }
        if (i < len) i++
        continue
      }
      word += c
      i++
    }
    tokens.push({ type: 'word', value: word })
  }

  /** @type {{ words: string[], redirects: string[] }[]} */
  const subcommands = []
  let current = { words: [], redirects: [] }
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]
    if (tok.type === 'op') {
      if (current.words.length > 0 || current.redirects.length > 0) subcommands.push(current)
      current = { words: [], redirects: [] }
    }
    else if (tok.type === 'redir') {
      const next = tokens[idx + 1]
      if (next && next.type === 'word') {
        current.redirects.push(next.value)
        idx++
      }
    }
    else {
      current.words.push(tok.value)
    }
  }
  if (current.words.length > 0 || current.redirects.length > 0) subcommands.push(current)
  return subcommands
}

/** 先頭の環境変数代入・ラッパー（env / command / sudo）をスキップして実コマンドと引数を返す */
function unwrapCommand(words) {
  let i = 0
  while (i < words.length) {
    const w = words[i]
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++
      continue
    }
    if (w === 'env' || w === 'command' || w === 'sudo' || w === 'nohup') {
      i++
      while (i < words.length && words[i].startsWith('-')) i++
      continue
    }
    break
  }
  if (i >= words.length) return { name: '', args: [] }
  return { name: path.basename(words[i]), rawName: words[i], args: words.slice(i + 1) }
}

/**
 * sed -i の引数からファイル引数だけを抽出する（-e / -f の式や、インプレースのバックアップ拡張子を除外）。
 * @param {string[]} args
 */
function extractSedInplaceTargets(args) {
  let inplace = false
  let hasScriptFlag = false
  const positionals = []

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      positionals.push(...args.slice(i + 1))
      break
    }
    if (a === '-i' || a === '--in-place') {
      inplace = true
      // BSD sed (`sed -i '' ...`) の空文字拡張子引数を消費する
      if (a === '-i' && i + 1 < args.length && (args[i + 1] === '' || /^\.[A-Za-z0-9_-]+$/.test(args[i + 1]))) {
        i++
      }
      continue
    }
    if (a.startsWith('-i') || a.startsWith('--in-place=')) {
      inplace = true
      continue
    }
    if (a === '-e' || a === '-f' || a === '--expression' || a === '--file') {
      hasScriptFlag = true
      i++ // 式/ファイル引数をスキップ
      continue
    }
    if (a.startsWith('-')) continue
    positionals.push(a)
  }

  if (!inplace) return []
  // -e/-f が無ければ最初の位置引数は sed スクリプト本体なので除外し、残りだけをファイル引数とみなす
  return hasScriptFlag ? positionals : positionals.slice(1)
}

/** cp / mv / ln / install の書き込み先引数を抽出する（ソース引数は読取なので誤爆させない） */
function extractDestinationArgs(args) {
  let targetDir = null
  const positionals = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      positionals.push(...args.slice(i + 1))
      break
    }
    if (a === '-t' || a === '--target-directory') {
      if (i + 1 < args.length) targetDir = args[++i]
      continue
    }
    if (a.startsWith('--target-directory=')) {
      targetDir = a.slice('--target-directory='.length)
      continue
    }
    if (a.startsWith('-')) continue
    positionals.push(a)
  }
  if (targetDir !== null) return [targetDir]
  return positionals.length >= 2 ? [positionals[positionals.length - 1]] : positionals
}

/** インラインスクリプト（python -c / node -e 等）の本文から保護パスへの書き込み試行を検査 */
function checkInlineScript(args, config) {
  const scripts = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' || args[i] === '-e') {
      if (i + 1 < args.length) scripts.push(args[++i])
    }
  }
  if (scripts.length === 0) return null
  const joined = scripts.join('\n')
  if (!/(write|open\(|writeFile|appendFile|unlink|rmSync|rename|copyFile|chmod|inplace)/i.test(joined)) {
    return null
  }
  // スクリプト内の引用符文字列やパス断片から保護パスに該当するものを探す
  const candidates = new Set()
  for (const m of joined.matchAll(/['"]([^'"\n]+)['"]/g)) candidates.add(m[1])
  for (const cand of candidates) {
    const hit = findProtectedMatch(cand, config)
    if (hit !== null) return { target: cand, matched: hit }
  }
  return null
}

/**
 * シェルコマンド全体が sfk 管理ファイルを変更・削除しようとしているか判定する。
 * @param {string} command
 * @param {ReturnType<typeof loadProtectionConfig>} config
 * @returns {{ decision: 'allow' } | { decision: 'deny', reason: string }}
 */
export function judgeCommand(command, config) {
  if (!command || config.protectedPaths.length === 0) return { decision: 'allow' }

  const denyMsg = (target, matched) => ({
    decision: 'deny',
    reason: `[sfk] シェルコマンドによる ${target}（保護対象: ${matched}）への書き込み・変更は禁止されています。プロジェクト設定を変更する場合は .sfk/config.json またはルート CLAUDE.md を編集してください（例外許可は .sfk/config.json の policy.protectedPathsAllow に追記）。`,
  })

  const subcommands = parseSubcommands(command)
  for (const sub of subcommands) {
    // 1. リダイレクト先のチェック
    for (const dest of sub.redirects) {
      const hit = findProtectedMatch(dest, config)
      if (hit !== null) return denyMsg(dest, hit)
    }

    const { name, args } = unwrapCommand(sub.words)
    if (!name) continue

    // 2. git rm（--cached は作業ツリーを消さないインデックス操作なので許可）
    if (name === 'git') {
      let i = 0
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-C' || args[i] === '-c') i += 2
        else i++
      }
      if (args[i] === 'rm') {
        const rmArgs = args.slice(i + 1)
        const cached = rmArgs.includes('--cached')
        if (!cached) {
          for (const a of rmArgs) {
            if (a.startsWith('-')) continue
            const hit = findProtectedMatch(a, config, { includeAncestors: true })
            if (hit !== null) return denyMsg(a, hit)
          }
        }
      }
      continue
    }

    // 3. ファイル変更・削除系コマンド
    if (name === 'rm' || name === 'truncate' || name === 'touch' || name === 'tee') {
      const includeAncestors = name === 'rm'
      for (const a of args) {
        if (a === '--' || a.startsWith('-')) continue
        const hit = findProtectedMatch(a, config, { includeAncestors })
        if (hit !== null) return denyMsg(a, hit)
      }
      continue
    }

    if (name === 'chmod' || name === 'chown') {
      const positionals = args.filter(a => a !== '--' && !a.startsWith('-'))
      // 第 1 引数はモード/所有者、第 2 引数以降がパス
      for (const a of positionals.slice(1)) {
        const hit = findProtectedMatch(a, config)
        if (hit !== null) return denyMsg(a, hit)
      }
      continue
    }

    if (name === 'cp' || name === 'mv' || name === 'ln' || name === 'install') {
      // mv の場合はソースも移動（削除）されるため全位置引数をチェック、cp/ln/install は宛先のみ
      const includeAncestors = name === 'mv'
      const targets = name === 'mv'
        ? args.filter(a => a !== '--' && !a.startsWith('-'))
        : extractDestinationArgs(args)
      for (const a of targets) {
        const hit = findProtectedMatch(a, config, { includeAncestors })
        if (hit !== null) return denyMsg(a, hit)
      }
      continue
    }

    // 4. sed -i のファイル引数のみ判定（置換式の中の保護パス文字列は無視）
    if (name === 'sed') {
      for (const a of extractSedInplaceTargets(args)) {
        const hit = findProtectedMatch(a, config)
        if (hit !== null) return denyMsg(a, hit)
      }
      continue
    }

    // 5. インラインスクリプト（python -c / node -e / perl -e / ruby -e）
    if (name === 'node' || name === 'python' || name === 'python3' || name === 'perl' || name === 'ruby') {
      const hit = checkInlineScript(args, config)
      if (hit !== null) return denyMsg(hit.target, hit.matched)
    }
  }

  return { decision: 'allow' }
}

function main(argv) {
  const command = argv.length > 0 ? argv[0] : fs.readFileSync(0, 'utf8')
  const config = loadProtectionConfig()
  const result = judgeCommand(command, config)
  if (result.decision === 'deny') {
    process.stdout.write(result.reason)
    return 1
  }
  return 0
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2))
}
