// #95: メインが保守する仕様書を自分で直したとき、issue の本文も合わせて直す決まりが
// ハーネス文書に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・担当名・行の名前）だけを固定する。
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

// 太字の小見出し heading から、次の区切り（空行のあとの段落・見出し・水平線）の手前までを返す。
function block(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」がない`)
  const rest = text.slice(start + heading.length)
  const next = rest.search(/\n\n(?!- )/)
  return next < 0 ? rest : rest.slice(0, next)
}

// 箇条書きの行のうち、words をすべて含むものを返す。
const bullets = (text, ...words) =>
  text.split('\n').filter((l) => l.startsWith('- ') && words.every((w) => l.includes(w)))

describe('#95 R1 保守する仕様書を直したら issue の本文も直す', () => {
  const single = block(processMd, '**シングルエージェントで進めるときの決まり**')

  it('process.md のシングルエージェントの決まりに、仕様書を直したら issue の本文も直す行がある', () => {
    const hits = bullets(single, '保守する仕様書', 'issue の本文')
    assert.ok(hits.length > 0, '保守する仕様書と issue の本文の両方に触れる行がない')
    const line = hits.join('\n')
    assert.match(line, /保守する仕様書の変更/, '「保守する仕様書の変更」の行に触れていない')
    assert.match(line, /要件/, '該当する要件に触れていない')
    assert.match(line, /spec-writer/, '`spec-writer` に本文だけを直させる道に触れていない')
  })

  it('オーケストレーションの途中でメインが仕様書を直す場合にも効くと書かれている', () => {
    const line = bullets(single, '保守する仕様書', 'issue の本文').join('\n')
    assert.match(line, /オーケストレーション/, 'オーケストレーション中の場合に触れていない')
  })

  it('AGY 向けの読み替えにも同じ決まりがある', () => {
    const hits = bullets(agyAdapter, '保守する仕様書', 'issue の本文')
    assert.ok(hits.length > 0, 'agy-adapter.md に対応する行がない')
    const line = hits.join('\n')
    assert.match(line, /保守する仕様書の変更/)
    assert.match(line, /spec-writer/)
  })
})
