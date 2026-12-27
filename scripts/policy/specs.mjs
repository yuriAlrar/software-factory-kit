#!/usr/bin/env node
/**
 * 保守する仕様書（<specsDir>）の、要件の変更点の一覧と、次に使う要件の番号。
 *
 *   node scripts/policy/specs.mjs changes [--base <取り込む先。既定 origin/<defaultBaseBranch>>] [--worktree]
 *     --worktree を付けると、コミット済みに加えて作業ツリーの変更（ステージ済み・未ステージ・追跡していないファイル）も含める。
 *     付けないときはコミット済みの差分だけ（PR 本文に貼る一覧）。
 *   node scripts/policy/specs.mjs next <仕様書の名前>
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { git, lines, loadPolicy, repoRoot } from './git.mjs'
import { DEFAULT_SPECS_DIR, specsDirOf } from './lib.mjs'

export const SPEC_CHANGES_HEADING = '## 仕様の変更点'

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function requirementPathRegex(specsDir = DEFAULT_SPECS_DIR) {
  const prefix = specsDir.endsWith('/') ? specsDir : `${specsDir}/`
  return new RegExp(`^${escapeRegex(prefix)}([a-z0-9-]+)/R(\\d+)\\.md$`)
}

function specFilePathRegex(specsDir = DEFAULT_SPECS_DIR) {
  const prefix = specsDir.endsWith('/') ? specsDir : `${specsDir}/`
  return new RegExp(`^${escapeRegex(prefix)}([a-z0-9-]+)(?:\\.md|/[^/]+)$`)
}

function specIndexPathRegex(specsDir = DEFAULT_SPECS_DIR) {
  const prefix = specsDir.endsWith('/') ? specsDir : `${specsDir}/`
  return new RegExp(`^${escapeRegex(prefix)}[a-z0-9-]+\\.md$`)
}

/**
 * 要件のファイルのパスを読む。
 * @param {string} file
 * @param {string} [specsDir]
 * @returns {{ spec: string, number: number } | null}
 */
export function parseRequirementPath(file, specsDir = DEFAULT_SPECS_DIR) {
  const found = requirementPathRegex(specsDir).exec(file)
  return found ? { spec: found[1], number: Number(found[2]) } : null
}

/**
 * 要件のファイルの 1 行目（`# R12 見出し`）から見出しを取る。
 * @param {string | null} text
 */
