// #73 R7 `sfk version` と `sfk status` の版の表記。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, gitInit, mkTmp } from './helpers/version.mjs'

after(cleanup)

let repo
let LD
const sfk = (args) =>
  spawnSync(path.join(repo, '.sfk/sfk'), args, { cwd: repo, encoding: 'utf8', env: cleanEnv({ HOME: repo, SFK_LOCAL_SOURCE: KIT_ROOT, SFK_OFFLINE: '1' }) })

before(() => {
  repo = mkTmp('sfk73-cli-')
  gitInit(repo)
  execFileSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--preset', 'default', '--target', repo], {
    cwd: repo,
    env: cleanEnv({ HOME: repo, SFK_LOCAL_SOURCE: KIT_ROOT }),
    stdio: 'pipe',
  })
  LD = path.join(repo, '.sfk/.last-deploy')
})

const COMMIT = '29dc2670074e'
const L1 = `owner/software-factory-kit@main@${COMMIT}`
const setLD = (text) => {
  fs.rmSync(LD, { recursive: true, force: true })
  if (text !== null) fs.writeFileSync(LD, text)
}
const mk = (l1, ver, extra = 'deployed_at=2026-12-19T00:00:00Z') => `${l1}\n${ver === null ? '' : `version=${ver}\n`}${extra}\n`

function version() {
  const r = sfk(['version'])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stderr, '')
  const lines = r.stdout.split('\n')
  assert.equal(lines.length, 2, `標準出力は 1 行だけ: ${JSON.stringify(r.stdout)}`)
  assert.equal(lines[1], '')
  return lines[0]
}

describe('#73 R7 sfk version の表記', () => {
  const table = [
    ['V01 版のタグ', mk(L1, 'v0.2.0'), `v0.2.0（${COMMIT}）`],
    ['V02 unknown', mk(L1, 'unknown'), `unknown（${COMMIT}）`],
    ['V03 更新前の 0.1.0 は unknown', mk(L1, '0.1.0'), `unknown（${COMMIT}）`],
    ['V04 v0.10.3', mk(L1, 'v0.10.3'), `v0.10.3（${COMMIT}）`],
    ['V05a v0.2 は版でない', mk(L1, 'v0.2'), `unknown（${COMMIT}）`],
    ['V05b v0.02.0 は版でない', mk(L1, 'v0.02.0'), `unknown（${COMMIT}）`],
    ['V05c 0.2.0 は版でない', mk(L1, '0.2.0'), `unknown（${COMMIT}）`],
    ['V05d v0.2.0-rc1 は版でない', mk(L1, 'v0.2.0-rc1'), `unknown（${COMMIT}）`],
    ['V05e v0.2.0.1 は版でない', mk(L1, 'v0.2.0.1'), `unknown（${COMMIT}）`],
    ['V06 version= が空', mk(L1, ''), `unknown（${COMMIT}）`],
    ['V07 version= の行が無い', mk(L1, null), `unknown（${COMMIT}）`],
    ['V08 1 行目に @ が無ければ 1 行目全体がコミット', mk('abcdef012345', 'v0.2.0'), 'v0.2.0（abcdef012345）'],
    ['V09 @ が 3 つ以上なら最後の欄', mk('a@b@c@d', 'v0.2.0'), 'v0.2.0（d）'],
    ['V19 コミット欄が空（owner/repo@main@）は未展開', mk('owner/repo@main@', 'v0.2.0'), 'unknown（未展開）'],
    ['V20 1 行目が空は未展開', mk('', 'v0.2.0'), 'unknown（未展開）'],
    ['V11 空ファイルは未展開', '', 'unknown（未展開）'],
    ['V17 deployed_at が壊れていても影響しない', mk(L1, 'v0.2.0', 'deployed_at=???'), `v0.2.0（${COMMIT}）`],
    ['V14a 形が崩れている（= だけ。@ が無いので 1 行目全体がコミット欄）', '=\n=\n=\n', 'unknown（=）'],
  ]
  for (const [name, text, want] of table) {
    it(`#73 R7 ${name} → ${want}`, () => {
      setLD(text)
      assert.equal(version(), want)
    })
  }

  it('#73 R7 V10 .last-deploy が無いと unknown（未展開）・終了 0', () => {
    setLD(null)
    assert.equal(version(), 'unknown（未展開）')
  })
  it('#73 R7 V13 .last-deploy がディレクトリでも終了 0・unknown 系の 1 行', () => {
    setLD(null)
    fs.mkdirSync(LD)
    assert.match(version(), /^unknown（.*）$/)
  })
  it('#73 R7 V14b 超長い 1 行でも終了 0・1 行', () => {
    setLD(`${'x'.repeat(50000)}\n`)
    assert.match(version(), /^unknown（.*）$/)
  })
  it('#73 R7 V14c バイナリ（不正なバイト列）でも終了 0・1 行（形が崩れているとき）', () => {
    setLD(null)
    fs.writeFileSync(LD, Buffer.from([0, 255, 254, 10, 0, 1, 2, 10]))
    assert.match(version(), /^unknown（.*）$/)
  })
  it('#73 R7 V12 読めない .last-deploy でも終了 0（root では skip）', (t) => {
    if (process.getuid && process.getuid() === 0) return t.skip('root')
    setLD(mk(L1, 'v0.2.0'))
    fs.chmodSync(LD, 0o000)
    try {
      assert.match(version(), /^(unknown|v0\.2\.0)（.*）$/)
      assert.match(sfk(['version']).stdout, /unknown/, '読めないので版は取れず unknown')
    } finally {
      fs.chmodSync(LD, 0o644)
    }
  })
  it('#73 R7 V15 --version・-v は version と同じ出力・終了コード', () => {
    for (const text of [mk(L1, 'v0.2.0'), null]) {
      setLD(text)
      const a = sfk(['version'])
      for (const flag of ['--version', '-v']) {
        const b = sfk([flag])
        assert.equal(b.status, 0)
        assert.equal(b.stdout, a.stdout)
      }
    }
  })
  it('#73 R7 V16 括弧は全角で、前後に空白を入れない', () => {
    setLD(mk(L1, 'v0.2.0'))
    const out = version()
    assert.ok(out.includes('（') && out.includes('）'))
    assert.ok(!out.includes('(') && !out.includes(')'))
    assert.match(out, /^\S+（\S+）$/)
  })
  it('#73 R4・R7 V18 VERSION が 0.1.0 でも版としては出さない（.last-deploy だけを見る）', () => {
    setLD(mk(L1, 'v0.2.0'))
    const out = version()
    assert.ok(!out.includes('0.1.0'))
    setLD(mk(L1, 'unknown'))
    assert.ok(!version().includes('0.1.0'))
    assert.ok(fs.existsSync(path.join(repo, '.sfk/kit/VERSION')))
  })
})

