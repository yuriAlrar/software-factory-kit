// #69 R2 「git 管理下のファイルか」を確かめる処理を 1 つの関数（sync/git-tracked.sh の sfk_git_tracked）にまとめ、判定の食い違いをなくす
// 期待値は issue #69 の本文と、#66・#57 で決めた「追跡済みなら sfk は触れない」から決めている。
// 一時ディレクトリだけを使い、親プロセスの GIT_* は除く。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

for (const k of Object.keys(process.env)) if (/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) delete process.env[k]

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const LIB = path.join(KIT_ROOT, 'sync/git-tracked.sh')
const BASE = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sfk69-r2-'))
const GLOBAL = path.join(BASE, 'gitconfig')
fs.writeFileSync(GLOBAL, '[user]\n\tname = Test\n\temail = test@example.com\n')
after(() => fs.rmSync(BASE, { recursive: true, force: true }))

let seq = 0
const env = (extra = {}) => ({ ...process.env, HOME: BASE, GIT_CONFIG_GLOBAL: GLOBAL, GIT_CONFIG_NOSYSTEM: '1', ...extra })

/** a.txt・dir/b.txt を追跡し、untracked.txt（追跡なし）と空の emptydir を置いたリポジトリ */
function makeRepo() {
  const repo = path.join(BASE, `repo-${seq++}`)
  fs.mkdirSync(path.join(repo, 'dir'), { recursive: true })
  const g = args => execFileSync('git', args, { cwd: repo, env: env(), stdio: 'pipe' })
  g(['init', '-q', '-b', 'main'])
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  fs.writeFileSync(path.join(repo, 'dir/b.txt'), 'b\n')
  g(['add', 'a.txt', 'dir/b.txt'])
  g(['commit', '-q', '-m', 'init'])
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'u\n')
  fs.mkdirSync(path.join(repo, 'emptydir'))
  return repo
}

/** 直接実行の形 */
const runExec = (args, extra = {}) => spawnSync('bash', [LIB, ...args], { env: env(extra), encoding: 'utf8' })
/** source して関数を呼ぶ形（ライブラリのパスは $1 で渡す。$0 にすると直接実行の判定に当たるため）。
 *  source の後に stderr へ印 SOURCED を出し、関数の経路を通ったことを確かめられるようにする */
const runSourced = (args, extra = {}, opts = '') =>
  spawnSync('bash', ['-c', `${opts}lib="$1"; shift; . "$lib"; echo SOURCED >&2; sfk_git_tracked "$@"`, 'sfk69', LIB, ...args], {
    env: env(extra),
    encoding: 'utf8',
  })

/** index を壊し、リポジトリの中なのに git ls-files が失敗する状態にする */
const breakIndex = repo => fs.writeFileSync(path.join(repo, '.git/index'), 'broken index\n')

