// #73 R9 PR を作る前のフックの版の行の警告（#79 より前: pre-pr.sh が本文を確かめている間）。
// Claude は止めずに additionalContext で警告し、AGY は今までどおり {"decision":"allow"} を返す。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, git, gitInit, mkTmp } from './helpers/version.mjs'

after(cleanup)

const WARNING = 'PR の本文に sfk の版の行がありません。本文に「sfk: <.sfk/sfk version の出力>」の行を書く。'
const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')
let bin

function repoOn(branch) {
  const dir = mkTmp('sfk73-hook-')
  gitInit(dir, branch)
  fs.writeFileSync(path.join(dir, 'a'), '1')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'base\n\nNo-Issue: x'])
  git(dir, ['config', '--local', 'core.hooksPath', '.githooks'])
  return dir
}

function dispatch(tool, event, payload, cwd) {
  const r = spawnSync('bash', [DISPATCH, tool, event], {
    cwd,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: cleanEnv({ HOME: cwd, SFK_KIT_DIR: KIT_ROOT, SFK_PROJECT_ROOT: cwd, CLAUDE_PROJECT_DIR: cwd, PATH: `${bin}${path.delimiter}${process.env.PATH}` }),
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
const claude = (cmd, cwd) => dispatch('claude', 'pre-bash', { tool_input: { command: cmd } }, cwd)
const agy = (cmd, cwd) => dispatch('agy', 'pre-command', { cwd, toolCall: { name: 'run_command', args: { CommandLine: cmd } } }, cwd)

before(() => {
  bin = mkTmp('sfk73-ghfail-')
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
})

const NOLINE = 'gh pr create --title "t" --body "issue: #77"'
const WITHLINE = 'gh pr create --title "t" --body "issue: #77\nsfk: v0.2.0（29dc2670074e）"'

describe('#73 R9 Claude の pre-bash（gh pr create）', () => {
  it('#73 R9 Q01 版の行が無い → 止めず、additionalContext に警告（permissionDecision なし）', () => {
    const repo = repoOn('feature/issue77')
    const r = claude(NOLINE, repo)
    assert.equal(r.status, 0, r.err)
    const j = JSON.parse(r.out)
    assert.equal(j.hookSpecificOutput.additionalContext.includes(WARNING), true, r.out)
    assert.ok(!('permissionDecision' in j.hookSpecificOutput), r.out)
    assert.ok(!r.out.includes('permissionDecision'))
  })
  it('#73 R9 Q02 版の行がある → 出力は従来どおり（警告なし）', () => {
    const repo = repoOn('feature/issue77')
    const r = claude(WITHLINE, repo)
    assert.equal(r.status, 0, r.err)
    assert.equal(r.out.trim(), '')
  })
  it('#73 R9 Q02b --body-file の本文に版の行がある／無い', () => {
    const repo = repoOn('feature/issue77')
    fs.writeFileSync(path.join(repo, 'ok.md'), 'issue: #77\nsfk: unknown\n')
    fs.writeFileSync(path.join(repo, 'ng.md'), 'issue: #77\n')
    assert.equal(claude(`gh pr create --title t --body-file ${path.join(repo, 'ok.md')}`, repo).out.trim(), '')
    const j = JSON.parse(claude(`gh pr create --title t --body-file ${path.join(repo, 'ng.md')}`, repo).out)
    assert.ok(j.hookSpecificOutput.additionalContext.includes(WARNING))
    assert.ok(!('permissionDecision' in j.hookSpecificOutput))
  })
  it('#73 R9 Q03 #N が無くて止めるときは、止める理由だけ（版の警告を足さない）', () => {
    const repo = repoOn('feature/issue77')
    const r = claude('gh pr create --title t --body "no issue ref"', repo)
    const j = JSON.parse(r.out)
    assert.equal(j.hookSpecificOutput.permissionDecision, 'deny')
    assert.ok(!r.out.includes('sfk の版の行'), r.out)
    assert.ok(!('additionalContext' in j.hookSpecificOutput))
  })
  it('#73 R9 Q05 ブランチから issue 番号が取れずほかの確かめを飛ばすときも、本文を読めれば版の行を確かめる', () => {
    const repo = repoOn('topic/no-issue')
    const j = JSON.parse(claude('gh pr create --title t --body "just text"', repo).out)
    assert.ok(j.hookSpecificOutput.additionalContext.includes(WARNING))
    assert.ok(!('permissionDecision' in j.hookSpecificOutput))
    assert.equal(claude('gh pr create --title t --body "x\nsfk: v0.2.0（a）"', repo).out.trim(), '')
  })
  it('#73 R9 Q14 本文の 1 行目が sfk: の行でも版の行として数える（警告なし）', () => {
    const repo = repoOn('feature/issue77')
    assert.equal(claude('gh pr create --title t --body "sfk: v0.2.0（29dc2670074e）\nissue: #77"', repo).out.trim(), '')
    fs.writeFileSync(path.join(repo, 'first.md'), 'sfk: unknown\nissue: #77\n')
    assert.equal(claude(`gh pr create --title t --body-file ${path.join(repo, 'first.md')}`, repo).out.trim(), '')
  })
  it('#73 R9 Q15 1 行目が sfk: の行でも、#N が無ければ止める（理由に版の警告は足さない）', () => {
    const repo = repoOn('feature/issue77')
    const r = claude('gh pr create --title t --body "sfk: unknown\nno issue ref"', repo)
    const j = JSON.parse(r.out)
    assert.equal(j.hookSpecificOutput.permissionDecision, 'deny')
    assert.ok(!r.out.includes('sfk の版の行'))
  })
  it('#73 R9 Q07 本文を読めない（--body-file のファイルが無い）→ 版の行の警告は出さない', () => {
    const repo = repoOn('feature/issue77')
    const r = claude(`gh pr create --title t --body-file ${path.join(repo, 'missing.md')}`, repo)
    assert.ok(!r.out.includes('sfk の版の行'), r.out)
  })
  it('#73 R9 Q08 gh pr create でないコマンドには警告を出さない', () => {
    const repo = repoOn('feature/issue77')
    for (const cmd of ['gh pr view 1', 'git status', 'gh issue create --title t --body "x"']) assert.equal(claude(cmd, repo).out.trim(), '', cmd)
  })
  it('#73 R9 Q12 警告が出るときも標準出力は JSON 1 つだけ', () => {
    const repo = repoOn('feature/issue77')
    const r = claude(NOLINE, repo)
    assert.doesNotThrow(() => JSON.parse(r.out))
  })
})

describe('#73 R9 AGY の pre-command は警告を出さない', () => {
  it('#73 R9 Q09 版の行が無い本文でも {"decision":"allow"} だけを返す', () => {
    const repo = repoOn('feature/issue77')
    const r = agy(NOLINE, repo)
    assert.equal(r.out.trim(), '{"decision":"allow"}')
    assert.deepEqual(JSON.parse(r.out), { decision: 'allow' })
  })
  it('#73 R9 Q10 版の行がある本文も {"decision":"allow"}', () => {
    const repo = repoOn('feature/issue77')
    assert.deepEqual(JSON.parse(agy(WITHLINE, repo).out), { decision: 'allow' })
  })
  it('#73 R9 Q11 ほかの確かめで止めるとき（#N 無し）は deny と理由だけ、版の警告は混ぜない', () => {
    const repo = repoOn('feature/issue77')
    const j = JSON.parse(agy('gh pr create --title t --body "no issue ref"', repo).out)
    assert.equal(j.decision, 'deny')
    assert.ok(j.reason && !j.reason.includes('sfk の版の行'))
  })
  it('#73 R9 Q13 issue 番号が取れないブランチでも AGY は allow だけ', () => {
    const repo = repoOn('topic/no-issue')
    assert.deepEqual(JSON.parse(agy('gh pr create --title t --body "just text"', repo).out), { decision: 'allow' })
  })
})
