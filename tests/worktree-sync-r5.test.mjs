// #57 r5（tests/worktree-sync.test.mjs を要件ごとに分割したもの。共通の準備は tests/helpers/worktree-sync.mjs）
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  KIT_ROOT,
  SECRET,
  addWorktree,
  cloneRepo,
  editConfig,
  env,
  git,
  mkTmp,
  runSync,
  setInclude,
  syncState,
  workingKitCopy,
  writeFile,
  setupWorktreeSync,
} from './helpers/worktree-sync.mjs'

setupWorktreeSync()

// =====================================================================
describe('#57 R5 導入先が worktree に写すファイルを足せる（.worktreeinclude の生成）', () => {
  const tpl = fs.readFileSync(path.join(KIT_ROOT, 'templates/claude/worktreeinclude'), 'utf8')

  /** ひな形のあとに続く PJ 分（区切りコメント 1 行 + 要素） */
  function tail(repo) {
    const c = fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8')
    assert.ok(c.startsWith(tpl), 'ひな形で始まること')
    return c.slice(tpl.length).split('\n').filter(l => l !== '')
  }

  it('#57 R5: worktree.include が無いとき、ひな形と同じ中身', () => {
    const repo = cloneRepo()
    editConfig(repo, c => delete c.worktree)
    fs.rmSync(path.join(repo, '.worktreeinclude'))
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl)
  })

  it('#57 R5: [".env", ".env.local", ".env"] → ひな形のあと、コメント 1 行、.env、.env.local（重複は 1 つ・書いた順）', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env', '.env.local', '.env'] } })
    runSync(repo, ['--quiet'])
    const t = tail(repo)
    assert.equal(t.length, 3)
    assert.ok(t[0].startsWith('#'))
    assert.deepEqual(t.slice(1), ['.env', '.env.local'])
  })

  it('#57 R5: スタンプ同じ・--force 無しの同期でも .env が載る（展開を飛ばすときも作り直す）', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    assert.equal(syncState(repo).state, 'up-to-date')
    assert.deepEqual(tail(repo).slice(1), ['.env'])
  })

  it('#57 R5: 使えない要素（空・非文字列・絶対・..・.git・ワイルドカード）は無視され、使える要素だけが載る', () => {
    const repo = cloneRepo()
    const bad = ['', 5, null, { a: 1 }, ['x'], '/etc/passwd', '../x', 'a/../b', '..', '.git', '.git/', '.git/config', 'a*', 'b?', 'c[0]', 'dir/*.env']
    editConfig(repo, c => { c.worktree = { include: [...bad, 'ok.env', 'sec/'] } })
    runSync(repo, ['--quiet'])
    assert.deepEqual(tail(repo).slice(1), ['ok.env', 'sec/'])
  })

  it('#57 R5: 使える要素が 0 件なら区切りコメントも出さずひな形と同じ', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['', '../x', 'a*'] } })
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl)
  })

  it('#57 R5: worktree.include が配列でない（文字列・オブジェクト・数値）→ 0 件として扱う', () => {
    for (const bad of ['.env', { a: '.env' }, 3, null]) {
      const repo = cloneRepo()
      editConfig(repo, c => { c.worktree = { include: bad } })
      const r = runSync(repo, ['--quiet'])
      assert.equal(r.status, 0)
      assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl, JSON.stringify(bad))
    }
  })

  it('#57 R5: sfk の一覧と同じ行は PJ 分から除く', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.sfk/kit/', '.claude/CLAUDE.md', '.env'] } })
    runSync(repo, ['--quiet'])
    assert.deepEqual(tail(repo).slice(1), ['.env'])
  })

  it('#57 R5: 中身が同じなら .worktreeinclude を書き直さない（更新時刻が変わらない）', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    runSync(repo, ['--quiet'])
    const f = path.join(repo, '.worktreeinclude')
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(f, old, old)
    runSync(repo, ['--quiet'])
    assert.equal(fs.statSync(f).mtime.getTime(), old.getTime())
  })

  it('#57 R5: sfk を更新してひな形が変わっても、PJ の写す一覧の分は消えない', () => {
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    runSync(repo, ['--quiet'])
    const fakeKit = workingKitCopy()
    fs.appendFileSync(path.join(fakeKit, 'templates/claude/worktreeinclude'), '.sfk/new-in-kit/\n')
    const r = runSync(repo, ['--quiet', '--force'], { SFK_LOCAL_SOURCE: fakeKit })
    assert.equal(r.status, 0)
    const c = fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8').split('\n')
    assert.ok(c.includes('.sfk/new-in-kit/'))
    assert.ok(c.includes('.env'))
  })

  it('#57 R5: .worktreeinclude が git 追跡対象のとき sfk は触れない', () => {
    const repo = cloneRepo()
    const f = path.join(repo, '.worktreeinclude')
    fs.writeFileSync(f, '# PJ が管理\n.env\n')
    git(repo, ['add', '-f', '.worktreeinclude'])
    editConfig(repo, c => { c.worktree = { include: ['.env.local'] } })
    runSync(repo, ['--quiet'])
    runSync(repo, ['--quiet'])
    assert.equal(fs.readFileSync(f, 'utf8'), '# PJ が管理\n.env\n')
  })

  it('#57 R5: 追跡対象のときも、R6 の写しは worktree.include に従う', () => {
    const repo = cloneRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# PJ が管理\n')
    git(repo, ['add', '-f', '.worktreeinclude'])
    setInclude(repo, ['.env'])
    writeFile(repo, '.env', SECRET, 0o600)
    const wt = addWorktree(repo)
    assert.equal(fs.readFileSync(path.join(wt, '.env'), 'utf8'), SECRET)
  })

  it('#57 R5: jq が無い環境でも同期は 0 で終わり、PJ の写す一覧は 0 件として扱う', () => {
    const jq = spawnSync('bash', ['-c', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin command -v jq']).stdout.toString().trim()
    if (jq) return // 最小の PATH にも jq があるなら確かめられない
    const bin = mkTmp('sfk57-bin-')
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    const repo = cloneRepo()
    editConfig(repo, c => { c.worktree = { include: ['.env'] } })
    const r = runSync(repo, ['--quiet'], { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), tpl)
  })
})
