// #62 R7 案内の文書（文書の検査）と bin/sfk help
// 期待値は issue #62 の本文（R7・受け入れ条件・2026-12-19 の細部の決め）だけから決めている。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT, STRIP } from './helpers/commit-guard.mjs'

const read = rel => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')

function walk(dir, pred, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, pred, out)
    else if (pred(p)) out.push(p)
  }
  return out
}
const isDoc = p => /\.(md|markdown|txt)$/i.test(p)

/** R7 の対象の文書（リポジトリルートからの相対パス） */
function targetDocs() {
  const rels = ['harness/rules/process.md', 'harness/rules/agy-adapter.md', 'CLAUDE.md']
  rels.push(...walk(path.join(KIT_ROOT, 'harness/agents'), isDoc).map(p => path.relative(KIT_ROOT, p)))
  rels.push(...walk(path.join(KIT_ROOT, 'templates'), isDoc).map(p => path.relative(KIT_ROOT, p)))
  rels.push(...walk(path.join(KIT_ROOT, 'docs/agents'), isDoc).map(p => path.relative(KIT_ROOT, p)))
  return [...new Set(rels)].filter(r => fs.existsSync(path.join(KIT_ROOT, r)))
}

// コードブロックの中身（フェンスとインラインのコード）を取り出す
function codeParts(text) {
  const fenced = []
  const inline = []
  const lines = text.split('\n')
  let fence = null // { ch, len }: 開いているフェンス（CommonMark: 同じ文字で、開いたものと同じ長さ以上のものだけが閉じる）
  let fenceBuf = []
  let fenceStart = 0
  lines.forEach((line, i) => {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      // 閉じるフェンス: 同じ文字・同じ長さ以上・あとに情報文字列が続かない
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len && m[2].trim() === '') {
        fenced.push({ line: fenceStart + 1, text: fenceBuf.join('\n') })
        fenceBuf = []
        fence = null
      } else {
        fenceBuf.push(line)
      }
      return
    }
    // 開くフェンス（バッククォートのフェンスは情報文字列に ` を含めない）
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = { ch: m[1][0], len: m[1].length }
      fenceStart = i
      return
    }
    for (const c of line.matchAll(/`([^`]+)`/g)) inline.push({ line: i + 1, text: c[1], whole: line, index: c.index })
  })
  if (fence) fenced.push({ line: fenceStart + 1, text: fenceBuf.join('\n') }) // 閉じ忘れは文書の終わりまで
  return { fenced, inline }
}

// git のあと、大域オプション（-C <dir>・-c k=v・--no-pager など）を挟んで commit が続く書き方（commit-tree などは別のコマンド）
const TYPES_GIT_COMMIT = /(^|[^\w.-])git(\s+(-[A-Za-z-]+(=\S*)?(\s+[^\s-]\S*)?))*\s+commit(?![\w-])/i

describe('#62 R7 検出の確かめ（検査そのものが空振りしないこと）', () => {
  for (const s of ['git commit -m x', 'git -C wt commit -F m.txt', 'git -c a.b=c commit', 'GIT  COMMIT', 'cd x && git --no-pager commit', '/usr/bin/git commit']) {
    it(`#62 R7 検査は ${JSON.stringify(s)} を打たせる書き方として見つける`, () => {
      assert.match(s, TYPES_GIT_COMMIT)
    })
  }
  for (const s of ['.sfk/sfk commit -F m.txt', 'git commit-tree HEAD', 'git log', 'echo git; echo commit', 'pre-commit.sh', 'guard-git-commit.sh']) {
    it(`#62 R7 検査は ${JSON.stringify(s)} を見つけない`, () => {
      assert.doesNotMatch(s, TYPES_GIT_COMMIT)
    })
  }
})

describe('#62 R7 コードブロックの切り出し（CommonMark のフェンスの規則）', () => {
  const F = '`'.repeat(3)
  const F4 = '`'.repeat(4)
  it('#62 R7 ``` で開いたブロックは ~~~ では閉じない（中の ~~~ も中身）', () => {
    const { fenced } = codeParts([F, 'a', '~~~', 'git commit', F, 'after'].join('\n'))
    assert.equal(fenced.length, 1)
    assert.match(fenced[0].text, /git commit/)
  })
  it('#62 R7 4 つのバッククォートで開いたブロックは、3 つのバッククォートでは閉じない', () => {
    const { fenced } = codeParts([F4, F, 'git commit', F, F4, 'after'].join('\n'))
    assert.equal(fenced.length, 1)
    assert.match(fenced[0].text, /git commit/)
  })
  it('#62 R7 同じ文字で同じ長さ以上なら閉じる。閉じたあとの文はコードではない', () => {
    const { fenced, inline } = codeParts([F, 'x', F4, '`inline`'].join('\n'))
    assert.equal(fenced.length, 1)
    assert.equal(inline.length, 1)
  })
  it('#62 R7 ~~~ で開いたブロックは ``` では閉じない', () => {
    const { fenced } = codeParts(['~~~', F, 'git commit', '~~~'].join('\n'))
    assert.equal(fenced.length, 1)
    assert.match(fenced[0].text, /git commit/)
  })
})

