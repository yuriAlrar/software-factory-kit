// #94 R7 キットが無いときのシムの手順（結合。取得は PATH 上の偽の curl で確かめる）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  archiveCalls, cleanup, cloneProject, editConfig, failingCurlDir, lines, makeKit, makeNet, makeTemplateProject, mkTmp, pointRemote, readCalls,
  readF, runShim, toolsDir, writeStub,
} from './helpers/shim94.mjs'
import { git } from './helpers/version.mjs'
import { seedCache } from './helpers/version-sync.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit()
  tpl = makeTemplateProject(kit)
})

const WARN = '[sfk] 警告: リモートから取得できずローカルキャッシュも無いためスキップしました（オフラインまたはネットワーク制限）。'
const real = (p) => fs.realpathSync(p)
const slot = (cache, repo = 'acme/kit-fixture', ref = 'main') => path.join(cache, repo.replace(/[/:]/g, '_'), ref.replace(/[/:]/g, '_'), 'src')

/** キットが無い・取得元が acme/kit-fixture@main のプロジェクト */
function noKit() {
  const repo = cloneProject(tpl)
  pointRemote(repo)
  fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
  fs.rmSync(path.join(repo, '.sfk/.last-deploy'), { force: true })
  const dir = mkTmp('sfk94-w-')
  return { repo, log: path.join(dir, 'calls.log'), status: path.join(dir, 'status'), cache: mkTmp('sfk94-c-'), dir }
}
const stubSrc = (id, opts) => {
  const d = mkTmp('sfk94-src-')
  writeStub(path.join(d, 'sync/sync.sh'), id, opts)
  return d
}
const ids = (log) => readCalls(log).map((c) => c.id)
const statusOf = (f) => (fs.existsSync(f) ? readF(f) : '')

describe('#94 R7 使える同期の本体を探す順（ローカルの取得元 > 親のチェックアウト > キャッシュ）', { concurrency: 4 }, () => {
  it('#94 R7: SFK_LOCAL_SOURCE がディレクトリなら、その sync/sync.sh に SFK_PROJECT_ROOT を渡して任せる', () => {
    const { repo, log, cache } = noKit()
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: stubSrc('SRC'), SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0, r.stderr)
    const calls = readCalls(log)
    assert.deepEqual(calls.map((c) => c.id), ['SRC'])
    assert.equal(real(calls[0].root), real(repo))
  })

  it('#94 R7: ローカルの取得元とキャッシュの両方に在れば、ローカルの取得元が先', () => {
    const { repo, log, cache } = noKit()
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'CACHE')
    runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: stubSrc('SRC'), SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.deepEqual(ids(log), ['SRC'])
  })

  it('#94 R7: ローカルの取得元の同期の本体が使えない（空）ときは次の候補（キャッシュ）へ', () => {
    const { repo, log, cache } = noKit()
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'CACHE')
    const src = mkTmp('sfk94-src-')
    fs.mkdirSync(path.join(src, 'sync'))
    fs.writeFileSync(path.join(src, 'sync/sync.sh'), '')
    runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: src, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.deepEqual(ids(log), ['CACHE'])
  })

  it('#94 R7: SFK_LOCAL_SOURCE がディレクトリとして無い（ファイル・存在しない）ときは使わず、キャッシュへ', () => {
    const { repo, log, cache, dir } = noKit()
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'CACHE')
    const notDir = path.join(dir, 'a-file')
    fs.writeFileSync(notDir, 'x')
    for (const v of [notDir, path.join(dir, 'missing')]) {
      fs.rmSync(log, { force: true })
      runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: v, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
      assert.deepEqual(ids(log), ['CACHE'], v)
    }
  })

  /** 親のチェックアウトと、そのリンクされた worktree を作る */
  function worktreePair() {
    const parent = cloneProject(tpl)
    pointRemote(parent)
    git(parent, ['add', '-A'])
    git(parent, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'init'])
    const wt = path.join(mkTmp('sfk94-wt-'), 'wt')
    git(parent, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '-b', 'b1', wt])
    assert.equal(fs.existsSync(path.join(wt, '.sfk/kit')), false, 'worktree にキットは無い')
    assert.equal(fs.existsSync(path.join(wt, '.sfk/sync.sh')), true)
    return { parent, wt }
  }

  it('#94 R7: リンクされた worktree では、親のチェックアウトの .sfk/kit/sync/sync.sh に（ルートは worktree で）任せる', () => {
    const { parent, wt } = worktreePair()
    const dir = mkTmp('sfk94-w-')
    const log = path.join(dir, 'calls.log')
    writeStub(path.join(parent, '.sfk/kit/sync/sync.sh'), 'PARENT')
    const r = runShim(wt, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: mkTmp('sfk94-c-'), SFK_OFFLINE: '1' })
    assert.equal(r.status, 0, r.stderr)
    const calls = readCalls(log)
    assert.deepEqual(calls.map((c) => c.id), ['PARENT'])
    assert.equal(real(calls[0].root), real(wt))
  })

  it('#94 R7: ローカルの取得元は親のチェックアウトより先、親のチェックアウトはキャッシュより先', () => {
    const { parent, wt } = worktreePair()
    const dir = mkTmp('sfk94-w-')
    const log = path.join(dir, 'calls.log')
    const cache = mkTmp('sfk94-c-')
    writeStub(path.join(parent, '.sfk/kit/sync/sync.sh'), 'PARENT')
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'CACHE')
    runShim(wt, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.deepEqual(ids(log), ['PARENT'])
    fs.rmSync(log)
    runShim(wt, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1', SFK_LOCAL_SOURCE: stubSrc('SRC') })
    assert.deepEqual(ids(log), ['SRC'])
  })

  it('#94 R7: 親のチェックアウトのキットが使えない（空）ときはキャッシュへ', () => {
    const { parent, wt } = worktreePair()
    const log = path.join(mkTmp('sfk94-w-'), 'calls.log')
    const cache = mkTmp('sfk94-c-')
    fs.writeFileSync(path.join(parent, '.sfk/kit/sync/sync.sh'), '')
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'CACHE')
    runShim(wt, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.deepEqual(ids(log), ['CACHE'])
  })

  it('#94 R7: リンクされた worktree でない（通常のチェックアウト）ときは親を探さない（キャッシュへ）', () => {
    const { repo, log, cache } = noKit()
    git(repo, ['add', '-A'])
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'init'])
    writeStub(path.join(slot(cache), 'sync/sync.sh'), 'CACHE')
    runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.deepEqual(ids(log), ['CACHE'])
  })
})

