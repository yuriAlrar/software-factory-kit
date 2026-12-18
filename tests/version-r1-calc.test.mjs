// #73 R1 版の計算とラベル。偽の gh でスクリプトを流して確かめる。
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { OTHER, S, callFn, cleanup, prJson, runTagScript } from './helpers/version.mjs'

after(cleanup)

const T = (name) => `${name} ${OTHER}`
const run = (tags, labels, extra = {}) => runTagScript({ tags: tags.map(T), prs: labels === null ? [] : [prJson(12, labels)], ...extra })

describe('#73 R1 版の計算（タグ・ラベル → 作るタグ）', () => {
  const cases = [
    ['C01 タグ無し・minor → v0.2.0', [], ['sfk-semver:minor'], 'v0.2.0'],
    ['C02 タグ無し・patch → v0.1.1', [], ['sfk-semver:patch'], 'v0.1.1'],
    ['C03 v0.3.4・minor → v0.4.0', ['v0.3.4'], ['sfk-semver:minor'], 'v0.4.0'],
    ['C04 v0.3.4・patch → v0.3.5', ['v0.3.4'], ['sfk-semver:patch'], 'v0.3.5'],
    ['C08 版でないタグ（v0.3.0-rc1・v0.9）は数えない → v0.3.0 から', ['v0.3.0', 'v0.3.0-rc1', 'v0.9'], ['sfk-semver:patch'], 'v0.3.1'],
    ['C09 v0.9.9 と v0.10.0 の最新は v0.10.0（数の比較）', ['v0.9.9', 'v0.10.0'], ['sfk-semver:patch'], 'v0.10.1'],
    ['C09b v0.10.0 を先に並べても同じ', ['v0.10.0', 'v0.9.9'], ['sfk-semver:patch'], 'v0.10.1'],
    ['C10 v0.9.9・minor → v0.10.0', ['v0.9.9'], ['sfk-semver:minor'], 'v0.10.0'],
    ['C11 v0.9.9・patch → v0.9.10', ['v0.9.9'], ['sfk-semver:patch'], 'v0.9.10'],
    ['C12 v0.0.9・patch → v0.0.10', ['v0.0.9'], ['sfk-semver:patch'], 'v0.0.10'],
    ['C13 v1.2.3・minor → v1.3.0（メジャーはそのまま）', ['v1.2.3'], ['sfk-semver:minor'], 'v1.3.0'],
    ['C14 v1.2.3・patch → v1.2.4', ['v1.2.3'], ['sfk-semver:patch'], 'v1.2.4'],
    ['C15 版でないタグだけなら起点 v0.1.0 → v0.2.0', ['v0.2', 'v0.02.0', '0.2.0', 'v0.2.0-rc1', 'release-1', 'v0.2.0.1', 'V0.2.0'], ['sfk-semver:minor'], 'v0.2.0'],
    ['C16 先頭 0 の v0.02.0 は無視', ['v0.3.4', 'v0.02.0'], ['sfk-semver:patch'], 'v0.3.5'],
    ['C18 接頭辞付き（prefix-v0.9.0）は無視', ['v0.3.4', 'prefix-v0.9.0'], ['sfk-semver:patch'], 'v0.3.5'],
    ['P11 無関係なラベルが混ざっていても minor', ['v0.3.4'], ['bug', 'sfk-semver:minor', 'docs'], 'v0.4.0'],
  ]
  for (const [name, tags, labels, want] of cases) {
    it(`#73 R1 ${name}`, () => {
      const r = run(tags, labels)
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(r.createdTag(), want)
      assert.deepEqual(r.warnings, [], '警告なしで付く')
    })
  }

  it('#73 R1 C17 タグの一覧は全ページを読む（--paginate を付けて取る）', () => {
    const r = run(['v0.5.0'], ['sfk-semver:patch'])
    const list = r.calls.find((c) => /\/tags/.test(c))
    assert.ok(list && /--paginate/.test(list), list)
  })
})

