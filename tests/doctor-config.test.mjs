import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

import { parseRemoteUrl } from '../scripts/config.mjs'
import { CONFIG_SCHEMA, ghRepoArgOf, leadingCommand, npmScriptRefs } from '../scripts/doctor-config.mjs'
import { cfg, fakeGhDir, infos, KIT_ROOT, makePlainDir, makeRepo, pathWithGh, pathWithoutGh, run, warns } from './helpers/doctor-config.mjs'

// bin/sfk doctor を丸ごと流す結合の形は tests/doctor-config-cli.test.mjs に分けている（並列に流すため）。

describe('#4 R1 宛先・リリースブランチが origin にあるか', () => {
  it('#4 R1: origin に無い releaseBranches の要素を WARN にし、あるものは名前に出さない', () => {
    const repo = makeRepo({ config: cfg({ git: { defaultBaseBranch: 'main', releaseBranches: ['main', 'staging'] } }) })
    const w = warns(run(repo), 'R1')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /staging/)
    assert.doesNotMatch(w[0].message, /\bmain\b/)
  })

  it('#4 R1: origin に無い defaultBaseBranch を WARN にする', () => {
    const repo = makeRepo({ config: cfg({ git: { defaultBaseBranch: 'develop', releaseBranches: ['main'] } }) })
    const w = warns(run(repo), 'R1')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /develop/)
  })

  it('#4 R1: どれも origin にあれば WARN を出さない', () => {
    const repo = makeRepo({ origin: 'main,staging', config: cfg({ git: { defaultBaseBranch: 'staging', releaseBranches: ['main', 'staging'] } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R1').length, 0)
    assert.ok(f.some(x => x.level === 'OK' && x.code === 'R1'))
  })

  it('#4 R1 R8: origin が無いときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ origin: 'none', config: cfg({ git: { defaultBaseBranch: 'develop' } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R1').length, 0)
    assert.equal(infos(f, 'R1').length, 1)
  })

  it('#4 R1 R8: origin の追跡ブランチが手元に無い（未取得）ときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ origin: 'unfetched', config: cfg({ git: { defaultBaseBranch: 'develop' } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R1').length, 0)
    assert.equal(infos(f, 'R1').length, 1)
  })
})

describe('#4 R2 npm スクリプトが package.json にあるか', () => {
  const pkg = JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .' } })

  it('#4 R2: npm run <x> の x が scripts に無ければ WARN にする', () => {
    const repo = makeRepo({ files: { 'package.json': pkg }, config: cfg({ commands: { typecheck: 'npm run typecheck', lint: 'npm run lint' } }) })
    const w = warns(run(repo), 'R2')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.typecheck/)
    assert.match(w[0].message, /typecheck/)
  })

  it('#4 R2: scripts にあれば WARN を出さない', () => {
    const repo = makeRepo({ files: { 'package.json': pkg }, config: cfg({ commands: { test: 'npm run test', lint: 'npm run lint -- --fix' } }) })
    assert.equal(warns(run(repo), 'R2').length, 0)
  })

  it('#4 R2: npm test は npm run test と同じに扱う', () => {
    const repo = makeRepo({ files: { 'package.json': JSON.stringify({ scripts: { lint: 'x' } }) }, config: cfg({ commands: { preCommitTest: 'npm test' } }) })
    const w = warns(run(repo), 'R2')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.preCommitTest/)
  })

  it('#4 R2: package.json が無いのに npm run を使っていれば WARN にする', () => {
    const repo = makeRepo({ config: cfg({ commands: { testChanged: 'npm run test:changed' } }) })
    const w = warns(run(repo), 'R2')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /package\.json/)
  })

  it('#4 R2: npm run の形でないコマンドは package.json を見ない', () => {
    const repo = makeRepo({ config: cfg({ commands: { test: 'node --test' } }) })
    assert.equal(warns(run(repo), 'R2').length, 0)
  })

  it('#4 R2 R8: 別のディレクトリの package.json を使う形（cd・--prefix）は WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ files: { 'package.json': pkg }, config: cfg({ commands: { test: 'cd web && npm run nothing', lint: 'npm --prefix web run nothing' } }) })
    const f = run(repo)
    assert.equal(warns(f, 'R2').length, 0)
    assert.equal(infos(f, 'R2').length, 2)
  })
})

