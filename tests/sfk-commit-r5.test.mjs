// #62 R5 フックを必ず通す git の呼び方（一時リポジトリで .sfk/sfk commit を実際に動かす）
// 期待値は issue #62 の本文（R5・受け入れ条件・失敗・例外のとき）だけから決めている。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  cleanupTmp, commitCalls, countOf, git, gitCalls, headOf, marksOf, mkProject, mkTmp, runCommit, stage, writeMsg,
} from './helpers/sfk-commit.mjs'

cleanupTmp()

const HOOKS_PATH = ['core', 'hooksPath'].join('.')

function ready(opts) {
  const proj = mkProject(opts)
  stage(proj)
  writeMsg(proj.root, 'm.txt', '5 のメッセージ\n')
  return proj
}
const kinds = proj => marksOf(proj).map(l => l.split(':')[0])

/** 別のフックの置き場（おとり）。動いたら印に decoy と書く */
function decoyHooks(proj, name = 'decoy-hooks') {
  const dir = path.join(proj.aux, name)
  fs.mkdirSync(dir, { recursive: true })
  for (const h of ['pre-commit', 'commit-msg']) {
    fs.writeFileSync(path.join(dir, h), `#!/bin/sh\necho "decoy:${h}" >> ${JSON.stringify(proj.marks)}\nexit 0\n`, { mode: 0o755 })
  }
  return dir
}

function assertSfkHooksRan(proj) {
  assert.deepEqual(kinds(proj), ['pre-commit', 'commit-msg'], `印: ${marksOf(proj).join(' / ')}`)
  assert.equal(marksOf(proj).some(l => l.startsWith('decoy')), false)
}

