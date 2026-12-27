// #126: ブランチを切る前に、触るファイルについて起点と宛先の差を確かめ、差があればユーザーに起点を確かめる決まりと、
// 起点を宛先（defaultBaseBranch）にしたときの扱いが、手順書に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・コマンド・設定の名前）だけを固定する。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const processMd = read('harness/rules/process.md')
const agyAdapter = read('harness/rules/agy-adapter.md')

// process.md の手順 n の本文（次の手順の番号の手前まで）を返す。
function step(n) {
  const start = processMd.search(new RegExp(`\\n${n}\\. \\*\\*`))
  assert.ok(start >= 0, `手順 ${n} がない`)
  const rest = processMd.slice(start + 1)
  const next = rest.search(new RegExp(`\\n${n + 1}\\. \\*\\*`))
  return next < 0 ? rest : rest.slice(0, next)
}

// 太字の段 heading から、同じ深さの次の箇条書き（字下げ 3 文字の `- `）の手前までを返す。
function item(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」がない`)
  const rest = text.slice(start + heading.length)
  const next = rest.search(/\n {3}- /)
  return next < 0 ? rest : rest.slice(0, next)
}

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

const DIFF = '`git diff --stat <branchFrom> <defaultBaseBranch> -- <パス>`'
const check = item(step(1), '**ブランチを切る前に、起点と宛先の差を確かめます**')

describe('#126 R1 ブランチを切る前に起点と宛先の差を確かめ、差があればユーザーに起点を確かめる', () => {
  it('手順 1 に、触るファイルについて起点と宛先の差を見るコマンドがある', () => {
    assert.ok(check.includes(DIFF))
    assert.ok(sentences(check, '触るファイル', DIFF).length > 0)
  })

  it('差があれば、差の行数を添えてユーザーに起点を確かめる', () => {
    assert.ok(sentences(check, '差の行数', 'ユーザー', '起点').length > 0)
  })

  it('差が 0 行なら確かめずに進む', () => {
    const hits = sentences(check, '0 行')
    assert.ok(hits.length > 0, '「0 行」を含む文がない')
    assert.ok(hits.some((s) => /確かめず/.test(s)))
  })

  it('開いた PR の確認は、手順 1 の最初の項目のまま', () => {
    const first = step(1).split('\n').find((l) => l.trimStart().startsWith('- '))
    assert.ok(first.includes('gh pr list'))
  })

  it('ブランチを切るコマンドの近くから手順 1 の確認を指している', () => {
    const at = processMd.indexOf('git switch -c feature/issue<N> --no-track <git.branchFrom>')
    assert.ok(at >= 0)
    const near = processMd.slice(at, processMd.indexOf('\n- ', at))
    assert.ok(sentences(near, 'ブランチを切る前', '手順 1').length > 0)
  })

  it('AGY の読み替えにも、同じ確認が 1 行ある', () => {
    const lines = agyAdapter.split('\n').filter((l) => l.includes(DIFF))
    assert.equal(lines.length, 1)
    assert.ok(lines[0].includes('`run_command`'))
    assert.ok(lines[0].includes('差の行数'))
  })
})

describe('#126 R2 起点を defaultBaseBranch にしたときの扱い', () => {
  const fromBase = item(check, '起点を `defaultBaseBranch` にしたとき')
  // R2 の段は字下げ 5 文字の箇条書きなので、次の兄弟（同じ字下げ）か、段の終わりまでで切る
  const r2 = fromBase.split(/\n {5}- /)[0]

  it('手順 1 に、起点を defaultBaseBranch にしたときの段がある', () => {
    assert.ok(r2.length > 0)
  })

  it('宛先より先に起点へ出せないことが書かれている', () => {
    const hits = sentences(r2, '先に', '起点へ出せ')
    assert.ok(hits.length > 0, '起点へ出せないことの文がない')
    assert.ok(hits.some((s) => /出せません|出せない/.test(s)))
  })

  it('PR 本文に理由を 1 行書く', () => {
    assert.ok(sentences(r2, 'PR 本文', '理由', '1 行').length > 0)
  })

  it('PR の宛先は .sfk/sfk pr-base が返すものでよいことが書かれている', () => {
    assert.ok(sentences(r2, '`.sfk/sfk pr-base`', '`defaultBaseBranch`').length > 0)
  })
})