describe('#4 R3 testWatchPaths の実在', () => {
  it('#4 R3: 実在しないものだけを WARN に挙げる', () => {
    const repo = makeRepo({ dirs: ['src'], config: cfg({ commands: { testWatchPaths: ['src', 'app/', 'package.json'] } }) })
    const w = warns(run(repo), 'R3')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /app\//)
    assert.match(w[0].message, /package\.json/)
    assert.doesNotMatch(w[0].message, /\bsrc\b/)
  })

  it('#4 R3: すべて実在すれば WARN を出さない（末尾 / 付きのディレクトリ・ファイルを含む）', () => {
    const repo = makeRepo({ dirs: ['src', 'tests'], config: cfg({ commands: { testWatchPaths: ['src/', './tests', 'README'] } }) })
    assert.equal(warns(run(repo), 'R3').length, 0)
  })
})

describe('#4 R4 GitHub 側で Wiki が有効か', () => {
  it('#4 R4: wiki.enabled が true で GitHub 側の Wiki が無効なら WARN にする', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: pathWithGh(gh) })
    assert.equal(warns(f, 'R4').length, 1)
    // フォーク構成で別のリポジトリを見ないよう、origin の owner/repo を明示して渡す
    assert.match(fs.readFileSync(gh.calls, 'utf8'), /^repo view [^/\s]+\/origin --json hasWikiEnabled/m)
  })

  it('#4 R4: GitHub 側の Wiki が有効なら WARN を出さない', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('true')
    const f = run(repo, { PATH: pathWithGh(gh) })
    assert.equal(warns(f, 'R4').length, 0)
    assert.ok(f.some(x => x.level === 'OK' && x.code === 'R4'))
  })

  it('#4 R4: wiki.enabled が false なら gh を呼ばない', () => {
    const repo = makeRepo({ config: { wiki: { enabled: false } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: pathWithGh(gh) })
    assert.equal(f.filter(x => x.code === 'R4').length, 0)
    assert.ok(!fs.existsSync(gh.calls))
  })

  it('#4 R4 R8: gh が失敗する（未認証・不通）ときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('fail')
    const f = run(repo, { PATH: pathWithGh(gh) })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
  })

  it('#4 R4 R8: gh が無いときは WARN にせず INFO で飛ばす', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const f = run(repo, { PATH: pathWithoutGh() })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
  })

  it('#4 R4 R8: SFK_OFFLINE=1 のときは gh を呼ばず INFO で飛ばす', () => {
    const repo = makeRepo({ config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: pathWithGh(gh), SFK_OFFLINE: '1' })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
    assert.ok(!fs.existsSync(gh.calls))
  })

  it('#4 R4 R8: origin が無いときは gh を呼ばず INFO で飛ばす', () => {
    const repo = makeRepo({ origin: 'none', config: { wiki: { enabled: true } } })
    const gh = fakeGhDir('false')
    const f = run(repo, { PATH: pathWithGh(gh) })
    assert.equal(warns(f, 'R4').length, 0)
    assert.equal(infos(f, 'R4').length, 1)
    assert.ok(!fs.existsSync(gh.calls))
  })
})

describe('#4 R5 commands.* の先頭のコマンドが見つかるか', () => {
  it('#4 R5: 見つからないコマンドを WARN にする', () => {
    const repo = makeRepo({ config: cfg({ commands: { typecheck: 'sfk-no-such-command-4 --strict', test: 'node --test' } }) })
    const w = warns(run(repo), 'R5')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.typecheck/)
    assert.match(w[0].message, /sfk-no-such-command-4/)
  })

  it('#4 R5: 先頭の環境変数の代入を飛ばしてコマンドを見る', () => {
    const repo = makeRepo({ config: cfg({ commands: { test: 'CI=1 node --test', lint: 'FOO=bar sfk-no-such-command-4' } }) })
    const w = warns(run(repo), 'R5')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.lint/)
  })

  it('#4 R5: 空のコマンドは見ない', () => {
    const repo = makeRepo({ config: cfg({ commands: { test: '', lint: '', typecheck: '', testChanged: '', preCommitTest: '' } }) })
    assert.equal(run(repo).filter(x => x.code === 'R5').length, 0)
  })
})

