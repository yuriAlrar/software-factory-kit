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
import { resolveProjectRoot } from '../config.mjs'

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
  '.git/hooks/',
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
  // 既定の保護パスに policy.protectedPaths の追加分（文字列かつ空でない要素）を足す
  const extra = Array.isArray(raw?.policy?.protectedPaths)
    ? raw.policy.protectedPaths.filter(x => typeof x === 'string' && x !== '')
    : []
  const protectedPaths = [...DEFAULT_PROTECTED_PATHS, ...extra]

  // JSON が壊れていても落とさないよう、loadConfig を使わず上で読んだ raw から取る
  const allowPaths = Array.isArray(raw?.policy?.protectedPathsAllow)
    ? raw.policy.protectedPathsAllow.filter(x => typeof x === 'string' && x !== '')
    : []

  const manifestPaths = []
  const manifestFile = path.join(projectRoot, '.sfk/.manifest')
  if (fs.existsSync(manifestFile)) {
    for (const line of fs.readFileSync(manifestFile, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed) manifestPaths.push(trimmed)
    }
  }

  return { projectRoot, protectedPaths, allowPaths, manifestPaths }
}

/**
 * 候補パス文字列をリポジトリ相対パスへ正規化する（リポジトリ外の絶対パスは null）。
 * @param {string} rawPath
 * @param {string} projectRoot
 */
const rootCache = new Map()
/** リポジトリのルートの物理パスと論理パス（存在するときだけ物理パスをキャッシュして使い回す） */
function rootForms(projectRoot) {
  const cached = rootCache.get(projectRoot)
  if (cached) return cached
  const rootL = path.resolve(projectRoot)
  if (!fs.existsSync(projectRoot)) return { rootP: rootL, rootL }
  const forms = { rootP: fs.realpathSync(projectRoot), rootL }
  rootCache.set(projectRoot, forms)
  return forms
}

