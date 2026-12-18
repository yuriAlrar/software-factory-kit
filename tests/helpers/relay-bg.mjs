// #100 中継（templates/sfk/hook-relay）が裏で走らせる同期の終わりを待つ（テスト共通部）
// post-checkout（第 3 引数 1）・post-merge・post-rewrite（rebase）で中継は同期を裏に回す。
// 裏は <git-common-dir>/sfk-sync.lock を取り、同期が終わるとロックを消す。
import fs from 'node:fs'
import path from 'node:path'

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** 共通 git ディレクトリにロック関連のファイル（sfk-sync.lock・.tmp.<pid>・.stale.<pid>）が残っているか */
function lockFiles(common) {
  try {
    return fs.readdirSync(common).filter((n) => n.startsWith('sfk-sync.lock'))
  } catch {
    return []
  }
}

/** ロックに書かれた pid が生きているか（読めない・形が違うときは false） */
function lockHolderAlive(common) {
  let text
  try {
    text = fs.readFileSync(path.join(common, 'sfk-sync.lock'), 'utf8')
  } catch {
    return false
  }
  const m = /^pid=(\d+)/m.exec(text)
  if (!m) return false
  try {
    process.kill(Number(m[1]), 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/**
 * 中継が裏で走らせた同期の終わりを待つ。
 * ロックは裏が起きてから現れるので、まず現れるのを startGraceMs まで待つ（すぐ終わった・同期が走らなかったときは現れない）。
 * そのあと、ロック関連のファイルが無くなる（ロックの持ち主が死んでいればそれも終わりとみなす）まで timeoutMs まで待つ。
 * @param {string} common git の共通ディレクトリ（<git-common-dir>。絶対パス）
 * @returns {boolean} 終わりを確かめられたら true
 */
export function waitRelayBg(common, { startGraceMs = 3000, timeoutMs = 30000, stepMs = 10 } = {}) {
  const t0 = Date.now()
  while (lockFiles(common).length === 0 && Date.now() - t0 < startGraceMs) nap(stepMs)
  const t1 = Date.now()
  while (Date.now() - t1 < timeoutMs) {
    const files = lockFiles(common)
    if (files.length === 0) return true
    if (files.every((n) => n === 'sfk-sync.lock') && !lockHolderAlive(common)) return true
    nap(stepMs * 5)
  }
  return lockFiles(common).length === 0
}