describe('#4 R6 docsDir の実在', () => {
  it('#4 R6: project.docsDir のディレクトリが無ければ WARN にする', () => {
    const repo = makeRepo({ config: cfg({ project: { docsDir: '_doc' } }) })
    const w = warns(run(repo), 'R6')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /_doc/)
  })

  it('#4 R6: あれば WARN を出さない', () => {
    const repo = makeRepo({ dirs: ['docs'], config: cfg({ project: { docsDir: 'docs/' } }) })
    assert.equal(warns(run(repo), 'R6').length, 0)
  })
})

describe('#4 R7 既知のキーの型', () => {
  it('#4 R7: 配列のはずのキーが文字列なら WARN にしてキー名を出す', () => {
    const repo = makeRepo({ dirs: ['src'], config: cfg({ commands: { testWatchPaths: 'src' } }) })
    const w = warns(run(repo), 'R7')
    assert.equal(w.length, 1)
    assert.match(w[0].message, /commands\.testWatchPaths/)
  })

  it('#4 R7: 真偽値・文字列・オブジェクト・配列の要素の型違いをまとめて挙げる', () => {
    const repo = makeRepo({ config: { wiki: { enabled: 'false' }, git: { defaultBaseBranch: 1, releaseBranches: ['main', 2] }, commands: [] } })
    const w = warns(run(repo), 'R7')
    assert.equal(w.length, 1)
    for (const key of ['wiki.enabled', 'git.defaultBaseBranch', 'git.releaseBranches', 'commands']) assert.ok(w[0].message.includes(key), key)
  })

  it('#4 R7: 表に無いキーと null は見ない', () => {
    const repo = makeRepo({ config: cfg({ deps: 'x', project: { docsDir: null }, extra: { a: 1 } }) })
    assert.equal(warns(run(repo), 'R7').length, 0)
  })

  it('#4 R7: 型がすべて合っていれば WARN を出さない', () => {
    const tpl = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/config.json'), 'utf8'))
    const repo = makeRepo({ config: tpl })
    // テンプレートは wiki.enabled: true のため、本物の gh を起動しないよう SFK_OFFLINE=1 で隔離する
    assert.equal(warns(run(repo, { SFK_OFFLINE: '1' }), 'R7').length, 0)
  })
})

describe('#4 R8 自前で読めない語は確かめず INFO に倒す', () => {
  it('#4 R5 R8: (cd は cd として読み、~/…・$VAR/… で始まるコマンドは読めないものとして返す', () => {
    assert.deepEqual(leadingCommand('(cd web && npm run build)'), { name: 'cd' })
    assert.deepEqual(leadingCommand('~/scripts/t.sh'), { unverifiable: true, word: '~/scripts/t.sh' })
    assert.deepEqual(leadingCommand('$HOME/scripts/t.sh --x'), { unverifiable: true, word: '$HOME/scripts/t.sh' })
    assert.deepEqual(leadingCommand('`which node` t.js'), { unverifiable: true, word: '`which' })
    assert.deepEqual(leadingCommand('CI=1 node --test'), { name: 'node' })
  })

  it('#4 R2 R8: (cd …) の後ろの npm・引用した $X・閉じない引用符・末尾の ) はスクリプト名として読まない', () => {
    assert.deepEqual(npmScriptRefs('(cd web && npm run build)'), [{ unverifiable: 'otherDir' }])
    assert.deepEqual(npmScriptRefs('npm run "$SCRIPT"'), [{ unverifiable: 'opaque' }])
    assert.deepEqual(npmScriptRefs('npm run "a b"'), [{ unverifiable: 'opaque' }])
    assert.deepEqual(npmScriptRefs('(npm run build)'), [{ unverifiable: 'opaque' }])
    assert.deepEqual(npmScriptRefs('npm run lint && npm test'), [{ script: 'lint' }, { script: 'test' }])
  })

  it('#4 R2 R5 R8: シェルなら動く形は WARN にせず INFO で飛ばす', () => {
    const dir = makePlainDir({
      files: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) },
      config: cfg({ commands: {
        test: '(cd web && npm run build)',
        testChanged: '~/scripts/t.sh',
        lint: '$HOME/scripts/t.sh',
        typecheck: 'npm run "$SCRIPT"',
      } }),
    })
    const f = run(dir)
    assert.deepEqual(f.filter(x => x.level === 'WARN'), [])
    assert.equal(infos(f, 'R2').length, 2)
    const r5 = infos(f, 'R5')
    assert.equal(r5.length, 2)
    assert.ok(r5.some(x => /commands\.testChanged/.test(x.message)))
    assert.ok(r5.some(x => /commands\.lint/.test(x.message)))
  })
})