describe('#94 R7 キャッシュの置き場所の決め方', { concurrency: 4 }, () => {
  it('#94 R7: SFK_CACHE_DIR の下の <repo の / と : を _ に>/<ref の / と : を _ に>/src/sync/sync.sh', () => {
    const { repo, log, cache } = noKit()
    editConfig(repo, (c) => {
      c.kit.repo = 'ac:me/kit-fixture'
      c.kit.ref = 'feature/x:y'
    })
    writeStub(path.join(cache, 'ac_me_kit-fixture/feature_x_y/src/sync/sync.sh'), 'CACHE')
    runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.deepEqual(ids(log), ['CACHE'])
  })

  it('#94 R7: SFK_CACHE_DIR が無ければ ${XDG_CACHE_HOME}/sfk の下', () => {
    const { repo, log } = noKit()
    const xdg = mkTmp('sfk94-xdg-')
    writeStub(path.join(slot(path.join(xdg, 'sfk')), 'sync/sync.sh'), 'XDG')
    runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: null, XDG_CACHE_HOME: xdg, SFK_OFFLINE: '1', HOME: mkTmp('sfk94-home-') })
    assert.deepEqual(ids(log), ['XDG'])
  })

  it('#94 R7: SFK_CACHE_DIR も XDG_CACHE_HOME も無ければ $HOME/.cache/sfk の下', () => {
    const { repo, log } = noKit()
    const home = mkTmp('sfk94-home-')
    writeStub(path.join(slot(path.join(home, '.cache/sfk')), 'sync/sync.sh'), 'HOMECACHE')
    runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_CACHE_DIR: null, XDG_CACHE_HOME: null, SFK_OFFLINE: '1', HOME: home })
    assert.deepEqual(ids(log), ['HOMECACHE'])
  })

  it('#94 R7: キャッシュの同期の本体が使えない（構文エラー）ときは、見つからなかったものとして扱う', () => {
    const { repo, cache, status } = noKit()
    fs.mkdirSync(path.join(slot(cache), 'sync'), { recursive: true })
    fs.writeFileSync(path.join(slot(cache), 'sync/sync.sh'), 'if then\n')
    const r = runShim(repo, ['--status-file', status], { SFK_CACHE_DIR: cache, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0)
    assert.match(statusOf(status), /^state=offline-missing$/m)
  })
})