export function normalizeToRelative(rawPath, projectRoot) {
  if (!rawPath) return null
  const cleaned = rawPath.trim()
  if (!cleaned || cleaned.startsWith('-')) return null
  if (cleaned.startsWith('/')) {
    const { rootP, rootL } = rootForms(projectRoot)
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
    const entry = rawEntry.replace(/^(\.\/)+/, '')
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
  return findProtectedMatchRel(rel, config, { includeAncestors })
}

/** リポジトリのルートからの相対パスが保護対象か判定する（allowPaths 優先） */
export function findProtectedMatchRel(rel, config, { includeAncestors = false } = {}) {
  if (config.protectedPaths.length === 0 || !rel) return null
  if (matchPathList(rel, config.allowPaths) !== null) return null
  const hit = matchPathList(rel, config.protectedPaths)
  if (hit !== null) return hit
  if (config.manifestPaths.includes(rel)) return '.sfk/.manifest'
  if (includeAncestors) {
    const prefix = `${rel}/`
    for (const rawEntry of config.protectedPaths) {
      const entry = rawEntry.replace(/^(\.\/)+/, '')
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
 * ヒアドキュメント除去済みのシェルコマンドを、コマンド・区切り・括弧のイベント列に分解する。
 * - `{ type: 'cmd', words, redirects, substMoves }`: 1 つのサブコマンド（substMoves は引用符内の `$( … )`・バッククォートに含まれる cd/pushd/popd）
 * - `{ type: 'op', value }`: 区切り（`&&`・`||`・`;`・`|`・`&`・改行は `;`）
 * - `{ type: 'open', subst }` / `{ type: 'close' }`: サブシェル `( … )`（subst=false）、コマンド置換 `$( … )`・バッククォート（subst=true）
 * @param {string} command
 */
export function parseCommandStream(command) {
  const cleaned = stripHeredocBodies(command)
  /** @type {{ type: string, value?: string, raw?: string }[]} */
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
    if (ch === '#') {
      // ワードの先頭の # は行末までコメント
      while (i < len && cleaned[i] !== '\n') i++
      continue
    }
    if (ch === '(') {
      tokens.push({ type: 'open', subst: false })
      i++
      continue
    }
    if (ch === '$' && cleaned[i + 1] === '(') {
      tokens.push({ type: 'open', subst: true })
      i += 2
      continue
    }
    if (ch === ')') {
      tokens.push({ type: 'close' })
      i++
      continue
    }
    if (ch === '`') {
      tokens.push({ type: 'backtick' })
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
    const wordStart = i
    let word = ''
    while (i < len) {
      const c = cleaned[i]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ';' || c === '|' || c === '&' || c === '>') break
      if (c === '(' || c === ')' || c === '`' || (c === '$' && cleaned[i + 1] === '(')) break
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
    tokens.push({ type: 'word', value: word, raw: cleaned.slice(wordStart, i) })
  }

  // case の `pat)` は閉じ括弧と区別できないため、case を含むコマンドの `)` は対応が確かでないものとして印を付ける
  const hasCase = tokens.some(t => t.type === 'word' && t.value === 'case')
  const newCmd = () => ({ type: 'cmd', words: [], redirects: [], substMoves: [], hasSubst: false })
  const events = []
  const stack = []
  let current = newCmd()
  const flush = () => {
    if (current.words.length > 0 || current.redirects.length > 0 || current.substMoves.length > 0) events.push(current)
    current = newCmd()
  }
  const openSubst = (backtick) => {
    stack.push({ subst: true, backtick, outer: current })
    current = newCmd()
    events.push({ type: 'open', subst: true })
  }
  const closeFrame = () => {
    flush()
    const frame = stack.pop()
    if (!frame) return
    events.push({ type: 'close', uncertain: hasCase })
    if (frame.subst) {
      current = frame.outer
      current.hasSubst = true
    }
  }
  const noteWord = (tok) => {
    for (const m of findQuotedSubstitutionMoves(tok.raw ?? '')) current.substMoves.push(m)
  }

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]
    if (tok.type === 'op') {
      flush()
      events.push({ type: 'op', value: tok.value })
    }
    else if (tok.type === 'open') {
      if (tok.subst) {
        openSubst(false)
      }
      else {
        flush()
        stack.push({ subst: false })
        events.push({ type: 'open', subst: false })
      }
    }
    else if (tok.type === 'close') {
      closeFrame()
    }
    else if (tok.type === 'backtick') {
      const top = stack[stack.length - 1]
      if (top && top.backtick) closeFrame()
      else openSubst(true)
    }
    else if (tok.type === 'redir') {
      const next = tokens[idx + 1]
      if (next && next.type === 'word') {
        current.redirects.push(next.value)
        noteWord(next)
        idx++
      }
    }
    else {
      current.words.push(tok.value)
      noteWord(tok)
    }
  }
  flush()
  return events
}

/** 引用符内に残った `$( … )`・バッククォートの中に cd / pushd / popd があれば、その断片を返す */
function findQuotedSubstitutionMoves(raw) {
  const found = []
  const moveRe = /(^|[\s;&|(])(cd|pushd|popd)([\s;&|)]|$)/
  for (const m of raw.matchAll(/\$\(([^)]*)\)?|`([^`]*)`?/g)) {
    if (moveRe.test(m[1] ?? m[2] ?? '')) found.push(m[0])
  }
  return found
}

/**
 * ヒアドキュメント除去済みのシェルコマンドをサブコマンド単位（&&, ||, ;, |, &, 改行区切り）に分解する。
 * 各サブコマンドは `{ words: string[], redirects: string[] }` を持つ。
 * @param {string} command
 */
export function parseSubcommands(command) {
  return parseCommandStream(command)
    .filter(e => e.type === 'cmd')
    .map(e => ({ words: e.words, redirects: e.redirects }))
}

/** コマンドの先頭に置ける予約語・`{`・`!`（`time` のオプション付き）を読み飛ばす */
const LEADING_RESERVED = new Set(['{', '!', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until'])
function skipLeadingReserved(words) {
  let i = 0
  while (i < words.length && LEADING_RESERVED.has(words[i])) {
    const w = words[i++]
    if (w === 'time') {
      while (i < words.length && words[i].startsWith('-')) i++
    }
  }
  return i === 0 ? words : words.slice(i)
}

/** 先頭の環境変数代入・ラッパー（env / command / sudo）をスキップして実コマンドと引数を返す */
function unwrapCommand(inputWords) {
  const words = skipLeadingReserved(inputWords)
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

/** インラインスクリプト（python -c / node -e 等）の本文に書き込み系の記述があれば、引用符内の文字列（パス候補）を返す */
function inlineScriptCandidates(args) {
  const scripts = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' || args[i] === '-e') {
      if (i + 1 < args.length) scripts.push(args[++i])
    }
  }
  if (scripts.length === 0) return []
  const joined = scripts.join('\n')
  if (!/(write|open\(|writeFile|appendFile|unlink|rmSync|rename|copyFile|chmod|inplace)/i.test(joined)) {
    return []
  }
  const candidates = new Set()
  for (const m of joined.matchAll(/['"]([^'"\n]+)['"]/g)) candidates.add(m[1])
  return [...candidates]
}

function isAbsolutePath(p) {
  return p.startsWith('/')
}

/** 絶対パスをリポジトリのルートからの相対パスにする（ルート自身は ''、ルートの外は null） */
function absToRel(abs, projectRoot) {
  const { rootP, rootL } = rootForms(projectRoot)
  const norm = path.posix.normalize(abs)
  const trimmed = norm.length > 1 ? norm.replace(/\/+$/, '') : norm
  for (const root of [rootP, rootL]) {
    if (trimmed === root) return ''
    const prefix = root.endsWith('/') ? root : `${root}/`
    if (norm.startsWith(prefix)) return norm.slice(prefix.length)
  }
  return null
}

/** 判定用の作業ディレクトリ候補を正準化する（リポジトリ内に解決できるなら物理パス形に揃える） */
function canonAbs(abs, projectRoot) {
  const norm = path.posix.normalize(abs)
  if (absToRel(norm, projectRoot) !== null) return norm
  try {
    const real = fs.realpathSync(norm)
    if (absToRel(real, projectRoot) !== null) return real
  }
  catch {}
  return norm
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory()
  }
  catch {
    return false
  }
}

/** 先頭の環境変数代入・builtin / command を飛ばして cd / pushd / popd を検出する */
function detectMove(inputWords) {
  const words = skipLeadingReserved(inputWords)
  let i = 0
  while (i < words.length) {
    const w = words[i]
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || w === 'builtin') {
      i++
      continue
    }
    if (w === 'command') {
      i++
      while (i < words.length && words[i].startsWith('-')) i++
      continue
    }
    break
  }
  const name = words[i]
  if (name === 'cd' || name === 'pushd' || name === 'popd') {
    return { name, args: words.slice(i + 1), desc: words.slice(i).join(' ') }
  }
  return null
}

/**
 * cd の行き先を 1 つの作業ディレクトリ（cwd）から解決する。
 * @returns {{ kind: 'unresolvable' } | { kind: 'ok', absolute: boolean, resolve: (cwd: string) => string }}
 */
function parseCd(args, home) {
  let rest = [...args]
  let afterDashDash = false
  while (rest.length > 0 && (rest[0] === '-L' || rest[0] === '-P' || (rest[0] === '--' && !afterDashDash))) {
    if (rest[0] === '--') afterDashDash = true
    rest.shift()
    if (afterDashDash) break
  }
  if (rest.length > 1) return { kind: 'unresolvable' }
  if (rest.length === 0) {
    return home ? { kind: 'ok', absolute: true, resolve: () => path.posix.normalize(home) } : { kind: 'unresolvable' }
  }
  const p = rest[0]
  if (p === '-') return { kind: 'unresolvable' }
  if (p.startsWith('-') && !afterDashDash) return { kind: 'unresolvable' }
  if (/[$`*?[]/.test(p)) return { kind: 'unresolvable' }
  if (p === '~' || p.startsWith('~/')) {
    if (!home) return { kind: 'unresolvable' }
    return { kind: 'ok', absolute: true, resolve: () => path.posix.resolve(home, p === '~' ? '.' : p.slice(2)) }
  }
  if (p.startsWith('~')) return { kind: 'unresolvable' }
  if (p.startsWith('/')) return { kind: 'ok', absolute: true, resolve: () => path.posix.resolve(p) }
  if (p === '') return { kind: 'ok', absolute: false, resolve: cwd => cwd }
  return { kind: 'ok', absolute: false, resolve: cwd => path.posix.resolve(cwd, p) }
}

/** サブコマンドから書き込みの対象を、判定の順（リダイレクト先 → コマンドの引数）に集める */
function collectWriteTargets(sub, config) {
  const targets = []
  for (const dest of sub.redirects) targets.push({ raw: dest })

  const { name, args } = unwrapCommand(sub.words)
  if (!name) return targets

  if (name === 'git') {
    let i = 0
    while (i < args.length && args[i].startsWith('-')) {
      if (args[i] === '-C' || args[i] === '-c') i += 2
      else i++
    }
    if (args[i] === 'rm') {
      const rmArgs = args.slice(i + 1)
      if (!rmArgs.includes('--cached')) {
        for (const a of rmArgs) {
          if (a.startsWith('-')) continue
          targets.push({ raw: a, ancestors: true })
        }
      }
    }
    return targets
  }

  if (name === 'rm' || name === 'truncate' || name === 'touch' || name === 'tee') {
    for (const a of args) {
      if (a === '--' || a.startsWith('-')) continue
      targets.push({ raw: a, ancestors: name === 'rm' })
    }
    return targets
  }

  if (name === 'chmod' || name === 'chown') {
    const positionals = args.filter(a => a !== '--' && !a.startsWith('-'))
    for (const a of positionals.slice(1)) targets.push({ raw: a })
    return targets
  }

  if (name === 'cp' || name === 'mv' || name === 'ln' || name === 'install') {
    const list = name === 'mv'
      ? args.filter(a => a !== '--' && !a.startsWith('-'))
      : extractDestinationArgs(args)
    for (const a of list) targets.push({ raw: a, ancestors: name === 'mv' })
    return targets
  }

  if (name === 'sed') {
    for (const a of extractSedInplaceTargets(args)) targets.push({ raw: a })
    return targets
  }

  if (name === 'node' || name === 'python' || name === 'python3' || name === 'perl' || name === 'ruby') {
    for (const cand of inlineScriptCandidates(args)) targets.push({ raw: cand, inline: true })
  }
  return targets
}

/**
 * シェルコマンド全体が sfk 管理ファイルを変更・削除しようとしているか判定する。
 * `cd` で移った先の作業ディレクトリを持ち回って相対パスを解決する（#51）。
 * @param {string} command
 * @param {ReturnType<typeof loadProtectionConfig>} config
 * @param {{ cwd?: string, home?: string }} [options] cwd: 始まりの作業ディレクトリ（既定は SFK_HOOK_CWD、無ければリポジトリのルート）、home: `cd ~` の行き先（既定は HOME）
 * @returns {{ decision: 'allow' } | { decision: 'deny', reason: string }}
 */
export function judgeCommand(command, config, options = {}) {
  if (!command || config.protectedPaths.length === 0) return { decision: 'allow' }

  const root = config.projectRoot
  const home = options.home ?? process.env.HOME
  const startRaw = options.cwd ?? process.env.SFK_HOOK_CWD
  let startCwd = root
  if (startRaw && isAbsolutePath(startRaw)) {
    let resolved = path.posix.normalize(startRaw)
    try {
      resolved = fs.realpathSync(resolved)
    }
    catch {}
    startCwd = canonAbs(resolved, root)
  }
  else {
    try {
      startCwd = fs.realpathSync(root)
    }
    catch {}
  }

  const denyMsg = (target, matched) => ({
    decision: 'deny',
    reason: `[sfk] シェルコマンドによる ${target}（保護対象: ${matched}）への書き込み・変更は禁止されています。プロジェクト設定を変更する場合は .sfk/config.json またはルート CLAUDE.md を編集してください（例外許可は .sfk/config.json の policy.protectedPathsAllow に追記）。`,
  })
  const denyUnknownCwd = (descs, target) => ({
    decision: 'deny',
    reason: `[sfk] シェルコマンドの作業ディレクトリを決められませんでした（${descs.join('、')}）。その後の相対パス ${target} への書き込みは保護対象かどうか判定できないため禁止しています。cd を使わず、リポジトリのルートからの相対パスか絶対パスで書き直してください。`,
  })

  const newState = () => ({ cwds: [startCwd], unknown: false, descs: [], capped: false })
  const cloneState = st => ({ cwds: [...st.cwds], unknown: st.unknown, descs: [...st.descs], capped: st.capped })
  let state = newState()
  /** @type {{ subst: boolean, saved: ReturnType<typeof newState>, moved: boolean, descs: string[] }[]} */
  const frames = []

  const markUnresolved = (descs) => {
    state.unknown = true
    state.descs.push(...descs)
    for (const f of frames) {
      if (f.subst) {
        f.moved = true
        f.descs.push(...descs)
      }
    }
  }

  const checkTargets = (sub) => {
    for (const t of collectWriteTargets(sub, config)) {
      const raw = t.raw
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('-')) continue
      const opts = { includeAncestors: t.ancestors === true }
      if (isAbsolutePath(trimmed)) {
        const hit = findProtectedMatch(raw, config, opts)
        if (hit !== null) return denyMsg(raw, hit)
        continue
      }
      if (state.unknown) {
        return denyUnknownCwd(state.descs, raw)
      }
      for (const cwd of state.cwds) {
        const rel = normalizeToRelative(path.posix.join(cwd, trimmed), root)
        if (!rel) continue
        const hit = findProtectedMatchRel(rel, config, opts)
        if (hit === null) continue
        const atRoot = absToRel(cwd, root) === ''
        return denyMsg(atRoot ? raw : `${raw}（${rel}）`, hit)
      }
    }
    return null
  }

  const applyMove = (move, prevOp, nextOp, hasSubst) => {
    if (move.name !== 'cd') {
      markUnresolved([move.desc])
      return
    }
    // 引用符なしの $( … )・バッククォートが引数に含まれる cd は行き先が決められない
    const parsed = hasSubst ? { kind: 'unresolvable' } : parseCd(move.args, home)
    if (parsed.kind === 'unresolvable') {
      markUnresolved([move.desc])
      return
    }
    const chained = nextOp === '&&' && prevOp !== '|'
    // 候補が上限を超えたあとは、相対パスの cd の解決を打ち切る（絶対パスの cd は 1 回の解決で済む）
    if (state.capped && !parsed.absolute) return
    const next = new Set()
    let uncertain = false
    const absDest = parsed.absolute ? canonAbs(parsed.resolve(state.cwds[0]), root) : null
    const absIsDir = parsed.absolute ? isDirectory(absDest) : false
    for (const cwd of state.cwds) {
      const dest = absDest ?? canonAbs(parsed.resolve(cwd), root)
      next.add(dest)
      if (!chained || !(parsed.absolute ? absIsDir : isDirectory(dest))) {
        uncertain = true
        next.add(cwd)
      }
    }
    if (next.size > 256) {
      state.capped = true
      markUnresolved([`${move.desc}（作業ディレクトリの候補が多すぎます）`])
      return
    }
    state.capped = false
    state.cwds = [...next]
    if (parsed.absolute && !uncertain) {
      state.unknown = false
      state.descs = []
    }
  }

  const events = parseCommandStream(command)
  for (let k = 0; k < events.length; k++) {
    const e = events[k]
    if (e.type === 'open') {
      frames.push({ subst: e.subst, saved: cloneState(state), moved: false, descs: [] })
    }
    else if (e.type === 'close') {
      const f = frames.pop()
      if (!f) continue
      if (e.uncertain && !f.subst) {
        // 対応が確かでない `)`: 状態を戻さず、戻した場合の候補と戻さない場合の候補の両方を持つ
        const merged = cloneState(f.saved)
        for (const c of state.cwds) if (!merged.cwds.includes(c)) merged.cwds.push(c)
        merged.unknown = merged.unknown || state.unknown
        for (const d of state.descs) if (!merged.descs.includes(d)) merged.descs.push(d)
        state = merged
        continue
      }
      state = f.saved
      if (f.subst && f.moved) {
        state.unknown = true
        state.descs.push(...f.descs)
      }
    }
    else if (e.type === 'cmd') {
      if (e.substMoves.length > 0) markUnresolved(e.substMoves)
      const denied = checkTargets(e)
      if (denied) return denied
      const move = detectMove(e.words)
      if (move) {
        if (frames.some(f => f.subst)) {
          markUnresolved([move.desc])
        }
        else {
          const prevOp = events[k - 1]?.type === 'op' ? events[k - 1].value : null
          const nextOp = events[k + 1]?.type === 'op' ? events[k + 1].value : null
          applyMove(move, prevOp, nextOp, e.hasSubst)
        }
      }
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
