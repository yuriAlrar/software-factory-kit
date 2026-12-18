// #73 R6・R11 取得元（kit.repo・kit.ref）から取るときの版（調べる時機・取れなかったとき）。ネットワークは偽の curl・git ls-remote で置き換える。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanup, mkTmp } from './helpers/version.mjs'
import { installProject, lastDeploy, makeKitCopy, makeNet, remoteProject, seedCache, syncRemoteAsync, versionLine } from './helpers/version-sync.mjs'

after(cleanup)

const C = 'c'.repeat(40)
const C2 = 'd'.repeat(40)
const OTHER = '9'.repeat(40)
let kit
let tpl
let tarNet
before(() => {
  kit = makeKitCopy()
  tpl = installProject(kit)
})

/** キャッシュ済み・TTL 切れ・リモートのコミットはキャッシュと同じ（アーカイブは取らない）状態を作る */
function setup({ tags, sha = C, fetchedAt = 0, apiSha = sha } = {}) {
  const net = makeNet()
  const cache = mkTmp('sfk73-cache-')
  seedCache(cache, kit, { sha, fetchedAt })
  net.apiSha(apiSha)
  if (tags) net.tags(tags)
  else net.tagsFail()
  const repo = remoteProject(tpl)
  return { net, cache, repo }
}

describe('#73 R6 版のタグを調べる時機', { concurrency: 2 }, () => {
  it('#73 R6 M07 --force → TTL 内でも調べる', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]], fetchedAt: Math.floor(Date.now() / 1000) })
    const r = (await syncRemoteAsync(repo, net, cache, ['--quiet', '--force']))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(net.tagCalls() >= 1)
    assert.equal(versionLine(repo), 'v0.3.1')
  })
  it('#73 R6 M09 TTL 内 → 調べない・前の結果のまま', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    assert.equal((await syncRemoteAsync(repo, net, cache)).status, 0)
    assert.equal(versionLine(repo), 'v0.3.1')
    net.reset()
    seedCache(cache, kit, { sha: C, fetchedAt: Math.floor(Date.now() / 1000) })
    net.tagsFail()
    const r = (await syncRemoteAsync(repo, net, cache))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(net.tagCalls(), 0, 'ネットワークに出ない')
    assert.equal(versionLine(repo), 'v0.3.1')
  })
  it('#73 R6 M10 SFK_OFFLINE=1 → 調べない・前の結果のまま', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    assert.equal((await syncRemoteAsync(repo, net, cache)).status, 0)
    net.reset()
    const r = (await syncRemoteAsync(repo, net, cache, ['--quiet', '--force'], { SFK_OFFLINE: '1' }))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(net.tagCalls(), 0)
    assert.equal(versionLine(repo), 'v0.3.1')
  })
  it('#73 R6 M10b オフラインで前の結果が無ければ unknown', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    const r = (await syncRemoteAsync(repo, net, cache, ['--quiet', '--force'], { SFK_OFFLINE: '1' }))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(net.tagCalls(), 0)
    assert.equal(versionLine(repo), 'unknown')
  })
  it('#73 R6 M11 リモートのコミットがキャッシュと同じでも、ネットワークに出たら調べる。同じコミットで版だけ変われば version= の行だけ書き換わる', async () => {
    const { net, cache, repo } = setup({ tags: [] })
    assert.equal((await syncRemoteAsync(repo, net, cache)).status, 0)
    assert.equal(versionLine(repo), 'unknown')
    const before1 = lastDeploy(repo).split('\n')
    seedCache(cache, kit, { sha: C, fetchedAt: 0 })
    net.tags([['v0.4.0', C]])
    net.reset()
    const r = (await syncRemoteAsync(repo, net, cache))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(net.tagCalls() >= 1)
    const after1 = lastDeploy(repo).split('\n')
    assert.equal(after1[1], 'version=v0.4.0')
    assert.equal(after1[0], before1[0])
    assert.equal(after1[2], before1[2], 'deployed_at は変わらない')
  })
})

