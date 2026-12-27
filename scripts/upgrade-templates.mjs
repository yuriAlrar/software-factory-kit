#!/usr/bin/env node
/**
 * sfk テンプレート差分検知・非破壊自動マージエンジン（外部依存ゼロ）
 *
 * 使い方:
 *   node scripts/upgrade-templates.mjs --check [--brief]   未反映の更新があれば exit 10（無ければ exit 0）
 *   node scripts/upgrade-templates.mjs --apply             シム更新・不足ファイル補完・JSON 非破壊マージを適用
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveProjectRoot } from './config.mjs'

const KIT_DIR = process.env.SFK_KIT_DIR
  ? path.resolve(process.env.SFK_KIT_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return null
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 文字列配列へ不足分だけを順序維持で追記する */
export function unionStrings(existing, required) {
  const base = Array.isArray(existing) ? [...existing] : []
  const seen = new Set(base)
  let changed = false
  for (const item of required ?? []) {
    if (!seen.has(item)) {
      base.push(item)
      seen.add(item)
      changed = true
    }
  }
  return { value: base, changed }
}

/** Claude Code の .claude/settings.json を非破壊マージする */
export function mergeClaudeSettings(existing, template) {
  const result = isPlainObject(existing) ? structuredClone(existing) : {}
  let changed = !isPlainObject(existing)

  // sandbox
  if (!isPlainObject(result.sandbox)) {
    result.sandbox = structuredClone(template.sandbox)
    changed = true
  }
  else {
    if (result.sandbox.enabled === undefined) {
      result.sandbox.enabled = template.sandbox.enabled
      changed = true
    }
    if (!isPlainObject(result.sandbox.filesystem)) {
      result.sandbox.filesystem = {}
      changed = true
    }
    const dw = unionStrings(result.sandbox.filesystem.denyWrite, template.sandbox.filesystem.denyWrite)
    if (dw.changed) {
      result.sandbox.filesystem.denyWrite = dw.value
      changed = true
    }
    if (!isPlainObject(result.sandbox.network)) {
      result.sandbox.network = {}
      changed = true
    }
    const dom = unionStrings(result.sandbox.network.allowedDomains, template.sandbox.network.allowedDomains)
    if (dom.changed) {
      result.sandbox.network.allowedDomains = dom.value
      changed = true
    }
    if (result.sandbox.enableWeakerNetworkIsolation === undefined && template.sandbox.enableWeakerNetworkIsolation !== undefined) {
      result.sandbox.enableWeakerNetworkIsolation = template.sandbox.enableWeakerNetworkIsolation
      changed = true
    }
  }

  // permissions.deny
  if (!isPlainObject(result.permissions)) {
    result.permissions = {}
    changed = true
  }
  const deny = unionStrings(result.permissions.deny, template.permissions?.deny)
  if (deny.changed) {
    result.permissions.deny = deny.value
    changed = true
  }

  // hooks（各イベントでテンプレートのコマンドが未登録なら追加）
  if (!isPlainObject(result.hooks)) {
    result.hooks = structuredClone(template.hooks)
    changed = true
  }
  else {
    for (const [event, groups] of Object.entries(template.hooks ?? {})) {
      if (!Array.isArray(result.hooks[event])) {
        result.hooks[event] = structuredClone(groups)
        changed = true
        continue
      }
      const existingCommands = new Set()
      for (const existingGroup of result.hooks[event]) {
        for (const h of existingGroup?.hooks ?? []) {
          if (typeof h?.command === 'string') existingCommands.add(h.command)
        }
      }
      for (const group of groups) {
        const commands = (group.hooks ?? []).map(h => h.command).filter(Boolean)
        const allPresent = commands.length > 0 && commands.every(cmd => existingCommands.has(cmd))
        if (!allPresent) {
          result.hooks[event].push(structuredClone(group))
          for (const cmd of commands) existingCommands.add(cmd)
          changed = true
        }
      }
    }
  }

  return { value: result, changed }
}