describe('#62 R7 案内の文書: エージェントに git commit を打たせる書き方が無い', () => {
  const docs = targetDocs()

  it('#62 R7 対象の文書が見つかる（process.md・agy-adapter.md・agents の全ファイルを含む）', () => {
    assert.ok(docs.includes('harness/rules/process.md'))
    assert.ok(docs.includes('harness/rules/agy-adapter.md'))
    const agents = fs.readdirSync(path.join(KIT_ROOT, 'harness/agents')).filter(n => n.endsWith('.md'))
    assert.ok(agents.length >= 5, `${agents}`)
    for (const a of agents) assert.ok(docs.includes(`harness/agents/${a}`), a)
  })

  for (const rel of targetDocs()) {
    it(`#62 R7 ${rel}: コードブロック（フェンス）に git commit を打たせる書き方が 0 件`, () => {
      const { fenced } = codeParts(read(rel))
      const hits = fenced.filter(b => b.text.split('\n').some(l => TYPES_GIT_COMMIT.test(l)))
      assert.deepEqual(hits.map(h => `${rel}:${h.line}`), [])
    })

    it(`#62 R7 ${rel}: インラインのコードに git commit を打たせる書き方が無い（否定つきの言及を除く）`, () => {
      const NEG = /打たない|打たず|打てない|使わない|使えない|使わず|直接|止め|禁止|しない|できない|ではなく|代わり/
      const { inline } = codeParts(read(rel))
      // 否定つきの言及かどうかは、そのコードを含む 1 文（。で区切る）の中だけで見る
      const sentenceOf = c => {
        const start = c.whole.lastIndexOf('。', c.index) + 1
        const end = c.whole.indexOf('。', c.index)
        return c.whole.slice(start, end < 0 ? undefined : end + 1)
      }
      const hits = inline.filter(c => TYPES_GIT_COMMIT.test(c.text) && !NEG.test(sentenceOf(c)))
      assert.deepEqual(hits.map(h => `${rel}:${h.line}: ${h.whole.trim()}`), [])
    })
  }
})

describe('#62 R7 harness/rules/process.md', () => {
  const t = read('harness/rules/process.md')

  it('#62 R7 コミットのやり方が「メッセージをファイルに書き、.sfk/sfk commit -F <ファイル> を単独で流す。worktree ではその中で流す」になっている', () => {
    const i = t.indexOf('## issue 駆動とブランチ・コミット')
    assert.ok(i >= 0)
    const j = t.indexOf('\n---', i)
    const sec = t.slice(i, j)
    assert.ok(sec.includes('.sfk/sfk commit -F'), sec)
    assert.ok(sec.includes('単独'), sec)
    assert.match(sec, /worktree/)
    assert.match(sec, /ファイルに書/)
  })

  it('#62 R7 「決まりの守らせ方」のエージェントフックの説明に sfk commit が出る', () => {
    const i = t.indexOf('## 決まりの守らせ方')
    assert.ok(i >= 0)
    const j = t.indexOf('\n---', i)
    const sec = t.slice(i, j)
    const line = sec.split('\n').find(l => l.includes('エージェントフック'))
    assert.ok(line, sec)
    assert.ok(/sfk commit/.test(sec), sec)
  })

  it('#62 R7 テストを流す時機のタイムアウトの記述が .sfk/sfk commit を指し、git commit を実行する書き方ではない', () => {
    const lines = t.split('\n').filter(l => l.includes('タイムアウト'))
    assert.ok(lines.length >= 1)
    assert.ok(lines.some(l => l.includes('.sfk/sfk commit')), lines.join('\n'))
    for (const l of lines) for (const m of l.matchAll(/`([^`]+)`/g)) assert.doesNotMatch(m[1], TYPES_GIT_COMMIT, l)
  })

  it('#62 R7 補助コマンドの一覧に commit が足されている', () => {
    const line = t.split('\n').find(l => l.includes('spec-next') && l.includes('wiki'))
    assert.ok(line, '補助コマンドの一覧の行が見つからない')
    assert.match(line, /`commit`/)
  })
})

describe('#62 R7 harness/rules/agy-adapter.md', () => {
  const t = read('harness/rules/agy-adapter.md')
  it('#62 R7 コミットの節が .sfk/sfk commit -F <ファイル> を単独で流す書き方になっている', () => {
    const lines = t.split('\n').filter(l => /コミット/.test(l))
    assert.ok(lines.length >= 1)
    assert.ok(t.includes('.sfk/sfk commit -F'), t)
    assert.ok(t.includes('単独'), t)
  })
})

describe('#62 R7 bin/sfk help', () => {
  function sfkOut(args) {
    const env = {}
    for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v
    return spawnSync('bash', [path.join(KIT_ROOT, 'bin/sfk'), ...args], { env, encoding: 'utf8', cwd: KIT_ROOT })
  }
  it('#62 R7 help の一覧に commit -F <ファイル> がある', () => {
    const r = sfkOut(['help'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok((r.stdout + r.stderr).includes('commit -F <ファイル>'), r.stdout)
  })
})
