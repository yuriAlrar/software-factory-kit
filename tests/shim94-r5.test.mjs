// #94 R5 シムを小さく保ち、変わりにくくする（形の検査。資料の記述は文字列の存在だけ確かめ、内容は目視）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanEnv, cleanup, cloneProject, makeKit, makeTemplateProject, mkTmp, readF, toolsDir, variantKit } from './helpers/shim94.mjs'
import { gitInit } from './helpers/version.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

const TEMPLATE = (k) => path.join(k, 'templates/sfk/sync.sh')
const UPGRADE = (k) => path.join(k, 'scripts/upgrade-templates.mjs')
const check = (repo, k) => spawnSync('node', [UPGRADE(k), '--check'], { cwd: repo, env: cleanEnv({ HOME: repo, SFK_KIT_DIR: k }), encoding: 'utf8' })
const apply = (repo, k) => spawnSync('node', [UPGRADE(k), '--apply'], { cwd: repo, env: cleanEnv({ HOME: repo, SFK_KIT_DIR: k }), encoding: 'utf8' })
const isExec = (p) => {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

describe('#94 R5 シムは同期の本体の写しではなく、別のひな形から置く', { concurrency: 4 }, () => {
  it('#94 R5: ひな形（templates/sfk/sync.sh）はキットの同期の本体（sync/sync.sh）と別の中身で、構文が通る', () => {
    assert.equal(fs.existsSync(TEMPLATE(kit)), true)
    assert.notEqual(readF(TEMPLATE(kit)), readF(path.join(kit, 'sync/sync.sh')))
    execFileSync('bash', ['-n', TEMPLATE(kit)])
    assert.match(readF(TEMPLATE(kit)), /^#!/)
  })

  it('#94 R5: init が置いた .sfk/sync.sh はひな形と同じ中身で、同期の本体の写しではなく、実行できる', () => {
    assert.equal(readF(path.join(tpl, '.sfk/sync.sh')), readF(TEMPLATE(kit)))
    assert.notEqual(readF(path.join(tpl, '.sfk/sync.sh')), readF(path.join(kit, 'sync/sync.sh')))
    assert.equal(isExec(path.join(tpl, '.sfk/sync.sh')), true)
  })

  it('#94 R5: init（node が無いときの代わりの手順）も、ひな形を .sfk/sync.sh に置く', () => {
    const repo = mkTmp('sfk94-nonode-')
    gitInit(repo)
    const bin = toolsDir(['node', 'nodejs'])
    const bash = execFileSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim()
    const env = cleanEnv({ HOME: repo, PATH: bin, SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: path.join(repo, '.cx') })
    const probe = spawnSync(bash, ['-c', 'command -v node'], { env, encoding: 'utf8' })
    assert.notEqual(probe.status, 0, 'この環境では node が見えない')
    const r = spawnSync(bash, [path.join(kit, 'sync/init.sh'), '--preset', 'default', '--target', repo], { cwd: repo, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(readF(path.join(repo, '.sfk/sync.sh')), readF(TEMPLATE(kit)))
  })

  it('#94 R5: --apply は古いシム（同期の本体の写し）をひな形に書き換える', () => {
    const repo = cloneProject(tpl)
    fs.copyFileSync(path.join(kit, 'sync/sync.sh'), path.join(repo, '.sfk/sync.sh'))
    const r = apply(repo, kit)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(readF(path.join(repo, '.sfk/sync.sh')), readF(TEMPLATE(kit)))
    assert.equal(isExec(path.join(repo, '.sfk/sync.sh')), true)
  })

  it('#94 R5: --check はひな形と比べる: 一致していれば差分なし（終了コード 0）、古いシムなら .sfk/sync.sh の差分が出る', () => {
    const repo = cloneProject(tpl)
    assert.equal(check(repo, kit).status, 0)
    fs.copyFileSync(path.join(kit, 'sync/sync.sh'), path.join(repo, '.sfk/sync.sh'))
    const r = check(repo, kit)
    assert.equal(r.status, 10)
    assert.match(r.stdout, /\.sfk\/sync\.sh/)
  })

  it('#94 R5: ひな形を直したキットなら、置いてあるシムとの差分が出る（比べているのは同期の本体ではなくひな形）', () => {
    const repo = cloneProject(tpl)
    const k2 = variantKit(kit, (d) => fs.appendFileSync(TEMPLATE(d), '\n# template changed\n'))
    const r = check(repo, k2)
    assert.equal(r.status, 10)
    assert.match(r.stdout, /\.sfk\/sync\.sh/)
  })

  it('#94 R5: 同期の本体（sync/sync.sh）だけを直したキットでは、--check にシムの差分が出ない', () => {
    const repo = cloneProject(tpl)
    const k2 = variantKit(kit, (d) => fs.appendFileSync(path.join(d, 'sync/sync.sh'), '\n# only the sync body changed\n'))
    const r = check(repo, k2)
    assert.equal(r.status, 0, r.stdout)
    assert.doesNotMatch(r.stdout, /\.sfk\/sync\.sh/)
  })
})

describe('#94 R5 シムに入れる処理は任せる・キットが無いときの手順だけ', { concurrency: 4 }, () => {
  it('#94 R5: ひな形に、展開・版の解決・Git の入口の整備・テンプレート更新の確認の処理（upgrade-templates・core.hooksPath・.last-deploy）を持たない', () => {
    const t = readF(TEMPLATE(kit))
    for (const w of ['upgrade-templates', 'core.hooksPath', '.last-deploy']) {
      assert.equal(t.includes(w), false, w)
    }
  })
})

describe('#94 R5 資料に書くこと（文字列の存在のみ。内容の正しさは目視）', () => {
  for (const f of ['docs/architecture.md', 'README.md']) {
    it(`#94 R5: ${f} に、シムは入口でキット側（.sfk/kit/）に本体があること・一度 ./.sfk/sfk update を実行してコミットすることが書かれている`, () => {
      const t = readF(path.join(kit, f))
      assert.match(t, /入口/)
      assert.match(t, /\.sfk\/kit\//)
      assert.ok(t.includes('./.sfk/sfk update'))
      assert.match(t, /コミット/)
    })
  }
})
