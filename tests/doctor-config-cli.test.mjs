import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'

import { cleanEnv, fakeGhDir, makeRepo, pathWithGh, pathWithoutGh, SFK_BIN } from './helpers/doctor-config.mjs'

// #4 bin/sfk doctor を丸ごと流す結合の形（重いため tests/doctor-config.test.mjs から分け、並列に流す）。

const BASH = ['/bin/bash', '/usr/bin/bash'].find(p => existsSync(p)) ?? 'bash'

describe('#4 R8 doctor から使う（フェイルオープン）', () => {
  function doctor(repo, env) {
    const r = spawnSync(BASH, [SFK_BIN, 'doctor'], { cwd: repo, env: cleanEnv({ SFK_PROJECT_ROOT: repo, ...env }), encoding: 'utf8' })
    return { out: r.stdout, code: r.status }
  }

  it('#4 R1〜R4 R8: 4 つのずれを含む config で doctor を流すと、それぞれ WARN が出て、終了コードは変わらない', () => {
    const pkg = JSON.stringify({ scripts: { test: 'node --test' } })
    const drift = {
      git: { defaultBaseBranch: 'staging', releaseBranches: ['main'] },
      commands: { test: 'npm test', lint: 'npm run lint', testWatchPaths: ['nowhere/'] },
      wiki: { enabled: true },
    }
    const clean = {
      git: { defaultBaseBranch: 'main', releaseBranches: ['main'] },
      commands: { test: 'npm test', testWatchPaths: ['README'] },
      wiki: { enabled: true },
    }
    const bad = makeRepo({ files: { 'package.json': pkg }, config: drift })
    const good = makeRepo({ files: { 'package.json': pkg }, config: clean })
    const badGh = fakeGhDir('false')
    const goodGh = fakeGhDir('true')
    const b = doctor(bad, { PATH: pathWithGh(badGh) })
    const g = doctor(good, { PATH: pathWithGh(goodGh) })
    assert.match(b.out, /\[WARN\] git\.defaultBaseBranch・git\.releaseBranches のブランチが origin にありません: staging/)
    assert.match(b.out, /\[WARN\] commands\.lint の npm スクリプト lint が package\.json の scripts にありません/)
    assert.match(b.out, /\[WARN\] commands\.testWatchPaths に実在しないパスがあります: nowhere\//)
    assert.match(b.out, /\[WARN\] wiki\.enabled が true ですが、GitHub 側で Wiki が無効です/)
    assert.equal(b.code, g.code)
    assert.doesNotMatch(g.out, /origin にありません|scripts にありません|実在しないパス|Wiki が無効/)
  })

  it('#4 R8: origin も gh も無い環境でも doctor は最後まで流れ、確かめられない項目を [INFO] で示す', () => {
    const repo = makeRepo({ origin: 'none', config: { git: { defaultBaseBranch: 'develop' }, wiki: { enabled: true } } })
    const r = doctor(repo, { PATH: pathWithoutGh() })
    assert.match(r.out, /\[INFO\] origin が無いため、宛先・リリースブランチ/)
    assert.match(r.out, /\[INFO\] .*Wiki が有効か/)
    assert.match(r.out, /--- 結果: OK \d+ \/ WARN \d+ \/ NG 0 ---/)
    assert.equal(r.code, 0)
  })
})