describe('#73 R1 警告にして patch で続ける場合', () => {
  const warnCases = [
    ['C05 ラベル無し（他のラベルだけ）', ['v0.3.4'], [prJson(12, ['bug'])], 'v0.3.5', /#12/],
    ['C06 minor と patch の両方', ['v0.3.4'], [prJson(12, ['sfk-semver:minor', 'sfk-semver:patch'])], 'v0.3.5', /#12/],
    ['C07 タグ無し・ラベル無し → 起点から patch', [], [prJson(12, [])], 'v0.1.1', /#12/],
    ['P02 別のコミットのマージ（merge_commit_sha が違う）だけ', ['v0.3.4'], [prJson(12, ['sfk-semver:minor'], { sha: OTHER })], 'v0.3.5', null],
    ['P03 未マージ（merged_at が空）の PR だけ', ['v0.3.4'], [prJson(12, ['sfk-semver:minor'], { merged: false })], 'v0.3.5', null],
    ['P04 結びつく PR が無い（直接 push）', ['v0.3.4'], [], 'v0.3.5', null],
    ['P05 結びつく PR が 2 つ（minor と patch）', ['v0.3.4'], [prJson(12, ['sfk-semver:minor']), prJson(13, ['sfk-semver:patch'])], 'v0.3.5', null],
    ['P06 結びつく PR が 2 つ（どちらも minor）でも minor にならない', ['v0.3.4'], [prJson(12, ['sfk-semver:minor']), prJson(13, ['sfk-semver:minor'])], 'v0.3.5', null],
    ['P10a 接頭辞の無い minor は数えない', ['v0.3.4'], [prJson(12, ['minor'])], 'v0.3.5', null],
    ['P10b sfk-semver:major は数えない', ['v0.3.4'], [prJson(12, ['sfk-semver:major'])], 'v0.3.5', null],
    ['P13 名前に , を含む 1 つのラベル（bug,sfk-semver:minor）は minor に数えない', ['v0.3.4'], [prJson(12, ['bug,sfk-semver:minor'])], 'v0.3.5', /#12/],
    ['P14 名前に , を含む 1 つのラベル（sfk-semver:minor,x）も数えない', ['v0.3.4'], [prJson(12, ['sfk-semver:minor,x'])], 'v0.3.5', /#12/],
    ['P12 ラベル名は完全一致（大文字は別物）', ['v0.3.4'], [prJson(12, ['SFK-SEMVER:MINOR'])], 'v0.3.5', /#12/],
  ]
  for (const [name, tags, prs, want, re] of warnCases) {
    it(`#73 R1 ${name} → ${want} と警告 1 つ以上、ジョブは成功`, () => {
      const r = runTagScript({ tags: tags.map(T), prs })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.equal(r.createdTag(), want)
      assert.ok(r.warnings.length >= 1, `警告が出る: ${r.stdout}`)
      assert.ok(r.warnings.every((w) => w.length > 0))
      if (re) assert.match(r.warnings.join('\n'), re, '警告に理由（PR 番号）が書かれる')
      assert.equal(r.errors.length, 0)
    })
  }

  it('#73 R1 P07 結びつく PR（patch）と無関係な PR（minor）が混ざっても、結びつく側だけで決まり警告なし', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [prJson(12, ['sfk-semver:patch']), prJson(13, ['sfk-semver:minor'], { sha: OTHER })] })
    assert.equal(r.createdTag(), 'v0.3.5')
    assert.deepEqual(r.warnings, [])
  })
  it('#73 R1 P15 名前に , を含む別のラベルが付いていても、完全一致の sfk-semver:minor は数える', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [prJson(12, ['a,b', 'sfk-semver:minor'])] })
    assert.equal(r.createdTag(), 'v0.4.0')
    assert.deepEqual(r.warnings, [])
  })
  it('#73 R1 P08 結びつく PR（minor）と未マージ PR（patch）が混ざっても minor', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [prJson(12, ['sfk-semver:minor']), prJson(13, ['sfk-semver:patch'], { merged: false })] })
    assert.equal(r.createdTag(), 'v0.4.0')
    assert.deepEqual(r.warnings, [])
  })
  it('#73 R1 P09 PR を調べる API が失敗 → patch で警告し、ジョブは失敗にしない（タグは付く）', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], pullsFail: true })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.createdTag(), 'v0.3.5')
    assert.ok(r.warnings.length >= 1)
    assert.equal(r.errors.length, 0)
  })
})

