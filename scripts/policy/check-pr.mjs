#!/usr/bin/env node
/**
 * PR の決まりの確かめ。CI の policy ジョブから呼ぶ。
 *
 *   node scripts/policy/check-pr.mjs --base-ref <取り込む先> --head-ref <PR のブランチ> --base <sha> --head <sha> [--body-file <PR の本文>] [--default-branch <リポジトリのデフォルトブランチ>]
 *
 * --default-branch が無いときは git symbolic-ref refs/remotes/origin/HEAD から決める。決まらなければ、Closes の確かめはしない。
 */
import fs from 'node:fs'
import { git, lines, loadPolicy, lookupIssue, repoRoot, runCustomChecks } from './git.mjs'
import { VERSION_LINE_WARNING, hasVersionLine, issueNumberOf, judgeClosingKeyword, judgeCochange, judgeIssueLookup, judgeRetiredFiles, judgeSpecFiles, mentionsIssue, readTrailers, specsDirOf } from './lib.mjs'
import { buildSpecChanges, collectSpecChanges, existsAt, judgePrSpecSection, judgeRequirementCollisions, judgeSpecIndexTexts } from './specs.mjs'

function readArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 2) args[argv[index].replace(/^--/, '')] = argv[index + 1]
  return args
}

/** リポジトリのデフォルトブランチ。引数が無ければ origin/HEAD から読む。決まらなければ null */
function defaultBranchOf(explicit, root) {
  if (explicit) return explicit
  const ref = git(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], root)?.trim() ?? ''
  return ref.startsWith('origin/') ? ref.slice('origin/'.length) || null : null
}

/** GitHub Actions の注釈（改行は %0A にする） */
function annotate(level, message) {
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`)
}

function main(argv) {
  const args = readArgs(argv)
  const root = repoRoot()
  const policy = loadPolicy(root)
  const specsDir = specsDirOf(policy)
  const releaseBranches = new Set(policy.releaseBranches ?? ['main', 'staging'])

  if (releaseBranches.has(args['head-ref']) && releaseBranches.has(args['base-ref'])) {
    console.log(`${args['head-ref']} → ${args['base-ref']}（リリース）の PR なので、決まりは確かめません。`)
    return 0
  }

  const violations = []
  const warnings = []
  const commits = lines(git(['rev-list', '--no-merges', '--reverse', `${args.base}..${args.head}`], root))
  const messages = new Map(commits.map(sha => [sha, git(['log', '-1', '--format=%B', sha], root) ?? '']))

  const body = args['body-file'] ? fs.readFileSync(args['body-file'], 'utf8') : ''
  const issue = issueNumberOf(args['head-ref'] ?? null, policy.issueBranch)
  if (issue === null) {
    const missing = commits.filter(sha => !readTrailers(messages.get(sha)).has(policy.trailers.noIssue))
    if (missing.length > 0) {
      violations.push(`PR のブランチ（${args['head-ref']}）が feature/issue<N> ではなく、「${policy.trailers.noIssue}: <理由>」の無いコミットがあります: ${missing.map(sha => sha.slice(0, 7)).join(', ')}。作業は issue を立て、${policy.branchFrom ?? 'origin/main'} から feature/issue<N> を切って行う。`)
    }
  }
  else {
    const judged = judgeIssueLookup(issue, lookupIssue(issue, root))
    if (judged.kind === 'violation') violations.push(judged.message)
    if (judged.kind === 'warning') warnings.push(judged.message)
    if (!mentionsIssue(body, issue)) violations.push(`PR の本文が issue #${issue} を指していません。本文に「issue: #${issue}」の行を書く。`)
    const closing = judgeClosingKeyword({ body, issue, baseRef: args['base-ref'] ?? null, defaultBranch: defaultBranchOf(args['default-branch'], root) })
    if (closing !== null) warnings.push(closing)
  }

  if (!hasVersionLine(body)) warnings.push(VERSION_LINE_WARNING)

  const allChangedFiles = new Set()
  for (const sha of commits) {
    const message = messages.get(sha)
    const trailers = readTrailers(message)
    const files = lines(git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', '--root', sha], root))
    files.forEach(file => allChangedFiles.add(file))
    const written = lines(git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', '--root', '--diff-filter=AM', sha], root))
    const subject = message.split('\n')[0]
    const indexes = written.map(file => ({ file, text: git(['show', `${sha}:${file}`], root) ?? '' }))
    for (const found of [...judgeCochange(files, trailers, policy), ...judgeSpecFiles(written, policy), ...judgeRetiredFiles(written, policy), ...judgeSpecIndexTexts(indexes, specsDir)]) {
      violations.push(`${sha.slice(0, 7)}「${subject}」: ${found}`)
    }
  }

  violations.push(...runCustomChecks(policy.customPrChecks, { root, changedFiles: [...allChangedFiles] }))

  const specChanges = (policy.maintainedSpecs ?? []).length > 0
    ? buildSpecChanges(collectSpecChanges(args.base, specsDir, root), policy.maintainedSpecs, specsDir)
    : ''
  const missingSection = judgePrSpecSection(specChanges, body)
  if (missingSection !== null) violations.push(missingSection)

  const mergeBase = git(['merge-base', args.base, args.head], root)?.trim() ?? args.base
  const added = lines(git(['diff', '--name-only', '--no-renames', '--diff-filter=A', mergeBase, args.head], root))
  violations.push(...judgeRequirementCollisions(added, existsAt(args.base, root), args['base-ref'] ?? args.base, specsDir))

  warnings.forEach(warning => annotate('warning', warning))
  violations.forEach(violation => annotate('error', violation))
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = violations.length === 0
      ? `## 決まりの確かめ\n\n通りました（コミット ${commits.length} 件）。\n`
      : `## 決まりの確かめ\n\n${violations.map(violation => `- ${violation.replace(/\n/g, '\n  ')}`).join('\n')}\n`
    const notes = warnings.length === 0 ? '' : `\n### 警告\n\n${warnings.map(warning => `- ${warning.replace(/\n/g, '\n  ')}`).join('\n')}\n`
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}${notes}\n${specChanges === '' ? '## 仕様の変更点\n\n保守する仕様書の変更はありません。\n' : specChanges}`)
  }
  if (violations.length === 0) {
    console.log(`決まりの確かめ: 通りました（コミット ${commits.length} 件）。`)
    return 0
  }
  return 1
}

process.exitCode = main(process.argv.slice(2))
