import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { extractItem, extractItems } from '../scripts/review-knowledge.mjs'

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmpDirs = []
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|REVIEW_KNOWLEDGE_DIR$)/.test(k)) env[k] = v
  }
  return { ...env, SFK_OFFLINE: '1', ...extra }
}

const GENERAL = [
  '# 一般的なコーディング規則',
  '',
  '## 例外処理',
  '',
  '### GN-001',
  '**エラーを握りつぶさない**',
  '',
  '本文 1',
  '',
  '#### 例',
  '',
  '```sh',
  '# コードブロックの中の見出しのような行',
  '### GN-999',
  '```',
  '',
  '### GN-002',
  '**`any` を使わない**',
  '',
  '本文 2',
  '',
  '## 次の節',
  '',
  '### GN-003',
  '**最後の項目**',
  '',
  '本文 3',
  '',
].join('\n')

const TESTING = '# テストコード\n\n### TS-001\n**時刻に依存しない**\n\n本文 T\n'

/** 写しを模した一時フォルダ（プロジェクトの直下に wiki/ を置く） */
function makeWiki() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-wiki-item-'))
  tmpDirs.push(root)
  const wiki = path.join(root, 'wiki')
  fs.mkdirSync(wiki)
  fs.writeFileSync(path.join(wiki, 'Review-knowledge-general.md'), GENERAL)
  fs.writeFileSync(path.join(wiki, 'Review-knowledge-testing.md'), TESTING)
  fs.writeFileSync(path.join(wiki, 'Review-knowledge-history.md'), '- GN-001 を足す\n')
  return { root, wiki }
}

