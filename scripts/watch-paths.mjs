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
 * 失敗しても init を止めない（読めない・書けないときは何もせず 0 で終わる）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** git の pathspec のパターン（実在を確かめられないもの）か */
export function isWatchPattern(entry) {
  return /[*?[]/.test(entry) || entry.startsWith(':')
}

/**
 * testWatchPaths の候補を、root に実在するものだけに絞る。
 * @param {string} root 導入先のルート
 * @param {unknown} entries testWatchPaths の値
 * @returns {{ paths: string[], kept: string[], dropped: string[], patterns: string[] }}
 */
export function pruneWatchPaths(root, entries) {
  const kept = []
  const dropped = []
  const patterns = []
  if (!Array.isArray(entries)) return { paths: [], kept, dropped, patterns }
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry.trim() === '') continue
    if (isWatchPattern(entry)) {
      patterns.push(entry)
      continue
    }
    const rel = entry.trim().replace(/^(\.\/)+/, '').replace(/\/+$/, '')
    // ルートの外を指すもの（絶対パス・`..` の区切り）は監視の候補にしない
    if (rel === '' || path.isAbsolute(rel) || rel.split('/').includes('..')) {
      dropped.push(entry)
      continue
    }
    let exists = false
    try {
      fs.lstatSync(path.join(root, rel))
      exists = true
    }
    catch {
      exists = false
    }
    if (exists) kept.push(entry)
    else dropped.push(entry)
  }
  const paths = kept.length > 0 ? entries.filter(e => kept.includes(e) || patterns.includes(e)) : []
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
  if (result.dropped.length === 0 && result.paths.length === entries.length) return 0
  config.commands.testWatchPaths = result.paths
  try {
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
  }
  catch {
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
