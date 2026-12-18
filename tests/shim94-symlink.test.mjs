// #94 R5・R6 と CLAUDE.md §1.3（非破壊アップグレード）: シンボリックリンクにした導入先のファイルは、更新してもリンクのまま残り、リンク先が更新される
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanEnv, cleanup, cloneProject, makeKit, makeTemplateProject, mkTmp, readF } from './helpers/shim94.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

const apply = (repo) =>
  spawnSync('node', [path.join(kit, 'scripts/upgrade-templates.mjs'), '--apply'], {
    cwd: repo,
    env: cleanEnv({ HOME: repo, SFK_KIT_DIR: kit }),
    encoding: 'utf8',
  })
const isLink = (p) => fs.lstatSync(p).isSymbolicLink()

/** repo の rel を、リポジトリ外の実ファイル（内容は edit で作る）へのシンボリックリンクにする。実ファイルのパスを返す */
function linkOut(repo, rel, edit) {
  const p = path.join(repo, rel)
  const real = path.join(mkTmp('sfk94-real-'), path.basename(rel))
  fs.writeFileSync(real, edit(readF(p)))
  fs.chmodSync(real, fs.statSync(p).mode)
  fs.rmSync(p)
  fs.symlinkSync(real, p)
  return real
}

describe('#94 R5 シム（.sfk/sync.sh ほか）がシンボリックリンクでも、リンクのまま残りリンク先が新しいシムになる', { concurrency: 4 }, () => {
  it('#94 R5: .sfk/sync.sh が外の実ファイルへのリンク（古い形）→ --apply 後もリンクで、リンク先がひな形と同じ中身・実行可', () => {
    const repo = cloneProject(tpl)
    const real = linkOut(repo, '.sfk/sync.sh', () => readF(path.join(kit, 'sync/sync.sh')))
    const r = apply(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const p = path.join(repo, '.sfk/sync.sh')
    assert.equal(isLink(p), true, 'リンクのまま')
    assert.equal(fs.realpathSync(p), fs.realpathSync(real))
    assert.equal(readF(real), readF(path.join(kit, 'templates/sfk/sync.sh')))
    fs.accessSync(real, fs.constants.X_OK)
  })

  it('#94 R5: 3 つのシム（.sfk/sync.sh・.sfk/sfk・.sfk/run-hook.sh）すべてがリンクでも、リンクのまま残りリンク先が更新される', () => {
    const repo = cloneProject(tpl)
    const reals = {}
    for (const rel of ['.sfk/sync.sh', '.sfk/sfk', '.sfk/run-hook.sh']) reals[rel] = linkOut(repo, rel, (t) => `${t}\n# stale\n`)
    const r = apply(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const src = { '.sfk/sync.sh': 'templates/sfk/sync.sh', '.sfk/sfk': 'templates/sfk/sfk', '.sfk/run-hook.sh': 'templates/sfk/run-hook.sh' }
    for (const [rel, real] of Object.entries(reals)) {
      assert.equal(isLink(path.join(repo, rel)), true, `${rel} はリンクのまま`)
      assert.equal(readF(real), readF(path.join(kit, src[rel])), `${rel} のリンク先が更新される`)
    }
  })

  it('#94 R5: リンク先が既に最新なら、何も書き換えずリンクのまま（--check も差分なし）', () => {
    const repo = cloneProject(tpl)
    const real = linkOut(repo, '.sfk/sync.sh', (t) => t)
    assert.equal(apply(repo).status, 0)
    assert.equal(isLink(path.join(repo, '.sfk/sync.sh')), true)
    assert.equal(readF(real), readF(path.join(kit, 'templates/sfk/sync.sh')))
    const c = spawnSync('node', [path.join(kit, 'scripts/upgrade-templates.mjs'), '--check'], { cwd: repo, env: cleanEnv({ HOME: repo, SFK_KIT_DIR: kit }), encoding: 'utf8' })
    assert.equal(c.status, 0, c.stdout)
  })
})

describe('#94 R6・CLAUDE.md §1.3 設定ファイルがシンボリックリンクでも、update でリンクのまま残りリンク先が更新される', { concurrency: 4 }, () => {
  it('#94 R6: .gitignore が外の実ファイルへのリンク（sfk の管理行が欠けている）→ リンクのまま、リンク先に管理行が足される', () => {
    const repo = cloneProject(tpl)
    const real = linkOut(repo, '.gitignore', (t) => t.split('\n').filter((l) => l !== '.sfk/kit/').join('\n'))
    assert.equal(readF(real).includes('.sfk/kit/'), false)
    const r = apply(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const p = path.join(repo, '.gitignore')
    assert.equal(isLink(p), true, 'リンクのまま')
    assert.equal(fs.realpathSync(p), fs.realpathSync(real))
    assert.match(readF(real), /^\.sfk\/kit\/$/m)
  })

  it('#94 R6: .claude/settings.json が外の実ファイルへのリンク（独自の設定あり）→ リンクのまま、リンク先に不足分がマージされ、独自の設定は残る', () => {
    const repo = cloneProject(tpl)
    const real = linkOut(repo, '.claude/settings.json', () => `${JSON.stringify({ myCustomKey: { keep: true } }, null, 2)}\n`)
    const r = apply(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const p = path.join(repo, '.claude/settings.json')
    assert.equal(isLink(p), true, 'リンクのまま')
    const j = JSON.parse(readF(real))
    assert.deepEqual(j.myCustomKey, { keep: true })
    assert.ok(Object.keys(j).length > 1, '不足分が足される')
  })

  it('#94 R6: 実ファイルがリンクの向こうにあっても、update を重ねて流してもリンクは壊れない（べき等）', () => {
    const repo = cloneProject(tpl)
    const real = linkOut(repo, '.claude/settings.json', () => '{}\n')
    assert.equal(apply(repo).status, 0)
    const once = readF(real)
    assert.equal(apply(repo).status, 0)
    assert.equal(isLink(path.join(repo, '.claude/settings.json')), true)
    assert.equal(readF(real), once)
  })
})
