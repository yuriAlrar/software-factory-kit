#!/usr/bin/env node
/**
 * 各プロジェクトのレビューのナレッジ（GitHub の Wiki）を読み書きする。
 * Wiki はブランチの無い別の git リポジトリ（<リポジトリ>.wiki.git）。
 * 手元の写しは OS の一時フォルダ（環境変数 REVIEW_KNOWLEDGE_DIR で変更可）にプロジェクトごとに置く。
 *
 *   node scripts/review-knowledge.mjs pull            写しを最新にする（無ければ clone、壊れていれば clone し直す）。読む前に必ず流す
 *   node scripts/review-knowledge.mjs path            写しの場所を出す
 *   node scripts/review-knowledge.mjs item <ID>...    観点のページから `### <ID>` の項目だけを抜き出して出す（索引で選んだ項目を読む）
 *   node scripts/review-knowledge.mjs push "<理由>"   直したページを Wiki に入れる（目次を作り直してから push）
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, parseRemoteUrl, resolveProjectRoot } from './config.mjs'

/** 観点（ページの並び順） */
export const SECTIONS = [
  { key: 'project-rules', title: 'このプロジェクトの規則', prefix: 'PR' },
  { key: 'general', title: '一般的なコーディング規則', prefix: 'GN' },
  { key: 'testing', title: 'テストコード', prefix: 'TS' },
  { key: 'security', title: 'セキュリティ', prefix: 'SC' },
  { key: 'performance', title: 'パフォーマンス', prefix: 'PF' },
]

export const TOP_PAGE = 'Review-knowledge'
export const GUIDE_PAGE = 'Review-knowledge-guide'
export const HISTORY_PAGE = 'Review-knowledge-history'
/** スクリプトが作るページ（手で直さない） */
export const GENERATED_FILES = [`${TOP_PAGE}.md`, '_Sidebar.md']

export const sectionPage = key => `Review-knowledge-${key}`

/**
 * Git リモート URL からローカルキャッシュディレクトリ用の安全なスラッグを生成する。
 * @param {string | null} remoteUrl
 * @param {string} fallbackName
 */
export function repoSlugOf(remoteUrl, fallbackName = 'project') {
  const parsed = parseRemoteUrl(remoteUrl)
  if (parsed) return `${parsed.owner}/${parsed.repo}`.replace(/[^A-Za-z0-9._-]+/g, '-')
  return fallbackName.replace(/[^A-Za-z0-9._-]+/g, '-') || 'project'
}

/** プロジェクトごとの Wiki ローカルキャッシュパスを解決する */
export function resolveLocalDir(root = resolveProjectRoot()) {
  // 末尾の / などを落として正規化する（"link/" だとリンクをたどってしまい、移す先も写しの中を指すため。#130）
  if (process.env.REVIEW_KNOWLEDGE_DIR) return path.resolve(process.env.REVIEW_KNOWLEDGE_DIR)
  const result = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' })
  const url = result.status === 0 ? result.stdout.trim() : null
  const slug = repoSlugOf(url, path.basename(root))
  return path.join(os.tmpdir(), `sfk-${slug}-review-knowledge`)
}

/**
 * 観点のページから項目を読む。`### <ID>` の見出しと、その次の空でない行（太字の見出し文）。
 * @param {string} text
 * @returns {{ id: string, title: string }[]}
 */
export function parseItems(text) {
  const lines = text.split('\n')
  const items = []
  for (let index = 0; index < lines.length; index++) {
    const heading = /^###\s+([A-Z]{2}-\d{3})\s*$/.exec(lines[index])
    if (!heading) continue
    const next = lines.slice(index + 1).find(line => line.trim() !== '') ?? ''
    const title = /^\*\*(.+)\*\*\s*$/.exec(next.trim())?.[1] ?? ''
    items.push({ id: heading[1], title })
  }
  return items
}

/** ID の表記をそろえる（`gn-001` → `GN-001`） */
export const normalizeId = id => String(id).trim().toUpperCase()

