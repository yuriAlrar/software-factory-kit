// #94 R3 .sfk/sfk はキットの CLI に任せる（結合）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanup, cloneProject, makeKit, makeTemplateProject, mkTmp, readCalls, readF, runSfk, stubScript, writeStub } from './helpers/shim94.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

const real = (p) => fs.realpathSync(p)

/** .sfk/sync.sh を呼び出しを記録するだけのものに、.sfk/kit/bin/sfk を kind の状態にしたプロジェクト */
function setup(kind) {
  const repo = cloneProject(tpl)
  const bin = path.join(repo, '.sfk/kit/bin/sfk')
  const log = path.join(mkTmp('sfk94-log-'), 'calls.log')
  if (kind === 'usable') writeStub(bin, 'KITSFK')
  else if (kind === 'noexec') {
    writeStub(bin, 'KITSFK')
    fs.chmodSync(bin, 0o644)
  } else if (kind === 'empty') fs.writeFileSync(bin, '', { mode: 0o755 })
  else if (kind === 'syntax') fs.writeFileSync(bin, '#!/bin/bash\nif then\n', { mode: 0o755 })
  else if (kind === 'dir') {
    fs.rmSync(bin)
    fs.mkdirSync(bin)
  } else if (kind === 'missing') fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
  if (kind !== 'usable') writeStub(path.join(repo, '.sfk/sync.sh'), 'SYNC')
  return { repo, log }
}

describe('#94 R3 使える .sfk/kit/bin/sfk には中身を比べず任せる', () => {
  it('#94 R3: 使える kit の bin/sfk に引数と SFK_PROJECT_ROOT を渡して任せる（作業ディレクトリが別でも）', () => {
    const { repo, log } = setup('usable')
    const other = mkTmp('sfk94-cwd-')
    const r = runSfk(repo, ['status', '--x', 'a b'], { STUB_LOG: log }, { cwd: other })
    assert.equal(r.status, 0, r.stderr)
    const calls = readCalls(log)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].args, ['status', '--x', 'a b'])
    assert.equal(real(calls[0].root), real(repo))
  })

  it('#94 R3: 任せた先の終了コードがそのまま終了コードになる', () => {
    const repo = cloneProject(tpl)
    fs.writeFileSync(path.join(repo, '.sfk/kit/bin/sfk'), stubScript('KITSFK', { exit: 7 }), { mode: 0o755 })
    const r = runSfk(repo, ['anything'], { STUB_LOG: path.join(mkTmp('sfk94-log-'), 'l') })
    assert.equal(r.status, 7)
  })
})

describe('#94 R3 使えない .sfk/kit/bin/sfk には任せず、キットが無いときと同じ扱いにする', { concurrency: 4 }, () => {
  for (const kind of ['noexec', 'empty', 'syntax', 'dir', 'missing']) {
    it(`#94 R3: ${kind}: 先に .sfk/sync.sh --force --quiet を 1 回流し、なお使えなければ update は --force <残り> に任せる`, () => {
      const { repo, log } = setup(kind)
      const r = runSfk(repo, ['update', '--kit-only'], { STUB_LOG: log })
      assert.equal(r.status, 0, r.stderr)
      const calls = readCalls(log)
      assert.deepEqual(calls.map((c) => c.args), [['--force', '--quiet'], ['--force', '--kit-only']])
    })
  }

  it('#94 R3: fetch は --force <残りの引数> に任せる', () => {
    const { repo, log } = setup('syntax')
    runSfk(repo, ['fetch', '--foo', 'bar'], { STUB_LOG: log })
    assert.deepEqual(readCalls(log).map((c) => c.args), [['--force', '--quiet'], ['--force', '--foo', 'bar']])
  })

  it('#94 R3: sync は --force を付けず <残りの引数> に任せる', () => {
    const { repo, log } = setup('empty')
    runSfk(repo, ['sync', '--quiet', '--no-upgrade-check'], { STUB_LOG: log })
    assert.deepEqual(readCalls(log).map((c) => c.args), [['--force', '--quiet'], ['--quiet', '--no-upgrade-check']])
  })

  it('#94 R3: それ以外のコマンドは確かめ直しだけ流して、案内を標準エラーに出して終了コード 1', () => {
    const { repo, log } = setup('missing')
    const r = runSfk(repo, ['status'], { STUB_LOG: log })
    assert.equal(r.status, 1)
    assert.notEqual(r.stderr.trim(), '')
    assert.equal(r.stdout, '')
    assert.deepEqual(readCalls(log).map((c) => c.args), [['--force', '--quiet']])
  })

  it('#94 R3: 確かめ直しの同期でキットが直れば、そのキットの bin/sfk に任せる', () => {
    const { repo, log } = setup('syntax')
    const src = path.join(mkTmp('sfk94-src-'), 'kitsfk')
    writeStub(src, 'KITSFK')
    const dst = path.join(repo, '.sfk/kit/bin/sfk')
    writeStub(path.join(repo, '.sfk/sync.sh'), 'SYNC', { body: 'if [ "${1:-}" = "--force" ] && [ "${2:-}" = "--quiet" ]; then cp "$STUB_SRC" "$STUB_DST"; chmod +x "$STUB_DST"; fi' })
    const r = runSfk(repo, ['status'], { STUB_LOG: log, STUB_SRC: src, STUB_DST: dst })
    assert.equal(r.status, 0, r.stderr)
    const calls = readCalls(log)
    assert.deepEqual(calls.map((c) => c.id), ['SYNC', 'KITSFK'])
    assert.deepEqual(calls[1].args, ['status'])
  })

  it('#94 R3: 例: kit の bin/sfk が構文エラーでも .sfk/sfk update で .sfk/sync.sh --force が流れてキットが展開し直され、終了コード 0', () => {
    const repo = cloneProject(tpl)
    const bin = path.join(repo, '.sfk/kit/bin/sfk')
    fs.writeFileSync(bin, '#!/bin/bash\nif then\n', { mode: 0o755 })
    const r = runSfk(repo, ['update'], { SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(readF(bin), readF(path.join(kit, 'bin/sfk')))
  })
})
