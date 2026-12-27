// #94 R9 任せる回数の上限（結合）
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanEnv, cleanup, cloneProject, lines, makeKit, makeTemplateProject, mkTmp, readCalls, readF, runShim, variantKit, writeStub } from './helpers/shim94.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit()
  tpl = makeTemplateProject(kit)
})

const trace = (log) => lines(log).map((l) => l.split(':')[0])

describe('#94 R9 任せる回数の上限', { concurrency: 4 }, () => {
  it('#94 R9: 1 回の同期で動く同期の本体は、シムを含めて多くても 3 つ（シム → キット → 取得元）', () => {
    const repo = cloneProject(tpl)
    const log = path.join(mkTmp('sfk94-w-'), 'trace.log')
    const B = variantKit(kit, (d) => fs.appendFileSync(path.join(d, 'sync/sync.sh'), '\n# B\n'))
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], { RUN_LOG: log, DEPLOY_LOG: log, SFK_LOCAL_SOURCE: B, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(trace(log).filter((t) => t === 'run').length, 2, 'キットと取得元（シムは記録しない）')
    assert.equal(trace(log).filter((t) => t === 'deploy').length, 1)
  })

  it('#94 R9: 例: キット A・取得元 B が違い、B の中身が「取得元が自分と違えば任せる」を満たし続ける並び（B が取得元と .sfk/kit を書き換える）でも、B が 1 回動いて終わる（A へ戻らない）', () => {
    const repo = cloneProject(tpl)
    const log = path.join(mkTmp('sfk94-w-'), 'trace.log')
    const B = variantKit(kit, (d) => {
      const f = path.join(d, 'sync/sync.sh')
      const ls = readF(f).split('\n')
      // 先頭の RUN_LOG の行のあとで、取得元と展開済みのキットの両方の同期の本体を書き換える（B 自身の判定は「違う」を保ち続ける）
      ls.splice(2, 0, 'echo "# mutated" >> "${SFK_LOCAL_SOURCE:-/dev/null}/sync/sync.sh"; echo "# mutated" >> "${SFK_PROJECT_ROOT:-/dev/null}/.sfk/kit/sync/sync.sh"')
      fs.writeFileSync(f, ls.join('\n'))
    })
    fs.rmSync(path.join(repo, '.sfk/.last-deploy'))
    const r = runShim(repo, ['--quiet'], { RUN_LOG: log, DEPLOY_LOG: log, SFK_LOCAL_SOURCE: B, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(trace(log).filter((t) => t === 'run').length, 2, '2 つ目（B）が 1 回動いて終わる')
    assert.equal(trace(log).filter((t) => t === 'deploy').length, 1)
  })

  it('#94 R9: 任せた先から同じ同期の中でシムが再び呼ばれても、もう一度は任せない（無限に繰り返さない）', () => {
    const repo = cloneProject(tpl)
    const dir = mkTmp('sfk94-w-')
    const log = path.join(dir, 'calls.log')
    // 任せられた先が（最大 5 回まで）シムを呼び直す。シムがまた任せるなら、同期の本体の呼び出しが 2 回以上になる
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT', {
      body: `n=$(cat "${dir}/count" 2>/dev/null || echo 0)
echo $((n+1)) > "${dir}/count"
if [ "$n" -lt 5 ]; then bash "$SFK_PROJECT_ROOT/.sfk/sync.sh" --quiet >/dev/null 2>&1 || true; fi`,
    })
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readCalls(log).length, 1)
  })

  it('#94 R9: 回数の印は同期が終わったあとに残らない: 同じシェルから続けて 2 回流すと、2 回目も R1 から判定して任せる（2 回とも任せた先が動く）', () => {
    const repo = cloneProject(tpl)
    const log = path.join(mkTmp('sfk94-w-'), 'calls.log')
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT')
    const r = spawnSync('bash', ['-c', 'bash .sfk/sync.sh --quiet; bash .sfk/sync.sh --quiet'], {
      cwd: repo,
      env: cleanEnv({ HOME: repo, STUB_LOG: log }),
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readCalls(log).length, 2)
  })

  it('#94 R9: 続けて別々のプロセスから流しても毎回 R1 から判定する（任せた先の中身が次回に変わっても新しいほうに任せる）', () => {
    const repo = cloneProject(tpl)
    const log = path.join(mkTmp('sfk94-w-'), 'calls.log')
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT1')
    runShim(repo, ['--quiet'], { STUB_LOG: log })
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT2')
    runShim(repo, ['--quiet'], { STUB_LOG: log })
    assert.deepEqual(readCalls(log).map((c) => c.id), ['KIT1', 'KIT2'])
  })

  it('#94 R9: R7 で任せた先（ローカルの取得元）からシムを呼び直しても、もう一度は任せない', () => {
    // R7 の取得の経路は shim94-r7.test.mjs で確かめる。ここでは任せ先（キャッシュの同期の本体）からシムを呼び直しても任せ直さないことだけ確かめる
    const repo = cloneProject(tpl)
    fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
    const dir = mkTmp('sfk94-w-')
    const log = path.join(dir, 'calls.log')
    const src = mkTmp('sfk94-src-')
    writeStub(path.join(src, 'sync/sync.sh'), 'SRC', {
      body: `n=$(cat "${dir}/count" 2>/dev/null || echo 0)
echo $((n+1)) > "${dir}/count"
if [ "$n" -lt 5 ]; then bash "$SFK_PROJECT_ROOT/.sfk/sync.sh" --quiet >/dev/null 2>&1 || true; fi`,
    })
    const r = runShim(repo, ['--quiet'], { STUB_LOG: log, SFK_LOCAL_SOURCE: src, SFK_OFFLINE: '1' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readCalls(log).length, 1)
  })
})
