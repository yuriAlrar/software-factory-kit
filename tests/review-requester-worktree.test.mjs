// #82 R1〜R3 文書の検査。置き換えの効かない語（コマンド・オプション）だけで確かめる。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT } from './helpers/version.mjs'

const read = (rel) => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')
const RR = read('harness/agents/review-requester.md')
const PROCESS = read('harness/rules/process.md')

/** 「## <title>」の節（次の ## 見出しまで） */
function section(text, title) {
  const start = text.indexOf(`## ${title}\n`)
  assert.notEqual(start, -1, `節「${title}」が無い`)
  const rest = text.slice(start + title.length + 4)
  const end = rest.search(/^## /m)
  return end === -1 ? rest : rest.slice(0, end)
}

describe('#82 R1 review-requester: 作業ツリーのパスを受け取ったとき', () => {
  const sec = section(RR, '作業ツリーのパスを受け取ったとき')

  it('git はすべて git -C <パス> で実行する', () => {
    assert.match(sec, /git -C <パス>/)
  })

  it('.sfk/sfk pr-base もその作業ツリーで実行する', () => {
    assert.match(sec, /cd <パス> && \.sfk\/sfk pr-base/)
  })

  it('push は origin <ブランチ> と明示し、gh pr create には --head <ブランチ> を付ける', () => {
    assert.match(sec, /push -u origin <ブランチ>/)
    assert.match(sec, /gh pr create --head <ブランチ>/)
  })

  it('パスが作業ツリーでない・issue ブランチでないときは止まって報告する', () => {
    assert.match(sec, /git worktree list/)
    assert.match(sec, /branch --show-current/)
    assert.match(sec, /報告して終える/)
  })

  it('パスが無ければ今のブランチを扱う', () => {
    assert.match(sec, /パスが無ければ[^\n]*今のブランチ/)
  })
})

describe('#82 R2 review-requester: upstream の設定だけが失敗したとき', () => {
  it('push が通っていれば続け、git ls-remote origin <ブランチ> で確かめる', () => {
    assert.match(RR, /upstream[^\n]*失敗/)
    assert.match(RR, /git ls-remote origin <ブランチ>/)
  })
})

describe('#82 review-requester: 本文ファイルのパス', () => {
  it('--body-file に $TMPDIR を変数のまま渡さない', () => {
    assert.doesNotMatch(RR, /--body-file "?\$TMPDIR/)
    assert.match(RR, /printf %s "\$TMPDIR"/)
  })
})

describe('#82 R3 process.md 手順 7: worktree で並列に進めたとき', () => {
  it('review-requester に作業ツリーのパスを渡す', () => {
    const step7 = PROCESS.slice(PROCESS.indexOf('7. **レビュー依頼と振り返り**'))
    assert.match(step7, /worktree で並列に進めたときは[^\n]*作業ツリーのパス[^\n]*渡します/)
  })
})