/**
 * 観点のページから 1 項目を抜き出す。`### <ID>` の行から、次の `#`〜`###` の見出しの手前まで。
 * コードブロック（``` か ~~~。開いたときと同じ記号で同じ長さ以上の行で閉じる）の中の `#` 行は見出しとみなさない。
 * `####` 以下の小見出しは項目に含める。見出しの ID は索引（parseItems）と同じく大文字のものだけを項目とみなす。
 * @param {string} text
 * @param {string} id
 * @returns {string | null} 見つからなければ null
 */
export function extractItem(text, id) {
  const wanted = normalizeId(id)
  const lines = text.split('\n')
  let start = -1
  /** 開いているコードブロックの記号（``` か ~~~ の並び）。閉じていれば null */
  let fence = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === null && marker) {
      fence = marker
      continue
    }
    if (fence !== null) {
      // 開いたときと同じ記号で、長さが同じか長く、後ろに何も続かない行だけが閉じる
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && /^\s*[`~]+\s*$/.test(line)) fence = null
      continue
    }
    if (!/^#{1,3}\s/.test(line)) continue
    if (start >= 0) return lines.slice(start, index).join('\n').trimEnd()
    // 見出しの ID は parseItems（索引）と同じく大文字だけを項目とみなす（引数の ID は大文字・小文字を問わない）
    const heading = /^###\s+([A-Z]{2}-\d{3})\s*$/.exec(line)
    if (heading && heading[1] === wanted) start = index
  }
  return start >= 0 ? lines.slice(start).join('\n').trimEnd() : null
}

/**
 * 写しの観点のページから、指定した ID の項目を指定した順に抜き出す（同じ ID は 1 回だけ）。
 * @param {string} dir
 * @param {string[]} ids
 * @returns {{ found: { id: string, text: string }[], missing: string[] }}
 */
export function extractItems(dir, ids) {
  const pages = SECTIONS.map((section) => {
    const file = path.join(dir, `${sectionPage(section.key)}.md`)
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  })
  const found = []
  const missing = []
  for (const id of [...new Set(ids.map(normalizeId))]) {
    const text = pages.map(page => extractItem(page, id)).find(item => item !== null)
    if (text === undefined) missing.push(id)
    else found.push({ id, text })
  }
  return { found, missing }
}

/** 項目へのリンク（Wiki のページ名とアンカー。`### PR-001` のアンカーは `#pr-001`） */
export const itemLink = (sectionKey, id) => `${sectionPage(sectionKey)}#${id.toLowerCase()}`

/**
 * 目次（観点 → 項目の 2 段の入れ子のリスト）。
 * @param {{ key: string, title: string, items: { id: string, title: string }[] }[]} sections
 * @param {{ withTitles?: boolean }} [options]
 */
export function buildToc(sections, { withTitles = true } = {}) {
  const lines = []
  for (const section of sections) {
    lines.push(`- [${section.title}](${sectionPage(section.key)})（${section.items.length} 項目）`)
    for (const item of section.items) {
      const title = withTitles ? item.title : shorten(item.title.replaceAll('`', ''), 28)
      lines.push(`  - [${item.id}](${itemLink(section.key, item.id)})${title ? ` ${escapeLinkText(title)}` : ''}`)
    }
  }
  return lines.join('\n')
}

function shorten(text, max) {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`
}

function escapeLinkText(text) {
  return text.replace(/([[\]])/g, '\\$1')
}

/** トップのページ（全てスクリプトが作る） */
export function buildTopPage(sections) {
  const total = sections.reduce((sum, section) => sum + section.items.length, 0)
  return [
    '# レビューのナレッジ',
    '',
    '<!-- このページと _Sidebar は sfk（.sfk/sfk wiki push）が作る。手で直さない。 -->',
    '',
    `コードレビューで見つけた観点。レビュー担当（\`.claude/agents/code-reviewer.md\`）が足し・直し・統合・廃止する。目的・読み方・書き方・見直しの決まりは [Review-knowledge-guide](${GUIDE_PAGE})、統合・廃止の記録は [Review-knowledge-history](${HISTORY_PAGE})。`,
    '',
    `## 目次（${total} 項目）`,
    '',
    buildToc(sections),
    '',
  ].join('\n')
}

/** サイドバー（全てスクリプトが作る） */
export function buildSidebar(sections) {
  return [
    `**[レビューのナレッジ](${TOP_PAGE})**`,
    '',
    `- [書き方・見直しの決まり](${GUIDE_PAGE})`,
    `- [変更履歴](${HISTORY_PAGE})`,
    '',
    buildToc(sections, { withTitles: false }),
    '',
  ].join('\n')
}

/** 写しの観点のページを読んで、目次の材料にする */
export function readSections(dir) {
  return SECTIONS.map((section) => {
    const file = path.join(dir, `${sectionPage(section.key)}.md`)
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    return { ...section, items: parseItems(text) }
  })
}

/**
 * 衝突の印のある文章を、両方を残して解く（変更履歴を同時に足したとき）。
 * @param {string} text
 * @returns {string | null}
 */
export function resolveUnion(text) {
  const out = []
  let state = 'outside'
  let ours = []
  let theirs = []
  for (const line of text.split('\n')) {
    if (line.startsWith('<<<<<<< ')) {
      if (state !== 'outside') return null
      state = 'ours'
      ours = []
      theirs = []
    }
    else if (line.startsWith('|||||||') && state === 'ours') {
      state = 'base'
    }
    else if (line === '=======' && (state === 'ours' || state === 'base')) {
      state = 'theirs'
    }
    else if (line.startsWith('>>>>>>> ') && state === 'theirs') {
      out.push(...ours, ...theirs.filter(item => !ours.includes(item)))
      state = 'outside'
    }
    else if (state === 'ours') ours.push(line)
    else if (state === 'theirs') theirs.push(line)
    else if (state === 'outside') out.push(line)
  }
  return state === 'outside' ? out.join('\n') : null
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw new Error(`${command} を動かせません: ${result.error.message}`)
  return result
}

/**
 * 写しを指す git の環境変数（親のリポジトリのフック等から引き継いだもの）。
 * 残っていると、写しではなく別のリポジトリを読み書きしてしまうので、写しへの git からは除く。
 */
const REPO_LOCAL_GIT_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
  'GIT_NAMESPACE',
]

