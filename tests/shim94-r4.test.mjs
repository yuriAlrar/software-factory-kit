// #94 R4 キットが無い・壊れているときは止めない（結合）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  cleanup, cloneProject, lines, makeKit, makeTemplateProject, mkTmp, readF, runShim, variantKit, writeStub,
} from './helpers/shim94.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit()
  tpl = makeTemplateProject(kit)
})

const trace = (log) => lines(log).map((l) => l.split(':')[0])
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0

function setup() {
  const repo = cloneProject(tpl)
  const log = path.join(mkTmp('sfk94-log-'), 'trace.log')
  return { repo, log, env: (extra = {}) => ({ RUN_LOG: log, DEPLOY_LOG: log, SFK_CACHE_DIR: mkTmp('sfk94-c-'), SFK_LOCAL_SOURCE: kit, ...extra }) }
}

const broken = {
  empty: (f) => fs.writeFileSync(f, ''),
  syntax: (f) => fs.writeFileSync(f, 'if then\n'),
  dir: (f) => {
    fs.rmSync(f)
    fs.mkdirSync(f)
  },
  unreadable: (f) => fs.chmodSync(f, 0o000),
}

describe('#94 R4 キットの同期の本体が壊れているとき、取得元から展開して続ける', { concurrency: 4 }, () => {
  for (const [kind, make] of Object.entries(broken)) {
    it(`#94 R4: キットの同期の本体が ${kind} → 取得元から展開され、同期の本体が取得元と同じ中身に戻り、終了コード 0`, { skip: kind === 'unreadable' && isRoot }, () => {
      const { repo, log, env } = setup()
      const f = path.join(repo, '.sfk/kit/sync/sync.sh')
      make(f)
      fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
      const r = runShim(repo, ['--quiet'], env())
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(readF(f), readF(path.join(kit, 'sync/sync.sh')))
      assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
      assert.equal(trace(log).filter((t) => t === 'deploy').length, 1)
    })
  }

  it('#94 R4: .sfk/kit/ が丸ごと無い（clone 直後）→ 取得元から展開され、終了コード 0', () => {
    const { repo, env } = setup()
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env())
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(readF(path.join(repo, '.sfk/kit/sync/sync.sh')), readF(path.join(kit, 'sync/sync.sh')))
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
  })
})

describe('#94 R4 R2 で取得元の同期の本体が壊れているときは、やり直さず今の処理が展開まで行う', { concurrency: 4 }, () => {
  const brokenSources = {
    空: (d) => fs.writeFileSync(path.join(d, 'sync/sync.sh'), ''),
    構文エラー: (d) => fs.writeFileSync(path.join(d, 'sync/sync.sh'), 'if then\n'),
    無い: (d) => fs.rmSync(path.join(d, 'sync/sync.sh')),
  }
  for (const [name, edit] of Object.entries(brokenSources)) {
    it(`#94 R4: 取得元の sync/sync.sh が${name} → やり直さず、いま動いている処理が 1 回展開する（終了コード 0）`, () => {
      const { repo, log, env } = setup()
      const B = variantKit(kit, edit)
      fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
      const r = runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: B }))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.deepEqual(trace(log), ['run', 'deploy'])
      assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), true)
    })
  }
})

describe('#94 R4 任せたあとの失敗では戻らず、終了コードは任せた先のものになる', { concurrency: 4 }, () => {
  it('#94 R4: R1 で任せた先が終了コード 7 → 同期の終了コードも 7。シムは続きの処理をしない', () => {
    const { repo } = setup()
    const log = path.join(mkTmp('sfk94-log-'), 'calls.log')
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT', { exit: 7 })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 7)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), false)
    assert.equal(readF(log).split('ID:').length - 1, 1, 'ほかの同期の本体は動かない')
  })

  it('#94 R4: R7 で任せた先が終了コード 3 → 同期の終了コードも 3', () => {
    const { repo } = setup()
    const log = path.join(mkTmp('sfk94-log-'), 'calls.log')
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    const src = mkTmp('sfk94-src-')
    writeStub(path.join(src, 'sync/sync.sh'), 'SRC', { exit: 3 })
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: src, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 3)
  })

  it('#94 R4: R2 でやり直した先が終了コード 5 で失敗 → 同期の終了コードも 5。元の処理に戻って展開しない', () => {
    const { repo, log, env } = setup()
    const B = variantKit(kit, (d) => {
      const f = path.join(d, 'sync/sync.sh')
      const ls = readF(f).split('\n')
      ls.splice(2, 0, 'exit 5') // 先頭の RUN_LOG の行のあと
      fs.writeFileSync(f, ls.join('\n'))
    })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], env({ SFK_LOCAL_SOURCE: B }))
    assert.equal(r.status, 5)
    assert.deepEqual(trace(log), ['run', 'run'])
    assert.equal(fs.existsSync(path.join(repo, '.sfk/.last-deploy')), false)
  })
})