/** Antigravity の .agents/hooks.json を非破壊マージする */
export function mergeAgyHooks(existing, template) {
  const result = isPlainObject(existing) ? structuredClone(existing) : {}
  let changed = !isPlainObject(existing)
  for (const [key, val] of Object.entries(template)) {
    if (!(key in result)) {
      result[key] = structuredClone(val)
      changed = true
    }
  }
  return { value: result, changed }
}

/** Antigravity の .agents/skills.json を非破壊マージする */
export function mergeAgySkills(existing, template) {
  const result = isPlainObject(existing) ? structuredClone(existing) : {}
  let changed = !isPlainObject(existing)
  if (!Array.isArray(result.entries)) {
    result.entries = structuredClone(template.entries)
    changed = true
  }
  else {
    for (const entry of template.entries ?? []) {
      if (!result.entries.some(e => e?.path === entry.path)) {
        result.entries.push(structuredClone(entry))
        changed = true
      }
    }
  }
  return { value: result, changed }
}

/** VSCode の .vscode/tasks.json を非破壊マージする */
export function mergeVscodeTasks(existing, template) {
  const result = isPlainObject(existing) ? structuredClone(existing) : {}
  let changed = !isPlainObject(existing)
  if (!result.version) {
    result.version = template.version
    changed = true
  }
  if (!Array.isArray(result.tasks)) {
    result.tasks = structuredClone(template.tasks)
    changed = true
  }
  else {
    for (const task of template.tasks ?? []) {
      if (!result.tasks.some(t => t?.label === task.label)) {
        result.tasks.push(structuredClone(task))
        changed = true
      }
    }
  }
  return { value: result, changed }
}

// git 管理下かの判定は sync/git-tracked.sh（sfk_git_tracked）の 1 か所にまとめている（#69 R2）。
// このファイルと同じキットのものを使う。読めない・bash が無いときは追跡なしとして扱う。
// 判定できない（終了コード 2）ときは追跡ありとして扱う（.gitignore に .worktreeinclude の行を足さない側）。
const GIT_TRACKED_SH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'sync', 'git-tracked.sh')

function isTracked(projectRoot, rel) {
  const res = spawnSync('bash', [GIT_TRACKED_SH, projectRoot, rel], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 })
  return res.status === 0 || res.status === 2
}

/** .gitignore に不足している sfk 自動同期除外行を計算する */
export function computeGitignorePatch(existingText, { ignoreWorktreeInclude = true } = {}) {
  const requiredLines = [
    '.sfk/kit/',
    '.sfk/.cache/',
    '.sfk/.githooks/',
    '.sfk/.manifest',
    '.sfk/.last-deploy',
    '.sfk/.last-passed-tests',
    '.claude/CLAUDE.md',
    '.claude/agents/',
    '.claude/skills/harness-issues/',
    '.agents/plugins/sfk/',
    '.agents/rules/sfk-process.md',
  ]
  if (ignoreWorktreeInclude) requiredLines.push('.worktreeinclude')

  const existingLines = new Set((existingText ?? '').split(/\r?\n/).map(line => line.trim()))
  const missing = requiredLines.filter(line => !existingLines.has(line))
  if (missing.length === 0) return { changed: false, content: existingText ?? '' }

  const marker = '# --- sfk (software-factory-kit) auto-synced files ---'
  let content = existingText ?? ''
  if (content.length > 0 && !content.endsWith('\n')) content += '\n'
  if (!existingLines.has(marker)) {
    if (content.length > 0) content += '\n'
    content += `${marker}\n`
  }
  content += `${missing.join('\n')}\n`
  return { changed: true, content, missing }
}

/**
 * プロジェクトのテンプレート差分を検査し、apply=true の場合は非破壊で適用する。
 * @param {{ projectRoot?: string, kitDir?: string, apply?: boolean }} options
 */
