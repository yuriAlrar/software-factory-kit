// #94 R1 シムはキットの同期の本体に任せる（結合）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanup, cloneProject, editConfig, makeKit, makeTemplateProject, mkTmp, readCalls, runShim, writeStub } from './helpers/shim94.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

const real = (p) => fs.realpathSync(p)

/** キットの同期の本体を、呼び出しを記録するだけのものに差し替えたプロジェクト */
function stubbed(id = 'KIT') {
  const repo = cloneProject(tpl)
  writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), id)
  fs.rmSync(path.join(repo, '.sfk/.last-deploy'), { force: true })
  const log = path.join(mkTmp('sfk94-log-'), 'calls.log')
  return { repo, log }
}

describe('#94 R1 シムはキットの同期の本体に任せる', { concurrency: 4 }, () => {
  it('#94 R1: 使えるキットの同期の本体があれば任せ、シム自身は展開しない', () => {
    const { repo, log } = stubbed()
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 0, r.stderr)
    const calls = readCalls(log)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].id, 'KIT')
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), false, 'シムは展開していない')
  })

  it('#94 R1: 例: 目印のファイルを作るだけの使える同期の本体に差し替えると目印ができる', () => {
    const repo = cloneProject(tpl)
    const mark = path.join(mkTmp('sfk94-m-'), 'mark')
    fs.writeFileSync(path.join(repo, '.sfk/kit/sync/sync.sh'), `#!/bin/bash\ntouch ${JSON.stringify(mark)}\n`, { mode: 0o755 })
    const r = runShim(repo, ['--quiet'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.existsSync(mark), true)
  })

  it('#94 R1: 同期の本体がシムと中身が違っても（必ず違う）任せる。実行権限が無くても使える（通常ファイルで読める）なら任せる', () => {
    const { repo, log } = stubbed()
    fs.chmodSync(path.join(repo, '.sfk/kit/sync/sync.sh'), 0o644)
    const r = runShim(repo, [], { STUB_LOG: log })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readCalls(log).length, 1)
  })

  it('#94 R1: 展開済みのキットが古くても（kit.ref を古いタグに戻した等）新旧を比べず任せる', () => {
    const { repo, log } = stubbed()
    editConfig(repo, (c) => {
      c.kit = { ...(c.kit || {}), ref: 'v0.0.1' }
    })
    fs.writeFileSync(path.join(repo, '.sfk/kit/VERSION'), 'v0.0.1\n')
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readCalls(log).length, 1)
  })

  it('#94 R1: SFK_PROJECT_ROOT にプロジェクトのルートを入れて渡す（未設定・シムが .sfk/ の中）', () => {
    const { repo, log } = stubbed()
    runShim(repo, [], { STUB_LOG: log })
    assert.equal(real(readCalls(log)[0].root), real(repo))
  })

  it('#94 R1: SFK_PROJECT_ROOT がディレクトリとして在ればその値を渡す（作業ディレクトリが別でもよい）', () => {
    const { repo, log } = stubbed()
    const other = mkTmp('sfk94-cwd-')
    runShim(repo, [], { STUB_LOG: log, SFK_PROJECT_ROOT: repo }, { cwd: other })
    assert.equal(real(readCalls(log)[0].root), real(repo))
    assert.deepEqual(fs.readdirSync(other), [])
  })

  it('#94 R1: SFK_PROJECT_ROOT が実在しないディレクトリなら使わず、シムの親（.sfk/ の親）をルートにする', () => {
    const { repo, log } = stubbed()
    runShim(repo, [], { STUB_LOG: log, SFK_PROJECT_ROOT: path.join(repo, 'nonexistent-dir') })
    assert.equal(real(readCalls(log)[0].root), real(repo))
  })

  it('#94 R1: シムが .sfk/ の外にあるときは git の最上位をルートにする', () => {
    const { repo, log } = stubbed()
    const shim = path.join(repo, 'tools/sync.sh')
    fs.mkdirSync(path.dirname(shim), { recursive: true })
    fs.copyFileSync(path.join(repo, '.sfk/sync.sh'), shim)
    fs.mkdirSync(path.join(repo, 'sub/dir'), { recursive: true })
    runShim(repo, [], { STUB_LOG: log }, { shim, cwd: path.join(repo, 'sub/dir') })
    const calls = readCalls(log)
    assert.equal(calls.length, 1)
    assert.equal(real(calls[0].root), real(repo))
  })

  it('#94 R1: シムが .sfk/ の外にあり git でもなければ、今いるディレクトリをルートにする', () => {
    const base = mkTmp('sfk94-nogit-')
    const proj = path.join(base, 'proj')
    const log = path.join(base, 'calls.log')
    writeStub(path.join(proj, '.sfk/kit/sync/sync.sh'), 'KIT')
    const shim = path.join(base, 'elsewhere/sync.sh')
    fs.mkdirSync(path.dirname(shim), { recursive: true })
    fs.copyFileSync(path.join(tpl, '.sfk/sync.sh'), shim)
    runShim(proj, [], { STUB_LOG: log }, { shim, cwd: proj })
    const calls = readCalls(log)
    assert.equal(calls.length, 1)
    assert.equal(real(calls[0].root), real(proj))
  })

  it('#94 R1: 例: SFK_PROJECT_ROOT 無し・作業ディレクトリが別でも、シムの置かれたプロジェクトに展開され、作業ディレクトリには何も作られない', () => {
    const repo = cloneProject(tpl)
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const other = mkTmp('sfk94-cwd-')
    const r = runShim(repo, ['--quiet'], { SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') }, { cwd: other })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
    assert.deepEqual(fs.readdirSync(other), [])
  })
})
