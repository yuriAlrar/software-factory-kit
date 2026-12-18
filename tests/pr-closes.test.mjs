import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { closesIssue, judgeClosingKeyword, refsIssue } from '../scripts/policy/lib.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const CHECK_PR = path.join(KIT_ROOT, 'scripts/policy/check-pr.mjs')
const tempDirs = []

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

/** 親の GIT_*・SFK_*・CLAUDE_* を除いた環境 */
function cleanEnv(extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(GIT_|SFK_|CLAUDE_)/.test(key) || key === 'GITHUB_STEP_SUMMARY') continue
    env[key] = value
  }
  return { ...env, ...extra }
}

describe('#55 R3 closesIssue: クローズキーワード付きの #N', () => {
  for (const keyword of ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved']) {
    it(`「${keyword} #12」を閉じる書き方と見る`, () => {
      assert.equal(closesIssue(`issue: #12\n${keyword} #12\n`, 12), true)
    })
  }
  it('大文字小文字を問わない（Closes / CLOSES / Fixes）', () => {
    assert.equal(closesIssue('Closes #12', 12), true)
    assert.equal(closesIssue('CLOSES #12', 12), true)
    assert.equal(closesIssue('Fixes #12', 12), true)
  })
  it('キーワードのあとの「:」を認める（Closes: #12）', () => {
    assert.equal(closesIssue('Closes: #12', 12), true)
  })
  it('「issue: #12」だけではクローズキーワードと見ない', () => {
    assert.equal(closesIssue('issue: #12（題）', 12), false)
  })
  it('ほかの番号（#123・#1）は当たらない', () => {
    assert.equal(closesIssue('Closes #123', 12), false)
    assert.equal(closesIssue('Closes #1', 12), false)
  })
  it('キーワードが語の一部（Encloses など）なら当たらない', () => {
    assert.equal(closesIssue('Encloses #12', 12), false)
  })
})

describe('#55 R5 refsIssue: 閉じない明示（Refs #N）', () => {
  it('「Refs #12」「refs: #12」を閉じない明示と見る', () => {
    assert.equal(refsIssue('Refs #12', 12), true)
    assert.equal(refsIssue('refs: #12', 12), true)
  })
  it('ほかの番号の Refs は当たらない', () => {
    assert.equal(refsIssue('Refs #120', 12), false)
  })
})

