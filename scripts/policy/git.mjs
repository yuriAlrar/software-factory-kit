/**
 * 決まりの判定のための git・gh・設定読み込み・カスタムチェックの呼び出し。
 * cwd / SFK_PROJECT_ROOT を基準に対象リポジトリを解決するため、.sfk/kit/ 配下からそのまま実行できる。
 */
import { spawnSync } from 'node:child_process'
import { loadConfig, resolveProjectRoot, toPolicyObject } from '../config.mjs'

/** 対象プロジェクトのルートディレクトリを取得する */
export function repoRoot(explicitRoot) {
  return resolveProjectRoot(explicitRoot)
}

/** プロジェクト設定を読み込む */
export function loadProjectConfig(explicitRoot) {
  return loadConfig(explicitRoot)
}

/** policy オブジェクトを読み込む */
export function loadPolicy(explicitRoot) {
  return toPolicyObject(loadConfig(explicitRoot))
}

/** git を呼ぶ。失敗したら null */
export function git(args, root = repoRoot()) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  return result.status === 0 ? result.stdout : null
}

/** 行に分ける（空行は除く） */
export function lines(text) {
  return (text ?? '').split('\n').map(line => line.trim()).filter(line => line !== '')
}

/** 今のブランチ（detached のときは null） */
export function currentBranch(root = repoRoot()) {
  const name = git(['symbolic-ref', '--short', '-q', 'HEAD'], root)
  return name === null ? null : name.trim() || null
}

/**
 * gh で issue の状態を読む。
 * @param {number} issue
 * @param {string} [root]
 * @returns {{ kind: 'open', title: string, body: string } | { kind: 'closed' } | { kind: 'missing' } | { kind: 'unknown', detail: string }}
 */
export function lookupIssue(issue, root = repoRoot()) {
  const result = spawnSync('gh', ['issue', 'view', String(issue), '--json', 'state,title,body'], { cwd: root, encoding: 'utf8', timeout: 20000 })
  if (result.error) return { kind: 'unknown', detail: result.error.code === 'ENOENT' ? 'gh がありません' : result.error.message }
  if (result.status !== 0) {
    const message = (result.stderr || '').trim()
    if (/Could not resolve to an issue|not found/i.test(message)) return { kind: 'missing' }
    return { kind: 'unknown', detail: message.split('\n')[0] || `gh が ${result.status} で終わった` }
  }
  try {
    const data = JSON.parse(result.stdout)
    return data.state === 'OPEN' ? { kind: 'open', title: data.title ?? '', body: data.body ?? '' } : { kind: 'closed' }
  }
  catch {
    return { kind: 'unknown', detail: 'gh の応答を読めない' }
  }
}

/**
 * .sfk/config.json の policy.customCommitChecks / customPrChecks を実行する。
 * 各エントリはシェルコマンド文字列、または `{ name, command, whenPaths?: string[] }` オブジェクト。
 * @param {readonly (string | { name?: string, command: string, whenPaths?: string[] })[]} checks
 * @param {{ root?: string, changedFiles?: readonly string[] }} [options]
 * @returns {string[]} 失敗したチェックのメッセージ一覧
 */
export function runCustomChecks(checks, { root = repoRoot(), changedFiles = null } = {}) {
  const violations = []
  for (const entry of checks ?? []) {
    const spec = typeof entry === 'string' ? { name: entry, command: entry } : entry
    if (!spec?.command) continue
    if (Array.isArray(spec.whenPaths) && spec.whenPaths.length > 0 && Array.isArray(changedFiles)) {
      const matched = changedFiles.some(file => spec.whenPaths.some(prefix => file === prefix || file.startsWith(prefix)))
      if (!matched) continue
    }
    const result = spawnSync('sh', ['-c', spec.command], { cwd: root, encoding: 'utf8' })
    if (result.status !== 0) {
      const output = (result.stderr || result.stdout || '').trim()
      const label = spec.name || spec.command
      violations.push(output ? `カスタムチェック「${label}」が失敗しました:\n${output}` : `カスタムチェック「${label}」が失敗しました（exit ${result.status}）。`)
    }
  }
  return violations
}
