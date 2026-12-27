// #125: implementer・unit-tester が、作業ツリー全体に効く git 操作と範囲の広い自動整形を使わず、
// 変更前の挙動は git show か git worktree で確かめる決まりが、担当の定義に書かれていることを確かめる。
// 文言の言い換えで壊れないよう、置き換えの効かない語（見出し・コマンド）だけを固定し、
// 否定は「その語を含む文に否定語があるか」程度にゆるく見る。
// 文書を読むだけの軽いテストなので、ほかのテストと並列に流れても結果は変わらない。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

// 見出し heading から、次の同じ深さ以上の見出しの手前までを返す。
function section(text, heading) {
  const start = text.indexOf(heading)
  assert.ok(start >= 0, `「${heading}」の見出しがない`)
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

// 文（。と改行で区切る）のうち、words をすべて含むものを返す。
const sentences = (text, ...words) =>
  text.split(/[。\n]/).filter((s) => words.every((w) => s.includes(w)))

const NEGATION = /ない|ず[にへ、。）]|禁止/

function assertNegatedSentence(text, ...words) {
  const hits = sentences(text, ...words)
  assert.ok(hits.length > 0, `「${words.join('・')}」を含む文がない`)
  assert.ok(
    hits.some((s) => NEGATION.test(s)),
    `「${words.join('・')}」を含む文に否定がない: ${hits.join(' / ')}`,
  )
}

const WIDE_OPS = ['`git stash`', '`git checkout -- .`', '`git restore .`', '`git reset --hard`', '`git clean`']

for (const agent of ['implementer', 'unit-tester']) {
  const dont = section(read(`harness/agents/${agent}.md`), '## してはいけないこと')

  describe(`#125 R1 ${agent} は作業ツリー全体に効く git 操作を使わない`, () => {
    it('「してはいけないこと」に、stash・checkout -- .・restore .・reset --hard・clean を使わない文がある', () => {
      const hits = sentences(dont, '作業ツリー全体')
      assert.ok(hits.length > 0, '「作業ツリー全体」を含む文がない')
      const line = hits.find((s) => WIDE_OPS.every((op) => s.includes(op)))
      assert.ok(line, `5 つの操作をすべて挙げた文がない: ${hits.join(' / ')}`)
      assert.match(line, NEGATION)
    })

    it('stash の一覧が worktree をまたいで共有されることを理由に挙げている', () => {
      assert.ok(sentences(dont, '`stash`', 'worktree', '共有').length > 0)
    })

    it('変更前の挙動は git show HEAD:<path> を一時フォルダに出すか、git worktree で確かめる', () => {
      const hits = sentences(dont, '変更前の挙動')
      assert.ok(hits.length > 0, '「変更前の挙動」を含む文がない')
      assert.ok(hits.some((s) => s.includes('`git show HEAD:<path>`') && s.includes('一時フォルダ')))
      assert.ok(hits.some((s) => s.includes('`git worktree add`')))
    })

    it('未コミットの変更がある作業ツリーで、範囲の広い自動整形をしない', () => {
      assertNegatedSentence(dont, '未コミット', '範囲の広い自動整形')
    })
  })
}