describe('#69 R2 sfk_git_tracked の判定', () => {
  it('#69 R2: 追跡しているファイルは 0 で、そのファイルを出す', () => {
    const repo = makeRepo()
    const r = runExec([repo, 'a.txt'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'a.txt\n')
  })

  it('#69 R2: 追跡していないファイル・存在しないファイルは 1 で、何も出さない', () => {
    const repo = makeRepo()
    for (const p of ['untracked.txt', 'nothing.txt']) {
      const r = runExec([repo, p])
      assert.equal(r.status, 1, p)
      assert.equal(r.stdout, '', p)
    }
  })

  it('#69 R2: ディレクトリは配下に追跡ファイルがあれば管理下、無ければ管理下でない', () => {
    const repo = makeRepo()
    assert.equal(runExec([repo, 'dir']).status, 0)
    assert.equal(runExec([repo, 'dir/']).status, 0)
    assert.equal(runExec([repo, 'emptydir']).status, 1)
  })

  it('#69 R2: パスはワイルドカードとして解釈しない（"*.txt" や "a*" は文字どおり）', () => {
    const repo = makeRepo()
    assert.equal(runExec([repo, '*.txt']).status, 1)
    assert.equal(runExec([repo, 'a*']).status, 1)
  })

  it('#69 R2: 複数のパスを渡すと、追跡しているものだけを出す', () => {
    const repo = makeRepo()
    const r = runExec([repo, 'untracked.txt', 'a.txt', 'dir/b.txt'])
    assert.equal(r.status, 0)
    assert.deepEqual(r.stdout.split('\n').filter(Boolean).sort(), ['a.txt', 'dir/b.txt'])
  })

  it('#69 R2: 空のパスは無視する（全体を指す意味にならない）', () => {
    const repo = makeRepo()
    assert.equal(runExec([repo, '']).status, 1)
    assert.equal(runExec([repo]).status, 1)
  })

  it('#69 R2: git リポジトリでないディレクトリは追跡なし（1）', () => {
    const dir = path.join(BASE, `plain-${seq++}`)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n')
    const r = runExec([dir, 'a.txt'])
    assert.equal(r.status, 1)
    assert.equal(r.stdout, '')
    assert.equal(r.stderr, '')
  })

  it('#69 R2: git が無いときは追跡なし（1）', () => {
    const repo = makeRepo()
    const bin = path.join(BASE, `bin-${seq++}`)
    fs.mkdirSync(bin)
    for (const t of ['bash', 'dirname']) {
      const p = execFileSync('/bin/sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).trim()
      if (p) fs.symlinkSync(p, path.join(bin, t))
    }
    const r = spawnSync(path.join(bin, 'bash'), [LIB, repo, 'a.txt'], { env: env({ PATH: bin }), encoding: 'utf8' })
    assert.equal(r.status, 1, r.stderr)
    assert.equal(r.stdout, '')
  })

  it('#69 R2: 親プロセスの GIT_DIR が別のリポジトリを指していても、渡した root のリポジトリで決める', () => {
    const repo = makeRepo()
    const other = makeRepo()
    const r = runExec([repo, 'a.txt'], { GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(BASE, 'none') })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(runExec([repo, 'untracked.txt'], { GIT_DIR: path.join(other, '.git') }).status, 1)
  })

  it('#69 R2: GIT_GLOB_PATHSPECS=1・GIT_ICASE_PATHSPECS=1・GIT_NOGLOB_PATHSPECS=1 の環境でも、追跡しているファイルを管理下と判定する', () => {
    const repo = makeRepo()
    for (const k of ['GIT_GLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_LITERAL_PATHSPECS']) {
      const r = runExec([repo, 'a.txt'], { [k]: '1' })
      assert.equal(r.status, 0, `${k}: ${r.stderr}`)
      assert.equal(r.stdout, 'a.txt\n', k)
      assert.equal(runExec([repo, 'a*'], { [k]: '1' }).status, 1, `${k}: パスは文字どおり`)
    }
  })

  it('#69 R2: リポジトリの中なのに git が失敗したとき（壊れた index）は、判定できないとして 2 を返し、何も出さない', () => {
    const repo = makeRepo()
    breakIndex(repo)
    for (const p of ['a.txt', 'untracked.txt']) {
      const r = runExec([repo, p])
      assert.equal(r.status, 2, p)
      assert.equal(r.stdout, '', p)
    }
    fs.mkdirSync(path.join(repo, 'sub'), { recursive: true })
    assert.equal(runExec([path.join(repo, 'sub'), 'x']).status, 2, 'root がリポジトリの下のディレクトリでも同じ')
  })

  it('#69 R2: source した関数の経路を通り、直接実行と同じ結果になる', () => {
    const repo = makeRepo()
    for (const args of [['a.txt'], ['untracked.txt'], ['dir'], ['a*'], ['untracked.txt', 'a.txt'], []]) {
      const a = runExec([repo, ...args])
      const b = runSourced([repo, ...args])
      assert.match(b.stderr, /^SOURCED$/m, 'source した後の印が出ること（source の時点で終わらない）')
      assert.equal(a.status, b.status, args.join(' '))
      assert.equal(a.stdout, b.stdout, args.join(' '))
    }
  })

  it('#69 R2: set -eu の下で source して呼んでも、0・1・2 を返して呼び出し元が続けられる', () => {
    const repo = makeRepo()
    const broken = makeRepo()
    breakIndex(broken)
    const script = (root, p) => `set -eu; lib="$1"; shift; . "$lib"; rc=0; sfk_git_tracked ${root} ${p} >/dev/null || rc=$?; echo "rc=$rc"`
    const run = (root, p) => spawnSync('bash', ['-c', script(JSON.stringify(root), p), 'sfk69', LIB], { env: env(), encoding: 'utf8' })
    for (const [root, p, want] of [[repo, 'a.txt', 0], [repo, 'untracked.txt', 1], [broken, 'a.txt', 2], [repo, '""', 1]]) {
      const r = run(root, p)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.trim(), `rc=${want}`, `${root} ${p}`)
    }
  })
})

describe('#69 R2 判定できない（2）ときは、消す・上書きする呼び出し元が残す側に倒れる', () => {
  it('#69 R2: deploy.sh は .worktreeinclude を上書きせず、古い .manifest のファイルも消さず、警告を 1 行出す', () => {
    const repo = makeRepo()
    const rel = '.claude/agents/retired-agent.md'
    fs.mkdirSync(path.join(repo, '.claude/agents'), { recursive: true })
    fs.mkdirSync(path.join(repo, '.sfk'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# PJ が管理\n')
    fs.writeFileSync(path.join(repo, rel), 'PJ の中身\n')
    fs.writeFileSync(path.join(repo, '.sfk/.manifest'), `.worktreeinclude\n${rel}\n`)
    breakIndex(repo)
    const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/deploy.sh'), KIT_ROOT, repo, 'x@y@z'], { cwd: repo, env: env(), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), '# PJ が管理\n')
    assert.equal(fs.readFileSync(path.join(repo, rel), 'utf8'), 'PJ の中身\n')
    const manifest = fs.readFileSync(path.join(repo, '.sfk/.manifest'), 'utf8').split('\n')
    assert.ok(manifest.includes(rel), '次の同期でまた確かめられるよう、古い .manifest のファイルは記録に残す')
    assert.ok(!manifest.includes('.worktreeinclude'), '.worktreeinclude は配っていないので載せない')
    const warn = r.stderr.split('\n').filter(l => /判定できなかった/.test(l))
    assert.equal(warn.length, 1, r.stderr)
    assert.ok(warn[0].includes('.worktreeinclude') && warn[0].includes(rel), warn[0])
  })

  it('#69 R2: deploy.sh は SFK_SYNC_QUIET=1 のとき判定できない警告も出さない', () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# PJ が管理\n')
    breakIndex(repo)
    const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/deploy.sh'), KIT_ROOT, repo, 'x@y@z'], { cwd: repo, env: env({ SFK_SYNC_QUIET: '1' }), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stderr, /判定できなかった/)
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), '# PJ が管理\n')
  })

  it('#69 R2: git-entry.sh include は .worktreeinclude を作り直さない', () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# PJ が管理\n')
    breakIndex(repo)
    const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/git-entry.sh'), repo, 'include', '--quiet'], { cwd: repo, env: env(), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(path.join(repo, '.worktreeinclude'), 'utf8'), '# PJ が管理\n')
  })
})

