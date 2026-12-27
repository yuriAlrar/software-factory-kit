// #38 R2: 設定キーを足したとき、揃える 4 箇所（DEFAULT_CONFIG・テンプレート・各プリセット・
// docs/config-reference.md）のどれかを書き忘れると気づけるよう、キーの集合の整合を確かめる。
// キーは「入れ子のオブジェクトはたどり、配列と値は葉とする」ドット区切りのパスで比べる
// （例: `git.trailers.noIssue`・`policy.retiredPaths`）。配列の中身・値そのものは比べない。
// プリセットはテンプレートと同じく全キーを持つ完全な設定なので、部分集合ではなく同じ集合を求める。
// ファイルを読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { DEFAULT_CONFIG } from '../scripts/config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const readJson = (rel) => JSON.parse(read(rel))

/**
 * DEFAULT_CONFIG にあるが、テンプレートとプリセットには載せていない既知のキー。
 * 省略すると DEFAULT_CONFIG の既定値で補われる。足すときは理由を書く。
 */
const NOT_IN_TEMPLATES = new Map([
  ['kit.autoUpgradeTemplates', '#38 の時点でテンプレート・全プリセットに無い（既定 false で補われる）'],
  ['kit.desktopNotify', '#38 の時点でテンプレート・全プリセットに無い（既定 false で補われる）'],
])

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function leafKeys(obj, prefix = '') {
  const keys = []
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k
    if (isPlainObject(v)) keys.push(...leafKeys(v, p))
    else keys.push(p)
  }
  return keys
}

// docs/config-reference.md の「## `<節>`」直下の表の 1 列目（`key`）から `<節>.<key>` を集める。
function documentedKeys(markdown) {
  const keys = new Set()
  let section = null
  for (const line of markdown.split('\n')) {
    const heading = line.match(/^## `([^`]+)`\s*$/)
    if (heading) {
      section = heading[1]
      continue
    }
    if (/^## /.test(line)) {
      section = null
      continue
    }
    const row = line.match(/^\|\s*`([^`]+)`\s*\|/)
    if (section && row) keys.add(`${section}.${row[1]}`)
  }
  return keys
}

const defaultKeys = leafKeys(DEFAULT_CONFIG).sort()
const expectedInTemplates = defaultKeys.filter((k) => !NOT_IN_TEMPLATES.has(k))

const templateFiles = [
  'templates/sfk/config.json',
  ...fs
    .readdirSync(path.join(root, 'templates/sfk/presets'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => `templates/sfk/presets/${f}`),
]

describe('#38 R2 設定キーの 4 箇所の整合', () => {
  it('プリセットが 1 つ以上ある（一覧の読み違いで検査が空にならない）', () => {
    assert.ok(templateFiles.length > 1)
  })

  it('既知の例外は DEFAULT_CONFIG にあるキーだけを挙げる', () => {
    for (const k of NOT_IN_TEMPLATES.keys()) {
      assert.ok(defaultKeys.includes(k), `例外の ${k} が DEFAULT_CONFIG に無い（一覧から外す）`)
    }
  })

  for (const file of templateFiles) {
    it(`${file} のキーの集合が DEFAULT_CONFIG と一致する（既知の例外を除く）`, () => {
      const keys = leafKeys(readJson(file)).sort()
      const extra = keys.filter((k) => !defaultKeys.includes(k))
      assert.deepEqual(extra, [], `${file} にあって DEFAULT_CONFIG に無いキー`)
      const missing = expectedInTemplates.filter((k) => !keys.includes(k))
      assert.deepEqual(missing, [], `DEFAULT_CONFIG にあって ${file} に無いキー`)
      const nowPresent = [...NOT_IN_TEMPLATES.keys()].filter((k) => keys.includes(k))
      assert.deepEqual(nowPresent, [], `${file} に載ったので既知の例外から外すキー`)
    })
  }

  it('DEFAULT_CONFIG のキーがすべて docs/config-reference.md の表に載っている', () => {
    const documented = documentedKeys(read('docs/config-reference.md'))
    assert.ok(documented.size > 0, '表からキーを読めない')
    const missing = defaultKeys.filter((k) => !documented.has(k))
    assert.deepEqual(missing, [], 'docs/config-reference.md に無いキー')
  })
})
