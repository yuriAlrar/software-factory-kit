// #62 R3 sfk commit の引数（一時リポジトリで .sfk/sfk commit を実際に動かす）
// 期待値は issue #62 の本文（R3・用語・失敗・例外のとき・受け入れ条件）だけから決めている。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  assertRejected, cleanupTmp, commitCalls, countOf, git, headOf, marksOf, mkProject, runCommit, stage, writeMsg,
} from './helpers/sfk-commit.mjs'

cleanupTmp()

const USAGE = '.sfk/sfk commit -F <ファイル>'
const G = {
  usage: [USAGE],
  m: ['ファイルに書き', '-F <ファイル>'],
  add: ['git add', USAGE],
  amend: ['書き換えない', '新しいコミット', 'ユーザーに頼む'],
  noVerify: ['フックは飛ばせない', 'No-Issue:', 'Spec-Unchanged:'],
  C: ['worktree の中で', USAGE],
  other: ['だけを受け付ける'],
  stdin: ['ファイルに書く'],
}

// 拒否のケース。[名前, 引数, 標準エラーに含む語句]
const REJECT = [
  ['引数なし', [], G.usage],
  ['-F だけ', ['-F'], G.usage],
  ['-F が 2 回', ['-F', 'a.txt', '-F', 'b.txt'], G.usage],
  ['-m x', ['-m', 'x'], G.m],
  ['--message x', ['--message', 'x'], G.m],
  ['--message=x', ['--message=x'], G.m],
  ['-m=x', ['-m=x'], G.m],
  ['-mx', ['-mx'], G.m],
  ['-m x -F m.txt（先頭から最初に当たった -m の案内）', ['-m', 'x', '-F', 'm.txt'], G.m],
  ['-F m.txt -m x（-m の案内）', ['-F', 'm.txt', '-m', 'x'], G.m],
  ['-a', ['-a'], G.add],
  ['--all', ['--all'], G.add],
  ['パスの指定だけ', ['m.txt'], G.add],
  ['-F m.txt other.txt（余分な引数はパスの指定として -a と同じ案内）', ['-F', 'm.txt', 'other.txt'], G.add],
  ['--amend', ['--amend'], G.amend],
  ['--amend -F m.txt', ['--amend', '-F', 'm.txt'], G.amend],
  ['-n', ['-n'], G.noVerify],
  ['--no-verify', ['--no-verify'], G.noVerify],
  ['-C d（受け入れ条件）', ['-C', 'd'], G.C],
  ['-C d -F m.txt（-C の案内）', ['-C', 'd', '-F', 'm.txt'], G.C],
  ['-s', ['-s'], G.other],
  ['-q', ['-q'], G.other],
  ['--signoff', ['--signoff'], G.other],
  ['-v', ['-v'], G.other],
  ['--dry-run', ['--dry-run'], G.other],
  ['-F m.txt -s（そのほかのオプション）', ['-F', 'm.txt', '-s'], G.other],
  ['-Fm.txt（つなげた書き方）', ['-Fm.txt'], G.other],
  ['-F=m.txt', ['-F=m.txt'], G.other],
  ['--file m.txt', ['--file', 'm.txt'], G.other],
  ['--file=m.txt', ['--file=m.txt'], G.other],
  ['-F -（標準入力。受け入れ条件）', ['-F', '-'], G.stdin],
]

describe('#62 R3 sfk commit の引数: 受け付けないものは終了コード 2 で、git を呼ばず、コミットを作らない', () => {
  const proj = mkProject()
  writeMsg(proj.root, 'm.txt', 'メッセージ\n')
  stage(proj)
  const before = headOf(proj)

  for (const [name, args, phrases] of REJECT) {
    it(`#62 R3 ${name} → 終了コード 2・理由と代わりのやり方・コミット無し`, () => {
      const r = runCommit(proj, args)
      assertRejected(assert, proj, r, before)
      for (const p of phrases) assert.ok(r.stderr.includes(p), `標準エラーに「${p}」が無い:\n${r.stderr}`)
    })
  }

  it('#62 R3 -m x -F <無いファイル>: 引数の形が正しくないのでファイルの確かめより -m の案内が先', () => {
    const r = runCommit(proj, ['-m', 'x', '-F', 'nonexistent-file.txt'])
    assertRejected(assert, proj, r, before)
    for (const p of G.m) assert.ok(r.stderr.includes(p), r.stderr)
  })

  it('#62 R3 -F <無いファイル> → 終了コード 2。無いことと渡したパスを出す', () => {
    const r = runCommit(proj, ['-F', 'nonexistent-file.txt'])
    assertRejected(assert, proj, r, before)
    assert.ok(r.stderr.includes('nonexistent-file.txt'), r.stderr)
    assert.match(r.stderr, /無い|ありません|存在しない|見つからない/)
  })

  it('#62 R3 -F <ディレクトリ> → 終了コード 2。普通のファイルでないことと渡したパスを出す', () => {
    fs.mkdirSync(path.join(proj.root, 'adir'), { recursive: true })
    const r = runCommit(proj, ['-F', 'adir'])
    assertRejected(assert, proj, r, before)
    assert.ok(r.stderr.includes('adir'), r.stderr)
    assert.match(r.stderr, /普通のファイル/)
  })

  it('#62 R3 -F <FIFO> → 終了コード 2（読みに行って固まらない）', () => {
    const fifo = path.join(proj.root, 'afifo')
    const mk = spawnSync('mkfifo', [fifo])
    assert.equal(mk.status, 0)
    const r = runCommit(proj, ['-F', 'afifo'], { timeout: 15000 })
    assert.equal(r.signal, null, '固まった（タイムアウトで落とされた）')
    assertRejected(assert, proj, r, before)
    assert.ok(r.stderr.includes('afifo'), r.stderr)
  })

  it('#62 R3 -F <読み取り権限なし> → 終了コード 2。読めないことと渡したパスを出す', { skip: process.getuid?.() === 0 }, () => {
    const f = writeMsg(proj.root, 'noread.txt', 'x\n')
    fs.chmodSync(f, 0o000)
    try {
      const r = runCommit(proj, ['-F', 'noread.txt'])
      assertRejected(assert, proj, r, before)
      assert.ok(r.stderr.includes('noread.txt'), r.stderr)
      assert.match(r.stderr, /読め/)
    } finally {
      fs.chmodSync(f, 0o644)
    }
  })

  it('#62 R3 -F ""（空の引数）→ 終了コード 2・コミット無し', () => {
    const r = runCommit(proj, ['-F', ''])
    assertRejected(assert, proj, r, before)
  })

  it('#62 R3 -F <行き先の無いシンボリックリンク> → 終了コード 2。渡したパスを出す', () => {
    fs.symlinkSync(path.join(proj.root, 'no-such-target'), path.join(proj.root, 'dangling.txt'))
    const r = runCommit(proj, ['-F', 'dangling.txt'])
    assertRejected(assert, proj, r, before)
    assert.ok(r.stderr.includes('dangling.txt'), r.stderr)
  })

  it('#62 R3 -F <ディレクトリへのシンボリックリンク> → 終了コード 2（リンク先が普通のファイルでない）', () => {
    fs.mkdirSync(path.join(proj.root, 'adir2'), { recursive: true })
    fs.symlinkSync(path.join(proj.root, 'adir2'), path.join(proj.root, 'dirlink.txt'))
    const r = runCommit(proj, ['-F', 'dirlink.txt'])
    assertRejected(assert, proj, r, before)
  })
})

