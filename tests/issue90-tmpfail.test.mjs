// #90 R1 TMPDIR に一時ディレクトリを作れないとき: 取りに行かず（変な場所に書かず）、取得できなかった扱いで終了コード 0。
// ネットワーク不通と見分けられるよう、--quiet でなければ「一時ディレクトリを作れませんでした（TMPDIR=<値>）」を出す。--quiet なら何も出さない。
// ネットワークは PATH 上の偽の curl・git で置き換える。mktemp は本物を使う。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { archiveCalls, cloneProject, makeKit, makeTemplateProject, pointRemote, readF, runShim } from './helpers/shim94.mjs'
import { cleanup, mkTmp } from './helpers/version.mjs'
import { makeNet, remoteProject, syncRemote } from './helpers/version-sync.mjs'

after(cleanup)

const C = 'c'.repeat(40)
const NETWORK_WARN = 'リモートから取得できずローカルキャッシュも無いためスキップしました'
const tmpWarn = (dir) => `一時ディレクトリを作れませんでした（TMPDIR=${dir}）`

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

function readyNet() {
  const net = makeNet()
  net.tarball(kit)
  net.apiSha(C)
  net.tagsFail()
  return net
}

/** 同期の本体が取りに行く（.sfk/kit がある）プロジェクトで流す */
function runBody(quiet) {
  const net = readyNet()
  const missing = path.join(mkTmp('sfk90-tmpdir-'), 'no-such-dir')
  const repo = remoteProject(tpl)
  const status = path.join(mkTmp('sfk90-w-'), 'status')
  const args = [...(quiet ? ['--quiet'] : []), '--status-file', status]
  const r = syncRemote(repo, net, mkTmp('sfk90-cache-'), args, { TMPDIR: missing })
  return { r, net, missing, status, repo }
}

/** キットが無く、シムが取りに行くプロジェクトで流す */
function runShimNoKit(quiet) {
  const repo = cloneProject(tpl)
  pointRemote(repo)
  fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
  fs.rmSync(path.join(repo, '.sfk/.last-deploy'), { force: true })
  const net = readyNet()
  const missing = path.join(mkTmp('sfk90-tmpdir-'), 'no-such-dir')
  const status = path.join(mkTmp('sfk90-w-'), 'status')
  const args = [...(quiet ? ['--quiet'] : []), '--status-file', status]
  const r = runShim(repo, args, { ...net.env(), TMPDIR: missing, SFK_CACHE_DIR: mkTmp('sfk90-cache-'), SFK_LOCAL_SOURCE: null })
  return { r, net, missing, status, repo }
}

describe('#90 R1 TMPDIR に一時ディレクトリを作れないとき', { concurrency: 4 }, () => {
  it('#90 R1: 同期の本体は取りに行かず、offline-missing・終了コード 0。一時ディレクトリを作れなかったことと TMPDIR の値を出す', () => {
    const { r, net, missing, status } = runBody(false)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(archiveCalls(net).length, 0, net.calls().join('\n'))
    assert.match(readF(status), /^state=offline-missing$/m)
    assert.ok(r.stderr.includes(tmpWarn(missing)), r.stderr)
  })

  it('#90 R1: 同期の本体は --quiet なら何も出さない（状態は offline-missing）', () => {
    const { r, net, status } = runBody(true)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(archiveCalls(net).length, 0, net.calls().join('\n'))
    assert.match(readF(status), /^state=offline-missing$/m)
    assert.equal(r.stderr, '')
    assert.equal(r.stdout, '')
  })

  it('#90 R1: シムは取りに行かず、警告・offline-missing・終了コード 0。一時ディレクトリを作れなかったことと TMPDIR の値を出す', () => {
    const { r, net, missing, status, repo } = runShimNoKit(false)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(archiveCalls(net).length, 0, net.calls().join('\n'))
    assert.match(readF(status), /^state=offline-missing$/m)
    assert.ok(r.stderr.includes(tmpWarn(missing)), r.stderr)
    assert.ok(r.stderr.includes(NETWORK_WARN), r.stderr)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })

  it('#90 R1: シムは --quiet なら何も出さない（状態は offline-missing）', () => {
    const { r, net, status, repo } = runShimNoKit(true)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(archiveCalls(net).length, 0, net.calls().join('\n'))
    assert.match(readF(status), /^state=offline-missing$/m)
    assert.equal(r.stderr, '')
    assert.equal(r.stdout, '')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })
})
