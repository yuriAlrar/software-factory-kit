// #73 R2・R4・R8 文書の検査。置き換えの効かない語（ファイル名・コマンド・ラベル名）と順序だけで確かめる。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT } from './helpers/version.mjs'

const read = (rel) => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')
const RR = read('harness/agents/review-requester.md')
const IT = read('docs/agents/issue-tracker.md')
const IT_T = read('templates/docs/agents/issue-tracker.md')
const ARCH = read('docs/architecture.md')

/** 「- **<name>**: …」の項目（次の項目・見出しまで）。issue-tracker.md の「ブランチと PR」は節でなく項目 */
function item(text, name) {
  const ls = text.split('\n')
  const i = ls.findIndex((l) => l.startsWith(`- **${name}**`))
  if (i < 0) return ''
  const out = [ls[i]]
  for (let j = i + 1; j < ls.length && /^\s+\S/.test(ls[j]); j++) out.push(ls[j])
  return out.join('\n')
}
/** 見出し（# の数は問わない）に heading を含む節の本文 */
function section(text, heading) {
  const ls = text.split('\n')
  const i = ls.findIndex((l) => /^#{1,6}\s/.test(l) && l.includes(heading))
  if (i < 0) return ''
  const level = ls[i].match(/^#+/)[0].length
  const out = []
  for (let j = i + 1; j < ls.length; j++) {
    const m = ls[j].match(/^(#{1,6})\s/)
    if (m && m[1].length <= level) break
    out.push(ls[j])
  }
  return out.join('\n')
}
/** 文（。または改行まで）単位に分ける */
const sentences = (t) => t.split(/[。\n]/).filter(Boolean)

describe('#73 R2 review-requester.md: 上げる桁をラベルで決める', () => {
  it('#73 R2 D01 ラベル名・コマンド・kit.repo の判定に必要な語がある', () => {
    for (const w of ['sfk-semver:minor', 'sfk-semver:patch', 'gh pr edit', '--add-label', '版の上げ方:', 'gh repo view --json nameWithOwner', 'kit.repo']) assert.ok(RR.includes(w), w)
  })
  it('#73 R2 D02 PR を作るコマンドに --label を渡さない（--label を含む文に否定の語がある）', () => {
    const ss = sentences(RR).filter((s) => s.includes('--label') && !s.includes('--add-label'))
    assert.ok(ss.length >= 1, '--label に触れた文がある')
    assert.ok(ss.every((s) => /渡さない|付けない|使わない|書かない|受け付けない/.test(s)), ss.join('\n'))
  })
  it('#73 R2 D03 PR を作る手順のあとに gh pr edit でラベルを付ける順になっている', () => {
    const iCreate = RR.indexOf('gh pr create')
    const iEdit = RR.indexOf('gh pr edit')
    assert.ok(iCreate >= 0 && iEdit > iCreate, `create=${iCreate} edit=${iEdit}`)
  })
  it('#73 R2 D04 ラベルと「版の上げ方:」の行は kit.repo と同じときだけ。導入先・確かめられないときは書かない', () => {
    const near = sentences(RR).filter((s) => s.includes('kit.repo'))
    assert.ok(near.length >= 1)
    const t = near.join('\n') + RR.slice(Math.max(0, RR.indexOf('kit.repo') - 300), RR.indexOf('kit.repo') + 600)
    assert.match(t, /だけ|のみ/)
    assert.match(t, /導入先|違う/)
    assert.match(t, /確かめられない/)
  })
  it('#73 R2 D05 大文字小文字を問わない', () => {
    assert.match(RR, /大文字小文字/)
  })
  it('#73 R2 D06 判定の目安に minor と patch の両方の観点がある', () => {
    for (const w of ['機能', '設定キー', 'サブコマンド', '既定の挙動', '不具合', '文言', 'テスト', '内部の整理', '資料']) assert.ok(RR.includes(w), w)
  })
  it('#73 R2 D07 「版の上げ方: <minor|patch>（…）」の行の形があり、「変更の概要」の後ろに書く', () => {
    const re = /版の上げ方:\s*<?minor\s*\|\s*patch>?（/
    assert.match(RR, re)
    const ls = RR.split('\n')
    const hit = ls.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0).pop()
    const iSummary = ls.findIndex((l) => /^#+\s*変更の概要/.test(l))
    assert.ok(iSummary >= 0 && iSummary < hit, '本文の形で「変更の概要」の後ろに置かれている')
    assert.match(RR, /「変更の概要」の後ろ/)
  })
  it('#73 R2 D08 版の値（v0.4.0 など）は題・本文・ラベルに書かない決まりがある', () => {
    const ss = sentences(RR).filter((s) => s.includes('版の値'))
    assert.ok(ss.length >= 1, '「版の値」に触れた文がある')
    assert.ok(ss.some((s) => /書かない|含めない|入れない/.test(s)), ss.join('\n'))
  })
  it('#73 R2 D09 ラベルを付けられなかったときは PR を出したまま報告に書く（閉じない）', () => {
    assert.match(RR, /付けられなかった/)
    assert.match(RR, /閉じない/)
  })
  it('#73 R2 D10 人がレビューでラベルを付け替えてよい', () => {
    assert.match(RR, /付け替え/)
  })
})

describe('#73 R8 PR 本文に使った版を書く', () => {
  it('#73 R8 D11 review-requester の本文の形で、1 行目 issue: の次の行に sfk: <.sfk/sfk version の出力>', () => {
    const ls = RR.split('\n')
    const i = ls.findIndex((l) => /^\s*issue:\s*#/.test(l))
    assert.ok(i >= 0, '本文の形に issue: の行がある')
    assert.match(ls[i + 1], /^\s*sfk:\s*</, `次の行: ${ls[i + 1]}`)
    assert.ok(ls[i + 1].includes('.sfk/sfk version'))
  })
  it('#73 R8 D12 PR を出す直前に .sfk/sfk version を流し、使えないときは sfk: unknown と書く', () => {
    assert.ok(RR.includes('.sfk/sfk version'))
    assert.ok(RR.includes('sfk: unknown'))
    assert.match(RR, /直前/)
  })
  for (const [name, text] of [['docs/agents/issue-tracker.md', IT], ['templates/docs/agents/issue-tracker.md', IT_T]]) {
    it(`#73 R8 D13 ${name} の「ブランチと PR」に sfk: の行を書くことがある`, () => {
      const sec = item(text, 'ブランチと PR')
      assert.ok(sec, '「ブランチと PR」の節がある')
      assert.ok(sec.includes('sfk:') && sec.includes('.sfk/sfk version'), sec)
    })
  }
  it('#73 R8 D14 2 つの issue-tracker.md の「ブランチと PR」の sfk: の項目は同じ文', () => {
    const pick = (t) => item(t, 'ブランチと PR').split('\n').filter((l) => l.includes('sfk:'))
    const a = pick(IT)
    const b = pick(IT_T)
    assert.ok(a.length >= 1)
    assert.deepEqual(a, b)
  })
})

describe('#73 R4 VERSION の扱い', () => {
  it('#73 R4 D15 architecture.md の同期の説明に、版の正本はタグ・VERSION は手で上げない・展開済みの目印・unknown がある', () => {
    for (const w of ['版の正本', 'タグ', '手で上げない', '展開済み', 'unknown']) assert.ok(ARCH.includes(w), w)
    const ss = sentences(ARCH).filter((s) => s.includes('VERSION'))
    assert.ok(ss.some((s) => /手で上げない/.test(s)), '「VERSION は手で上げない」の文')
    assert.ok(ss.some((s) => /版としては使わない/.test(s)))
  })
  it('#73 R4 D16 VERSION ファイルは残り、中身は 0.1.0 のまま', () => {
    assert.equal(read('VERSION').trim(), '0.1.0')
  })
  it('#73 R4 D17 VERSION を展開済みの目印に使っている所（同期・post-checkout・doctor）が残っている', () => {
    for (const f of ['sync/sync.sh', 'harness/hooks/git/post-checkout.sh']) assert.match(read(f), /VERSION/, f)
    const doctor = ['scripts/doctor-deps.mjs', 'bin/sfk'].map(read).join('\n')
    assert.match(doctor, /VERSION/)
  })
})
