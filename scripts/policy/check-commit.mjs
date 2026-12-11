#!/usr/bin/env node
/**
 * コミットの直前の決まりの確かめ。git の commit-msg フックから呼ぶ。
 *
 *   node scripts/policy/check-commit.mjs <コミットのメッセージのファイル>
 */
import fs from 'node:fs'
import { currentBranch, git, lines, loadPolicy, lookupIssue, repoRoot, runCustomChecks } from './git.mjs'
import { judgeCochange, judgeIssueBranch, judgeIssueLookup, judgeRetiredFiles, judgeSpecFiles, readTrailers, specsDirOf } from './lib.mjs'
import { existsAt, judgeRequirementCollisions, judgeSpecIndexTexts } from './specs.mjs'

function main(argv) {
  const messageFile = argv[0]
  if (!messageFile) {
    console.error('使い方: node scripts/policy/check-commit.mjs <コミットのメッセージのファイル>')
    return 2
  }
  const root = repoRoot()
  if (git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], root) !== null) return 0

  const policy = loadPolicy(root)
  const specsDir = specsDirOf(policy)
  const trailers = readTrailers(fs.readFileSync(messageFile, 'utf8'))
  const files = lines(git(['diff', '--cached', '--name-only', '--no-renames'], root))
  const written = lines(git(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=AM'], root))
  const violations = []
  const warnings = []

  const branch = judgeIssueBranch(currentBranch(root), trailers, policy)
  if (branch.kind === 'violation') violations.push(branch.message)
  if (branch.kind === 'check') {
    const judged = judgeIssueLookup(branch.issue, lookupIssue(branch.issue, root))
    if (judged.kind === 'violation') violations.push(judged.message)
    if (judged.kind === 'warning') warnings.push(judged.message)
  }
  violations.push(...judgeCochange(files, trailers, policy))
  violations.push(...judgeSpecFiles(written, policy))
  violations.push(...judgeRetiredFiles(written, policy))
  violations.push(...judgeSpecIndexTexts(written.map(file => ({ file, text: git(['show', `:${file}`], root) ?? '' })), specsDir))

  const added = lines(git(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=A'], root))
  const defaultBase = `origin/${policy.defaultBaseBranch ?? 'main'}`
  if (git(['rev-parse', '-q', '--verify', `refs/remotes/${defaultBase}`], root) !== null) {
    violations.push(...judgeRequirementCollisions(added, existsAt(defaultBase, root), defaultBase, specsDir))
  }

  violations.push(...runCustomChecks(policy.customCommitChecks, { root, changedFiles: files }))

  for (const warning of warnings) console.error(`[決まりの確かめ] 注意: ${warning}`)
  if (violations.length === 0) return 0
  console.error('[決まりの確かめ] コミットを止めました（.sfk/config.json）。')
  for (const violation of violations) console.error(`- ${violation}`)
  return 1
}

process.exitCode = main(process.argv.slice(2))