describe('#55 R3 / R5 judgeClosingKeyword', () => {
  const body = 'issue: #12（題）\n\n## 変更の概要\n'
  it('#55 R3 デフォルトブランチ宛てで Closes が無いと警告の文を返す', () => {
    const warning = judgeClosingKeyword({ body, issue: 12, baseRef: 'main', defaultBranch: 'main' })
    assert.equal(typeof warning, 'string')
    assert.match(warning, /Closes #12/)
  })
  it('#55 R3 Closes #12 があれば警告しない', () => {
    assert.equal(judgeClosingKeyword({ body: `${body}Closes #12\n`, issue: 12, baseRef: 'main', defaultBranch: 'main' }), null)
  })
  it('#55 R3 ほかの issue を閉じる書き方（Closes #13）では足りない', () => {
    assert.notEqual(judgeClosingKeyword({ body: `${body}Closes #13\n`, issue: 12, baseRef: 'main', defaultBranch: 'main' }), null)
  })
  it('#55 R3 宛先がデフォルトブランチでない（staging・積み重ね）なら警告しない', () => {
    assert.equal(judgeClosingKeyword({ body, issue: 12, baseRef: 'staging', defaultBranch: 'main' }), null)
    assert.equal(judgeClosingKeyword({ body, issue: 12, baseRef: 'feature/issue11', defaultBranch: 'main' }), null)
  })
  it('#55 R3 デフォルトブランチが決まらない（null・空）なら警告しない（フェイルオープン）', () => {
    assert.equal(judgeClosingKeyword({ body, issue: 12, baseRef: 'main', defaultBranch: null }), null)
    assert.equal(judgeClosingKeyword({ body, issue: 12, baseRef: 'main', defaultBranch: '' }), null)
  })
  it('#55 R3 issue ブランチでない PR（issue が null）には出さない', () => {
    assert.equal(judgeClosingKeyword({ body, issue: null, baseRef: 'main', defaultBranch: 'main' }), null)
  })
  it('#55 R5 Refs #12 を明示すれば警告しない', () => {
    assert.equal(judgeClosingKeyword({ body: `${body}Refs #12\n`, issue: 12, baseRef: 'main', defaultBranch: 'main' }), null)
  })
})

/**
 * main と feature/issue12 を持つリポジトリを作る。origin/HEAD → origin/main を置く。gh は偽物（開いた issue を返す）。
 * @param {{ originHead?: boolean }} options
 */
function makeRepo({ originHead = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-pr-closes-'))
  tempDirs.push(base)
  const repo = path.join(base, 'repo')
  const bin = path.join(base, 'bin')
  fs.mkdirSync(repo)
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nprintf \'%s\\n\' \'{"state":"OPEN","title":"t","body":""}\'\n', { mode: 0o755 })
  const env = cleanEnv({ HOME: base, GIT_CONFIG_NOSYSTEM: '1', PATH: `${bin}${path.delimiter}${process.env.PATH}` })
  const run = args => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  run(['init', '-q', '-b', 'main'])
  run(['config', 'user.email', 'test@example.com'])
  run(['config', 'user.name', 'test'])
  run(['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  run(['add', '.'])
  run(['commit', '-q', '-m', '初め', '-m', 'No-Issue: テストの土台'])
  const baseSha = run(['rev-parse', 'HEAD'])
  run(['update-ref', 'refs/remotes/origin/main', baseSha])
  if (originHead) run(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'])
  run(['switch', '-q', '-c', 'feature/issue12'])
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n')
  run(['add', '.'])
  run(['commit', '-q', '-m', '作業', '-m', '#12'])
  const headSha = run(['rev-parse', 'HEAD'])
  return { base, repo, env, baseSha, headSha }
}

/** check-pr.mjs はリポジトリを書き換えないので、origin/HEAD のあり・なしごとに 1 つずつ作って使い回す */
const fixtures = new Map()
function repoWith(originHead) {
  if (!fixtures.has(originHead)) fixtures.set(originHead, makeRepo({ originHead }))
  return fixtures.get(originHead)
}

function checkPr(fixture, { baseRef = 'main', headRef = 'feature/issue12', body, defaultBranch } = {}) {
  const bodyFile = path.join(fs.mkdtempSync(path.join(fixture.base, 'body-')), 'body.md')
  fs.writeFileSync(bodyFile, body)
  const args = [CHECK_PR, '--base-ref', baseRef, '--head-ref', headRef, '--base', fixture.baseSha, '--head', fixture.headSha, '--body-file', bodyFile]
  if (defaultBranch !== undefined) args.push('--default-branch', defaultBranch)
  const result = spawnSync('node', args, { cwd: fixture.repo, env: { ...fixture.env, SFK_PROJECT_ROOT: fixture.repo }, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

const closingWarning = /::warning::デフォルトブランチ（main）宛ての PR の本文に「Closes #12」がありません/

describe('#55 R3 check-pr.mjs（CI の policy ジョブ）', () => {
  it('#55 R3 --default-branch 宛てで Closes が無いと警告を出し、違反にはしない（終了コード 0）', () => {
    const fixture = repoWith(false)
    const result = checkPr(fixture, { body: 'issue: #12\n', defaultBranch: 'main' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, closingWarning)
    assert.doesNotMatch(result.stdout, /::error::/)
  })
  it('#55 R3 --default-branch が無ければ origin/HEAD からデフォルトブランチを決める', () => {
    const fixture = repoWith(true)
    const result = checkPr(fixture, { body: 'issue: #12\n' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, closingWarning)
  })
  it('#55 R3 --default-branch が空で origin/HEAD も無ければ警告しない（フェイルオープン）', () => {
    const fixture = repoWith(false)
    const result = checkPr(fixture, { body: 'issue: #12\n', defaultBranch: '' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout, /Closes #12/)
  })
  it('#55 R3 Closes #12 があれば警告しない', () => {
    const fixture = repoWith(true)
    const result = checkPr(fixture, { body: 'issue: #12\nsfk: v0.2.0（0123456789ab）\nCloses #12\n', defaultBranch: 'main' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout, /::warning::/)
  })
  it('#55 R3 宛先がデフォルトブランチでない（staging）なら警告しない', () => {
    const fixture = repoWith(true)
    const result = checkPr(fixture, { baseRef: 'staging', body: 'issue: #12\n', defaultBranch: 'main' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout, /Closes #12/)
  })
  it('#55 R3 --default-branch と origin/HEAD が食い違うときは --default-branch で決める', () => {
    const fixture = repoWith(true) // origin/HEAD → origin/main
    const toOriginHead = checkPr(fixture, { baseRef: 'main', body: 'issue: #12\n', defaultBranch: 'develop' })
    assert.equal(toOriginHead.status, 0, toOriginHead.stdout + toOriginHead.stderr)
    assert.doesNotMatch(toOriginHead.stdout, /Closes #12/)
    const toExplicit = checkPr(fixture, { baseRef: 'develop', body: 'issue: #12\n', defaultBranch: 'develop' })
    assert.equal(toExplicit.status, 0, toExplicit.stdout + toExplicit.stderr)
    assert.match(toExplicit.stdout, /::warning::デフォルトブランチ（develop）宛ての PR の本文に「Closes #12」がありません/)
  })
  it('#55 R3 リリース PR（staging → main）には警告しない', () => {
    const fixture = repoWith(true)
    const result = checkPr(fixture, { baseRef: 'main', headRef: 'staging', body: 'リリース\n', defaultBranch: 'main' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout, /::warning::/)
  })
  it('#55 R5 Refs #12 を明示すれば警告しない', () => {
    const fixture = repoWith(true)
    const result = checkPr(fixture, { body: 'issue: #12\nsfk: v0.2.0（0123456789ab）\nRefs #12\n', defaultBranch: 'main' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout, /::warning::/)
  })
})

describe('#55 R1 / R2 / R4 資料', () => {
  const read = file => fs.readFileSync(path.join(KIT_ROOT, file), 'utf8')
  it('#55 R1 review-requester の本文の形に、デフォルトブランチ宛てのときの Closes #<N> がある', () => {
    const text = read('harness/agents/review-requester.md')
    assert.match(text, /<宛先がデフォルトブランチのときだけ>Closes #<N>/)
    assert.match(text, /refs\/remotes\/origin\/HEAD/)
  })
  it('#55 R2 review-requester が、デフォルトブランチでない宛先には Closes を書かないと定める', () => {
    assert.match(read('harness/agents/review-requester.md'), /宛先がデフォルトブランチでないとき[^\n]*書かない/)
  })
  for (const file of ['harness/rules/process.md', 'templates/docs/agents/issue-tracker.md', 'docs/agents/issue-tracker.md']) {
    it(`#55 R4 ${file} に、デフォルトブランチ宛てなら Closes #N も書くことと Refs #N の逃げ道がある`, () => {
      const text = read(file)
      assert.match(text, /issue: #N/)
      assert.match(text, /デフォルトブランチ[^\n]*Closes #N/)
      assert.match(text, /Refs #N/)
    })
  }
})
