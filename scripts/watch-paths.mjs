#!/usr/bin/env node
/**
 * init のときに `.sfk/config.json` の `commands.testWatchPaths` を、導入先に実在するパスだけに絞る。
 * （nuxt プリセット #3 R3・python プリセット #33 R4 の共通部分）
 *
 * - パスの候補（`app`・`pages`・`pyproject.toml` など）は、導入先に実在するものだけを残す。
 * - `*`・`?`・`[` を含むものと `:` で始まるもの（git の pathspec のパターン）は、実在を確かめずに残す。
 * - 実在するパスが 1 つも無いときは空配列にする（pre-commit が「全変更で流す」側に倒れる）。
 *   パターンだけ・存在しないパスだけを残すと、実際のソースの変更でテストが流れなくなるため。
 *
 * 使い方: node watch-paths.mjs <導入先のルート>
 * 失敗しても init を止めない（読めないときは何もせず、書けないときは 1 行知らせて 0 で終わる）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** git の pathspec のパターン（実在を確かめられないもの）か */
export function isWatchPattern(entry) {
  return /[*?[]/.test(entry) || entry.startsWith(':')
}

/**
 * testWatchPaths の 1 要素を判定する（init の絞り込みと doctor の診断で同じ判定を使う）。
 * 前後の空白は外した値で判定する。
 * - `ignored`: 文字列でない・空白だけ
 * - `pattern`: `*`・`?`・`[` を含む、または `:` で始まる（実在を確かめない）
 * - `outside`: 絶対パス・`..` の区切りを含む（ルートの外を指しうる）
 * - `present`: ルートに実在する（lstat。壊れたシンボリックリンクも在るとみなす。git はリンク自体を追跡するため）
 * - `missing`: 実在しない
 * @param {string} root 導入先のルート
 * @param {unknown} entry testWatchPaths の要素
 * @returns {{ kind: 'ignored' | 'pattern' | 'outside' | 'present' | 'missing', value: string }}
 */
export function classifyWatchPath(root, entry) {
  if (typeof entry !== 'string' || entry.trim() === '') return { kind: 'ignored', value: '' }
  const value = entry.trim()
  if (isWatchPattern(value)) return { kind: 'pattern', value }
  const rel = value.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (rel === '' || path.isAbsolute(rel) || rel.split('/').includes('..')) return { kind: 'outside', value }
  try {
    fs.lstatSync(path.join(root, rel))
    return { kind: 'present', value }
  }
  catch {
    return { kind: 'missing', value }
  }
}

/**
 * testWatchPaths の候補を、root に実在するものだけに絞る（前後の空白は外した値で残す）。
 * @param {string} root 導入先のルート
 * @param {unknown} entries testWatchPaths の値
 * @returns {{ paths: string[], kept: string[], dropped: string[], patterns: string[] }}
 */
export function pruneWatchPaths(root, entries) {
  const kept = []
  const dropped = []
  const patterns = []
  const ordered = []
  if (!Array.isArray(entries)) return { paths: [], kept, dropped, patterns }
  for (const entry of entries) {
    const { kind, value } = classifyWatchPath(root, entry)
    if (kind === 'ignored') continue
    if (kind === 'pattern') {
      patterns.push(value)
      ordered.push(value)
    }
    else if (kind === 'present') {
      kept.push(value)
      ordered.push(value)
    }
    else {
      dropped.push(value)
    }
  }
  const paths = kept.length > 0 ? ordered : []
  return { paths, kept, dropped, patterns }
}

function main(argv) {
  const root = argv[0]
  if (!root) {
    process.stderr.write('使い方: watch-paths.mjs <導入先のルート>\n')
    return 0
  }
  const file = path.join(root, '.sfk', 'config.json')
  let config
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return 0
  }
  const entries = config?.commands?.testWatchPaths
  if (!Array.isArray(entries) || entries.length === 0) return 0
  const result = pruneWatchPaths(root, entries)
  if (JSON.stringify(result.paths) === JSON.stringify(entries)) return 0
  config.commands.testWatchPaths = result.paths
  try {
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
  }
  catch (error) {
    process.stderr.write(`[sfk init] 警告: commands.testWatchPaths を絞れませんでした（.sfk/config.json に書き込めない: ${error.code || error.message}）\n`)
    return 0
  }
  if (result.paths.length === 0) {
    process.stdout.write('  調整: commands.testWatchPaths の候補が 1 つも実在しないため空にしました（コミットのたびに preCommitTest を流します）\n')
  }
  else {
    process.stdout.write(`  調整: commands.testWatchPaths を実在するパスに絞りました（外したもの: ${result.dropped.join(', ')}）\n`)
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2))
}