describe('#69 R2 判定は 1 か所にまとまっている', () => {
  const read = rel => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')
  const callers = ['sync/deploy.sh', 'sync/git-entry.sh', 'sync/init.sh', 'bin/sfk']

  // 追跡判定の書き方（--error-unmatch、または ls-files -- の直後にパスを渡す形）だけを見る
  const TRACK_CHECK_RE = /ls-files[^\n]*--error-unmatch|ls-files\s+--\s/
  const TRACK_CHECK_JS_RE = /'ls-files'[^\n]*'--error-unmatch'|'ls-files',\s*'--',/

  it('#69 R2: 呼び出し元（deploy.sh・git-entry.sh・init.sh・bin/sfk）は追跡判定の git ls-files を直接書かず、sfk_git_tracked を使う', () => {
    for (const f of callers) {
      const s = read(f)
      assert.doesNotMatch(s, TRACK_CHECK_RE, `${f} に追跡判定の git ls-files が残っていないこと`)
      assert.match(s, /git-tracked\.sh/, `${f} が git-tracked.sh を読み込むこと`)
      assert.match(s, /sfk_git_tracked /, `${f} が sfk_git_tracked を呼ぶこと`)
    }
  })

  it('#69 R2: upgrade-templates.mjs も git ls-files を直接呼ばず、同じ git-tracked.sh を使う', () => {
    const s = read('scripts/upgrade-templates.mjs')
    assert.doesNotMatch(s, TRACK_CHECK_JS_RE)
    assert.match(s, /git-tracked\.sh/)
  })

  it('#69 R2: sync/git-tracked.sh に実行権限がある', () => {
    fs.accessSync(LIB, fs.constants.X_OK)
  })
})