describe('#73 R6 版のタグの取得は認証を聞かない', { concurrency: 2 }, () => {
  it('#73 R6 M24 git ls-remote --tags には GIT_TERMINAL_PROMPT=0 が渡る（同期を止めない）', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    const r = await syncRemoteAsync(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(net.calls().includes('env GIT_TERMINAL_PROMPT=0'), net.calls().join('\n'))
  })
})

describe('#73 R6 版のタグの取得は低速で長く待たない', { concurrency: 2 }, () => {
  it('#73 R6 M25 git ls-remote --tags に http.lowSpeedLimit・http.lowSpeedTime が渡る（-c でも GIT_CONFIG_* でもよい）', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    const r = await syncRemoteAsync(repo, net, cache)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const keys = net.gitConfigs().map((c) => c.split('=')[0])
    assert.ok(keys.includes('http.lowSpeedLimit') && keys.includes('http.lowSpeedTime'), net.calls().join('\n'))
  })
})

describe('#73 R6・R11 取れなかったとき', { concurrency: 2 }, () => {
  it('#73 R6 M12 タグの一覧を取れない・同じコミットの前の結果がある → 前の結果', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    assert.equal((await syncRemoteAsync(repo, net, cache)).status, 0)
    seedCache(cache, kit, { sha: C, fetchedAt: 0 })
    net.tagsFail()
    const r = (await syncRemoteAsync(repo, net, cache))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(versionLine(repo), 'v0.3.1')
  })
  it('#73 R6・R11 M13 取れない・前の結果も無い → unknown で、展開・同期は成功', async () => {
    const { net, cache, repo } = setup({})
    const r = (await syncRemoteAsync(repo, net, cache))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(versionLine(repo), 'unknown')
    assert.match(lastDeploy(repo).split('\n')[0], /^acme\/kit-fixture@main@c{12}$/, '展開は行われた')
  })
  it('#73 R6 M14 取れない・前の結果は別のコミットのもの → 引き継がず unknown', async () => {
    const { net, cache, repo } = setup({ tags: [['v0.3.1', C]] })
    assert.equal((await syncRemoteAsync(repo, net, cache)).status, 0)
    assert.equal(versionLine(repo), 'v0.3.1')
    seedCache(cache, kit, { sha: C2, fetchedAt: 0 })
    net.apiSha(C2)
    net.tagsFail()
    const r = (await syncRemoteAsync(repo, net, cache))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(lastDeploy(repo).split('\n')[0], /@d{12}$/)
    assert.equal(versionLine(repo), 'unknown')
  })
  it('#73 R11 M17 取得に失敗しても、成功時と同じファイルが配置される（フェイルオープン）', async () => {
    const ok = setup({ tags: [['v0.3.1', C]] })
    const bad = setup({})
    assert.equal((await syncRemoteAsync(ok.repo, ok.net, ok.cache)).status, 0)
    assert.equal((await syncRemoteAsync(bad.repo, bad.net, bad.cache)).status, 0)
    const files = (root) => {
      const out = []
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name)
          if (e.name === '.git' || e.name === '.cache-x') continue
          if (e.isDirectory()) walk(p)
          else out.push(path.relative(root, p))
        }
      }
      walk(root)
      return out.sort()
    }
    assert.deepEqual(files(bad.repo), files(ok.repo))
  })
  it('#73 R6 M23 版の取得が失敗しても 1 行目と deployed_at の形は変わらない', async () => {
    const { net, cache, repo } = setup({})
    await syncRemoteAsync(repo, net, cache)
    const ld = lastDeploy(repo).split('\n')
    assert.match(ld[0], /^acme\/kit-fixture@main@c{12}$/)
    assert.match(ld[1], /^version=unknown$/)
    assert.match(ld[2], /^deployed_at=\d{4}-\d\d-\d\dT/)
  })
})
