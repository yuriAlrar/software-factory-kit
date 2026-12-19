#!/usr/bin/env node
/**
 * `.sfk/config.json` の中身が PJ と合っているかを診断する（#4）。
 *
 * - R1: `git.defaultBaseBranch`・`git.releaseBranches` が origin にあるか
 * - R2: `commands.*` の `npm run <x>`（`npm test` を含む）が package.json の scripts にあるか
 * - R3: `commands.testWatchPaths` が実在するか
 * - R4: `wiki.enabled` が true のとき、GitHub 側で Wiki が有効か（`gh repo view`）
 * - R5: `commands.*` の先頭のコマンドが見つかるか（`command -v`）
 * - R6: `project.docsDir` が実在するか
 * - R7: 既知のキーの値の型が期待と合っているか
 * - R8: 確かめられない項目は INFO で飛ばす（フェイルオープン。NG は出さない）
 *
 * 出力は 1 行 1 件の `<LEVEL>\t<メッセージ>`（LEVEL は OK / WARN / INFO）。
 * config.json が無い・壊れているときは何も出さない（構文は bin/sfk の doctor が見る）。
 *
 * 外部依存ゼロ（Node.js 標準モジュールのみ）。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONFIG_REL_PATH, parseRemoteUrl, resolveProjectRoot } from './config.mjs'

/** @typedef {{ level: 'OK' | 'WARN' | 'INFO', message: string, code: string }} Finding */

/** 中身を確かめるコマンドのキー（testWatchPaths 以外の commands.*） */
export const COMMAND_KEYS = ['test', 'testChanged', 'lint', 'typecheck', 'preCommitTest']

/**
 * 既知のキーの期待する型（docs/config-reference.md の表と同じ）。
 * 型の名前: string / boolean / number / object / string[] / object[] / (string|object)[]
 */
export const CONFIG_SCHEMA = Object.freeze({
  'kit': 'object',
  'kit.repo': 'string',
  'kit.ref': 'string',
  'kit.feedbackRepo': 'string',
  'kit.autoSync': 'boolean',
  'kit.autoUpgradeTemplates': 'boolean',
  'kit.desktopNotify': 'boolean',
  'kit.syncIntervalSeconds': 'number',
  'project': 'object',
  'project.name': 'string',
  'project.docsDir': 'string',
  'project.specsDir': 'string',
  'git': 'object',
  'git.branchFrom': 'string',
  'git.defaultBaseBranch': 'string',
  'git.releaseBranches': 'string[]',
  'git.issueBranch': 'string',
  'git.prReviewers': 'string[]',
  'git.trailers': 'object',
  'git.trailers.noIssue': 'string',
  'git.trailers.specUnchanged': 'string',
  'commands': 'object',
  'commands.test': 'string',
  'commands.testChanged': 'string',
  'commands.lint': 'string',
  'commands.typecheck': 'string',
  'commands.preCommitTest': 'string',
  'commands.testWatchPaths': 'string[]',
  'worktree': 'object',
  'worktree.include': 'string[]',
  'policy': 'object',
  'policy.maintainedSpecs': 'string[]',
  'policy.cochangeRules': 'object[]',
  'policy.retiredPaths': 'object[]',
  'policy.protectedPaths': 'string[]',
  'policy.protectedPathsAllow': 'string[]',
  'policy.customCommitChecks': '(string|object)[]',
  'policy.customPrChecks': '(string|object)[]',
  'wiki': 'object',
  'wiki.enabled': 'boolean',
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 値の型の名前（表示用） */
function typeName(value) {
  if (Array.isArray(value)) return 'array'
  if (value === null) return 'null'
  return typeof value
}

/**
 * 値が期待する型に合うか。
 * @param {unknown} value
 * @param {string} expected
 */
export function matchesType(value, expected) {
  switch (expected) {
    case 'string': return typeof value === 'string'
    case 'boolean': return typeof value === 'boolean'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'object': return isPlainObject(value)
    case 'string[]': return Array.isArray(value) && value.every(v => typeof v === 'string')
    case 'object[]': return Array.isArray(value) && value.every(isPlainObject)
    case '(string|object)[]': return Array.isArray(value) && value.every(v => typeof v === 'string' || isPlainObject(v))
    default: return true
  }
}

/** ドット区切りのキーで値を取る。途中が object でなければ undefined */
function getPath(obj, dotted) {
  let cur = obj
  for (const key of dotted.split('.')) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, key)) return undefined
    cur = cur[key]
  }
  return cur
}

