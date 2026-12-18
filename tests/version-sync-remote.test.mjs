// #73 R6・R11 取得元（kit.repo・kit.ref）から取るときの版。ネットワークは偽の curl・git ls-remote で置き換える。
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

describe('#73 R6 取得元から取るときの版の選び方', { concurrency: 2 }, () => {
  const sel = [
    ['M01 展開するコミットに v0.3.1', [['v0.3.1', C]], 'v0.3.1'],
    ['M02 そのコミットを指すタグが無い', [['v0.9.0', OTHER]], 'unknown'],
    ['M03 v0.3.1 と v0.3.2 が両方同じコミット → 大きいほう', [['v0.3.1', C], ['v0.3.2', C]], 'v0.3.2'],
    ['M03b v0.9.9 と v0.10.0 が両方同じコミット → v0.10.0', [['v0.9.9', C], ['v0.10.0', C]], 'v0.10.0'],
    ['M04 別のコミットを指す新しい版は選ばない', [['v0.3.1', C], ['v0.9.0', OTHER]], 'v0.3.1'],
    ['M05 そのコミットを指すのが版でないタグだけ', [['release-1', C], ['v0.3.1-rc1', C], ['v0.3', C]], 'unknown'],
    ['M20 注釈付きタグ: ^{} の行のコミットを指すものとする', [['v0.3.1', OTHER, C]], 'v0.3.1'],
    ['M21 注釈付きタグ: タグ自身のオブジェクトの sha は指す先ではない', [['v0.3.1', C, OTHER]], 'unknown'],
    ['M22 16 進の大文字小文字は問わない', [['v0.3.1', C.toUpperCase()]], 'v0.3.1'],
  ]
  for (const [name, tags, want] of sel) {
    it(`#73 R6 ${name} → version=${want}`, async () => {
      const { net, cache, repo } = setup({ tags })
      const r = (await syncRemoteAsync(repo, net, cache))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(versionLine(repo), want)
      const ld = lastDeploy(repo).split('\n')
      assert.match(ld[0], /^acme\/kit-fixture@main@c{12}$/)
      assert.match(ld[2], /^deployed_at=/)
    })
  }

  it('#73 R6 M06 展開するコミットの全桁が分からない（リモートを確かめられずアーカイブのハッシュで代用）→ unknown', async () => {
    const net = makeNet()
    net.tarball(kit)
    net.tags([['v0.3.1', C]])
    const cache = mkTmp('sfk73-cache-')
    const repo = remoteProject(tpl)
    const r = (await syncRemoteAsync(repo, net, cache))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(versionLine(repo), 'unknown')
    assert.match(lastDeploy(repo).split('\n')[0], /^acme\/kit-fixture@main@[0-9a-f]{12}$/, 'アーカイブから展開はできている')
  })

  it('#73 R6 M08 キャッシュ無し（アーカイブを取って展開）→ 版のタグを調べる', async () => {
    const net = makeNet()
    net.tarball(kit)
    net.apiSha(C)
    net.tags([['v0.3.1', C]])
    const repo = remoteProject(tpl)
    const r = (await syncRemoteAsync(repo, net, mkTmp('sfk73-cache-')))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(net.tagCalls() >= 1)
    assert.equal(versionLine(repo), 'v0.3.1')
  })
})