describe('#62 R3 sfk commit の引数: 正しい形はコミットまで進む', () => {
  it('#62 R3 -F m.txt（相対パス）でコミットが 1 つ増え、メッセージがファイルの中身になる', () => {
    const proj = mkProject()
    stage(proj)
    writeMsg(proj.root, 'm.txt', 'ひとつ目のメッセージ\n\n本文\n')
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
    assert.equal(git(proj.root, ['log', '-1', '--format=%B'], {}, proj.home), 'ひとつ目のメッセージ\n\n本文')
  })

  it('#62 R3 絶対パスのファイルでもコミットできる（プロジェクトの外のファイル）', () => {
    const proj = mkProject()
    stage(proj)
    const f = writeMsg(proj.aux, 'abs-msg.txt', '絶対パスのメッセージ\n')
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', f])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), '絶対パスのメッセージ')
  })

  it('#62 R3 相対パスは流したディレクトリから見る（子ディレクトリで流す。ルートの同名ファイルは使わない）', () => {
    const proj = mkProject()
    stage(proj)
    writeMsg(proj.root, 'msg.txt', 'ルートのメッセージ\n')
    writeMsg(proj.root, 'sub/msg.txt', '子ディレクトリのメッセージ\n')
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'msg.txt'], { cwd: path.join(proj.root, 'sub') })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), '子ディレクトリのメッセージ')
  })

  it('#62 R3 ../ を含む相対パスも流したディレクトリから見る', () => {
    const proj = mkProject()
    stage(proj)
    writeMsg(proj.root, 'up.txt', '上のメッセージ\n')
    fs.mkdirSync(path.join(proj.root, 'sub'), { recursive: true })
    const r = runCommit(proj, ['-F', '../up.txt'], { cwd: path.join(proj.root, 'sub') })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), '上のメッセージ')
  })

  it('#62 R3 ファイルの中身に core.hooksPath・-n・git commit・--no-verify があっても止めない', () => {
    const proj = mkProject()
    stage(proj)
    const body = ['メッセージ', '', ['core', 'hooksPath'].join('.') + ' を直す。-n と --no-verify と git commit --amend の話。', ''].join('\n')
    writeMsg(proj.root, 'm.txt', body)
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
    assert.equal(git(proj.root, ['log', '-1', '--format=%B'], {}, proj.home), body.trimEnd())
  })

  it('#62 R3 空白と日本語を含むファイル名も 1 つの引数としてコミットできる', () => {
    const proj = mkProject()
    stage(proj)
    writeMsg(proj.root, 'my メッセージ.txt', '空白つき\n')
    const r = runCommit(proj, ['-F', 'my メッセージ.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), '空白つき')
  })

  it('#62 R3 リンク先が普通のファイルで読めるシンボリックリンクは通す', () => {
    const proj = mkProject()
    stage(proj)
    const real = writeMsg(proj.aux, 'real-msg.txt', 'リンク先のメッセージ\n')
    fs.symlinkSync(real, path.join(proj.root, 'link.txt'))
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'link.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), 'リンク先のメッセージ')
  })

  it('#62 R3 拒否したあとに正しい形で流し直すと、その 1 回だけコミットが作られる', () => {
    const proj = mkProject()
    stage(proj)
    writeMsg(proj.root, 'm.txt', 'あとから\n')
    const before = headOf(proj)
    assertRejected(assert, proj, runCommit(proj, ['-m', 'x']), before)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), 2)
    assert.equal(commitCalls(proj).length, 1)
    assert.deepEqual(marksOf(proj).map(l => l.split(':')[0]), ['pre-commit', 'commit-msg'])
  })
})