describe('#69 R2 upgrade-templates の判定も sfk_git_tracked と同じ', () => {
  async function gitignorePlanned(repo) {
    const { computeGitignorePatch, planAndApply } = await import('../scripts/upgrade-templates.mjs')
    // .worktreeinclude 以外の必要な除外行はそろえておき、差は .worktreeinclude の行だけにする
    const full = computeGitignorePatch('', { ignoreWorktreeInclude: false }).content
    fs.writeFileSync(path.join(repo, '.gitignore'), full)
    const old = process.env.HOME
    process.env.HOME = BASE
    try {
      return planAndApply({ projectRoot: repo, kitDir: KIT_ROOT, apply: false }).some(c => c.file === '.gitignore')
    } finally {
      process.env.HOME = old
    }
  }

  it('#69 R2: .worktreeinclude を追跡していれば .gitignore に足さない', async () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n')
    execFileSync('git', ['add', '-f', '.worktreeinclude'], { cwd: repo, env: env(), stdio: 'pipe' })
    assert.equal(await gitignorePlanned(repo), false)
  })

  it('#69 R2: 判定できない（壊れた index）ときは、追跡ありの側（.gitignore に足さない）に倒す', async () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n')
    breakIndex(repo)
    assert.equal(await gitignorePlanned(repo), false)
  })

  it('#69 R2: .worktreeinclude を追跡していなければ .gitignore に足す', async () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n')
    assert.equal(await gitignorePlanned(repo), true)
  })
})

