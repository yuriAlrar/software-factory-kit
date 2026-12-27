/**
 * sfk（software-factory-kit）プロジェクト設定（.sfk/config.json）の読み込みとデフォルト補完。
 * 外部依存ゼロの Node.js 標準モジュールのみで構成する。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const CONFIG_REL_PATH = '.sfk/config.json'

/** デフォルト設定（未指定キーを補完する） */
export const DEFAULT_CONFIG = Object.freeze({
  kit: {
    repo: 'yuriAlrar/software-factory-kit',
    ref: 'main',
    feedbackRepo: 'yuriAlrar/software-factory-kit',
    autoSync: true,
    autoUpgradeTemplates: false,
    desktopNotify: false,
    syncIntervalSeconds: 3600,
  },
  project: {
    name: '',
    docsDir: 'docs',
    specsDir: 'docs/specs',
  },
  git: {
    branchFrom: 'origin/main',
    defaultBaseBranch: 'main',
    releaseBranches: ['main', 'staging'],
    issueBranch: '^feature/issue(\\d+)$',
    prReviewers: [],
    trailers: {
      noIssue: 'No-Issue',
      specUnchanged: 'Spec-Unchanged',
    },
  },
  commands: {
    test: '',
    testChanged: '',
    lint: '',
    typecheck: '',
    preCommitTest: '',
    testWatchPaths: [],
  },
  policy: {
    maintainedSpecs: [],
    cochangeRules: [],
    retiredPaths: [
      {
        pattern: '^docs/specs/[^/]+/history\\.md$',
        reason: '保守する仕様書の変更履歴（history.md）は作成しません。変更の記録は git 履歴と issue に残します。',
      },
    ],
    customCommitChecks: [],
    customPrChecks: [],
  },
  wiki: {
    enabled: true,
  },
  worktree: {
    include: [],
  },
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * オブジェクトを再帰的にマージする（配列は上書き）。
 * @param {Record<string, any>} base
 * @param {Record<string, any>} override
 */
export function deepMerge(base, override) {
  const result = { ...base }
  if (!isPlainObject(override)) return result
  for (const [key, value] of Object.entries(override)) {
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value)
    }
    else if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

/**
 * Git の remote の URL から {host, owner, repo} を取り出す。owner/repo が読めなければ null。
 * - `git@host:owner/repo.git`（scp 形式）・`ssh://git@host:22/owner/repo.git`・`https://host/owner/repo` に対応する
 * - ホストを決められない形（ローカルのパスなど）は host を null にする
 * @param {string | null | undefined} remoteUrl
 * @returns {{ host: string | null, owner: string, repo: string } | null}
 */
export function parseRemoteUrl(remoteUrl) {
  if (!remoteUrl) return null
  const cleaned = String(remoteUrl).trim().replace(/\.git$/, '')
  const match = /[:/]([^/:]+)\/([^/:]+)$/.exec(cleaned)
  if (!match) return null
  let host = null
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(cleaned)) {
    try {
      host = new URL(cleaned).hostname || null
    }
    catch {
      host = null
    }
  }
  else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):/.exec(cleaned)
    if (scp) host = scp[1]
  }
  return { host: host ? host.toLowerCase() : null, owner: match[1], repo: match[2] }
}

/**
 * 対象プロジェクトのルートディレクトリを解決する。
 * 優先順位: 明示引数 > SFK_PROJECT_ROOT > git rev-parse --show-toplevel（cwd基準） > process.cwd()
 * @param {string} [explicitRoot]
 * @returns {string}
 */
export function resolveProjectRoot(explicitRoot) {
  if (explicitRoot) return path.resolve(explicitRoot)
  if (process.env.SFK_PROJECT_ROOT) return path.resolve(process.env.SFK_PROJECT_ROOT)
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd(), encoding: 'utf8' })
  if (result.status === 0 && result.stdout.trim()) return path.resolve(result.stdout.trim())
  return process.cwd()
}

/**
 * プロジェクトの `.sfk/config.json` を読み込み、デフォルト値とマージして返す。
 * 設定ファイルが無い場合はデフォルト設定を返す。
 * @param {string} [projectRoot]
 */
export function loadConfig(projectRoot) {
  const root = resolveProjectRoot(projectRoot)
  const file = path.join(root, CONFIG_REL_PATH)
  let raw = {}
  if (fs.existsSync(file)) {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  const merged = deepMerge(DEFAULT_CONFIG, raw)
  if (!merged.project.name) {
    merged.project.name = path.basename(root)
  }
  // specsDir の末尾スラッシュを除去して正規化
  merged.project.specsDir = (merged.project.specsDir || 'docs/specs').replace(/\/+$/, '')
  merged.project.docsDir = (merged.project.docsDir || 'docs').replace(/\/+$/, '')
  return merged
}

/**
 * ポリシーエンジンが使うフラットな policy オブジェクトを構築する。
 * @param {ReturnType<typeof loadConfig>} config
 */
export function toPolicyObject(config) {
  return {
    specsDir: `${config.project.specsDir}/`,
    branchFrom: config.git.branchFrom,
    defaultBaseBranch: config.git.defaultBaseBranch,
    releaseBranches: config.git.releaseBranches,
    issueBranch: config.git.issueBranch,
    trailers: config.git.trailers,
    maintainedSpecs: config.policy.maintainedSpecs ?? [],
    cochangeRules: config.policy.cochangeRules ?? [],
    retiredPaths: config.policy.retiredPaths ?? [],
    customCommitChecks: config.policy.customCommitChecks ?? [],
    customPrChecks: config.policy.customPrChecks ?? [],
  }
}
