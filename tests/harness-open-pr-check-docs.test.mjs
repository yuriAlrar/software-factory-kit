// #15: 着手前とフォローアップ提案前に、開いた PR を確かめる手順がハーネス文書に書かれていることを確かめる。
// 言い換えで壊れないよう、置き換えの効かない語（コマンド・見出し・関係の名前）だけを固定する。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const PR_LIST = 'gh pr list --state open --json number,title,headRefName,files'
const RELATIONS = ['前提', '衝突', '重複']

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

describe('#15 R1 process.md の手順 1 とフォローアップ提案の前に開いた PR を確かめる', () => {
  const processMd = read('harness/rules/process.md')
  const start = processMd.search(/\n1\. \*\*仕様\*\*/)
  assert.ok(start >= 0, '手順 1 がない')
  const step1 = processMd.slice(start + 1, processMd.search(/\n2\. \*\*/))
  const firstItem = step1.split('\n').find((l) => l.trimStart().startsWith('- '))

  it('手順 1 の最初の項目が、開いた PR を確かめるコマンドを含む', () => {
    assert.ok(firstItem.includes(PR_LIST), `最初の項目: ${firstItem}`)
  })

  it('重なる PR の番号と関係（前提・衝突・重複）を仕様に書くと書かれている', () => {
    for (const r of RELATIONS) assert.ok(firstItem.includes(r), `「${r}」がない`)
    assert.match(firstItem, /仕様に書きます/)
  })

  it('フォローアップの作業を提案する前にも同じ確認をし、提案に書くと書かれている', () => {
    assert.match(firstItem, /フォローアップ[^。]*提案する前/)
    assert.match(firstItem, /提案に[^。]*番号/)
  })

  it('AGY の読み替えにも同じ確認が 1 行ある', () => {
    const agy = read('harness/rules/agy-adapter.md')
    const lines = agy.split('\n').filter((l) => l.includes(PR_LIST))
    assert.equal(lines.length, 1)
    assert.match(lines[0], /フォローアップ/)
  })
})

describe('#15 R2 spec-writer の手順と issue 本文の書式に関係する PR が入っている', () => {
  const spec = read('harness/agents/spec-writer.md')
  // 書式はコードブロックの中に見出しを含むので、section() ではなく次の節の見出しまでで切る。
  const formatStart = spec.indexOf('## issue の本文の書式')
  const formatEnd = spec.indexOf('## 保守する仕様書の書式（')
  assert.ok(formatStart >= 0 && formatEnd > formatStart, 'issue の本文の書式の節がない')
  const format = spec.slice(formatStart, formatEnd)

  it('手順に、開いた PR を確かめるコマンドがある', () => {
    assert.ok(section(spec, '## 手順').includes(PR_LIST))
  })

  it('issue 本文の書式の「前提」と「対象外」に、関係する PR の行がある', () => {
    assert.match(section(format, '## 前提'), /関係する PR: #<番号>/)
    assert.match(section(format, '## 対象外'), /関係する PR: #<番号>/)
  })

  it('既存の書式の節の並びを崩していない（前提は用語と要件の間、対象外は受け入れ条件の後）', () => {
    const order = ['## 目的', '## 用語', '## 前提', '## 要件', '## 失敗・例外のとき', '## 受け入れ条件', '## 対象外', '## 今の挙動との関係', '## 決めたこと', '## 保守する仕様書の変更', '## 未決事項']
    const idx = order.map((h) => format.indexOf(`\n${h}\n`))
    idx.forEach((i, k) => assert.ok(i >= 0, `「${order[k]}」がない`))
    assert.deepEqual([...idx].sort((a, b) => a - b), idx)
  })

  it('報告の形に、関係する開いた PR の項目がある', () => {
    assert.match(section(spec, '## 報告の形'), /関係する開いた PR/)
  })
})
