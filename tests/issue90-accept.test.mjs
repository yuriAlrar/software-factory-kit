// #90 受け入れ条件: TMPDIR だけが書き込める環境で、アーカイブ取得の経路の同期が通る。
// 一時ディレクトリが TMPDIR の下にできることを確かめる（サンドボックスの中で流すと、実際に TMPDIR だけが書ける条件になる）。
// ネットワークは PATH 上の偽の curl・git で置き換える。mktemp は本物を使う。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { archiveCalls, cloneProject, makeKit, makeTemplateProject, pointRemote, readF, runShim } from './helpers/shim94.mjs'
import { cleanup, mkTmp } from './helpers/version.mjs'
import { lastDeploy, makeNet, remoteProject, syncRemote } from './helpers/version-sync.mjs'

after(cleanup)

const C = 'c'.repeat(40)
let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

/** アーカイブの取得で curl に渡した -o の先 */
function archiveOut(net) {
  const a = archiveCalls(net)
  assert.equal(a.length, 1, net.calls().join('\n'))
  const m = a[0].match(/ -o (\S+)/)
  assert.ok(m, a[0])
  return m[1]
}

describe('#90 受け入れ条件 アーカイブ取得の経路の同期', { concurrency: 2 }, () => {
  it('#90 受け入れ: 同期の本体が取得するとき、アーカイブの置き場は TMPDIR の下にでき、同期が通って展開され、置き場は残らない', () => {
    const net = makeNet()
    net.tarball(kit)
    net.apiSha(C)
    net.tagsFail()
    const tmpdir = mkTmp('sfk90-tmpdir-')
    const repo = remoteProject(tpl)
    const r = syncRemote(repo, net, mkTmp('sfk90-cache-'), ['--quiet'], { TMPDIR: tmpdir })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(archiveOut(net).startsWith(path.join(tmpdir, 'sfk-sync.')), archiveOut(net))
    assert.match(lastDeploy(repo) || '', /^acme\/kit-fixture@main@c{12}$/m, '取ったアーカイブから展開した')
    assert.deepEqual(fs.readdirSync(tmpdir).filter((n) => n.startsWith('sfk-sync.')), [])
  })

  it('#90 受け入れ: キットが無くシムが取得するとき、アーカイブの置き場は TMPDIR の下にでき、同期が通って展開され、置き場は残らない', () => {
    const repo = cloneProject(tpl)
    pointRemote(repo)
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'), { force: true })
    const net = makeNet()
    net.tarball(kit)
    net.apiSha(C)
    net.tagsFail()
    const tmpdir = mkTmp('sfk90-tmpdir-')
    const status = path.join(mkTmp('sfk90-w-'), 'status')
    const r = runShim(repo, ['--quiet', '--status-file', status], {
      ...net.env(),
      TMPDIR: tmpdir,
      SFK_CACHE_DIR: mkTmp('sfk90-cache-'),
      SFK_LOCAL_SOURCE: null,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(archiveOut(net).startsWith(path.join(tmpdir, 'sfk-sync.')), archiveOut(net))
    assert.doesNotMatch(readF(status), /^state=offline-missing$/m, readF(status))
    assert.ok(fs.existsSync(path.join(repo, '.sfk/kit/sync/sync.sh')), '取ったキットを展開した')
    assert.deepEqual(fs.readdirSync(tmpdir).filter((n) => n.startsWith('sfk-sync.')), [])
  })

  it('#90 R1: TMPDIR に一時ディレクトリを作れないとき、同期の本体はアーカイブを取りに行かず（変な場所に書かず）、キャッシュも無ければ取得できなかった扱いで終了コード 0', () => {
    const net = makeNet()
    net.tarball(kit)
    net.apiSha(C)
    net.tagsFail()
    const missing = path.join(mkTmp('sfk90-tmpdir-'), 'no-such-dir')
    const repo = remoteProject(tpl)
    const status = path.join(mkTmp('sfk90-w-'), 'status')
    const r = syncRemote(repo, net, mkTmp('sfk90-cache-'), ['--quiet', '--status-file', status], { TMPDIR: missing })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(archiveCalls(net).length, 0, net.calls().join('\n'))
    assert.match(readF(status), /^state=offline-missing$/m)
  })

  it('#90 R1: TMPDIR に一時ディレクトリを作れないとき、シムは取りに行かずに取得できなかった扱い（警告・offline-missing・終了コード 0）', () => {
    const repo = cloneProject(tpl)
    pointRemote(repo)
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'), { force: true })
    const net = makeNet()
    net.tarball(kit)
    net.apiSha(C)
    const status = path.join(mkTmp('sfk90-w-'), 'status')
    const r = runShim(repo, ['--status-file', status], {
      ...net.env(),
      TMPDIR: path.join(mkTmp('sfk90-tmpdir-'), 'no-such-dir'),
      SFK_CACHE_DIR: mkTmp('sfk90-cache-'),
      SFK_LOCAL_SOURCE: null,
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(archiveCalls(net).length, 0, net.calls().join('\n'))
    assert.match(readF(status), /^state=offline-missing$/m)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })
})
