// #73 R1・R3 ワークフローの記述の検査（外部依存ゼロの素朴な行検査）と、導入先へ配らない確認。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, mkTmp } from './helpers/version.mjs'

after(cleanup)

const WF_DIR = path.join(KIT_ROOT, '.github/workflows')
const SCRIPT_REL = '.github/scripts/tag-version.sh'

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile()) out.push(p)
  }
  return out
}

const wfFiles = fs.readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f))
const versionWf = wfFiles.filter((f) => fs.readFileSync(path.join(WF_DIR, f), 'utf8').includes('tag-version.sh'))
const wfText = versionWf.length ? fs.readFileSync(path.join(WF_DIR, versionWf[0]), 'utf8') : ''
const lines = wfText.split('\n').filter((l) => !/^\s*#/.test(l))
const indentOf = (l) => l.match(/^ */)[0].length

describe('#73 R1・R3 版付けのワークフロー（記述の検査）', () => {
  it('#73 R1 W01 版付けのワークフローが .github/workflows/ に 1 つだけある（スクリプトを呼ぶもの）', () => {
    assert.equal(versionWf.length, 1, versionWf.join(','))
  })
  it('#73 R1 W02 main への push で動き、pull_request では動かない', () => {
    const text = lines.join('\n')
    assert.match(text, /^on:/m)
    assert.match(text, /^\s+push:/m)
    assert.match(text, /branches:\s*\[\s*main\s*\]|branches:\s*\n\s*-\s*main\b/)
    assert.doesNotMatch(text, /pull_request/)
  })
  it('#73 R3 W03 外部のアクション（uses:）を 1 つも使わない', () => {
    assert.equal(lines.filter((l) => /^\s*-?\s*uses:/.test(l)).length, 0)
  })
  it('#73 R3 W04 actions/checkout を使わない（コメント以外に文字列も無い）', () => {
    assert.ok(!lines.join('\n').includes('actions/checkout'))
  })
  it('#73 R3 W05 permissions は contents: write と pull-requests: read だけ', () => {
    const perms = []
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(\s*)permissions:\s*(.*)$/)
      if (!m) continue
      assert.equal(m[2].trim(), '', `permissions は値を持つ形（write-all など）にしない: ${lines[i]}`)
      for (let j = i + 1; j < lines.length && lines[j].trim() !== '' && indentOf(lines[j]) > m[1].length; j++) perms.push(lines[j].trim())
    }
    assert.ok(perms.length > 0, 'permissions がある')
    assert.deepEqual([...new Set(perms)].sort(), ['contents: write', 'pull-requests: read'])
  })
  it('#73 R3 W06 concurrency があり、cancel-in-progress は false、group は実行ごとに変わらない', () => {
    const i = lines.findIndex((l) => /^\s*concurrency:/.test(l))
    assert.ok(i >= 0, 'concurrency がある')
    const block = []
    for (let j = i + 1; j < lines.length && indentOf(lines[j]) > indentOf(lines[i]); j++) block.push(lines[j])
    const b = block.join('\n')
    assert.match(b, /cancel-in-progress:\s*false\b/)
    assert.match(b, /group:/)
    assert.doesNotMatch(b, /run_id|run_number|github\.sha/)
  })
  it('#73 R3 W07 github.token は GH_TOKEN として、ステップの env にだけ渡す', () => {
    const idx = lines.map((l, i) => (l.includes('github.token') ? i : -1)).filter((i) => i >= 0)
    assert.ok(idx.length >= 1, 'github.token を GH_TOKEN に渡している')
    for (const i of idx) {
      assert.match(lines[i], /^\s*GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}\s*$/)
      let e = i - 1
      while (e >= 0 && !/^\s*env:\s*$/.test(lines[e])) e--
      assert.ok(e >= 0, 'env: の中にある')
      let s = e - 1
      while (s >= 0 && !/^\s*-\s/.test(lines[s])) s--
      assert.ok(s >= 0, 'ステップ（- …）の中にある')
      assert.equal(indentOf(lines[e]), indentOf(lines[s]) + 2, 'env がステップ直下（ワークフロー・ジョブ全体の env ではない）')
    }
  })
  it('#73 R1 W14 fork では動かない: ジョブの if: が github.repository を sfk 本体（既定の kit.repo）と比べている', () => {
    const def = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/config.json'), 'utf8')).kit?.repo
    assert.match(def ?? '', /^[\w.-]+\/[\w.-]+$/, '既定の kit.repo が読める')
    const ifs = lines.filter((l) => /^\s+if:/.test(l))
    assert.ok(ifs.some((l) => l.includes('github.repository') && l.includes('==') && l.includes(def)), ifs.join('\n'))
  })
  it('#73 R3 W08 secrets の参照が無い', () => {
    assert.doesNotMatch(lines.join('\n'), /secrets\./)
  })
  it('#73 R1 W11 ワークフローはスクリプトを呼ぶだけで、リポジトリの取得は git clone・checkout ではない', () => {
    const t = lines.join('\n')
    assert.ok(t.includes(SCRIPT_REL), 'スクリプトのパスを呼ぶ')
    assert.doesNotMatch(t, /git (clone|fetch|checkout)/)
  })
})

describe('#73 R1 版付けのスクリプトと導入先への配布', () => {
  it('#73 R1 スクリプトは導入先へ展開されるディレクトリ（bin・harness・scripts・sync・templates）の外にある', () => {
    assert.ok(fs.existsSync(path.join(KIT_ROOT, SCRIPT_REL)))
    for (const d of ['bin', 'harness', 'scripts', 'sync', 'templates']) {
      assert.ok(!SCRIPT_REL.startsWith(`${d}/`))
      assert.ok(!walk(path.join(KIT_ROOT, d)).some((p) => path.basename(p) === 'tag-version.sh'), `${d}/ にスクリプトの複製が無い`)
    }
  })
  it('#73 R1 W09 templates/ 配下に版付けのワークフローと同じ名前のファイルが無い', () => {
    const names = new Set(versionWf)
    const hit = walk(path.join(KIT_ROOT, 'templates')).filter((p) => names.has(path.basename(p)))
    assert.deepEqual(hit, [])
  })
  it('#73 R1 W10 templates/ 配下に sfk-semver: を含むファイルが無い', () => {
    const hit = walk(path.join(KIT_ROOT, 'templates')).filter((p) => fs.readFileSync(p).includes('sfk-semver:'))
    assert.deepEqual(hit, [])
  })
})

describe('#73 R1 W12 deploy.sh の配布物に版付けの仕組みが入らない', () => {
  let target
  let r
  before(() => {
    target = mkTmp('sfk73-deploy-')
    r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/deploy.sh'), KIT_ROOT, target, 'local@abc@def'], {
      cwd: target,
      env: cleanEnv({ HOME: target }),
      encoding: 'utf8',
    })
  })
  it('#73 R1 W12 deploy.sh が成功する（前提）', () => {
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })
  it('#73 R1 W12 導入先に版付けのスクリプト・ワークフロー（と .github/ 配下）が配られない', () => {
    const all = walk(target).map((p) => path.relative(target, p))
    assert.ok(all.length > 5, '何かは配られている')
    assert.deepEqual(all.filter((p) => /tag-version\.sh$|sfk-version\.yml$/.test(p) || p.startsWith('.github/')), [])
  })
})
