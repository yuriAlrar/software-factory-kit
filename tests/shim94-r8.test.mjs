// #94 R8 任せるときの引き継ぎと出力（結合）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  cleanEnv, cleanup, cloneProject, insertAfterShebang, lines, makeKit, makeTemplateProject, mkTmp, pointRemote, readCalls, readF, runShim, variantKit,
  writeStub,
} from './helpers/shim94.mjs'
import { spawnSync } from 'node:child_process'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

const slot = (cache) => path.join(cache, 'acme_kit-fixture', 'main', 'src')
const ARGS = ['--quiet', '--no-upgrade-check', '--status-file', 'some status', '--force', '--unknown-flag', 'a b', '']

/** 任せ方ごとの準備。stub が呼ばれる形を作る */
const routes = {
  'R1（キット）': () => {
    const repo = cloneProject(tpl)
    const log = path.join(mkTmp('sfk94-w-'), 'calls.log')
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'T')
    return { repo, log, env: {} }
  },
  'R7（ローカルの取得元）': () => {
    const repo = cloneProject(tpl)
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    const log = path.join(mkTmp('sfk94-w-'), 'calls.log')
    const src = mkTmp('sfk94-src-')
    writeStub(path.join(src, 'sync/sync.sh'), 'T')
    return { repo, log, env: { SFK_LOCAL_SOURCE: src } }
  },
  'R7（キャッシュ）': () => {
    const repo = cloneProject(tpl)
    pointRemote(repo)
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    const log = path.join(mkTmp('sfk94-w-'), 'calls.log')
    const cache = mkTmp('sfk94-c-')
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'T')
    return { repo, log, env: { SFK_CACHE_DIR: cache } }
  },
}

describe('#94 R8 引数・環境変数・標準入力をそのまま引き継ぐ', { concurrency: 4 }, () => {
  for (const [name, make] of Object.entries(routes)) {
    it(`#94 R8: ${name}: 受け取った引数（知らない引数・空白入り・空文字も）を同じ順でそのまま渡す`, () => {
      const { repo, log, env } = make()
      const r = runShim(repo, ARGS, { STUB_LOG: log, SFK_OFFLINE: '1', ...env })
      assert.equal(r.status, 0, r.stderr)
      const calls = readCalls(log)
      assert.equal(calls.length, 1)
      assert.deepEqual(calls[0].args, ARGS)
    })

    it(`#94 R8: ${name}: 環境変数（SFK_WORKTREE_CREATED・SFK_OFFLINE・SFK_CACHE_DIR・SFK_LOCAL_SOURCE・そのほか）をそのまま引き継ぐ`, () => {
      const { repo, log, env } = make()
      const cacheDir = env.SFK_CACHE_DIR || mkTmp('sfk94-c-')
      const local = env.SFK_LOCAL_SOURCE || mkTmp('sfk94-l-')
      const r = runShim(repo, ['--quiet'], {
        STUB_LOG: log, SFK_WORKTREE_CREATED: '1', SFK_OFFLINE: '1', SFK_CACHE_DIR: cacheDir, SFK_LOCAL_SOURCE: local, CUSTOM_VAR: 'custom value', ...env,
      })
      assert.equal(r.status, 0, r.stderr)
      const c = readCalls(log)[0]
      assert.equal(c.wc, '1')
      assert.equal(c.off, '1')
      assert.equal(c.cache, cacheDir)
      assert.equal(c.local, local)
      assert.equal(c.custom, 'custom value')
    })
  }

  it('#94 R8: 標準入力もそのまま引き継ぐ', () => {
    const { repo, log } = routes['R1（キット）']()
    const out = path.join(mkTmp('sfk94-in-'), 'stdin.txt')
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log, STUB_STDIN: out }, { input: 'from the parent\n' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readF(out), 'from the parent\n')
  })

  it('#94 R8: 例: .sfk/sync.sh --quiet --status-file s を任せた先が受け取る引数は --quiet --status-file s', () => {
    const { repo, log } = routes['R1（キット）']()
    runShim(repo, ['--quiet', '--status-file', 's'], { STUB_LOG: log })
    assert.deepEqual(readCalls(log)[0].args, ['--quiet', '--status-file', 's'])
  })

  it('#94 R8: R2 でやり直した先も、受け取った引数と環境変数をそのまま受け取る', () => {
    const repo = cloneProject(tpl)
    const log = path.join(mkTmp('sfk94-w-'), 'args.log')
    const B = variantKit(kit, (d) => {
      insertAfterShebang(
        path.join(d, 'sync/sync.sh'),
        'if [ -n "${ARGS_LOG:-}" ]; then { echo "N:$#"; for a in "$@"; do echo "A:$a"; done; echo "W:${SFK_WORKTREE_CREATED:-}"; } >> "$ARGS_LOG"; fi',
      )
    })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const status = path.join(mkTmp('sfk94-s-'), 'status')
    const r = runShim(repo, ['--quiet', '--no-upgrade-check', '--status-file', status], {
      ARGS_LOG: log, SFK_LOCAL_SOURCE: B, SFK_CACHE_DIR: mkTmp('sfk94-c-'), SFK_WORKTREE_CREATED: '1',
    })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const got = lines(log)
    assert.deepEqual(got.filter((l) => l.startsWith('A:')), ['A:--quiet', 'A:--no-upgrade-check', 'A:--status-file', `A:${status}`])
    assert.ok(got.includes('W:1'))
  })
})