describe('#73 R1 注釈（notice）と 1 回に 1 つのタグ', () => {
  it('#73 R1 N01 付けた版・コミット 12 桁・使ったラベル・PR 番号が notice に出る', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [prJson(42, ['sfk-semver:minor'])] })
    const n = r.notices.join('\n')
    assert.match(n, /v0\.4\.0/)
    assert.ok(n.includes(S.slice(0, 12)), n)
    assert.ok(!n.includes(S.slice(0, 13)), '12 桁（それより長く出さない）')
    assert.match(n, /minor/)
    assert.match(n, /#?42\b/)
  })
  it('#73 R1 N02 警告で patch にしたときも、タグを付ければ notice に版が出る', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [] })
    assert.match(r.notices.join('\n'), /v0\.3\.5/)
    assert.match(r.notices.join('\n'), /patch/)
  })
  it('#73 R1 N03 1 回の実行で付けるタグは 1 つだけ', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [prJson(1, ['sfk-semver:minor'])] })
    assert.equal(r.tagPosts.length, 1)
  })
  it('#73 R1 N04 タグは push されたコミットの全桁（40 桁）を指す', () => {
    const r = runTagScript({ tags: [T('v0.3.4')], prs: [prJson(1, ['sfk-semver:minor'])] })
    assert.ok(r.tagPosts[0].includes(`sha=${S}`), r.tagPosts[0])
  })
})

describe('#73 R1 版の計算の関数（source して呼ぶ）', () => {
  it('#73 R1 版のタグの形: 0 か 0 で始まらない整数 3 つだけ', () => {
    const ok = ['v0.2.0', 'v0.10.3', 'v10.20.30', 'v0.0.0']
    const ng = ['v0.2', 'v0.02.0', '0.2.0', 'v0.2.0-rc1', 'release-1', 'v0.2.0.1', 'V0.2.0', 'v1.2.x', '', 'v00.1.1', 'v1..2', 'prefix-v1.2.3']
    for (const t of ok) assert.equal(callFn(`sfk_is_version_tag '${t}'`).status, 0, t)
    for (const t of ng) assert.notEqual(callFn(`sfk_is_version_tag '${t}'`).status, 0, t)
  })
  it('#73 R1 版の大小: 数として比べる（v0.10.0 > v0.9.9）', () => {
    const cmp = (a, b) => callFn(`sfk_version_cmp '${a}' '${b}'`).out.trim()
    assert.equal(cmp('v0.10.0', 'v0.9.9'), '1')
    assert.equal(cmp('v0.9.9', 'v0.10.0'), '-1')
    assert.equal(cmp('v0.2.0', 'v0.2.0'), '0')
    assert.equal(cmp('v1.0.0', 'v0.99.99'), '1')
    assert.equal(cmp('v0.3.4', 'v0.3.5'), '-1')
  })
  it('#73 R1 最新の版: 版でないタグは数えない・空なら空', () => {
    assert.equal(callFn('sfk_latest_version', 'v0.3.0\nv0.3.0-rc1\nv0.9\nrelease-1\n').out.trim(), 'v0.3.0')
    assert.equal(callFn('sfk_latest_version', 'v0.9.9\nv0.10.0\nv0.2.0\n').out.trim(), 'v0.10.0')
    assert.equal(callFn('sfk_latest_version', 'v0.9\nrelease-1\n').out.trim(), '')
    assert.equal(callFn('sfk_latest_version', '').out.trim(), '')
  })
  it('#73 R1 次の版: 例のとおり', () => {
    const next = (l, k) => callFn(`sfk_next_version '${l}' ${k}`).out.trim()
    assert.equal(next('v0.3.4', 'minor'), 'v0.4.0')
    assert.equal(next('v0.3.4', 'patch'), 'v0.3.5')
    assert.equal(next('', 'minor'), 'v0.2.0')
    assert.equal(next('', 'patch'), 'v0.1.1')
    assert.equal(next('v2.5.9', 'minor'), 'v2.6.0')
  })
  it('#73 R1 sfk_tags_at: そのコミットを指すタグ名だけを返す', () => {
    const out = callFn(`sfk_tags_at ${S}`, `v0.2.0 ${S}\nv0.3.0 ${OTHER}\nv0.2.1 ${S}\n`).out.trim().split('\n').sort()
    assert.deepEqual(out, ['v0.2.0', 'v0.2.1'])
  })
})
