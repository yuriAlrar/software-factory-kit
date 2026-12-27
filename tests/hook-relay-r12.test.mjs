// #93 R12 中継を置くフックと既存のフック / R7 資料（存在の確認のみ。内容の確認は目視）
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { KIT_ROOT, cloneRepo, isExec, runSfk, setupWorktreeSync, syncState } from './helpers/worktree-sync.mjs'
import * as hr from './helpers/hook-relay.mjs'

setupWorktreeSync()

const GIT_ENTRY = path.join(KIT_ROOT, 'sync/git-entry.sh')
const MARK = 'sfk-hook-relay:'
const FIVE = ['commit-msg', 'pre-commit', 'post-checkout', 'post-merge', 'post-rewrite']

describe('#93 R12 中継を置くフック（5 つ）', { concurrency: true }, () => {
  it('#93 R12: git-entry.sh hooks は、共通フック置き場に 5 つの中継（実行可能・sfk-hook-relay: を含む）を置く', () => {
    const repo = hr.mkRepo({ relay: false })
    const r = spawnSync('bash', [GIT_ENTRY, repo.root, 'hooks', '--quiet'], { cwd: repo.root, env: hr.envFor(repo), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const dir = path.join(repo.common, 'hooks')
    for (const n of FIVE) {
      const p = path.join(dir, n)
      assert.equal(isExec(p), true, n)
      assert.ok(fs.readFileSync(p, 'utf8').includes(MARK), n)
    }
  })

  it('#93 R12: sfk の中継でない同名のフックには触れない（ほかの 4 つは中継になる）。そのフックからの同期は行わない', async () => {
    const repo = hr.mkRepo({ relay: false })
    const custom = '#!/bin/bash\necho custom-ran >> "${FAKE_OUT:?}/custom-post-merge"\nexit 0\n'
    const p = path.join(repo.common, 'hooks/post-merge')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, custom, { mode: 0o755 })
    const r = spawnSync('bash', [GIT_ENTRY, repo.root, 'hooks', '--quiet'], { cwd: repo.root, env: hr.envFor(repo), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(p, 'utf8'), custom)
    for (const n of FIVE.filter((x) => x !== 'post-merge')) assert.ok(fs.readFileSync(path.join(repo.common, 'hooks', n), 'utf8').includes(MARK), n)
    // 実際の早送りマージ: 既存のフックだけが走り、同期の入口は呼ばれない
    hr.git(repo, ['-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'nosfk'])
    hr.git(repo, ['merge', '-q', '--ff-only', 'other'])
    assert.equal(fs.existsSync(path.join(repo.out, 'custom-post-merge')), true)
    assert.equal((await hr.settle(repo, 1200)).length, 0)
  })

  it('#93 R12: フックの置き場所の設定が sfk 以外（.husky）を指しているときは、中継は使われず同期しない', async () => {
    const repo = hr.mkRepo()
    fs.mkdirSync(path.join(repo.root, '.husky'), { recursive: true })
    hr.git(repo, ['config', '--local', 'core.hooksPath', '.husky'])
    hr.git(repo, ['switch', '-q', 'other'])
    assert.equal((await hr.settle(repo, 1200)).length, 0)
  })
})

describe('#93 R12 既存の中継（commit-msg・pre-commit）と、実体が無いときの post-*', { concurrency: true }, () => {
  it('#93 R12: commit-msg・pre-commit の実体が無いとき、同期してから実行する（今のまま。入口が呼ばれる）', async () => {
    const repo = hr.mkRepo({ entities: false })
    fs.writeFileSync(path.join(repo.root, 'new.txt'), 'n\n')
    hr.git(repo, ['add', 'new.txt'])
    spawnSync('git', ['commit', '-q', '-m', 'x'], { cwd: repo.root, env: hr.envFor(repo), encoding: 'utf8' })
    const cs = hr.calls(repo)
    assert.ok(cs.length >= 1, 'commit のフックは、実体が無いと同期してから実行する')
    assert.ok(cs.every((c) => c.ended), '待たせて同期する（コミットが終わる前に終わっている）')
  })

  for (const [name, args] of [
    ['post-merge', ['0']],
    ['post-checkout', [hr.SHA_A, hr.SHA_B, '1']],
    ['post-rewrite', ['rebase']],
  ]) {
    it(`#93 R12: ${name} の実体が無いとき、待たせて同期せず（フックは同期を待たない）、フックからの同期だけを 1 回行う`, async () => {
      const repo = hr.mkRepo({ entities: false })
      const r = hr.runHook(repo, name, args, { extra: { FAKE_SLEEP: '15' } })
      assert.equal(r.status, 0)
      assert.ok(r.elapsed < 10000, `フックが ${r.elapsed}ms かかった（同期を待っている）`)
      const cs = await hr.settle(repo, 1500)
      assert.equal(cs.length, 1)
    })
  }

  it('#93 R12: post-merge の実体があれば実体も走り、フックからの同期も 1 回行う', async () => {
    const repo = hr.mkRepo()
    const ent = path.join(repo.root, '.sfk/.githooks/post-merge')
    fs.writeFileSync(ent, '#!/bin/bash\necho ran > "${FAKE_OUT:?}/entity-post-merge"\n', { mode: 0o755 })
    const r = hr.runHook(repo, 'post-merge', ['0'])
    assert.equal(r.status, 0)
    assert.equal(fs.existsSync(path.join(repo.out, 'entity-post-merge')), true)
    assert.equal((await hr.waitCalls(repo, 1)).length, 1)
  })
})

describe('#93 R12 同期での展開と sfk doctor（実キット）', { concurrency: true }, () => {
  it('#93 R12: 同期すると、共通フック置き場の中継と .sfk/.githooks/ の実体がどちらも 5 つ、.sfk/.manifest にも載る', () => {
    const repo = cloneRepo()
    assert.equal(syncState(repo, ['--force']).status, 0)
    const common = path.join(repo, '.git/hooks')
    const manifest = fs.readFileSync(path.join(repo, '.sfk/.manifest'), 'utf8')
    for (const n of FIVE) {
      assert.equal(isExec(path.join(repo, '.sfk/.githooks', n)), true, `.sfk/.githooks/${n}`)
      assert.ok(fs.readFileSync(path.join(common, n), 'utf8').includes(MARK), `共通フック置き場の ${n}`)
      assert.ok(manifest.split('\n').some((l) => l.trim().endsWith(`.githooks/${n}`)), `.manifest に ${n}`)
    }
  })

  for (const n of ['post-merge', 'post-rewrite']) {
    it(`#93 R12: .sfk/.githooks/${n} が欠けると展開の完全さの確認で気づき、戻す`, () => {
      const repo = cloneRepo()
      assert.equal(syncState(repo, ['--force']).status, 0)
      fs.rmSync(path.join(repo, '.sfk/.githooks', n))
      assert.equal(syncState(repo).state, 'redeployed')
      assert.equal(isExec(path.join(repo, '.sfk/.githooks', n)), true)
    })
  }

  for (const n of ['post-merge', 'post-rewrite', 'commit-msg']) {
    it(`#93 R12: sfk の中継でない ${n} があると、sfk doctor が [WARN] を出す（今の同名ファイルの扱いと同じ）`, () => {
      const repo = cloneRepo()
      assert.equal(syncState(repo, ['--force']).status, 0)
      const p = path.join(repo, '.git/hooks', n)
      fs.writeFileSync(p, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      const r = runSfk(repo, ['doctor'])
      const lines = `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.includes('[WARN]'))
      assert.ok(
        lines.some((l) => l.includes(n)),
        `[WARN] に ${n} が出る:\n${r.stdout}${r.stderr}`,
      )
    })
  }
})

describe('#93 R7 資料（存在の確認だけ。内容は目視）', { concurrency: true }, () => {
  const read = (rel) => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')

  it('#93 R7: README.md に、git フック（post-checkout・post-merge・post-rewrite）がきっかけであることと、ロックが書かれている', () => {
    const t = read('README.md')
    for (const w of ['post-merge', 'post-rewrite', 'sfk-sync.lock']) assert.ok(t.includes(w), w)
  })

  it('#93 R7: docs/architecture.md に、同じ内容とロックの古さ（600 秒）が書かれている', () => {
    const t = read('docs/architecture.md')
    for (const w of ['post-merge', 'post-rewrite', 'sfk-sync.lock', '600']) assert.ok(t.includes(w), w)
  })

  it('#93 R7: VS Code の folderOpen タスクは残っている', () => {
    assert.ok(read('templates/vscode/tasks.json').includes('folderOpen'))
  })
})
