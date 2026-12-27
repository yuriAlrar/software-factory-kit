#!/usr/bin/env node
// npm test の本体（#101 R2）。時間に依存するテストのファイルを、ほかのファイルと同時に流さない。
//   1 段目: 時間に依存しないファイルを、node --test の既定の並列数で流す。
//   2 段目: 時間に依存するファイル（TIMING）だけを、並列数を TIMING_CONCURRENCY に絞って流す。
// 1 段目が失敗しても 2 段目は流し、どちらかが失敗すれば終了コード 1。
// 引数はそのまま両方の node --test に渡す（例: npm test -- --test-reporter=dot）。ただし 2 段目では利用者の --test-concurrency を外す（絞りを効かせる）。
// 個別のファイルを流すときは、これまでどおり node --test tests/<名前>.test.mjs を使う。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const DIR = import.meta.dirname
// 待ちの上限・裏の処理の観測・処理時間の上限など、時間に依存する確かめを持つファイル
const TIMING = [
  /^hook-relay-.*\.test\.mjs$/,
  /^version-sync-timeout\.test\.mjs$/,
  /^version-sync-remote-timing\.test\.mjs$/,
  /^pre-pr-body-file\.test\.mjs$/,
  /^guard-cd\.test\.mjs$/,
]
const TIMING_CONCURRENCY = 4

const files = fs
  .readdirSync(DIR)
  .filter((n) => n.endsWith('.test.mjs'))
  .sort()
const timing = files.filter((n) => TIMING.some((re) => re.test(n)))
const rest = files.filter((n) => !timing.includes(n))
const extra = process.argv.slice(2)

/** 引数から --test-concurrency（=N と、値を次に置く形の両方）を外す */
function withoutConcurrency(args) {
  const out = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--test-concurrency') {
      i++
      continue
    }
    if (args[i].startsWith('--test-concurrency=')) continue
    out.push(args[i])
  }
  return out
}

function run(names, args) {
  if (names.length === 0) return 0
  const r = spawnSync(process.execPath, ['--test', ...args, ...names.map((n) => path.join(DIR, n))], { stdio: 'inherit' })
  return r.status ?? 1
}

const a = run(rest, extra)
const b = run(timing, [...withoutConcurrency(extra), `--test-concurrency=${TIMING_CONCURRENCY}`])
process.exit(a === 0 && b === 0 ? 0 : 1)
