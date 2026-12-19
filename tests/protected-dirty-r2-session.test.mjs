// #88 R2 セッション開始のフック: 保護パスに未コミットの差分があれば 1 行で警告する（doctor と同じ判定）。
// Claude は additionalContext、AGY は厳密な protojson（injectSteps）を壊さない。止めない。
// 期待値は issue #88 の本文の R2 から決めている。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, git, gitInit, mkTmp } from './helpers/version.mjs'

after(cleanup)

const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')
let bin
let cache

before(() => {
  bin = mkTmp('sfk88-bin-')
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
  cache = mkTmp('sfk88-cache-')
})

function write(repo, rel, body) {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), body)
}

function makeRepo(config) {
  const repo = mkTmp('sfk88-ss-')
  gitInit(repo, 'main')
  write(repo, '.claude/settings.json', '{}\n')
  write(repo, '.sfk/sync.sh', '#!/bin/bash\n')
  write(repo, 'src/app.txt', 'x\n')
  write(repo, 'extra/conf.txt', 'x\n')
  if (config) write(repo, '.sfk/config.json', `${JSON.stringify(config)}\n`)
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '-m', 'base'])
  return repo
}

function sessionStart(tool, repo, extraEnv = {}) {
  const r = spawnSync('bash', [DISPATCH, tool, 'session-start'], {
    cwd: repo,
    input: JSON.stringify({ cwd: repo }),
    encoding: 'utf8',
    env: cleanEnv({
      HOME: repo,
      SFK_KIT_DIR: KIT_ROOT,
      SFK_OFFLINE: '1',
      SFK_CACHE_DIR: cache,
      SFK_LOCAL_SOURCE: KIT_ROOT,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      ...extraEnv,
    }),
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}

const HEAD = '[sfk] 警告: sfk の保護パスに未コミットの差分があります'

function claudeContext(r) {
  return JSON.parse(r.out).hookSpecificOutput.additionalContext
}
function agyText(r) {
  const j = JSON.parse(r.out)
  assert.deepEqual(Object.keys(j), ['injectSteps'])
  return j.injectSteps.map(s => s.systemMessage.systemMessage).join('\n')
}
function warningLines(text) {
  return text.split('\n').filter(l => l.includes(HEAD))
}

describe('#88 R2 Claude のセッション開始', () => {
  it('#88 R2 S01 差分が無い → 警告なし', () => {
    const r = sessionStart('claude', makeRepo())
    assert.equal(r.status, 0, r.err)
    assert.equal(warningLines(claudeContext(r)).length, 0)
  })

  it('#88 R2 S02 差分あり → 1 行の警告に件数・パス・2 択・doctor の案内', () => {
    const repo = makeRepo()
    write(repo, '.claude/settings.json', '{"x":1}\n')
    write(repo, '.sfk/sync.sh', '#!/bin/bash\necho\n')
    write(repo, 'src/app.txt', 'changed\n')
    const r = sessionStart('claude', repo)
    assert.equal(r.status, 0, r.err)
    const lines = warningLines(claudeContext(r))
    assert.equal(lines.length, 1)
    const l = lines[0]
    assert.ok(l.includes('2 件'), l)
    assert.ok(l.includes('.claude/settings.json') && l.includes('.sfk/sync.sh'), l)
    assert.ok(!l.includes('src/app.txt'), l)
    assert.match(l, /同期の取り込み/)
    assert.match(l, /起点の版に戻す/)
    assert.match(l, /\.sfk\/sfk doctor/)
    // 止めない（permissionDecision などを出さない）
    assert.ok(!r.out.includes('permissionDecision'))
  })

  it('#88 R2 S03 6 件以上は 5 件まで並べて「ほか」を付ける', () => {
    const repo = makeRepo()
    for (let i = 0; i < 7; i++) write(repo, `.claude/agents/a${i}.md`, 'x\n')
    git(repo, ['add', '.claude/agents'])
    const l = warningLines(claudeContext(sessionStart('claude', repo)))[0]
    assert.ok(l.includes('7 件'), l)
    assert.equal((l.match(/\.claude\/agents\/a\d\.md/g) || []).length, 5, l)
    assert.match(l, /ほか/)
  })

  it('#88 R2 S04 doctor と同じ判定: policy.protectedPaths の追加は警告、protectedPathsAllow は外す', () => {
    const repo = makeRepo({ policy: { protectedPaths: ['extra/'], protectedPathsAllow: ['.claude/settings.json'] } })
    write(repo, 'extra/conf.txt', 'changed\n')
    write(repo, '.claude/settings.json', '{"x":1}\n')
    const l = warningLines(claudeContext(sessionStart('claude', repo)))[0]
    assert.ok(l && l.includes('extra/conf.txt'), l)
    assert.ok(!l.includes('.claude/settings.json'), l)
  })
})

describe('#88 R2 AGY のセッション開始', () => {
  it('#88 R2 S05 差分が無い → 警告なし、出力は厳密な JSON', () => {
    const r = sessionStart('agy', makeRepo())
    assert.equal(r.status, 0, r.err)
    assert.equal(warningLines(agyText(r)).length, 0)
  })

  it('#88 R2 S06 差分あり → injectSteps の中に 1 行の警告（stdout は JSON だけ）', () => {
    const repo = makeRepo()
    write(repo, '.claude/settings.json', '{"x":1}\n')
    const r = sessionStart('agy', repo)
    assert.equal(r.status, 0, r.err)
    // stdout 全体が 1 つの JSON として読めること（ログが混ざらない）は agyText の JSON.parse で確かめる
    const lines = warningLines(agyText(r))
    assert.equal(lines.length, 1)
    assert.ok(lines[0].includes('.claude/settings.json'))
  })

  it('#88 R2 S07 同期の知らせがあっても、警告は本文側に入り JSON は壊れない', () => {
    const repo = makeRepo()
    write(repo, '.claude/settings.json', '{"x":1}\n')
    const r = sessionStart('agy', repo, { SFK_SYNC_NOTICE: 'sync notice' })
    const text = agyText(r)
    assert.ok(text.includes('sync notice'))
    assert.equal(warningLines(text).length, 1)
  })
})