export function planAndApply({ projectRoot = resolveProjectRoot(), kitDir = KIT_DIR, apply = false } = {}) {
  const tplDir = path.join(kitDir, 'templates')
  /** @type {{ file: string, action: string }[]} */
  const changes = []

  const writeFileEnsured = (rel, content, mode, { atomic = false } = {}) => {
    const dst = path.join(projectRoot, rel)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    if (!atomic) {
      // 設定ファイル等は従来どおりその場へ書く（シンボリックリンク・ハードリンク・所有者を壊さない）
      fs.writeFileSync(dst, content)
      if (mode !== undefined) fs.chmodSync(dst, mode)
      return
    }
    // シムは、動いているシム自身を書き換えても読み途中で壊れないよう、一時ファイルに書いて rename で置き換える。
    // 書き込み先がシンボリックリンクなら、実体のパスの隣に一時ファイルを置く
    let target = dst
    try {
      target = fs.realpathSync(dst)
    }
    catch {
      // 実体が無い（まだ無いファイル、または壊れたシンボリックリンク）。解決できる先が無いので、
      // dst を通常ファイルとして置き直す（壊れたリンクは通常ファイルに置き換わる）
    }
    const tmp = `${target}.tmp.${process.pid}`
    try {
      fs.writeFileSync(tmp, content)
      if (mode !== undefined) fs.chmodSync(tmp, mode)
      fs.renameSync(tmp, target)
    }
    catch (e) {
      fs.rmSync(tmp, { force: true })
      throw e
    }
  }

  // 1. 極小スタブシム（ひな形 templates/sfk/ と比べる。同期の本体 sync/sync.sh の変更ではシムの差分は出ない）
  const shims = [
    { src: path.join(tplDir, 'sfk/sync.sh'), rel: '.sfk/sync.sh', mode: 0o755 },
    { src: path.join(tplDir, 'sfk/run-hook.sh'), rel: '.sfk/run-hook.sh', mode: 0o755 },
    { src: path.join(tplDir, 'sfk/sfk'), rel: '.sfk/sfk', mode: 0o755 },
  ]
  for (const shim of shims) {
    if (!fs.existsSync(shim.src)) continue
    const desired = fs.readFileSync(shim.src, 'utf8')
    const dst = path.join(projectRoot, shim.rel)
    const current = fs.existsSync(dst) ? fs.readFileSync(dst, 'utf8') : null
    if (current !== desired) {
      changes.push({ file: shim.rel, action: current === null ? 'create' : 'update' })
      if (apply) writeFileEnsured(shim.rel, desired, shim.mode, { atomic: true })
    }
  }

  // 2. JSON 非破壊マージ対象
  const jsonTargets = [
    { src: path.join(tplDir, 'claude/settings.json'), rel: '.claude/settings.json', merge: mergeClaudeSettings },
    { src: path.join(tplDir, 'agents/hooks.json'), rel: '.agents/hooks.json', merge: mergeAgyHooks },
    { src: path.join(tplDir, 'agents/skills.json'), rel: '.agents/skills.json', merge: mergeAgySkills },
    { src: path.join(tplDir, 'vscode/tasks.json'), rel: '.vscode/tasks.json', merge: mergeVscodeTasks },
  ]
  for (const item of jsonTargets) {
    if (!fs.existsSync(item.src)) continue
    const tpl = readJsonSafe(item.src)
    if (!tpl) continue
    const dst = path.join(projectRoot, item.rel)
    if (!fs.existsSync(dst)) {
      changes.push({ file: item.rel, action: 'create' })
      if (apply) writeFileEnsured(item.rel, `${JSON.stringify(tpl, null, 2)}\n`)
      continue
    }
    const existing = readJsonSafe(dst)
    if (!existing) continue // 構文エラーの既存ファイルは壊さない
    const merged = item.merge(existing, tpl)
    if (merged.changed) {
      changes.push({ file: item.rel, action: 'merge' })
      if (apply) writeFileEnsured(item.rel, `${JSON.stringify(merged.value, null, 2)}\n`)
    }
  }

  // 3. 存在しない場合のみ補完するテンプレート（既存があれば尊重）
  const createIfMissing = [
    { src: path.join(tplDir, 'orca/orca.yaml'), rel: 'orca.yaml' },
    { src: path.join(tplDir, 'github/ISSUE_TEMPLATE/feature.yml'), rel: '.github/ISSUE_TEMPLATE/feature.yml' },
    { src: path.join(tplDir, 'github/workflows/sfk-policy.yml'), rel: '.github/workflows/sfk-policy.yml' },
    { src: path.join(tplDir, 'docs/agents/issue-tracker.md'), rel: 'docs/agents/issue-tracker.md' },
    { src: path.join(tplDir, 'docs/agents/domain.md'), rel: 'docs/agents/domain.md' },
  ]
  for (const item of createIfMissing) {
    if (!fs.existsSync(item.src)) continue
    const dst = path.join(projectRoot, item.rel)
    if (!fs.existsSync(dst)) {
      changes.push({ file: item.rel, action: 'create' })
      if (apply) writeFileEnsured(item.rel, fs.readFileSync(item.src, 'utf8'))
    }
  }

  // 4. .gitignore の不足除外行を補完（.worktreeinclude が既に Git 追跡済みなら除外行は足さない）
  const gitignorePath = path.join(projectRoot, '.gitignore')
  const existingGitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : ''
  const ignoreWorktreeInclude = !isTracked(projectRoot, '.worktreeinclude')
  const gi = computeGitignorePatch(existingGitignore, { ignoreWorktreeInclude })
  if (gi.changed) {
    changes.push({ file: '.gitignore', action: existingGitignore ? 'merge' : 'create' })
    if (apply) writeFileEnsured('.gitignore', gi.content)
  }

  // 5. Git フックの入口: 共通フック置き場の中継を置き、sfk の hooksPath（.sfk/.githooks・旧式 .githooks）は外す
  //    実処理は sync/git-entry.sh（同期と同じ実装）。--check では変更が要る項目だけを数える。
  const gitEntry = path.join(kitDir, 'sync/git-entry.sh')
  if (fs.existsSync(gitEntry) && fs.existsSync(path.join(projectRoot, '.git'))) {
    const env = { ...process.env }
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k]
    const plan = spawnSync('bash', [gitEntry, projectRoot, 'hooks', '--dry-run', '--quiet'], { encoding: 'utf8', env })
    const lines = plan.status === 0 ? plan.stdout.split(/\r?\n/).filter(Boolean) : []
    if (lines.some(l => l.startsWith('relay'))) {
      changes.push({ file: 'git:hooks-relay', action: 'set (共通フック置き場の中継)' })
    }
    if (lines.includes('hooksPath')) {
      changes.push({ file: 'git:core.hooksPath', action: 'migrate (core.hooksPath を外し中継へ)' })
    }
    if (apply && lines.length > 0) {
      spawnSync('bash', [gitEntry, projectRoot, 'hooks', '--quiet'], { encoding: 'utf8', env })
    }
  }

  return changes
}

