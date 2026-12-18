// #93 R3 取りに行く間隔 / R6 kit.autoSync: false（実際の sync.sh を流す結合。ネットワークは偽の curl・git ls-remote で置き換える）
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanEnv, cleanup, git, mkTmp } from './helpers/version.mjs'
import { installProject, makeKitCopy, makeNet, remoteProject, seedCache } from './helpers/version-sync.mjs'

after(cleanup)

const RELAY_SRC = path.resolve(import.meta.dirname, '../templates/sfk/hook-relay')
const C = 'c'.repeat(40)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Math.floor(Date.now() / 1000)
let kit
let tpl

before(() => {
  kit = makeKitCopy()
  const base = installProject(kit)
  // 現在の中継を共通フック置き場に置き、ブランチ other を作る
  const hooks = path.join(base, '.git/hooks')
  fs.mkdirSync(hooks, { recursive: true })
  for (const n of ['commit-msg', 'pre-commit', 'post-checkout', 'post-merge', 'post-rewrite']) {
    fs.copyFileSync(RELAY_SRC, path.join(hooks, n))
    fs.chmodSync(path.join(hooks, n), 0o755)
  }
  git(base, ['add', '-A'])
  git(base, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--no-verify', '-m', 'init'])
  git(base, ['branch', 'other'])
  tpl = base
})

function setup({ fetchedAt, config } = {}) {
  const net = makeNet()
  net.apiSha(C)
  net.tagsFail()
  const cache = mkTmp('sfk93-cache-')
  seedCache(cache, kit, { sha: C, fetchedAt })
  const repo = remoteProject(tpl)
  if (config) {
    const p = path.join(repo, '.sfk/config.json')
    const c = JSON.parse(fs.readFileSync(p, 'utf8'))
    c.kit = { ...(c.kit || {}), ...config }
    fs.writeFileSync(p, `${JSON.stringify(c, null, 2)}\n`)
  }
  const env = cleanEnv({ HOME: repo, ...net.env(), SFK_LOCAL_SOURCE: null, SFK_CACHE_DIR: cache, SFK_OFFLINE: null })
  return { net, repo, env }
}

function switchBranch(repo, env, branch = 'other') {
  const r = spawnSync('git', ['switch', '-q', branch], { cwd: repo, env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout + r.stderr, '', 'git の出力は増えない')
}

const lockFile = (repo) => path.join(repo, '.git/sfk-sync.lock')
/** 裏の同期が終わるのを待つ（最短 minMs 待ち、ロックが消えるまで）。ロックを取った同期が走ったかは問わない */
async function waitIdle(repo, minMs = 2000, timeout = 40000) {
  await sleep(minMs)
  const t0 = Date.now()
  while (fs.existsSync(lockFile(repo)) && Date.now() - t0 < timeout) await sleep(100)
}
const curlCalls = (net) => net.calls().filter((c) => c.startsWith('curl '))

function digest(dir) {
  const h = crypto.createHash('sha1')
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n)
      const st = fs.lstatSync(p)
      h.update(`${path.relative(dir, p)}\n`)
      if (st.isDirectory()) walk(p)
      else if (st.isFile()) h.update(fs.readFileSync(p))
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return h.digest('hex')
}
const lastDeploy = (repo) => {
  const p = path.join(repo, '.sfk/.last-deploy')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
}

describe('#93 R3 取りに行く間隔（kit.syncIntervalSeconds に従う）', { concurrency: 3 }, () => {
  it('#93 R3: 既定の間隔で、前の取得から 10 秒後に git switch → curl は呼ばれない', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 10 })
    switchBranch(repo, env)
    await waitIdle(repo)
    assert.deepEqual(curlCalls(net), [])
  })

  it('#93 R3: 既定の間隔で、前の取得から 3700 秒後に git switch → curl が呼ばれる', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 3700 })
    switchBranch(repo, env)
    for (let i = 0; i < 400 && curlCalls(net).length === 0; i++) await sleep(100)
    assert.ok(curlCalls(net).length >= 1)
    await waitIdle(repo, 500)
  })

  it('#93 R3: kit.syncIntervalSeconds=100 のとき、前の取得から 50 秒後は呼ばれない', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 50, config: { syncIntervalSeconds: 100 } })
    switchBranch(repo, env)
    await waitIdle(repo)
    assert.deepEqual(curlCalls(net), [])
  })

  it('#93 R3: kit.syncIntervalSeconds=100 のとき、前の取得から 150 秒後は呼ばれる（3600 秒未満でも間隔に従う）', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 150, config: { syncIntervalSeconds: 100 } })
    switchBranch(repo, env)
    for (let i = 0; i < 400 && curlCalls(net).length === 0; i++) await sleep(100)
    assert.ok(curlCalls(net).length >= 1)
    await waitIdle(repo, 500)
  })

  it('#93 R3: post-merge（git merge）のきっかけでも、間隔内なら curl は呼ばれない', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 10 })
    const off = (args) => git(repo, ['-c', 'core.hooksPath=/dev/null', ...args])
    off(['switch', '-q', 'main'])
    fs.writeFileSync(path.join(repo, 'merge-me.txt'), 'm\n')
    off(['add', 'merge-me.txt'])
    off(['commit', '-q', '--no-verify', '-m', 'main moves'])
    off(['switch', '-q', 'other'])
    const r = spawnSync('git', ['merge', '-q', 'main'], { cwd: repo, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(fs.existsSync(path.join(repo, 'merge-me.txt')), '早送りで取り込まれた（post-merge が呼ばれる操作）')
    await waitIdle(repo)
    assert.deepEqual(curlCalls(net), [])
  })
})

describe('#93 R6 kit.autoSync: false のとき', { concurrency: 3 }, () => {
  it('#93 R6: 間隔を過ぎていても、ネットワークに出ず、.sfk/kit/ と .sfk/.last-deploy を変えない', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 7200, config: { autoSync: false } })
    const before = { kit: digest(path.join(repo, '.sfk/kit')), stamp: lastDeploy(repo) }
    switchBranch(repo, env)
    await waitIdle(repo, 3000)
    assert.deepEqual(net.calls(), [], 'curl も git ls-remote も呼ばれない')
    assert.equal(digest(path.join(repo, '.sfk/kit')), before.kit)
    assert.equal(lastDeploy(repo), before.stamp)
  })

  it('#93 R6: 展開が欠けていても（スタンプが違っても）、.sfk/kit/ と .sfk/.last-deploy を変えない', async () => {
    const { net, repo, env } = setup({ fetchedAt: now() - 7200, config: { autoSync: false } })
    const stampPath = path.join(repo, '.sfk/.last-deploy')
    const text = lastDeploy(repo) ?? 'x\n'
    fs.writeFileSync(stampPath, `other-stamp\n${text.split('\n').slice(1).join('\n')}`)
    const before = { kit: digest(path.join(repo, '.sfk/kit')), stamp: lastDeploy(repo) }
    switchBranch(repo, env)
    await waitIdle(repo, 3000)
    assert.deepEqual(net.calls(), [])
    assert.equal(digest(path.join(repo, '.sfk/kit')), before.kit)
    assert.equal(lastDeploy(repo), before.stamp)
  })
})