function runSfk(root, wiki, args) {
  const res = spawnSync('bash', [path.join(KIT_ROOT, 'bin/sfk'), 'wiki', ...args], {
    cwd: root,
    env: cleanEnv({ SFK_PROJECT_ROOT: root, REVIEW_KNOWLEDGE_DIR: wiki }),
    encoding: 'utf8',
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

describe('#42 R5 項目の抜き出し（extractItem）', () => {
  it('#42 R5: `### <ID>` の行から次の `###` の見出しの手前までを出す', () => {
    const text = extractItem(GENERAL, 'GN-002')
    assert.equal(text, '### GN-002\n**`any` を使わない**\n\n本文 2')
  })

  it('#42 R5: `####` の小見出しとコードブロック内の `#` 行は項目に含める', () => {
    const text = extractItem(GENERAL, 'GN-001')
    assert.ok(text.startsWith('### GN-001\n**エラーを握りつぶさない**'))
    assert.match(text, /#### 例/)
    assert.match(text, /# コードブロックの中の見出しのような行/)
    assert.match(text, /### GN-999\n```$/)
    assert.doesNotMatch(text, /GN-002/)
  })

  it('#42 R5: `##` の見出しの手前で止まる', () => {
    const text = extractItem(GENERAL, 'GN-002')
    assert.doesNotMatch(text, /次の節/)
  })

  it('#42 R5: ページの最後の項目は終わりまで出す', () => {
    assert.equal(extractItem(GENERAL, 'GN-003'), '### GN-003\n**最後の項目**\n\n本文 3')
  })

  it('#42 R5: ID は大文字・小文字を問わない', () => {
    assert.equal(extractItem(GENERAL, 'gn-003'), extractItem(GENERAL, 'GN-003'))
  })

  it('#42 R5: コードブロックの中にしかない ID や、無い ID は見つからない', () => {
    assert.equal(extractItem(GENERAL, 'GN-999'), null)
    assert.equal(extractItem(GENERAL, 'GN-404'), null)
    assert.equal(extractItem('', 'GN-001'), null)
  })
})

describe('#42 R5 写しからの抜き出し（extractItems）', () => {
  it('#42 R5: 観点のページをまたいで、指定した順に出す', () => {
    const { wiki } = makeWiki()
    const { found, missing } = extractItems(wiki, ['TS-001', 'gn-002'])
    assert.deepEqual(found.map(entry => entry.id), ['TS-001', 'GN-002'])
    assert.match(found[0].text, /^### TS-001\n\*\*時刻に依存しない\*\*/)
    assert.deepEqual(missing, [])
  })

  it('#42 R5: 同じ ID を重ねて渡しても 1 回だけ出す', () => {
    const { wiki } = makeWiki()
    const { found } = extractItems(wiki, ['GN-001', 'gn-001', 'GN-001'])
    assert.equal(found.length, 1)
  })

  it('#42 R5: 見つからない ID は missing に入り、見つかった項目は出す', () => {
    const { wiki } = makeWiki()
    const { found, missing } = extractItems(wiki, ['GN-404', 'GN-003'])
    assert.deepEqual(found.map(entry => entry.id), ['GN-003'])
    assert.deepEqual(missing, ['GN-404'])
  })
})

describe('#42 R5 sfk wiki item', () => {
  it('#42 R5: 指定した項目だけを標準出力へ出し、終了コード 0', () => {
    const { root, wiki } = makeWiki()
    const { status, stdout } = runSfk(root, wiki, ['item', 'GN-003', 'TS-001'])
    assert.equal(status, 0)
    assert.equal(stdout, '### GN-003\n**最後の項目**\n\n本文 3\n\n### TS-001\n**時刻に依存しない**\n\n本文 T\n')
  })

  it('#42 R5: 見つからない ID があれば標準エラーに出して終了コード 1（見つかった項目は出す）', () => {
    const { root, wiki } = makeWiki()
    const { status, stdout, stderr } = runSfk(root, wiki, ['item', 'GN-001', 'SC-404'])
    assert.equal(status, 1)
    assert.match(stdout, /^### GN-001/)
    assert.match(stderr, /SC-404/)
    assert.doesNotMatch(stderr, /GN-001/)
  })

  it('#42 R5: ID を 1 つも渡さないときは使い方を出して終了コード 2', () => {
    const { root, wiki } = makeWiki()
    const { status, stdout, stderr } = runSfk(root, wiki, ['item'])
    assert.equal(status, 2)
    assert.equal(stdout, '')
    assert.match(stderr, /使い方/)
  })

  it('#42 R5: 写しが無いときは pull を促して終了コード 1', () => {
    const { root } = makeWiki()
    const { status, stderr } = runSfk(root, path.join(root, 'no-such-wiki'), ['item', 'GN-001'])
    assert.equal(status, 1)
    assert.match(stderr, /pull/)
  })

  it('#42 R5: sfk help に wiki item が載る', () => {
    const res = spawnSync('bash', [path.join(KIT_ROOT, 'bin/sfk'), 'help'], { env: cleanEnv(), encoding: 'utf8' })
    assert.match(res.stdout, /wiki item <ID>\.\.\./)
  })
})

describe('#42 R1〜R4 エージェント定義の読み方', () => {
  const read = name => fs.readFileSync(path.join(KIT_ROOT, 'harness/agents', `${name}.md`), 'utf8')
  const step1 = text => text.slice(text.indexOf('1. **ナレッジを読む**'), text.indexOf('2. **'))

  it('#42 R1: code-reviewer の手順 1 は索引と guide を読み、関係する ID だけを抜き出して読む', () => {
    const text = step1(read('code-reviewer'))
    assert.match(text, /Review-knowledge\.md/)
    assert.match(text, /Review-knowledge-guide\.md/)
    assert.match(text, /\.sfk\/sfk wiki item <ID>/)
    assert.ok(text.indexOf('Review-knowledge.md') < text.indexOf('wiki item'), '索引を読んでから抜き出す順になっていない')
  })

  it('#42 R2: code-reviewer は 20KB 未満の観点ページだけ全文読みを許す', () => {
    assert.match(step1(read('code-reviewer')), /20KB 未満/)
  })

  it('#42 R3: code-reviewer は変更履歴を前提として読まず、更新・統合・廃止のときだけ読む', () => {
    const text = step1(read('code-reviewer'))
    assert.match(text, /Review-knowledge-history\.md` はレビューの前提として読まない/)
    assert.match(text, /更新・統合・廃止するとき/)
  })

  it('#42 R4: implementer と unit-tester も索引経由で、関係する ID だけを抜き出して読む', () => {
    for (const name of ['implementer', 'unit-tester']) {
      const text = read(name)
      assert.match(text, /索引 `Review-knowledge\.md`/, `${name} が索引を読まない`)
      assert.match(text, /\.sfk\/sfk wiki item <ID>/, `${name} が抜き出しを使わない`)
      assert.match(text, /20KB 未満/, `${name} に全文読みのしきい値がない`)
      assert.match(text, /Review-knowledge-history\.md` は[^。]*読まない/, `${name} が変更履歴を読まないと書いていない`)
    }
  })
})
