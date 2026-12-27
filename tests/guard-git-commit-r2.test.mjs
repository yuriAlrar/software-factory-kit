// #62 R2 止めたときの理由（Claude pre-bash と AGY pre-command の両方を dispatch.sh 経由で見る）
// 期待値は issue #62 の本文（R2・用語「語に分ける空白」・決めたこと）だけから決めている。
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cleanupTmp, dispatch, plainRepo, show } from './helpers/commit-guard.mjs'

cleanupTmp()
const repo = plainRepo()
const LF = '\n'
const AGENTS = ['claude', 'agy']

// 1 行目: 「このコマンドは `git` と <語> を含むため止めた」。語を囲む記号は固定しない。
// テストは「git」「当たった語」「含むため止めた」がこの順に出ることを見る。
function firstLine(reason) {
  return reason.split('\n')[0]
}
function assertFirstLine(reason, word) {
  const line = firstLine(reason)
  const iGit = line.indexOf('git')
  assert.ok(iGit >= 0, `git が無い: ${line}`)
  const iWord = line.indexOf(word, iGit + 3)
  assert.ok(iWord >= 0, `git のあとに ${word} が無い: ${line}`)
  const iTail = line.indexOf('含むため止めた', iWord + word.length)
  assert.ok(iTail >= 0, `語のあとに「含むため止めた」が無い: ${line}`)
}

const WORD_CASES = [
  ['git commit -m x', 'commit'],
  ['git log --grep=commit', '--grep=commit'],
  ['git commit-tree HEAD^{tree} -m x', 'commit-tree'],
  ['GIT COMMIT -m x', 'COMMIT'],
  ['git show HEAD:commit.txt', 'HEAD:commit.txt'],
  ['git diff harness/hooks/git/pre-commit.sh', 'harness/hooks/git/pre-commit.sh'],
  ['g"i"t commit -m x', 'commit'],
  [`git com\\${LF}mit -n`, 'commit'],
  ['git log --grep="commit msg"', '--grep=commit'],
  ['git log --grep=commit commit-tree', '--grep=commit'],
  ['echo commit; echo git', 'commit;'],
  ['grep -rn "git commit" .', 'commit'],
  [`git status${LF}commit`, 'commit'],
  ['git status\tcommit', 'commit'],
  ['git status\rcommit', 'commit'],
  ['git add pre-commit.sh Commit.md', 'pre-commit.sh'],
  // 形 B（行の継続を除かない）だけで当たるもの: 形 B の語を出す
  [`echo x\\\\${LF}git commit -n`, 'commit'],
  [`cd /tmp # dir\\${LF}git commit --no-verify`, 'commit'],
  [`git\\${LF}commit`, 'commit'],
  // 形 A と形 B の両方で当たるとき、語は形 A から出す（A: xcommit-1 / B: commit-1）
  [`git x\\${LF}commit-1 commit-2`, 'xcommit-1'],
]

const GUIDES = [
  ['単独の案内', ['.sfk/sfk commit -F <ファイル>', '単独で流す', 'Write ツール', 'git add']],
  ['worktree の案内', ['worktree の中で', '.sfk/sfk commit -F <ファイル>', 'git -C', '使わない']],
  ['流していない案内', ['このコマンド全体を流していない', '流し直す']],
  ['検索の案内', ['Grep ツール', '検索ツール', '語に commit を含めない']],
  ['上のディレクトリの案内', ['上のディレクトリを指定する']],
  ['題・引数の案内', ['issue・PR の題', '--body-file']],
]

describe('#62 R2 止めたときの理由', () => {
  for (const agent of AGENTS) {
    describe(`(${agent})`, () => {
      for (const [command, word] of WORD_CASES) {
        it(`#62 R2 1 行目に当たった語 ${word} を出す: ${show(command)}`, () => {
          const r = dispatch(agent, command, repo)
          assert.equal(r.decision, 'deny')
          assertFirstLine(r.reason, word)
        })
      }

      for (const command of ['git commit -m x', 'git log --grep=commit', '.sfk/sfk commit -F "/tmp/git/m.txt"']) {
        it(`#62 R2 案内の 6 項目が毎回すべて出る: ${command}`, () => {
          const r = dispatch(agent, command, repo)
          assert.equal(r.decision, 'deny')
          for (const [name, phrases] of GUIDES) {
            for (const p of phrases) assert.ok(r.reason.includes(p), `${name}: 「${p}」が無い\n${r.reason}`)
          }
          // 案内は 1 行目より後ろに出る
          assert.ok(r.reason.split('\n').length >= 2, r.reason)
        })
      }

      it('#62 R2 4096 文字を超えて止めたときも、1 行目の語と案内 6 項目が出る', () => {
        const long = `.sfk/sfk commit -F /tmp/git/${'a'.repeat(4100)}.txt`
        const r = dispatch(agent, long, repo)
        assert.equal(r.decision, 'deny')
        assertFirstLine(r.reason, 'commit')
        for (const [name, phrases] of GUIDES) {
          for (const p of phrases) assert.ok(r.reason.includes(p), `${name}: 「${p}」が無い`)
        }
        assert.ok(r.reason.length < 5000, '理由にコマンド全体を含めていない（長くなりすぎない）')
      })

      it('#62 R2 通す入力では「止めた」の理由を出さない', () => {
        const r = dispatch(agent, '.sfk/sfk commit -F /tmp/git/m.txt', repo)
        assert.equal(r.decision, 'allow')
        assert.equal(r.reason.includes('含むため止めた'), false)
      })
    })
  }

  it('#62 R2 AGY は止めたとき、標準出力が厳密な protojson 1 つだけ（decision と reason のキーだけ）', () => {
    for (const command of ['git commit -m x', 'git log --grep=commit']) {
      const r = dispatch('agy', command, repo)
      const lines = r.stdout.split('\n').filter(l => l.trim() !== '')
      const obj = JSON.parse(r.stdout)
      assert.deepEqual(Object.keys(obj).sort(), ['decision', 'reason'])
      assert.equal(obj.decision, 'deny')
      assert.equal(typeof obj.reason, 'string')
      assert.ok(lines.length >= 1)
      assert.equal(r.stdout.trim().startsWith('{'), true)
      assert.equal(r.stdout.trim().endsWith('}'), true)
    }
  })

  it('#62 R2 AGY は通すとき、標準出力が {"decision":"allow"} だけ', () => {
    const r = dispatch('agy', '.sfk/sfk commit -F /tmp/m.txt', repo)
    assert.deepEqual(JSON.parse(r.stdout), { decision: 'allow' })
  })
})