describe('#73 R7 sfk status の「キット版:」', () => {
  const kitLine = (out) => out.split('\n').filter((l) => l.includes('キット版:'))
  for (const [name, text] of [
    ['S01a 版あり', mk(L1, 'v0.2.0')],
    ['S01b unknown', mk(L1, 'unknown')],
    ['S01c .last-deploy 無し', null],
    ['S04a 空ファイル', ''],
    ['S04b 旧形式 0.1.0', mk(L1, '0.1.0')],
  ]) {
    it(`#73 R7 ${name}: 「キット版:」の行が sfk version と同じ文字列`, () => {
      setLD(text)
      const v = version()
      const s = sfk(['status'])
      assert.equal(s.status, 0, s.stderr)
      const ls = kitLine(s.stdout)
      assert.equal(ls.length, 1, s.stdout)
      assert.equal(ls[0].replace(/^.*キット版:\s*/, ''), v)
    })
  }
  it('#73 R7 S02 「キット版:」以外の行は版の入力を変えても同じ', () => {
    setLD(mk(L1, 'v0.2.0'))
    const a = sfk(['status']).stdout.split('\n').filter((l) => !l.includes('キット版:') && !/^\s+version=/.test(l))
    setLD(mk(L1, 'unknown'))
    const b = sfk(['status']).stdout.split('\n').filter((l) => !l.includes('キット版:') && !/^\s+version=/.test(l))
    assert.deepEqual(a, b)
  })
  it('#73 R7 S03 .last-deploy が崩れていても status は終了 0 で「キット版:」を出す', () => {
    setLD(null)
    fs.mkdirSync(LD)
    const s = sfk(['status'])
    assert.equal(s.status, 0)
    assert.equal(kitLine(s.stdout).length, 1)
  })
})
