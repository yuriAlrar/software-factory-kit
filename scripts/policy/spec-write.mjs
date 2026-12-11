#!/usr/bin/env node
/**
 * Write・Edit フックで仕様書を書いてよいか判定する。
 *
 *   node scripts/policy/spec-write.mjs <リポジトリ直下からのパス>
 *
 * 書いてよければ何も出さない。止めるときは、理由を標準出力に出す。
 */
import { loadPolicy } from './git.mjs'
import { judgeSpecWrite } from './lib.mjs'

const target = process.argv[2] ?? ''
const decision = judgeSpecWrite(target, loadPolicy())
if (decision.kind === 'deny') process.stdout.write(decision.reason)