describe('#94 R7 どれも見つからないとき', { concurrency: 4 }, () => {
  it('#94 R7: kit.autoSync=false で --force 無し → 取得しない。state=skipped・detail=autoSync=false を書き、終了コード 0、何も出さず .sfk/kit/ も作らない', () => {
    const { repo, cache, status } = noKit()
    editConfig(repo, (c) => {
      c.kit.autoSync = false
    })
    const net = makeNet()
    const r = runShim(repo, ['--status-file', status], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    const s = statusOf(status)
    assert.match(s, /^state=skipped$/m)
    assert.match(s, /^detail=autoSync=false$/m)
    assert.equal(net.calls().length, 0, '取得しない')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
    assert.equal(r.stderr, '')
  })

  it('#94 R7: kit.autoSync=false でも --force が有れば取得の手順に進む（オフラインなら offline-missing）', () => {
    const { repo, cache, status } = noKit()
    editConfig(repo, (c) => {
      c.kit.autoSync = false
    })
    const r = runShim(repo, ['--force', '--status-file', status], { SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(statusOf(status), /^state=offline-missing$/m)
  })

  it('#94 R7: 例: キット・親・キャッシュが無く SFK_OFFLINE=1、--status-file s → state=offline-missing・detail=<repo>@<ref>、終了コード 0、警告を標準エラーに出し、.sfk/kit/ は作られない', () => {
    const { repo, cache, status } = noKit()
    const net = makeNet()
    const r = runShim(repo, ['--status-file', status], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0)
    const s = statusOf(status)
    assert.match(s, /^state=offline-missing$/m)
    assert.match(s, /^detail=acme\/kit-fixture@main$/m)
    assert.ok(r.stderr.includes(WARN), r.stderr)
    assert.equal(r.stdout, '')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
    assert.equal(net.calls().length, 0, 'オフラインでは取得しない')
  })

  it('#94 R7: --quiet のときは警告を出さない（状態ファイルは書く）', () => {
    const { repo, cache, status } = noKit()
    const r = runShim(repo, ['--quiet', '--status-file', status], { SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0)
    assert.equal(r.stderr, '')
    assert.equal(r.stdout, '')
    assert.match(statusOf(status), /^state=offline-missing$/m)
  })

  it('#94 R7: --status-file が無くても警告を出して終了コード 0', () => {
    const { repo, cache } = noKit()
    const r = runShim(repo, [], { SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0)
    assert.ok(r.stderr.includes(WARN))
  })

  it('#94 R7: curl が無い → 取得せず警告・offline-missing・終了コード 0', () => {
    const { repo, cache, status } = noKit()
    const r = runShim(repo, ['--status-file', status], { PATH: toolsDir(['curl']), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stderr.includes(WARN), r.stderr)
    assert.match(statusOf(status), /^state=offline-missing$/m)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })

  it('#94 R7: tar が無い → 取得物を使わず警告・offline-missing・終了コード 0', () => {
    const { repo, cache, status } = noKit()
    const net = makeNet()
    net.tarball(kit)
    const PATH = `${path.join(net.dir, 'bin')}${path.delimiter}${toolsDir(['tar', 'curl', 'mktemp', 'git'])}`
    const r = runShim(repo, ['--status-file', status], { ...net.env(), PATH, SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stderr.includes(WARN), r.stderr)
    assert.match(statusOf(status), /^state=offline-missing$/m)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })

  it('#94 R7: 取得に失敗した（curl が失敗）→ 警告・offline-missing・終了コード 0', () => {
    const { repo, cache, status, dir } = noKit()
    const PATH = `${failingCurlDir()}${path.delimiter}${process.env.PATH}`
    const curlLog = path.join(dir, 'curl.log')
    const r = runShim(repo, ['--status-file', status], { PATH, CURL_LOG: curlLog, SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stderr.includes(WARN), r.stderr)
    assert.match(statusOf(status), /^state=offline-missing$/m)
    assert.match(statusOf(status), /^detail=acme\/kit-fixture@main$/m)
    assert.ok(lines(curlLog).length >= 1, '取りに行こうとした')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })

  it('#94 R7: 取った物の sync/sync.sh が使えない（空）→ 取得失敗と同じ扱い', () => {
    const { repo, cache, status } = noKit()
    const net = makeNet()
    net.tarball(
      (() => {
        const d = mkTmp('sfk94-bad-')
        fs.cpSync(kit, d, { recursive: true, filter: (s) => !s.endsWith(`${path.sep}.git`) })
        fs.writeFileSync(path.join(d, 'sync/sync.sh'), '')
        return d
      })(),
    )
    const r = runShim(repo, ['--status-file', status], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stderr.includes(WARN), r.stderr)
    assert.match(statusOf(status), /^state=offline-missing$/m)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })

  it('#94 R7: 取った物がアーカイブとして読めない → 取得失敗と同じ扱い', () => {
    const { repo, cache, status } = noKit()
    const net = makeNet()
    fs.writeFileSync(path.join(net.dir, 'tarball'), 'not a tarball')
    const r = runShim(repo, ['--status-file', status], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stderr.includes(WARN), r.stderr)
    assert.match(statusOf(status), /^state=offline-missing$/m)
  })

  it('#94 R7: jq が無くても（config を読めない）、kit.repo・kit.ref・autoSync は既定（yuriAlrar/software-factory-kit・main・true）として取りに行く', () => {
    const { repo, cache } = noKit()
    const net = makeNet()
    const PATH = `${path.join(net.dir, 'bin')}${path.delimiter}${toolsDir(['jq', 'curl', 'mktemp', 'git'])}`
    const r = runShim(repo, ['--quiet'], { ...net.env(), PATH, SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    const a = archiveCalls(net)
    assert.equal(a.length, 1, net.calls().join('\n'))
    assert.ok(a[0].includes('https://github.com/yuriAlrar/software-factory-kit/archive/main.tar.gz'), a[0])
  })

  it('#94 R7: .sfk/config.json が無いときも既定として扱い、同じ URL から取りに行く', () => {
    const { repo, cache } = noKit()
    fs.rmSync(path.join(repo, '.sfk/config.json'))
    const net = makeNet()
    const r = runShim(repo, ['--quiet'], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stderr)
    const a = archiveCalls(net)
    assert.equal(a.length, 1)
    assert.ok(a[0].includes('https://github.com/yuriAlrar/software-factory-kit/archive/main.tar.gz'), a[0])
  })
})

describe('#94 R7 取得して任せる', { concurrency: 4 }, () => {
  it('#94 R7: 今と同じ取得先（https://github.com/<repo>/archive/<ref>.tar.gz）から 1 回取り、キャッシュに残して、取った同期の本体に任せて展開される', () => {
    const { repo, cache, dir } = noKit()
    const log = path.join(dir, 'trace.log')
    const net = makeNet()
    net.tarball(kit)
    const r = runShim(repo, ['--quiet'], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null, RUN_LOG: log, DEPLOY_LOG: log })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const a = archiveCalls(net)
    assert.equal(a.length, 1, net.calls().join('\n'))
    assert.ok(a[0].includes('https://github.com/acme/kit-fixture/archive/main.tar.gz'), a[0])
    assert.equal(fs.existsSync(path.join(slot(cache), 'sync/sync.sh')), true, '取ったものがキャッシュに残る')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
    assert.equal(readF(path.join(repo, '.sfk/kit/sync/sync.sh')), readF(path.join(kit, 'sync/sync.sh')))
    assert.deepEqual(lines(log).map((l) => l.split(':')[0]), ['run', 'deploy'], '取った同期の本体が 1 回だけ動き、展開は 1 回')
  })

  it('#94 R7: --force を付けても、1 回の実行でアーカイブを取るのは 1 回まで', () => {
    const { repo, cache } = noKit()
    const net = makeNet()
    net.tarball(kit)
    const r = runShim(repo, ['--quiet', '--force'], { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(archiveCalls(net).length, 1, net.calls().join('\n'))
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
  })

  it('#94 R7: 取ったあとの次の同期は、キャッシュが TTL の中として扱われ、アーカイブを取り直さない', () => {
    const { repo, cache } = noKit()
    const net = makeNet()
    net.tarball(kit)
    const env = { ...net.env(), SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null }
    assert.equal(runShim(repo, ['--quiet'], env).status, 0)
    assert.equal(runShim(repo, ['--quiet'], env).status, 0)
    assert.equal(archiveCalls(net).length, 1, net.calls().join('\n'))
  })

  it('#94 R7: 例: キットが無く、キャッシュに使える sync/sync.sh があり SFK_OFFLINE=1 → キャッシュから展開される（.last-deploy が書かれる）', () => {
    const { repo, cache } = noKit()
    seedCache(cache, kit, { repo: 'acme/kit-fixture', ref: 'main', fetchedAt: 0 })
    const r = runShim(repo, ['--quiet'], { SFK_CACHE_DIR: cache, SFK_LOCAL_SOURCE: null, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit/VERSION')), true)
  })
})
