// #94 R2 取得元の同期の本体でやり直す（結合）
// 同期の本体と deploy.sh の先頭に 1 行足した（RUN_LOG に run、deploy.sh は deploy を書く）キットで、動いた順を数える。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  archiveCalls, cleanup, cloneProject, lines, makeKit, makeNet, makeTemplateProject, mkTmp, pointRemote, readF, runShim, variantKit,
} from './helpers/shim94.mjs'
import { lastDeploy, remoteProject, seedCache, versionLine } from './helpers/version-sync.mjs'

after(cleanup)

const C = 'c'.repeat(40)
let kit
let tpl
before(() => {
  kit = makeKit()
  tpl = makeTemplateProject(kit)
})

const append = (kitDir, text) => fs.appendFileSync(path.join(kitDir, 'sync/sync.sh'), text)
const bVariant = (text = '\n# B\n') => variantKit(kit, (d) => append(d, text))
/** run / deploy の並び（動いた順） */
const trace = (log) => lines(log).map((l) => l.split(':')[0])

function setup() {
  const repo = cloneProject(tpl)
  const log = path.join(mkTmp('sfk94-log-'), 'trace.log')
  const cache = mkTmp('sfk94-c-')
  return { repo, log, cache, env: (extra = {}) => ({ RUN_LOG: log, DEPLOY_LOG: log, SFK_CACHE_DIR: cache, ...extra }) }
}

describe('#94 R2 取得元の同期の本体でやり直す', { concurrency: 4 }, () => {
  it('#94 R2: 例: 取得元の同期の本体 B が自分 A と 1 バイトでも違えば B が展開し、A は展開しない（展開は 1 回）', () => {
    const { repo, log, env } = setup()
    const B = bVariant()
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: B }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(trace(log), ['run', 'run', 'deploy'])
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
    assert.equal(readF(path.join(repo, '.sfk/kit/sync/sync.sh')), readF(path.join(B, 'sync/sync.sh')), '展開されたのは取得元の中身')
  })

  it('#94 R2: 取得元の同期の本体が自分と同じならやり直さず、今と同じに 1 回で展開する', () => {
    const { repo, log, env } = setup()
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: kit }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(trace(log), ['run', 'deploy'])
  })

  it('#94 R2: 改行コードだけの違い（CRLF と LF）も違うとみなしてやり直す', () => {
    const { repo, log, env } = setup()
    fs.appendFileSync(path.join(repo, '.sfk/kit/sync/sync.sh'), '\n# note\n')
    const B = bVariant('\n# note\r\n')
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: B }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(trace(log), ['run', 'run', 'deploy'])
  })

  it('#94 R2: 最新（同じスタンプで欠けが無い）かの判定より前に比べる: 最新でも違えばやり直し、やり直した先が「最新」と判断して展開しない', () => {
    const { repo, log, env } = setup()
    // 同じ取得元で 1 回同期してスタンプをそろえ、そのあとキット側の同期の本体だけを書き換える
    assert.equal(runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: kit })).status, 0)
    fs.rmSync(log, { force: true })
    fs.appendFileSync(path.join(repo, '.sfk/kit/sync/sync.sh'), '\n# local edit\n')
    const r = runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: kit }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(trace(log), ['run', 'run'], '2 つ目が動き、同じスタンプなので展開しない')
  })

  it('#94 R2: --force の「同じスタンプでも展開し直す」効果は、やり直した先でも働く', () => {
    const { repo, log, env } = setup()
    assert.equal(runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: kit })).status, 0)
    fs.rmSync(log, { force: true })
    fs.appendFileSync(path.join(repo, '.sfk/kit/sync/sync.sh'), '\n# local edit\n')
    const r = runShim(repo, ['--quiet', '--force'], env({ SFK_LOCAL_SOURCE: kit }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(trace(log), ['run', 'run', 'deploy'])
  })

  it('#94 R2: SFK_LOCAL_SOURCE を使わない・ほかのプロジェクトが新しくしたキャッシュ（TTL 内で取りに行かない）でも同じようにやり直す', () => {
    const { repo, log, cache, env } = setup()
    pointRemote(repo)
    const net = makeNet()
    seedCache(cache, bVariant(), { sha: C, fetchedAt: Math.floor(Date.now() / 1000) })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ ...net.env(), SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1' }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(trace(log), ['run', 'run', 'deploy'])
    assert.equal(archiveCalls(net).length, 0)
  })

  it('#94 R2: 取得元から取るときは、アーカイブを取るのは 1 回まで。やり直した先は取り直さず、版（v0.3.1）は取った側の調べた結果が記録される', () => {
    const { repo, log, env } = setup()
    pointRemote(repo)
    const net = makeNet()
    net.tarball(bVariant())
    net.apiSha(C)
    net.tags([['v0.3.1', C]])
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ ...net.env(), SFK_LOCAL_SOURCE: null }))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(trace(log), ['run', 'run', 'deploy'])
    assert.equal(archiveCalls(net).length, 1, net.calls().join('\n'))
    assert.equal(versionLine(repo), 'v0.3.1')
  })

  it('#94 R2: --force を付けても、アーカイブを取りに行くのは 1 回まで（やり直しても取り直さない）', () => {
    const { repo, log, env } = setup()
    pointRemote(repo)
    const net = makeNet()
    net.tarball(bVariant())
    net.apiSha(C)
    net.tags([['v0.3.1', C]])
    const r = runShim(repo, ['--quiet', '--force'], env({ ...net.env(), SFK_LOCAL_SOURCE: null }))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(trace(log), ['run', 'run', 'deploy'])
    assert.equal(archiveCalls(net).length, 1, net.calls().join('\n'))
    assert.equal(versionLine(repo), 'v0.3.1')
  })

  it('#94 R2: 取得した取得元が自分と同じなら、やり直さず今と同じ（版の記録も同じ）', () => {
    const { repo, log, env } = setup()
    pointRemote(repo)
    const net = makeNet()
    net.tarball(kit)
    net.apiSha(C)
    net.tags([['v0.3.1', C]])
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ ...net.env(), SFK_LOCAL_SOURCE: null }))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.deepEqual(trace(log), ['run', 'deploy'])
    assert.equal(archiveCalls(net).length, 1)
    assert.equal(versionLine(repo), 'v0.3.1')
    assert.match(lastDeploy(repo).split('\n')[0], /^acme\/kit-fixture@main@/)
  })

  it('#94 R2: やり直した先が展開した結果の .last-deploy は、やり直さなかったときと同じ形（version= が入る）', () => {
    const a = setup()
    const B = bVariant()
    fs.rmSync(path.join(a.repo, '.sfk/.last-deploy'))
    assert.equal(runShim(a.repo, ['--quiet'], a.env({ SFK_LOCAL_SOURCE: B })).status, 0)
    const ld = lastDeploy(a.repo).split('\n')
    assert.match(ld[0], /^local@/)
    assert.match(ld[1], /^version=/)
  })
})