describe('#69 R2 判定できない（2）ときに、知らせる・写さない呼び出し元', () => {
  const DOCTOR_LINE_RE = /Git 追跡残存|Git 追跡されたまま|追跡残存を確かめられませんでした/

  /** .sfk/.manifest だけを置いた（sfk の展開はしていない）リポジトリ */
  function repoWithManifest() {
    const repo = makeRepo()
    fs.mkdirSync(path.join(repo, '.sfk'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.sfk/.manifest'), 'a.txt\n')
    return repo
  }
  const runDoctor = repo =>
    spawnSync('bash', [path.join(KIT_ROOT, 'bin/sfk'), 'doctor'], { cwd: repo, env: env({ SFK_PROJECT_ROOT: repo, SFK_OFFLINE: '1' }), encoding: 'utf8' })

  it('#69 R2: init.sh は壊れた index で追跡残存を確かめられないとき、警告を出して終わる', () => {
    const repo = repoWithManifest()
    breakIndex(repo)
    const r = spawnSync('bash', [path.join(KIT_ROOT, 'sync/init.sh'), '--skip-sync', '--target', repo], { cwd: repo, env: env({ SFK_LOCAL_SOURCE: KIT_ROOT, SFK_OFFLINE: '1' }), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /git が失敗したため、自動同期対象のファイルが Git 追跡されたまま残っているか確かめられませんでした/)
    assert.doesNotMatch(r.stderr, /Git 追跡されたまま残っています/)
  })

  it('#69 R2: doctor は壊れた index で追跡残存を確かめられないとき、OK を出さず WARN を出す', () => {
    const repo = repoWithManifest()
    breakIndex(repo)
    const lines = runDoctor(repo).stdout.split('\n').filter(l => DOCTOR_LINE_RE.test(l))
    assert.equal(lines.length, 1, lines.join('\n'))
    assert.match(lines[0], /\[WARN\].*確かめられませんでした/)
  })

  it('#69 R2: doctor は .git が壊れてリポジトリの発見から失敗するとき（safe.directory に近い形）も、OK を出さず WARN を出す', () => {
    const repo = repoWithManifest()
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true })
    fs.writeFileSync(path.join(repo, '.git'), `gitdir: ${path.join(BASE, 'no-such-gitdir')}\n`)
    assert.equal(runExec([repo, 'a.txt']).status, 2, '前提: 判定できない')
    const lines = runDoctor(repo).stdout.split('\n').filter(l => DOCTOR_LINE_RE.test(l))
    assert.equal(lines.length, 1, lines.join('\n'))
    assert.match(lines[0], /\[WARN\].*確かめられませんでした/)
  })

  it('#69 R2: doctor は git リポジトリでないときは追跡なしとして扱い、WARN を出さない', () => {
    const dir = path.join(BASE, `plain-doctor-${seq++}`)
    fs.mkdirSync(path.join(dir, '.sfk'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.sfk/.manifest'), 'a.txt\n')
    const lines = runDoctor(dir).stdout.split('\n').filter(l => DOCTOR_LINE_RE.test(l))
    assert.ok(lines.every(l => !/\[WARN\]/.test(l)), lines.join('\n'))
  })

  it('#69 R2: git-entry.sh copy は、worktree の index が壊れて判定できないとき写さない（壊していない worktree には写す）', () => {
    const parent = makeRepo()
    const g = (cwd, args) => execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: 'pipe' }).trim()
    fs.writeFileSync(path.join(parent, '.gitignore'), '.env\n')
    g(parent, ['add', '.gitignore'])
    g(parent, ['commit', '-q', '-m', 'ignore'])
    fs.writeFileSync(path.join(parent, '.env'), 'SECRET=1\n')
    const mkWt = () => {
      const wt = path.join(BASE, `wt-${seq++}`)
      g(parent, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '-b', `b${seq++}`, wt])
      fs.mkdirSync(path.join(wt, '.sfk'), { recursive: true })
      fs.writeFileSync(path.join(wt, '.sfk/sync.sh'), '#!/bin/bash\n')
      fs.writeFileSync(path.join(wt, '.sfk/config.json'), JSON.stringify({ worktree: { include: ['.env'] } }))
      return wt
    }
    const copy = wt =>
      spawnSync('bash', [path.join(KIT_ROOT, 'sync/git-entry.sh'), wt, 'copy', '--quiet'], { cwd: wt, env: env({ SFK_WORKTREE_CREATED: '1' }), encoding: 'utf8' })

    const ok = mkWt()
    assert.equal(copy(ok).status, 0)
    assert.ok(fs.existsSync(path.join(ok, '.env')), '前提: 壊していない worktree には写る')

    const broken = mkWt()
    // worktree の index は .git/worktrees/<名前>/index にある
    fs.writeFileSync(path.join(g(broken, ['rev-parse', '--absolute-git-dir']), 'index'), 'broken index\n')
    assert.equal(runExec([broken, '.env']).status, 2, '前提: 判定できない')
    assert.equal(copy(broken).status, 0)
    assert.ok(!fs.existsSync(path.join(broken, '.env')), '判定できないときは写さない')
  })
})
