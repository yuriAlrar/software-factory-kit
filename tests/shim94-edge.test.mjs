// #94 失敗・例外のとき（R8 の「--quiet なら何も出さない」と R7 の「止めない」の境界）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { cleanup, cloneProject, lines, makeKit, makeNet, makeTemplateProject, mkTmp, pointRemote, readF, runShim, writeStub } from './helpers/shim94.mjs'
import { REAL_GIT } from './helpers/version-sync.mjs'

after(cleanup)

let kit
let tpl
before(() => {
  kit = makeKit({ instrument: false })
  tpl = makeTemplateProject(kit)
})

function noKit() {
  const repo = cloneProject(tpl)
  pointRemote(repo)
  fs.rmSync(path.join(repo, '.sfk/kit'), { recursive: true })
  fs.rmSync(path.join(repo, '.sfk/.last-deploy'), { force: true })
  return repo
}

describe('#94 失敗・例外: --quiet なら状態ファイルが書けなくても何も出さない', { concurrency: 4 }, () => {
  it('#94 R8: 任せる経路（R1）で --status-file が存在しないディレクトリでも、シムの標準エラーは空', () => {
    const repo = cloneProject(tpl)
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT')
    const bad = path.join(mkTmp('sfk94-bad-'), 'no/such/dir/s')
    const r = runShim(repo, ['--quiet', '--status-file', bad], { STUB_LOG: path.join(mkTmp('sfk94-l-'), 'log') })
    assert.equal(r.status, 0)
    assert.equal(r.stderr, '')
    assert.equal(r.stdout, '')
  })

  it('#94 R7: どれも見つからない経路（オフライン）で --status-file が存在しないディレクトリでも、--quiet なら標準エラーは空・終了コード 0', () => {
    const repo = noKit()
    const bad = path.join(mkTmp('sfk94-bad-'), 'no/such/dir/s')
    const r = runShim(repo, ['--quiet', '--status-file', bad], { SFK_CACHE_DIR: mkTmp('sfk94-c-'), SFK_OFFLINE: '1' })
    assert.equal(r.status, 0)
    assert.equal(r.stderr, '')
    assert.equal(r.stdout, '')
  })

  it('#94 R7: autoSync=false の経路でも同じ（標準エラーは空・終了コード 0）', () => {
    const repo = noKit()
    const c = JSON.parse(readF(path.join(repo, '.sfk/config.json')))
    c.kit.autoSync = false
    fs.writeFileSync(path.join(repo, '.sfk/config.json'), JSON.stringify(c))
    const bad = path.join(mkTmp('sfk94-bad-'), 'no/such/dir/s')
    const r = runShim(repo, ['--quiet', '--status-file', bad], { SFK_CACHE_DIR: mkTmp('sfk94-c-') })
    assert.equal(r.status, 0)
    assert.equal(r.stderr, '')
  })
})

describe('#94 失敗・例外: 値の無い --status-file を最後に渡しても止まらない', { concurrency: 4 }, () => {
  it('#94 R8: キットの同期の本体（sync/sync.sh）に値の無い --status-file を最後に渡しても終わる', () => {
    const repo = cloneProject(tpl)
    const r = runShim(repo, ['--quiet', '--status-file'], { SFK_LOCAL_SOURCE: kit, SFK_CACHE_DIR: mkTmp('sfk94-c-') }, { shim: path.join(repo, '.sfk/kit/sync/sync.sh') })
    assert.equal(r.error, undefined, '時間内に終わる')
    assert.equal(r.signal, null)
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })

  it('#94 R8: シム経由（キットが無く、どれも見つからない経路）でも値の無い --status-file を最後に渡して終わる', () => {
    const repo = noKit()
    const r = runShim(repo, ['--quiet', '--status-file'], { SFK_CACHE_DIR: mkTmp('sfk94-c-'), SFK_OFFLINE: '1' })
    assert.equal(r.error, undefined)
    assert.equal(r.signal, null)
    assert.equal(r.status, 0, r.stderr)
  })

  it('#94 R8: シム経由（R1 で任せる経路）でも終わる（終了コード 0）', () => {
    const repo = cloneProject(tpl)
    writeStub(path.join(repo, '.sfk/kit/sync/sync.sh'), 'KIT')
    const r = runShim(repo, ['--quiet', '--status-file'], { STUB_LOG: path.join(mkTmp('sfk94-l-'), 'log') })
    assert.equal(r.error, undefined)
    assert.equal(r.status, 0, r.stderr)
  })
})

describe('#94 失敗・例外: キットが無く API が取れないとき、端末入力を待たず有限時間で終わる', () => {
  it('#94 R7: 偽の curl が 404（API・アーカイブとも失敗）→ 警告・offline-missing・終了コード 0。git ls-remote は呼ばれないか、呼ばれても GIT_TERMINAL_PROMPT=0', () => {
    const repo = noKit()
    const net = makeNet()
    const d = mkTmp('sfk94-fgit-')
    const gitLog = path.join(d, 'git.log')
    fs.writeFileSync(
      path.join(d, 'git'),
      `#!/bin/bash
for a in "$@"; do
  if [ "$a" = "ls-remote" ]; then echo "ls-remote GIT_TERMINAL_PROMPT=\${GIT_TERMINAL_PROMPT-<unset>}" >> "$GITLOG"; exit 128; fi
done
exec "${REAL_GIT}" "$@"
`,
      { mode: 0o755 },
    )
    const status = path.join(d, 'status')
    const t0 = Date.now()
    const r = runShim(repo, ['--status-file', status], {
      ...net.env(),
      PATH: `${d}${path.delimiter}${net.env().PATH}`,
      GITLOG: gitLog,
      SFK_CACHE_DIR: mkTmp('sfk94-c-'),
      SFK_LOCAL_SOURCE: null,
    }, { input: '' })
    assert.equal(r.error, undefined, '有限時間で終わる')
    assert.ok(Date.now() - t0 < 60000)
    assert.equal(r.status, 0, r.stderr)
    assert.match(readF(status), /^state=offline-missing$/m)
    for (const l of lines(gitLog)) assert.match(l, /GIT_TERMINAL_PROMPT=0/, `端末入力を待たない設定で呼ぶ: ${l}`)
    assert.equal(fs.existsSync(path.join(repo, '.sfk/kit')), false)
  })
})