export function requirementTitle(text) {
  const first = (text ?? '').split('\n')[0] ?? ''
  return first.replace(/^#\s*R\d+\s*/, '').trim()
}

const STATUS_LABEL = { A: '足す', M: '変える', D: '消す' }

/**
 * 「## 仕様の変更点」の節を作る。保守する仕様書の変更が無ければ空文字。
 * @param {{ status: string, file: string, title?: string }[]} changes
 * @param {readonly string[]} maintainedSpecs
 * @param {string} [specsDir]
 */
export function buildSpecChanges(changes, maintainedSpecs, specsDir = DEFAULT_SPECS_DIR) {
  const maintained = new Set(maintainedSpecs ?? [])
  if (maintained.size === 0) return ''
  const prefix = specsDir.endsWith('/') ? specsDir : `${specsDir}/`
  const specFileRe = specFilePathRegex(prefix)
  const requirements = []
  const others = []
  for (const change of changes) {
    const requirement = parseRequirementPath(change.file, prefix)
    if (requirement && maintained.has(requirement.spec)) {
      requirements.push({ ...requirement, status: change.status, title: change.title ?? '' })
      continue
    }
    const spec = specFileRe.exec(change.file)?.[1]
    if (spec && maintained.has(spec)) others.push(change.file)
  }
  if (requirements.length === 0 && others.length === 0) return ''
  requirements.sort((a, b) => a.spec.localeCompare(b.spec) || a.number - b.number)
  const out = [
    SPEC_CHANGES_HEADING,
    '',
    '（`.sfk/sfk spec-changes` で作った一覧。仕様書の差分の代わりに、これと issue の「保守する仕様書の変更」を見る）',
    '',
  ]
  for (const item of requirements) {
    out.push(`- ${STATUS_LABEL[item.status] ?? item.status}: ${item.spec} R${item.number}${item.title ? ` ${item.title}` : ''}`)
  }
  if (others.length > 0) out.push(`- 目次・付属のファイル: ${others.sort().map(file => file.slice(prefix.length)).join('・')}`)
  return `${out.join('\n')}\n`
}

/**
 * PR の本文に「## 仕様の変更点」があるか。保守する仕様書の変更があるのに無ければ、指摘を返す。
 * @param {string} section buildSpecChanges の結果
 * @param {string} body PR の本文
 * @returns {string | null}
 */
export function judgePrSpecSection(section, body) {
  if (section === '') return null
  if (body.split('\n').some(line => line.trim() === SPEC_CHANGES_HEADING)) return null
  return `保守する仕様書が変わっているのに、PR の本文に「${SPEC_CHANGES_HEADING}」の節がありません。\`.sfk/sfk spec-changes\` の出力を本文に貼る。\n${section}`
}

/**
 * 次に使う要件の番号。どのブランチの中でも使われていない番号（最大の次）。
 * @param {string} spec
 * @param {readonly (readonly string[])[]} fileLists
 * @param {string} [specsDir]
 */
export function nextRequirementNumber(spec, fileLists, specsDir = DEFAULT_SPECS_DIR) {
  let max = 0
  for (const files of fileLists) {
    for (const file of files) {
      const requirement = parseRequirementPath(file, specsDir)
      if (requirement && requirement.spec === spec) max = Math.max(max, requirement.number)
    }
  }
  return max + 1
}

/**
 * 足した要件のファイルが、取り込む先にもうあるか（番号のぶつかり）。
 * @param {readonly string[]} addedFiles
 * @param {(file: string) => boolean} existsInBase
 * @param {string} base
 * @param {string} [specsDir]
 * @returns {string[]}
 */
export function judgeRequirementCollisions(addedFiles, existsInBase, base, specsDir = DEFAULT_SPECS_DIR) {
  const collided = addedFiles.filter(file => parseRequirementPath(file, specsDir) !== null && existsInBase(file))
  if (collided.length === 0) return []
  return [
    `要件の番号がぶつかりました（${collided.join('、')}）。${base} にもう同じ番号の要件があります。`
    + '`.sfk/sfk spec-next <仕様書の名前>` で空いている番号を出し、要件のファイルと、目次・参照（コード・テスト・issue）の番号を付け替える。',
  ]
}

/**
 * 保守する仕様書の目次に「更新日」の行を書いていないか。
 * @param {{ file: string, text: string }[]} indexes
 * @param {string} [specsDir]
 * @returns {string[]}
 */
export function judgeSpecIndexTexts(indexes, specsDir = DEFAULT_SPECS_DIR) {
  const indexRe = specIndexPathRegex(specsDir)
  const found = indexes.filter(({ file, text }) => indexRe.test(file) && /^- 更新日:/m.test(text))
  if (found.length === 0) return []
  return [`仕様書の目次に「更新日」の行があります（${found.map(item => item.file).join('、')}）。更新日と変更履歴は書かない（git の履歴と issue に残る）。行を消す。`]
}

/** 取り込む先の ref に、そのファイルがあるか */
export const existsAt = (ref, root = repoRoot()) => file => git(['cat-file', '-e', `${ref}:${file}`], root) !== null

/**
 * PR（取り込む先との分かれ目から今まで）の仕様書の変更。
 * worktree が true なら、分かれ目と作業ツリーを比べ、追跡していないファイルも「足す」に含める（コミット前のレビュー用）。
 * @param {string} base
 * @param {string} [specsDir]
 * @param {string} [root]
 * @param {{ worktree?: boolean }} [options]
 */
export function collectSpecChanges(base, specsDir = DEFAULT_SPECS_DIR, root = repoRoot(), { worktree = false } = {}) {
  const mergeBase = git(['merge-base', base, 'HEAD'], root)?.trim()
  if (!mergeBase) throw new Error(`${base} との分かれ目が見つかりません（git fetch してから流す）。`)
  const dirArg = specsDir.replace(/\/+$/, '')
  const diffArgs = worktree ? [mergeBase] : [mergeBase, 'HEAD']
  const entries = lines(git(['diff', '--name-status', '--no-renames', ...diffArgs, '--', dirArg], root)).map((line) => {
    const [status, file] = line.split('\t')
    return { status, file }
  })
  if (worktree) {
    const known = new Set(entries.map(entry => entry.file))
    for (const file of lines(git(['ls-files', '--others', '--exclude-standard', '--full-name', '--', dirArg], root))) {
      if (!known.has(file)) entries.push({ status: 'A', file })
    }
  }
  const readText = (status, file) => {
    if (status === 'D') return git(['show', `${mergeBase}:${file}`], root)
    if (!worktree) return git(['show', `HEAD:${file}`], root)
    try {
      return fs.readFileSync(path.join(root, file), 'utf8')
    }
    catch {
      return null
    }
  }
  return entries.map(({ status, file }) => ({
    status,
    file,
    title: parseRequirementPath(file, specsDir) ? requirementTitle(readText(status, file)) : undefined,
  }))
}

function requirementFilesAt(ref, spec, specsDir, root) {
  const prefix = specsDir.endsWith('/') ? specsDir : `${specsDir}/`
  return lines(git(['ls-tree', '--name-only', ref, `${prefix}${spec}/`], root))
}

function main(argv) {
  const [command, ...rest] = argv
  const root = repoRoot()
  const policy = loadPolicy(root)
  const specsDir = specsDirOf(policy)
  const defaultBase = `origin/${policy.defaultBaseBranch ?? 'main'}`

  if (command === 'changes') {
    const baseIndex = rest.indexOf('--base')
    const base = baseIndex >= 0 ? rest[baseIndex + 1] : defaultBase
    const worktree = rest.includes('--worktree')
    if ((policy.maintainedSpecs ?? []).length === 0) return 0
    process.stdout.write(buildSpecChanges(collectSpecChanges(base, specsDir, root, { worktree }), policy.maintainedSpecs, specsDir))
    return 0
  }
  if (command === 'next') {
    const spec = rest[0]
    if (!spec || !(policy.maintainedSpecs ?? []).includes(spec)) {
      const list = (policy.maintainedSpecs ?? []).length > 0 ? policy.maintainedSpecs.join('・') : '（未設定）'
      console.error(`保守する仕様書の名前を渡す（${list}）。`)
      return 2
    }
    const baseRef = git(['rev-parse', '-q', '--verify', `refs/remotes/${defaultBase}`], root) !== null ? [defaultBase] : []
    const refs = ['HEAD', ...baseRef, ...lines(git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/feature/'], root))]
    const lists = refs.map(ref => requirementFilesAt(ref, spec, specsDir, root))
    console.log(`R${nextRequirementNumber(spec, lists, specsDir)}`)
    return 0
  }
  console.error('使い方: node scripts/policy/specs.mjs changes [--base <ref>] [--worktree] | next <仕様書の名前>')
  return 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
