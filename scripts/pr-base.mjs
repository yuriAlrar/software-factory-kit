#!/usr/bin/env node
/**
 * PR の宛先ブランチを自動判定する（review-requester / .sfk/sfk pr-base が使う）。
 *
 *   node scripts/pr-base.mjs            宛先のブランチ名を 1 行で出す
 *   node scripts/pr-base.mjs --why      宛先と、候補にしたブランチを出す
 *
 * 基本は .sfk/config.json の git.defaultBaseBranch（既定 main）。
 * 今のブランチが、まだ origin/<defaultBaseBranch> に入っていないほかの origin/feature/issue<N> の上に積んであるときは、
 * そのうちいちばん近い（HEAD までのコミット数が少ない）ブランチを宛先にする。
 * 下に積んであるローカル issue ブランチに未 push のコミットがあれば終了コード 3 で止める。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, resolveProjectRoot } from './config.mjs'

/**
 * 宛先を決める。
 * @param {{ name: string, stacked: boolean, merged: boolean, distance: number }[]} branches
 * @param {string} [defaultBase]
 * @returns {{ base: string, candidates: string[] }}
 */
export function chooseBase(branches, defaultBase = 'main') {
  const candidates = branches
    .filter(branch => branch.stacked && !branch.merged && branch.distance > 0)
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
  return {
    base: candidates[0]?.name ?? defaultBase,
    candidates: candidates.map(branch => `${branch.name}（${branch.distance} コミット下）`),
  }
}

/**
 * 下に積んであるのに、push していない issue のブランチを返す。
 * @param {{ name: string, stacked: boolean, merged: boolean, pushed: boolean }[]} localBranches
 * @returns {string[]}
 */
export function findUnpushed(localBranches) {
  return localBranches.filter(branch => branch.stacked && !branch.merged && !branch.pushed).map(branch => branch.name).sort()
}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() }
}

function collectBranches(cwd, defaultBase, issuePattern) {
  const current = git(['symbolic-ref', '--short', '-q', 'HEAD'], cwd).out
  const baseRef = git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${defaultBase}`], cwd).ok ? `origin/${defaultBase}` : null
  const refs = git(['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/'], cwd).out.split('\n').filter(Boolean)
  const re = new RegExp(issuePattern)
  return refs
    .filter(ref => ref.startsWith('origin/') && ref !== `origin/${current}` && re.test(ref.slice('origin/'.length)))
    .map(ref => ({
      name: ref.slice('origin/'.length),
      stacked: git(['merge-base', '--is-ancestor', ref, 'HEAD'], cwd).ok,
      merged: baseRef !== null && git(['merge-base', '--is-ancestor', ref, baseRef], cwd).ok,
      distance: Number(git(['rev-list', '--count', `${ref}..HEAD`], cwd).out || 0),
    }))
}

function collectLocalBranches(cwd, defaultBase, issuePattern) {
  const current = git(['symbolic-ref', '--short', '-q', 'HEAD'], cwd).out
  const baseRef = git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${defaultBase}`], cwd).ok ? `origin/${defaultBase}` : null
  const re = new RegExp(issuePattern)
  return git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], cwd).out.split('\n').filter(Boolean)
    .filter(name => re.test(name) && name !== current)
    .map(name => ({
      name,
      stacked: git(['merge-base', '--is-ancestor', name, 'HEAD'], cwd).ok,
      merged: baseRef !== null && git(['merge-base', '--is-ancestor', name, baseRef], cwd).ok,
      pushed: git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${name}`], cwd).ok && git(['merge-base', '--is-ancestor', name, `origin/${name}`], cwd).ok,
    }))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolveProjectRoot()
  const config = loadConfig(root)
  const defaultBase = config.git.defaultBaseBranch || 'main'
  const issuePattern = config.git.issueBranch || '^feature/issue(\\d+)$'

  const unpushed = findUnpushed(collectLocalBranches(root, defaultBase, issuePattern))
  if (unpushed.length > 0) {
    console.error(`下に積んである issue のブランチに、push していないコミットがあります（${unpushed.join('、')}）。先に push しないと、この PR に下のブランチのコミットが混ざる。push してから流し直す。`)
    process.exit(3)
  }
  const { base, candidates } = chooseBase(collectBranches(root, defaultBase, issuePattern), defaultBase)
  console.log(base)
  if (process.argv.includes('--why')) {
    console.log(candidates.length === 0
      ? `まだ ${defaultBase} に入っていない issue のブランチの上には積んでいないので、${defaultBase}。`
      : `まだ ${defaultBase} に入っていない issue のブランチの上に積んである: ${candidates.join('、')}。いちばん近いものを宛先にした。`)
  }
}