function main(argv) {
  const isApply = argv.includes('--apply')
  const isBrief = argv.includes('--brief')
  const projectRoot = resolveProjectRoot()
  const changes = planAndApply({ projectRoot, kitDir: KIT_DIR, apply: isApply })

  // 機械向け: 変更（--check では未反映）のファイルの一覧（1 行 1 つ）を --changes-file <パス> に書く
  const cfIdx = argv.indexOf('--changes-file')
  if (cfIdx >= 0 && argv[cfIdx + 1]) {
    try {
      fs.writeFileSync(argv[cfIdx + 1], changes.map(c => `${c.file}\n`).join(''))
    }
    catch (e) {
      console.error(`[sfk] 警告: --changes-file に書けませんでした（${e.code ?? e.message}）`)
    }
  }

  if (isApply) {
    if (changes.length === 0) {
      console.log('[sfk] シム・設定テンプレートはすでに最新です。')
      return 0
    }
    console.log('[sfk] シム・設定テンプレートを更新しました:')
    for (const c of changes) console.log(`  - [${c.action}] ${c.file}`)
    const gitFiles = changes.filter(c => !c.file.startsWith('git:'))
    if (gitFiles.length > 0) {
      console.log('[sfk] 変更された設定ファイルを `git diff` で確認のうえコミットしてください。')
    }
    return 0
  }

  // --check モード
  if (changes.length === 0) return 0
  if (isBrief) {
    process.stdout.write(changes.map(c => c.file).join(', '))
  }
  else {
    for (const c of changes) console.log(`${c.action}: ${c.file}`)
  }
  return 10
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2))
}