/** 写しへの git に渡す環境変数（REPO_LOCAL_GIT_ENV を除く） */
export function wikiGitEnv(env = process.env) {
  const out = { ...env }
  for (const key of REPO_LOCAL_GIT_ENV) delete out[key]
  return out
}

function gitIn(localDir, args, { allowFail = false } = {}) {
  const result = run('git', ['-C', localDir, ...args], { env: wikiGitEnv() })
  if (result.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} が失敗しました（${result.status}）\n${(result.stderr || result.stdout).trim()}`)
  }
  return result
}

/** Wiki のリポジトリの URL（origin の URL の .git を .wiki.git にする） */
export function wikiUrl(root = resolveProjectRoot()) {
  const result = run('git', ['-C', root, 'remote', 'get-url', 'origin'])
  if (result.status !== 0) throw new Error('origin の URL を読めません。')
  return result.stdout.trim().replace(/(\.git)?$/, '.wiki.git')
}

/**
 * 写しが使える git リポジトリかを確かめる（#130 R1）。
 * `.git` があるだけでなく、git がその写し自身の `.git` を写しのリポジトリとして読めること。
 * `.git` が壊れていると git は親のフォルダのリポジトリへ上って成功してしまうので、返った場所が写しの `.git` かを比べる。
 * @param {string} localDir
 */
export function isUsableWikiClone(localDir) {
  const gitDir = path.join(localDir, '.git')
  if (!fs.existsSync(gitDir)) return false
  const result = spawnSync('git', ['-C', localDir, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', env: wikiGitEnv() })
  if (result.error || result.status !== 0) return false
  try {
    return fs.realpathSync(result.stdout.trim()) === fs.realpathSync(gitDir)
  }
  catch {
    return false
  }
}

/**
 * 写しの中に、`.git` の外のファイル（ページなど。フォルダ以外は全て数える）が 1 つでもあるか。
 * 中を読めず判定できないときは null（残す側に倒す）。
 * @param {string} localDir
 * @returns {boolean | null}
 */
export function hasFilesOutsideGit(localDir) {
  const walk = (dir, top) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (top && entry.name === '.git') continue
      if (!entry.isDirectory()) return true
      if (walk(path.join(dir, entry.name), false)) return true
    }
    return false
  }
  try {
    return walk(localDir, true)
  }
  catch {
    return null
  }
}

/** 壊れた写しを移す先（`<写し>.broken-<日時>`。あれば番号を足す） */
function brokenDirFor(localDir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = `${localDir}.broken-${stamp}`
  let candidate = base
  for (let n = 2; fs.existsSync(candidate); n++) candidate = `${base}-${n}`
  return candidate
}

/** 直し方の案内（#130 R3） */
const repairHint = localDir => `写し（${localDir}）を別の場所へ移すか消して、もう一度 .sfk/sfk wiki pull を流してください。`

function cloneWiki(root, localDir) {
  fs.mkdirSync(path.dirname(localDir), { recursive: true })
  // 雛形（.git/hooks の見本）は写さない。サンドボックスが .git/hooks への書き込みを止めるため
  return run('git', ['clone', '-q', '--template=', wikiUrl(root), localDir], { env: wikiGitEnv() })
}

const cloneFailedMessage = result => `Wiki を clone できません（GitHub リポジトリで Wiki が有効化され、最初の 1 ページが作られているか確認してください）。\n${result.stderr.trim()}`

/** 写しを直さずに止める（#130 R2 の印が無い・判定できないとき。R3 の案内付き） */
function refuseRepair(localDir, reason) {
  return new Error(`写し（${localDir}）は使える git リポジトリではありませんが、${reason}ため、移したり消したりせずに止めました。REVIEW_KNOWLEDGE_DIR の指定が正しいかを確かめてください。sfk の写しなら、${repairHint(localDir)}`)
}

/**
 * 使えない写しを clone し直して直す（#130 R2・R3）。
 * 移す・置き換えるのは sfk が作った写しの印（`.git` がフォルダとしてある）があるときだけ。
 * ページのファイルが残っていれば消さずに別の名前へ移し、移した場所を表示する。無ければそのまま置き換える。
 * 印が無いとき・中を読めず判定できないとき・写しの場所がシンボリックリンクそのもののときは、何も動かさずにエラーで止める。
 */
function repairClone(root, localDir) {
  // リンクを外したりリンク先を移したりしない（残す側に倒す）
  if (fs.lstatSync(localDir).isSymbolicLink()) throw refuseRepair(localDir, '写しの場所がシンボリックリンクである')
  let gitStat = null
  try {
    gitStat = fs.lstatSync(path.join(localDir, '.git'))
  }
  catch (error) {
    if (error.code !== 'ENOENT') throw refuseRepair(localDir, `中を読めず判定できない（${error.message}）`)
  }
  if (gitStat === null) throw refuseRepair(localDir, 'sfk が作った写しの印（.git のフォルダ）が無い')
  if (!gitStat.isDirectory()) throw refuseRepair(localDir, '.git がフォルダではない（別のリポジトリの worktree などの）')
  const hasFiles = hasFilesOutsideGit(localDir)
  if (hasFiles === null) throw refuseRepair(localDir, '中を読めず、ページのファイルが残っているかを判定できない')

  let movedTo = null
  try {
    if (hasFiles) {
      movedTo = brokenDirFor(localDir)
      fs.renameSync(localDir, movedTo)
      console.error(`[レビューのナレッジ] 写し（${localDir}）が壊れていたので、残っていたファイルを ${movedTo} へ移して clone し直します。push していないページがあれば、そこから写し直してください。`)
    }
    else {
      fs.rmSync(localDir, { recursive: true, force: true })
      console.error(`[レビューのナレッジ] 写し（${localDir}）が壊れていたので、clone し直します（ページのファイルは残っていませんでした）。`)
    }
  }
  catch (error) {
    throw new Error(`写し（${localDir}）が壊れていて、直せませんでした（${error.message}）。${repairHint(localDir)}`)
  }
  const result = cloneWiki(root, localDir)
  if (result.status !== 0) {
    const kept = movedTo ? `残っていたファイルは ${movedTo} にあります。` : ''
    throw new Error(`写し（${localDir}）が壊れていたので clone し直そうとしましたが、できませんでした。${kept}${repairHint(localDir)}\n${cloneFailedMessage(result)}`)
  }
}

/**
 * 使えない写しの場所の状態: 'missing'（無い）・'empty'（空のフォルダ）・'other'（それ以外のフォルダ）。
 * フォルダかはリンクをたどって見る（リンク先がフォルダならフォルダ）。フォルダでない・リンク先が無い・読めないときは止める。
 */
function localDirState(localDir) {
  let isLink
  try {
    isLink = fs.lstatSync(localDir).isSymbolicLink()
  }
  catch (error) {
    if (error.code === 'ENOENT') return 'missing'
    throw refuseRepair(localDir, `中を読めず判定できない（${error.message}）`)
  }
  let stat
  try {
    stat = fs.statSync(localDir)
  }
  catch (error) {
    if (isLink && error.code === 'ENOENT') throw refuseRepair(localDir, '写しの場所のシンボリックリンクの先が無い')
    throw refuseRepair(localDir, `中を読めず判定できない（${error.message}）`)
  }
  if (!stat.isDirectory()) throw refuseRepair(localDir, '写しの場所がフォルダではない')
  try {
    return fs.readdirSync(localDir).length === 0 ? 'empty' : 'other'
  }
  catch (error) {
    throw refuseRepair(localDir, `中を読めず判定できない（${error.message}）`)
  }
}

function pull(root, localDir) {
  // 使える写しは、これまでどおり pull する（場所の守りは、使えないと分かったあとにだけ効かせる）
  if (isUsableWikiClone(localDir)) {
    gitIn(localDir, ['pull', '-q', '--rebase', '--autostash'])
    return
  }
  const state = localDirState(localDir)
  if (state === 'missing' || state === 'empty') {
    const result = cloneWiki(root, localDir)
    if (result.status !== 0) throw new Error(cloneFailedMessage(result))
    return
  }
  repairClone(root, localDir)
}

function continueRebaseResolvingHistory(localDir) {
  for (let round = 0; round < 20; round++) {
    const conflicted = gitIn(localDir, ['diff', '--name-only', '--diff-filter=U']).stdout.split('\n').filter(Boolean)
    if (conflicted.length === 0) return
    const other = conflicted.filter(file => file !== `${HISTORY_PAGE}.md`)
    const file = path.join(localDir, `${HISTORY_PAGE}.md`)
    const resolved = other.length === 0 ? resolveUnion(fs.readFileSync(file, 'utf8')) : null
    if (resolved === null) {
      gitIn(localDir, ['rebase', '--abort'], { allowFail: true })
      throw new Error(`Wiki の同じページを、ほかの人が同時に直しました（${conflicted.join('、')}）。pull して最新を読み、直し直してから push し直す。`)
    }
    fs.writeFileSync(file, resolved)
    gitIn(localDir, ['add', `${HISTORY_PAGE}.md`])
    const result = run('git', ['-C', localDir, '-c', 'core.editor=true', 'rebase', '--continue'], { env: wikiGitEnv() })
    if (result.status === 0) return
  }
  throw new Error('rebase を続けられません。')
}

function regenerate(localDir) {
  const sections = readSections(localDir)
  fs.writeFileSync(path.join(localDir, `${TOP_PAGE}.md`), buildTopPage(sections))
  fs.writeFileSync(path.join(localDir, '_Sidebar.md'), buildSidebar(sections))
}

function push(localDir, message) {
  if (!message) throw new Error('push の理由を渡す（例: "#86 の 1 回目のレビュー。GN-001 の例と件数を更新"）。')
  if (!fs.existsSync(path.join(localDir, '.git'))) throw new Error('写しがありません。先に pull する。')
  // 壊れた写しで git を動かすと、親のリポジトリに上って別のリポジトリへ commit しかねない（#130 R4）
  if (!isUsableWikiClone(localDir)) throw new Error(`写し（${localDir}）が壊れていて、使える git リポジトリではありません。先に .sfk/sfk wiki pull を流してください（壊れた写しを clone し直します。ページのファイルが残っていれば別の場所へ移します）。`)
  gitIn(localDir, ['checkout', '--', ...GENERATED_FILES], { allowFail: true })
  gitIn(localDir, ['add', '-A'])
  if (gitIn(localDir, ['diff', '--cached', '--quiet'], { allowFail: true }).status !== 0) gitIn(localDir, ['commit', '-q', '-m', message])
  for (let attempt = 1; attempt <= 3; attempt++) {
    gitIn(localDir, ['fetch', '-q', 'origin'])
    if (gitIn(localDir, ['rebase', '-q', 'origin/master'], { allowFail: true }).status !== 0) continueRebaseResolvingHistory(localDir)
    regenerate(localDir)
    gitIn(localDir, ['add', ...GENERATED_FILES])
    const indexCommitted = gitIn(localDir, ['diff', '--cached', '--quiet'], { allowFail: true }).status !== 0
    if (indexCommitted) gitIn(localDir, ['commit', '-q', '-m', `目次を作り直す（${message}）`])
    if (gitIn(localDir, ['push', '-q', 'origin', 'HEAD:master'], { allowFail: true }).status === 0) return
    if (indexCommitted) gitIn(localDir, ['reset', '-q', '--hard', 'HEAD~1'])
  }
  throw new Error('Wiki に push できませんでした（3 回）。少し待って push し直す。')
}

function item(localDir, ids) {
  if (ids.length === 0) {
    console.error('使い方: .sfk/sfk wiki item <ID>...（例: .sfk/sfk wiki item GN-001 SC-003）')
    return 2
  }
  if (!fs.existsSync(localDir)) throw new Error('写しがありません。先に .sfk/sfk wiki pull する。')
  const { found, missing } = extractItems(localDir, ids)
  if (found.length > 0) console.log(found.map(entry => entry.text).join('\n\n'))
  if (missing.length > 0) {
    console.error(`[レビューのナレッジ] 見つからない ID: ${missing.join('、')}`)
    return 1
  }
  return 0
}

function main(argv) {
  const [command, message] = argv
  const root = resolveProjectRoot()
  const config = loadConfig(root)
  if (config.wiki?.enabled === false) {
    console.log('[レビューのナレッジ] .sfk/config.json で wiki.enabled が false のためスキップしました。')
    return 0
  }
  const localDir = resolveLocalDir(root)
  try {
    if (command === 'pull') {
      pull(root, localDir)
      console.log(`レビューのナレッジ: ${localDir} を最新にしました。`)
    }
    else if (command === 'path') {
      console.log(localDir)
    }
    else if (command === 'item') {
      return item(localDir, argv.slice(1))
    }
    else if (command === 'push') {
      push(localDir, message)
      console.log('レビューのナレッジを Wiki に入れました。')
    }
    else {
      console.error('使い方: .sfk/sfk wiki pull | path | item <ID>... | push "<理由>"')
      return 2
    }
    return 0
  }
  catch (error) {
    console.error(`[レビューのナレッジ] ${error.message}`)
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