describe('#4 R4 origin の owner/repo', () => {
  it('#4 R4: github.com の ssh・https の URL は従来どおり owner/repo を gh に渡し、読めなければ null', () => {
    assert.equal(ghRepoArgOf('git@github.com:owner/repo.git\n'), 'owner/repo')
    assert.equal(ghRepoArgOf('https://github.com/owner/repo'), 'owner/repo')
    assert.equal(ghRepoArgOf('ssh://git@github.com/owner/repo.git'), 'owner/repo')
    assert.equal(ghRepoArgOf('repo'), null)
    assert.equal(ghRepoArgOf(''), null)
  })

  it('#4 R4: GitHub Enterprise の ssh・https の URL はホスト付き（HOST/OWNER/REPO）で gh に渡す', () => {
    assert.equal(ghRepoArgOf('git@ghe.example.com:org/repo.git\n'), 'ghe.example.com/org/repo')
    assert.equal(ghRepoArgOf('https://ghe.example.com/org/repo.git'), 'ghe.example.com/org/repo')
    assert.equal(ghRepoArgOf('ssh://git@ghe.example.com:2222/org/repo.git'), 'ghe.example.com/org/repo')
  })

  it('#4 R4: parseRemoteUrl は {host, owner, repo} を返し、ホストを決められない形は host を null にする', () => {
    assert.deepEqual(parseRemoteUrl('git@ghe.example.com:org/repo.git'), { host: 'ghe.example.com', owner: 'org', repo: 'repo' })
    assert.deepEqual(parseRemoteUrl('https://GitHub.com/owner/repo'), { host: 'github.com', owner: 'owner', repo: 'repo' })
    assert.deepEqual(parseRemoteUrl('/srv/git/owner/repo.git'), { host: null, owner: 'owner', repo: 'repo' })
    assert.equal(parseRemoteUrl(null), null)
    assert.equal(parseRemoteUrl('repo'), null)
  })
})

describe('#4 R7 docs/config-reference.md の表と型の表', () => {
  it('#4 R7: docs/config-reference.md の表のキーと CONFIG_SCHEMA のキーが一致する', () => {
    const doc = fs.readFileSync(path.join(KIT_ROOT, 'docs/config-reference.md'), 'utf8')
    const keys = new Set()
    let section = null
    for (const line of doc.split('\n')) {
      const heading = /^## `([A-Za-z]+)`\s*$/.exec(line)
      if (heading) {
        section = heading[1]
        keys.add(section)
        continue
      }
      if (/^#{1,2} /.test(line)) section = null
      const row = /^\| `([A-Za-z.]+)` \|/.exec(line)
      if (section === null || !row) continue
      // trailers.noIssue のような入れ子は途中のキー（git.trailers）も表のキーに数える
      const parts = row[1].split('.')
      for (let i = 1; i <= parts.length; i++) keys.add([section, ...parts.slice(0, i)].join('.'))
    }
    assert.deepEqual([...keys].sort(), Object.keys(CONFIG_SCHEMA).sort())
  })
})