/**
 * R7: 既知のキーの型の食い違いを返す。キーが無い・null は見ない（既定値で補われる）。
 * @param {Record<string, unknown>} raw
 * @returns {{ key: string, expected: string, actual: string }[]}
 */
export function findTypeMismatches(raw) {
  const mismatches = []
  for (const [key, expected] of Object.entries(CONFIG_SCHEMA)) {
    const value = getPath(raw, key)
    if (value === undefined || value === null) continue
    if (!matchesType(value, expected)) mismatches.push({ key, expected, actual: typeName(value) })
  }
  return mismatches
}

/**
 * 語が自前では読めない（シェルの展開や構文に頼る）か。
 * `~`・`$`・バッククォートを含む語、先頭の `(`・`{`、末尾の `)`・`}`、閉じない引用符（空白を含む引用など）。
 * 読めない語は確かめず INFO に倒す（R8。誤った WARN を出さない）。
 */
function isOpaqueWord(word) {
  if (/[$`]/.test(word) || word.startsWith('~')) return true
  if (/^[({]/.test(word) || /[)}]$/.test(word)) return true
  const singles = (word.match(/'/g) || []).length
  const doubles = (word.match(/"/g) || []).length
  return singles % 2 !== 0 || doubles % 2 !== 0
}

/**
 * コマンド文字列をシェルの区切り（`&&`・`||`・`;`・`|`・改行）で分け、各区切りを語に分ける。
 * 語は `{ text, opaque }`。text は引用符を外したもの、opaque は自前で読めない語（isOpaqueWord）。
 * 区切りの先頭のサブシェル・グループの開き（`(cd` の `(`、単独の `(`・`{`）は外して中のコマンドを読む。
 * sfk が確かめたい `npm run <x>` と先頭のコマンドを取り出せればよい簡易な分割で、読めないものは opaque に倒す。
 * @param {string} command
 * @returns {Array<Array<{ text: string, opaque: boolean }>>}
 */
export function splitCommand(command) {
  return String(command)
    .split(/&&|\|\||[;|\n]/)
    .map((seg) => {
      const words = seg.trim().split(/\s+/).filter(Boolean)
      while (words.length > 0 && /^[({]+$/.test(words[0])) words.shift()
      if (words.length > 0) words[0] = words[0].replace(/^\(+/, '')
      if (words.length > 0 && words[0] === '') words.shift()
      return words.map(word => ({
        text: word.replace(/^(['"])(.*)\1$/, '$2'),
        opaque: isOpaqueWord(word),
      }))
    })
    .filter(tokens => tokens.length > 0)
}

/** 先頭の `VAR=value` を飛ばした語の並び（値が読めない代入も代入として飛ばす） */
function withoutAssignments(tokens) {
  let i = 0
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i].text)) i++
  return tokens.slice(i)
}

/**
 * R5: コマンドの先頭のコマンド名（先頭の環境変数の代入は飛ばす）。
 * 読めれば `{ name }`、自前で読めない語（`~/…`・`$HOME/…` など）なら `{ unverifiable: true, word }`、無ければ null。
 * @param {string} command
 * @returns {{ name: string } | { unverifiable: true, word: string } | null}
 */
export function leadingCommand(command) {
  const first = splitCommand(command)[0]
  if (!first) return null
  const head = withoutAssignments(first)[0]
  if (!head) return null
  return head.opaque ? { unverifiable: true, word: head.text } : { name: head.text }
}

const NPM_OTHER_DIR_FLAGS = new Set(['--prefix', '-C', '-w', '--workspace'])

/**
 * R2: コマンドに含まれる npm スクリプトの呼び出し。
 * 戻り値の各要素は `{ script }`（確かめられる）か `{ unverifiable: 'otherDir' | 'opaque' }`
 * （別ディレクトリの package.json を使う / スクリプト名などを自前で読めない）。
 * @param {string} command
 * @returns {Array<{ script: string } | { unverifiable: 'otherDir' | 'opaque' }>}
 */
export function npmScriptRefs(command) {
  const refs = []
  let changedDir = false
  for (const raw of splitCommand(command)) {
    const tokens = withoutAssignments(raw)
    if (tokens.length === 0) continue
    // 読めない先頭のコマンドは cd かもしれないため、以降は別ディレクトリとみなす（WARN にしない側に倒す）
    if (tokens[0].opaque || tokens[0].text === 'cd' || tokens[0].text === 'pushd') {
      changedDir = true
      continue
    }
    if (tokens[0].text !== 'npm') continue
    const rest = tokens.slice(1)
    const otherDir = changedDir || rest.some(t => NPM_OTHER_DIR_FLAGS.has(t.text) || t.text === '--workspaces' || t.text === '-ws' || /^--(prefix|workspace)=/.test(t.text))
    // 値を取るオプション（--prefix <dir> など）の値をサブコマンドと取り違えない
    let sub = -1
    let opaque = false
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].opaque) {
        opaque = true
        break
      }
      if (NPM_OTHER_DIR_FLAGS.has(rest[i].text)) {
        i++
        continue
      }
      if (!rest[i].text.startsWith('-')) {
        sub = i
        break
      }
    }
    if (opaque) {
      refs.push({ unverifiable: otherDir ? 'otherDir' : 'opaque' })
      continue
    }
    if (sub === -1) continue
    let script = null
    if (rest[sub].text === 'run' || rest[sub].text === 'run-script') {
      const name = rest.slice(sub + 1).find(t => t.opaque || !t.text.startsWith('-'))
      if (name?.opaque) {
        refs.push({ unverifiable: otherDir ? 'otherDir' : 'opaque' })
        continue
      }
      script = name?.text ?? null
    }
    else if (rest[sub].text === 'test' || rest[sub].text === 't') {
      script = 'test'
    }
    if (script === null) continue
    refs.push(otherDir ? { unverifiable: 'otherDir' } : { script })
  }
  return refs
}

/** git フックから呼ばれても対象のリポジトリを見るよう、GIT_* を除いた環境 */
function cleanGitEnv(env) {
  const out = {}
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('GIT_')) out[key] = value
  }
  return out
}

/**
 * R1: 宛先・リリースブランチが origin にあるか。
 * 手元の追跡ブランチ（refs/remotes/origin/*）で確かめる（ネットワークに出ない）。
 */
function checkBranches(root, raw, env) {
  const git = raw.git
  const names = []
  const base = isPlainObject(git) ? git.defaultBaseBranch : undefined
  const releases = isPlainObject(git) ? git.releaseBranches : undefined
  // config に書かれた値だけを確かめる（書かれていないキーの既定値では警告しない）
  if (typeof base === 'string' && base !== '') names.push(base)
  if (Array.isArray(releases)) for (const r of releases) if (typeof r === 'string' && r !== '') names.push(r)
  const branches = [...new Set(names)]
  if (branches.length === 0) return []

  const run = args => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: cleanGitEnv(env) })
  const inside = run(['rev-parse', '--is-inside-work-tree'])
  if (inside.error || inside.status !== 0) {
    return [{ level: 'INFO', code: 'R1', message: 'git のリポジトリでないため、宛先・リリースブランチが origin にあるかを確かめませんでした' }]
  }
  if (run(['remote', 'get-url', 'origin']).status !== 0) {
    return [{ level: 'INFO', code: 'R1', message: 'origin が無いため、宛先・リリースブランチ（git.defaultBaseBranch・git.releaseBranches）が origin にあるかを確かめませんでした' }]
  }
  const refs = run(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/'])
  const known = new Set(String(refs.stdout || '').split('\n').filter(Boolean))
  if (refs.status !== 0 || known.size === 0) {
    return [{ level: 'INFO', code: 'R1', message: 'origin の追跡ブランチが手元に無いため、宛先・リリースブランチを確かめませんでした（git fetch origin のあとで確かめられます）' }]
  }
  const missing = branches.filter(b => !known.has(`refs/remotes/origin/${b}`))
  if (missing.length > 0) {
    return [{
      level: 'WARN',
      code: 'R1',
      message: `git.defaultBaseBranch・git.releaseBranches のブランチが origin にありません: ${missing.join(', ')}（.sfk/config.json を PJ のブランチに合わせてください。最新でなければ git fetch origin で確かめ直せます）`,
    }]
  }
  return [{ level: 'OK', code: 'R1', message: `宛先・リリースブランチは origin にあります（${branches.join(', ')}）` }]
}

/** R2: npm スクリプトの有無 */
function checkNpmScripts(root, commands) {
  const findings = []
  let pkg
  let pkgError = null
  const loadPkg = () => {
    if (pkg !== undefined || pkgError !== null) return
    const file = path.join(root, 'package.json')
    if (!fs.existsSync(file)) {
      pkgError = 'package.json がありません'
      return
    }
    try {
      pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
    }
    catch {
      pkgError = 'package.json の JSON が壊れています'
    }
  }
  const verified = []
  for (const key of COMMAND_KEYS) {
    const command = commands[key]
    if (typeof command !== 'string' || command.trim() === '') continue
    for (const ref of npmScriptRefs(command)) {
      if ('unverifiable' in ref) {
        const reason = ref.unverifiable === 'otherDir'
          ? '別のディレクトリの package.json を使う'
          : 'npm スクリプトの名前がシェルの展開（~・$・バッククォート）や括弧・引用符に頼っていて読めない'
        findings.push({ level: 'INFO', code: 'R2', message: `commands.${key} は${reason}ため、npm スクリプトの有無を確かめませんでした（${command}）` })
        continue
      }
      loadPkg()
      if (pkgError !== null) {
        findings.push({ level: 'WARN', code: 'R2', message: `commands.${key} が npm スクリプト ${ref.script} を呼びますが、${pkgError}（${command}）` })
        continue
      }
      const scripts = isPlainObject(pkg?.scripts) ? pkg.scripts : {}
      if (Object.prototype.hasOwnProperty.call(scripts, ref.script)) verified.push(`${key}: ${ref.script}`)
      else findings.push({ level: 'WARN', code: 'R2', message: `commands.${key} の npm スクリプト ${ref.script} が package.json の scripts にありません（${command}）` })
    }
  }
  if (verified.length > 0 && !findings.some(f => f.level === 'WARN')) {
    findings.push({ level: 'OK', code: 'R2', message: `commands.* の npm スクリプトは package.json にあります（${verified.join(', ')}）` })
  }
  return findings
}

/** R5: 先頭のコマンドが見つかるか */
function checkLeadingCommands(root, commands, env) {
  const findings = []
  const found = []
  const cache = new Map()
  for (const key of COMMAND_KEYS) {
    const command = commands[key]
    if (typeof command !== 'string' || command.trim() === '') continue
    const head = leadingCommand(command)
    if (head === null) continue
    if ('unverifiable' in head) {
      findings.push({ level: 'INFO', code: 'R5', message: `commands.${key} の先頭のコマンド ${head.word} はシェルの展開（~・$・バッククォート）や括弧・引用符に頼っていて読めないため、見つかるかを確かめませんでした（${command}）` })
      continue
    }
    const name = head.name
    if (!cache.has(name)) {
      const r = spawnSync('sh', ['-c', 'command -v "$1" >/dev/null 2>&1', 'sh', name], { cwd: root, env: cleanGitEnv(env) })
      cache.set(name, r.error ? null : r.status === 0)
    }
    const ok = cache.get(name)
    if (ok === null) {
      findings.push({ level: 'INFO', code: 'R5', message: `sh を起動できないため、commands.${key} のコマンドが見つかるかを確かめませんでした` })
    }
    else if (ok) {
      found.push(`${key}: ${name}`)
    }
    else {
      findings.push({ level: 'WARN', code: 'R5', message: `commands.${key} のコマンド ${name} が見つかりません（command -v。${command}）` })
    }
  }
  if (found.length > 0 && !findings.some(f => f.level === 'WARN')) {
    findings.push({ level: 'OK', code: 'R5', message: `commands.* のコマンドは見つかります（${found.join(', ')}）` })
  }
  return findings
}

/** R3: testWatchPaths の実在 */
function checkWatchPaths(root, watchPaths) {
  if (!Array.isArray(watchPaths)) return []
  const findings = []
  const present = []
  const missing = []
  for (const entry of watchPaths) {
    if (typeof entry !== 'string' || entry.trim() === '') continue
    if (/[*?[]/.test(entry) || entry.startsWith(':')) {
      findings.push({ level: 'INFO', code: 'R3', message: `commands.testWatchPaths の ${entry} はパターンのため、実在を確かめませんでした` })
      continue
    }
    const rel = entry.trim().replace(/^\.\//, '').replace(/\/+$/, '')
    if (fs.existsSync(path.resolve(root, rel === '' ? '.' : rel))) present.push(entry)
    else missing.push(entry)
  }
  if (missing.length > 0) {
    findings.push({ level: 'WARN', code: 'R3', message: `commands.testWatchPaths に実在しないパスがあります: ${missing.join(', ')}（pre-commit のテストを流すかの判定が実際のソースに当たりません）` })
  }
  else if (present.length > 0) {
    findings.push({ level: 'OK', code: 'R3', message: `commands.testWatchPaths は実在します（${present.length} 件）` })
  }
  return findings
}

/** R6: docsDir の実在 */
function checkDocsDir(root, raw) {
  // config に書かれた値だけを確かめる（書かれていない・型が違うときは見ない）
  const value = getPath(raw, 'project.docsDir')
  if (typeof value !== 'string' || value.trim() === '') return []
  const docsDir = value.trim().replace(/\/+$/, '')
  let isDir = false
  try {
    isDir = fs.statSync(path.resolve(root, docsDir)).isDirectory()
  }
  catch {
    isDir = false
  }
  if (isDir) return [{ level: 'OK', code: 'R6', message: `project.docsDir は実在します（${docsDir}）` }]
  return [{ level: 'WARN', code: 'R6', message: `project.docsDir のディレクトリがありません（${docsDir}）。.sfk/config.json を PJ のドキュメントの置き場に合わせてください` }]
}

/**
 * remote の URL から `gh repo view` に渡すリポジトリ名を決める。読めなければ null。
 * github.com（またはホストを決められない URL）は `owner/repo`、それ以外のホスト（GitHub Enterprise など）は
 * `host/owner/repo` にする（gh が github.com の同名リポジトリを見ないように）。
 * @param {string | null | undefined} remoteUrl
 */
export function ghRepoArgOf(remoteUrl) {
  const parsed = parseRemoteUrl(remoteUrl)
  if (!parsed) return null
  const name = `${parsed.owner}/${parsed.repo}`
  return parsed.host && parsed.host !== 'github.com' ? `${parsed.host}/${name}` : name
}

/** R4: GitHub 側で Wiki が有効か */
function checkWiki(root, raw, env) {
  const enabled = getPath(raw, 'wiki.enabled')
  if (enabled !== undefined && enabled !== null && enabled !== true) return []
  const skip = reason => [{ level: 'INFO', code: 'R4', message: `${reason}ため、GitHub 側で Wiki が有効か（wiki.enabled）を確かめませんでした` }]
  if (env.SFK_OFFLINE === '1') return skip('SFK_OFFLINE=1 の')
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', env: cleanGitEnv(env) })
  if (remote.error || remote.status !== 0) return skip('origin が無い')
  // フォーク構成や GitHub Enterprise で gh が別のリポジトリを選ばないよう、origin の（ホスト付きの）owner/repo を明示する
  const repo = ghRepoArgOf(remote.stdout)
  if (repo === null) return skip('origin の URL から owner/repo を読めない')
  const r = spawnSync('gh', ['repo', 'view', repo, '--json', 'hasWikiEnabled', '--jq', '.hasWikiEnabled'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanGitEnv(env), GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
    timeout: 15000,
  })
  if (r.error && r.error.code === 'ENOENT') return skip('gh が見つからない')
  if (r.error || r.status !== 0) return skip('gh repo view が失敗した（未認証・ネットワーク不通など）')
  const answer = String(r.stdout || '').trim()
  if (answer === 'true') return [{ level: 'OK', code: 'R4', message: 'GitHub 側で Wiki が有効です（wiki.enabled: true）' }]
  if (answer === 'false') {
    return [{ level: 'WARN', code: 'R4', message: 'wiki.enabled が true ですが、GitHub 側で Wiki が無効です（レビューのナレッジの読み書きが失敗します）。リポジトリの設定で Wiki を有効にするか、.sfk/config.json の wiki.enabled を false にしてください' }]
  }
  return skip('gh repo view の答えを読めなかった')
}

/**
 * 診断を実行して所見の一覧を返す。
 * @param {string} [projectRoot]
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {Finding[]}
 */
export function diagnoseConfig(projectRoot, { env = process.env } = {}) {
  const root = resolveProjectRoot(projectRoot)
  const file = path.join(root, CONFIG_REL_PATH)
  if (!fs.existsSync(file)) return []
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return []
  }
  if (!isPlainObject(raw)) {
    return [{ level: 'WARN', code: 'R7', message: `.sfk/config.json の最上位がオブジェクトではありません（${typeName(raw)}）。設定はすべて既定値になります` }]
  }

  const findings = []

  const mismatches = findTypeMismatches(raw)
  if (mismatches.length > 0) {
    findings.push({
      level: 'WARN',
      code: 'R7',
      message: `.sfk/config.json に型の違うキーがあります（その設定は効きません）: ${mismatches.map(m => `${m.key}（${m.expected} のはずが ${m.actual}）`).join(', ')}`,
    })
  }
  else {
    findings.push({ level: 'OK', code: 'R7', message: '.sfk/config.json の既知のキーの型は合っています' })
  }

  findings.push(...checkBranches(root, raw, env))
  const commands = isPlainObject(raw.commands) ? raw.commands : {}
  findings.push(...checkNpmScripts(root, commands))
  findings.push(...checkLeadingCommands(root, commands, env))
  findings.push(...checkWatchPaths(root, commands.testWatchPaths))
  findings.push(...checkDocsDir(root, raw))
  findings.push(...checkWiki(root, raw, env))
  return findings
}

function main() {
  let findings = []
  try {
    findings = diagnoseConfig()
  }
  catch (error) {
    // フェイルオープン: 診断自体の失敗で開発を止めない。ただし無言で消さない
    const reason = error instanceof Error ? error.message : String(error)
    process.stdout.write(`INFO\t.sfk/config.json の中身の診断に失敗しました: ${reason}\n`)
    return 0
  }
  for (const f of findings) process.stdout.write(`${f.level}\t${f.message.replace(/[\t\n]/g, ' ')}\n`)
  return 0
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main()
}
