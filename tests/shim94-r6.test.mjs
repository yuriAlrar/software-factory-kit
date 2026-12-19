// #94 R6 シムが古いことを知らせる（結合: doctor・update）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { git } from './helpers/version.mjs'
import { cleanup, cloneProject, makeKit, makeTemplateProject, mkTmp, readF, runSfk } from './helpers/shim94.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
  // 導入を終えた PJ に合わせ、置かれたシムをコミットしておく（未コミットだと #5 の WARN が数に入るため）
  git(tpl, ['add', '-A'])
  git(tpl, ['commit', '-q', '-m', 'sfk 導入\n\nNo-Issue: テストの下準備'])
})

const SHIMS = ['.sfk/sync.sh', '.sfk/sfk', '.sfk/run-hook.sh']
const OK_LINE = '  [OK]   シム/設定テンプレートは最新です'
const SHIM_WARN = /^ {2}\[WARN\] シムが古くなっています（(.+)）→ \.\/\.sfk\/sfk update を実行し、変わったシムをコミットしてください（1 人がコミットすれば全員に届きます）$/m
const OTHER_WARN = /^ {2}\[WARN\] 未反映のシム\/設定テンプレートがあります（(.+)）→ \.\/\.sfk\/sfk update を実行してください$/m

/** 指定したシムを古くする（.sfk/sync.sh は #94 より前の形＝同期の本体の写し、ほかは末尾に 1 行足す） */
function stale(repo, names) {
  for (const n of names) {
    const p = path.join(repo, n)
    if (n === '.sfk/sync.sh') fs.copyFileSync(path.join(kit, 'sync/sync.sh'), p)
    else fs.appendFileSync(p, '\n# stale\n')
  }
}
const removeOther = (repo) => fs.rmSync(path.join(repo, 'orca.yaml'))
const doctor = (repo) => runSfk(repo, ['doctor'], { SFK_OFFLINE: '1', SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
const update = (repo, args = []) => runSfk(repo, ['update', ...args], { SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') })
const names = (m) => m[1].split(', ').sort()
const NOTICE = (list) => `[sfk] シムを更新しました（${list}）。この変更をコミットしてください。1 人がコミットすれば、ほかの開発者にも最新の同期処理が届きます。`

describe('#94 R6 doctor はシムが古いことを知らせる', { concurrency: 4 }, () => {
  it('#94 R6: シムだけが古い（.sfk/sync.sh）→ シムの行 1 つだけを出し、OK の行も「未反映」の行も出さない。WARN は 1', () => {
    const repo = cloneProject(tpl)
    stale(repo, ['.sfk/sync.sh'])
    const r = doctor(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const m = r.stdout.match(SHIM_WARN)
    assert.ok(m, r.stdout)
    assert.deepEqual(names(m), ['.sfk/sync.sh'])
    assert.equal(r.stdout.includes(OK_LINE), false)
    assert.doesNotMatch(r.stdout, OTHER_WARN)
    assert.match(r.stdout, /WARN 1 /)
  })

  it('#94 R6: 例: 複数のシムが古いと「, 」でつないで並べる（3 つとも）', () => {
    const repo = cloneProject(tpl)
    stale(repo, SHIMS)
    const r = doctor(repo)
    const m = r.stdout.match(SHIM_WARN)
    assert.ok(m, r.stdout)
    assert.deepEqual(names(m), [...SHIMS].sort())
    assert.match(r.stdout, /WARN 1 /)
  })

  it('#94 R6: 2 つ（.sfk/sync.sh・.sfk/sfk）が古い → その 2 つだけが並ぶ', () => {
    const repo = cloneProject(tpl)
    stale(repo, ['.sfk/sync.sh', '.sfk/sfk'])
    const m = doctor(repo).stdout.match(SHIM_WARN)
    assert.ok(m)
    assert.deepEqual(names(m), ['.sfk/sfk', '.sfk/sync.sh'])
  })

  it('#94 R6: シム以外だけに差分 → 今の文言の「未反映のシム/設定テンプレートがあります」を出し、シムの行も OK の行も出さない', () => {
    const repo = cloneProject(tpl)
    removeOther(repo)
    const r = doctor(repo)
    const m = r.stdout.match(OTHER_WARN)
    assert.ok(m, r.stdout)
    assert.match(m[1], /orca\.yaml/)
    assert.doesNotMatch(r.stdout, SHIM_WARN)
    assert.equal(r.stdout.includes(OK_LINE), false)
  })

  it('#94 R6: シムにもシム以外にも差分 → 2 つの行を出し、それぞれの対象は混ざらない。WARN はシムの行ぶん 1 つ増える', () => {
    const repo = cloneProject(tpl)
    stale(repo, ['.sfk/sync.sh'])
    removeOther(repo)
    const r = doctor(repo)
    const s = r.stdout.match(SHIM_WARN)
    const o = r.stdout.match(OTHER_WARN)
    assert.ok(s && o, r.stdout)
    assert.deepEqual(names(s), ['.sfk/sync.sh'])
    assert.equal(/\.sfk\/(sync\.sh|sfk|run-hook\.sh)/.test(o[1]), false, 'シム以外の行にシムは出ない')
    assert.equal(/orca\.yaml/.test(s[1]), false)
    assert.equal(r.stdout.includes(OK_LINE), false)
    // シムの行ぶんだけ WARN が増える（orca.yaml を消すと別の WARN も出るので、シム以外だけのときと比べる）
    const onlyOther = cloneProject(tpl)
    removeOther(onlyOther)
    const warnCount = (t) => Number(t.match(/WARN (\d+) /)[1])
    assert.equal(warnCount(r.stdout), warnCount(doctor(onlyOther).stdout) + 1)
  })

  it('#94 R6: どちらにも差分が無いときだけ「シム/設定テンプレートは最新です」を出す', () => {
    const repo = cloneProject(tpl)
    const r = doctor(repo)
    assert.ok(r.stdout.includes(OK_LINE), r.stdout)
    assert.doesNotMatch(r.stdout, SHIM_WARN)
    assert.doesNotMatch(r.stdout, OTHER_WARN)
    assert.match(r.stdout, /WARN 0 /)
  })

  it('#94 R6: 同期の本体（sync/sync.sh）だけを直したキットを展開しても、シムの WARN は出ない', () => {
    const repo = cloneProject(tpl)
    fs.appendFileSync(path.join(repo, '.sfk/kit/sync/sync.sh'), '\n# only the sync body changed\n')
    const r = doctor(repo)
    assert.doesNotMatch(r.stdout, SHIM_WARN)
    assert.ok(r.stdout.includes(OK_LINE))
  })
})

describe('#94 R6 update はシムを書き換えたら最後の行でコミットを促す', { concurrency: 4 }, () => {
  it('#94 R6: シム（.sfk/sync.sh・.sfk/sfk）が古いと、書き換えて出力の最後の行に案内を出す。終了コード 0', () => {
    const repo = cloneProject(tpl)
    stale(repo, ['.sfk/sync.sh', '.sfk/sfk'])
    const r = update(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const last = r.stdout.trimEnd().split('\n').pop()
    const m = last.match(/^\[sfk\] シムを更新しました（(.+)）。この変更をコミットしてください。1 人がコミットすれば、ほかの開発者にも最新の同期処理が届きます。$/)
    assert.ok(m, `最後の行: ${last}`)
    assert.deepEqual(m[1].split(', ').sort(), ['.sfk/sfk', '.sfk/sync.sh'])
    assert.equal(readF(path.join(repo, '.sfk/sync.sh')), readF(path.join(kit, 'templates/sfk/sync.sh')))
  })

  it('#94 R6: シムを新しく作ったとき（.sfk/run-hook.sh が無い）も案内に入る', () => {
    const repo = cloneProject(tpl)
    fs.rmSync(path.join(repo, '.sfk/run-hook.sh'))
    const r = update(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const last = r.stdout.trimEnd().split('\n').pop()
    assert.equal(last, NOTICE('.sfk/run-hook.sh'))
  })

  it('#94 R6: シムを書き換えなかった（最新）ときは案内を出さず、終了コードは 0', () => {
    const repo = cloneProject(tpl)
    const r = update(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stdout.includes('シムを更新しました'), false)
  })

  it('#94 R6: シム以外だけを作った・書き換えたときは案内を出さない', () => {
    const repo = cloneProject(tpl)
    removeOther(repo)
    const r = update(repo)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(fs.existsSync(path.join(repo, 'orca.yaml')), true, 'シム以外は作られる')
    assert.equal(r.stdout.includes('シムを更新しました'), false)
  })

  it('#94 R6: update --kit-only ではシムが古くても案内を出さない', () => {
    const repo = cloneProject(tpl)
    stale(repo, ['.sfk/sync.sh'])
    const r = update(repo, ['--kit-only'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.stdout.includes('シムを更新しました'), false)
  })
})