describe('#94 R8 任せる判定・候補の確かめは何も出さない', { concurrency: 4 }, () => {
  for (const quiet of [true, false]) {
    for (const [name, make] of Object.entries(routes)) {
      it(`#94 R8: ${name}（${quiet ? '--quiet あり' : '--quiet なし'}）: シムは標準出力にも標準エラーにも何も出さない`, () => {
        const { repo, log, env } = make()
        const r = runShim(repo, quiet ? ['--quiet'] : [], { STUB_LOG: log, SFK_OFFLINE: '1', ...env })
        assert.equal(r.status, 0)
        assert.equal(readCalls(log).length, 1)
        assert.equal(r.stdout, '')
        assert.equal(r.stderr, '')
      })
    }
  }

  it('#94 R8: 使えない候補（構文エラー）の bash -n の確かめでも何も出さず、次の候補に任せる', () => {
    const { repo, log } = routes['R7（ローカルの取得元）']()
    fs.mkdirSync(path.join(repo, '.sfk/kit/sync'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.sfk/kit/sync/sync.sh'), 'if then\nfi fi )\n')
    const src = mkTmp('sfk94-src-')
    writeStub(path.join(src, 'sync/sync.sh'), 'T')
    const r = runShim(repo, [], { STUB_LOG: log, SFK_LOCAL_SOURCE: src })
    assert.equal(r.status, 0)
    assert.equal(readCalls(log).length, 1)
    assert.equal(r.stdout, '')
    assert.equal(r.stderr, '')
  })

  it('#94 R8: 例: AGY のセッション開始（.sfk/run-hook.sh agy session-start）で任せが起きても、標準出力は protojson だけ', () => {
    const { repo, log } = routes['R1（キット）']()
    const out = spawnSync(path.join(repo, '.sfk/run-hook.sh'), ['agy', 'session-start'], {
      cwd: repo,
      env: cleanEnv({ HOME: repo, STUB_LOG: log, TMPDIR: process.env.TMPDIR || '/tmp' }),
      input: JSON.stringify({ cwd: repo }),
      encoding: 'utf8',
      timeout: 60000,
    })
    assert.equal(out.status, 0, out.stderr)
    const json = JSON.parse(out.stdout)
    assert.deepEqual(Object.keys(json), ['injectSteps'])
    assert.equal(out.stdout.trim().startsWith('{'), true)
    assert.ok(readCalls(log).length >= 1, 'セッション開始で同期が（任せて）流れた')
  })
})