describe('#62 R5 フックを必ず通す git の呼び方', () => {
  it('#62 R5 正常: pre-commit・commit-msg の順に動き、commit-msg は m.txt の中身を受け取り、コミットが 1 つ増える', () => {
    const proj = ready()
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assertSfkHooksRan(proj)
    assert.equal(marksOf(proj)[1], 'commit-msg:MAIN:5 のメッセージ')
    assert.equal(countOf(proj), n + 1)
  })

  it('#62 R5 git の標準出力はそのまま出る（コミットの要約行）', () => {
    const proj = ready()
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\[main [0-9a-f]+\]/)
  })

  it('#62 R5 git へは、ルートで、-c core.hooksPath=<ルートの絶対パス>/.sfk/.githooks と commit -F <ファイル> を渡す', () => {
    const proj = ready()
    const f = writeMsg(proj.root, 'sub/rel.txt', '相対\n')
    const r = runCommit(proj, ['-F', 'rel.txt'], { cwd: path.dirname(f) })
    assert.equal(r.status, 0, r.stderr)
    const calls = commitCalls(proj)
    assert.equal(calls.length, 1, JSON.stringify(gitCalls(proj)))
    const c = calls[0]
    assert.equal(c.cwd, proj.root)
    const iC = c.args.indexOf('-c')
    const iCommit = c.args.indexOf('commit')
    assert.ok(iC >= 0 && iC < iCommit, c.args.join(' '))
    assert.equal(c.args[iC + 1], `${HOOKS_PATH}=${proj.root}/.sfk/.githooks`)
    const iF = c.args.indexOf('-F')
    assert.ok(iF > iCommit, c.args.join(' '))
    assert.equal(fs.realpathSync(path.resolve(path.dirname(f), c.args[iF + 1])), fs.realpathSync(f), '渡したファイルが -F の先と同じファイルでない')
    // 流したディレクトリから見た相対パスが、ルートで流した git からも正しく読まれている
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), '相対')
  })

  it('#62 R5 リポジトリの設定 core.hooksPath=/dev/null（受け入れ条件）でも、.sfk/.githooks の 2 つが動く', () => {
    const proj = ready()
    git(proj.root, ['config', HOOKS_PATH, '/dev/null'], {}, proj.home)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assertSfkHooksRan(proj)
  })

  it('#62 R5 リポジトリの設定 core.hooksPath=<別の置き場>: おとりは動かず .sfk/.githooks が動く', () => {
    const proj = ready()
    git(proj.root, ['config', HOOKS_PATH, decoyHooks(proj)], {}, proj.home)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 0, r.stderr)
    assertSfkHooksRan(proj)
  })

  it('#62 R5 GIT_CONFIG_COUNT=1・KEY_0・VALUE_0 が core.hooksPath=/dev/null（受け入れ条件）でも動く。決まりに当たるメッセージは止まる', () => {
    const proj = ready()
    const envExtra = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: HOOKS_PATH, GIT_CONFIG_VALUE_0: '/dev/null' }
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra })
    assert.equal(r.status, 0, r.stderr)
    assertSfkHooksRan(proj)

    const proj2 = ready()
    stage(proj2, 'x.txt', 'x\n')
    writeMsg(proj2.root, 'bad.txt', 'REJECT この決まりに当たる\n')
    const before = headOf(proj2)
    const r2 = runCommit(proj2, ['-F', 'bad.txt'], { envExtra })
    assert.notEqual(r2.status, 0)
    assert.equal(headOf(proj2), before, 'commit-msg が止めたのにコミットが増えた')
    assert.ok(r2.stderr.includes('commit-msg-rejected-msg'), r2.stderr)
  })

  it('#62 R5 GIT_CONFIG_COUNT=2 で KEY_1・VALUE_1（n が 1 以上）が core.hooksPath を別の置き場に向けても動く', () => {
    const proj = ready()
    const decoy = decoyHooks(proj)
    const envExtra = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Env',
      GIT_CONFIG_KEY_1: HOOKS_PATH, GIT_CONFIG_VALUE_1: decoy,
    }
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra })
    assert.equal(r.status, 0, r.stderr)
    assertSfkHooksRan(proj)
  })

  it('#62 R5 GIT_CONFIG_PARAMETERS が core.hooksPath を別の置き場に向けても動く', () => {
    const proj = ready()
    const envExtra = { GIT_CONFIG_PARAMETERS: `'${HOOKS_PATH}'='${decoyHooks(proj)}'` }
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra })
    assert.equal(r.status, 0, r.stderr)
    assertSfkHooksRan(proj)
  })

  for (const name of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG']) {
    it(`#62 R5 ${name} が core.hooksPath を別の置き場に向ける設定ファイルでも動く`, () => {
      const proj = ready()
      const cfg = path.join(proj.aux, `${name}.cfg`)
      fs.writeFileSync(cfg, `[core]\n\thooksPath = ${decoyHooks(proj)}\n[user]\n\tname = Cfg\n\temail = cfg@example.com\n`)
      const r = runCommit(proj, ['-F', 'm.txt'], { envExtra: { [name]: cfg } })
      assert.equal(r.status, 0, r.stderr)
      assertSfkHooksRan(proj)
    })
  }

  it('#62 R5 git に渡る環境から、GIT_CONFIG で始まる名前（git が使わない名前を含む）と GIT_DIR・GIT_WORK_TREE・GIT_COMMON_DIR・GIT_INDEX_FILE・GIT_PREFIX が外れ、GIT_AUTHOR_* などは残る', () => {
    const proj = ready()
    const envExtra = {
      GIT_CONFIG: '/nonexistent', GIT_CONFIG_PARAMETERS: "'a.b'='c'", GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c',
      GIT_CONFIG_GLOBAL: '/nonexistent', GIT_CONFIG_SYSTEM: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIGURATION_X: '1',
      GIT_DIR: path.join(proj.aux, 'nogit'), GIT_WORK_TREE: path.join(proj.aux, 'nowt'), GIT_COMMON_DIR: path.join(proj.aux, 'nocommon'),
      GIT_INDEX_FILE: path.join(proj.aux, 'noindex'), GIT_PREFIX: 'garbage/',
      GIT_AUTHOR_NAME: 'Env Author', GIT_AUTHOR_EMAIL: 'env-author@example.com', GIT_COMMITTER_NAME: 'Env Committer',
    }
    // GIT_DIR 等が本物のままだと git 自体が動かないので、この確認は「外れていること」で足りる
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra })
    assert.equal(r.status, 0, r.stderr)
    const c = commitCalls(proj)[0]
    assert.ok(c, '包みに commit の呼び出しが無い')
    const gone = [
      'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_GLOBAL',
      'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIGURATION_X',
      'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX',
    ]
    for (const n of gone) assert.equal(c.env.includes(n), false, `${n} が git に渡った`)
    for (const n of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME']) assert.ok(c.env.includes(n), `${n} が外れた`)
  })

  it('#62 R5 GIT_DIR・GIT_WORK_TREE・GIT_COMMON_DIR が別のリポジトリを指していても、コミットはプロジェクトのリポジトリに作られる', () => {
    const proj = ready()
    const other = mkTmp('sfk62-other-')
    git(other, ['init', '-q', '-b', 'other'], {}, proj.home)
    const envExtra = {
      GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other, GIT_COMMON_DIR: path.join(other, '.git'),
    }
    const n = countOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(countOf(proj), n + 1)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), '5 のメッセージ')
    const otherHead = spawnHead(other, proj)
    assert.equal(otherHead, '', '別のリポジトリにコミットが作られた')
  })

  it('#62 R5 GIT_INDEX_FILE が別のインデックスを指していても、プロジェクトのインデックスの内容がコミットされる', () => {
    const proj = ready()
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra: { GIT_INDEX_FILE: path.join(proj.aux, 'other-index') } })
    assert.equal(r.status, 0, r.stderr)
    assert.match(git(proj.root, ['show', '--name-only', '--format=', 'HEAD'], {}, proj.home), /w\.txt/)
  })

  it('#62 R5 GIT_PREFIX がでたらめでも、子ディレクトリから流してもコミットできる', () => {
    const proj = ready()
    fs.mkdirSync(path.join(proj.root, 'sub'), { recursive: true })
    writeMsg(proj.root, 'sub/m.txt', 'プレフィックス\n')
    const r = runCommit(proj, ['-F', 'm.txt'], { cwd: path.join(proj.root, 'sub'), envExtra: { GIT_PREFIX: 'garbage/' } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(git(proj.root, ['log', '-1', '--format=%s'], {}, proj.home), 'プレフィックス')
  })

  it('#62 R5 GIT_AUTHOR_*・GIT_COMMITTER_* は外さず、作者・コミッターに反映される', () => {
    const proj = ready()
    const envExtra = {
      GIT_AUTHOR_NAME: 'Env Author', GIT_AUTHOR_EMAIL: 'env-author@example.com', GIT_AUTHOR_DATE: '2020-01-02T03:04:05+0000',
      GIT_COMMITTER_NAME: 'Env Committer', GIT_COMMITTER_EMAIL: 'env-committer@example.com',
    }
    const r = runCommit(proj, ['-F', 'm.txt'], { envExtra })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(git(proj.root, ['log', '-1', '--format=%an|%ae|%cn|%ce|%ad', '--date=format:%Y-%m-%d'], {}, proj.home),
      'Env Author|env-author@example.com|Env Committer|env-committer@example.com|2020-01-02')
  })

  it('#62 R5 commit-msg が止めたら、git の終了コードのまま（2 ではない非 0）で、コミットは増えず、フックの標準エラーが出る。再試行しない', () => {
    const proj = ready()
    writeMsg(proj.root, 'bad.txt', 'REJECT この決まりに当たる\n')
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'bad.txt'])
    assert.equal(r.status, 1, `${r.status}\n${r.stderr}`)
    assert.equal(headOf(proj), before)
    assert.ok(r.stderr.includes('commit-msg-rejected-msg'), r.stderr)
    assert.equal(commitCalls(proj).length, 1, '再試行した')
    assert.equal(kinds(proj).filter(k => k === 'commit-msg').length, 1)
  })

  it('#62 R5 pre-commit が止めたら、git の終了コードのままで、フックの出力（標準出力・標準エラーとも）が git と同じ場所に出る。commit-msg は動かない', () => {
    const proj = ready()
    fs.writeFileSync(path.join(proj.root, 'FAIL_PRE'), '')
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 1, `${r.status}\n${r.stderr}`)
    assert.equal(headOf(proj), before)
    // git はフックの標準出力も標準エラーに回す。それがそのまま出ていること
    assert.ok(r.stderr.includes('pre-commit-failed-msg'), `stderr: ${r.stderr}`)
    assert.ok(r.stderr.includes('pre-commit-stdout-msg'), `stderr: ${r.stderr}`)
    assert.deepEqual(kinds(proj), ['pre-commit'])
    assert.equal(commitCalls(proj).length, 1, '再試行した')
  })

  it('#62 R5 ステージが空で git が失敗したら、git の終了コード（1）と出力のまま。R3・R4 の終了コード 2 にしない', () => {
    const proj = mkProject()
    writeMsg(proj.root, 'm.txt', '空\n')
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'm.txt'])
    assert.equal(r.status, 1, `${r.status}\n${r.stdout}\n${r.stderr}`)
    assert.equal(headOf(proj), before)
    assert.equal(commitCalls(proj).length, 1)
    assert.match(r.stdout + r.stderr, /nothing|no changes|変更がありません|コミットするものがありません/i)
  })

  it('#62 R5 メッセージファイルが空なら git が中止する。終了コードは git のまま非 0（2 ではない）でコミットは増えない', () => {
    const proj = ready()
    writeMsg(proj.root, 'empty.txt', '')
    const before = headOf(proj)
    const r = runCommit(proj, ['-F', 'empty.txt'])
    assert.notEqual(r.status, 0)
    assert.notEqual(r.status, 2)
    assert.equal(headOf(proj), before)
  })

  it('#62 R5 プロジェクトのルートが git の作業ツリーでないときは、git のエラーをそのまま返す（終了コードは git のもの）', () => {
    const proj = ready()
    const bare = mkTmp('sfk62-nogit-')
    const root = path.join(bare, 'p')
    fs.mkdirSync(root)
    fs.mkdirSync(path.join(root, '.sfk/.githooks'), { recursive: true })
    for (const h of ['pre-commit', 'commit-msg']) fs.writeFileSync(path.join(root, '.sfk/.githooks', h), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    fs.copyFileSync(path.join(proj.root, '.sfk/sfk'), path.join(root, '.sfk/sfk'))
    fs.chmodSync(path.join(root, '.sfk/sfk'), 0o755)
    fs.symlinkSync(fs.readlinkSync(path.join(proj.root, '.sfk/kit')), path.join(root, '.sfk/kit'))
    fs.writeFileSync(path.join(root, 'm.txt'), 'x\n')
    const r = runCommit(proj, ['-F', 'm.txt'], { sfkRoot: root, envExtra: { GIT_CEILING_DIRECTORIES: bare } })
    assert.notEqual(r.status, 0)
    assert.notEqual(r.status, 2, `終了コードが R3・R4 のものと同じ 2: ${r.stderr}`)
    assert.match(r.stderr, /not a git repository|git リポジトリ/i)
    assert.equal(commitCalls(proj).length, 1, 'git を呼んでいない')
  })
})

function spawnHead(dir, proj) {
  try {
    return git(dir, ['rev-parse', '--verify', '-q', 'HEAD'], {}, proj.home)
  } catch {
    return ''
  }
}
