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
/** source して関数を呼ぶ形 */
const runSourced = (args, extra = {}) =>
  spawnSync('bash', ['-c', '. "$0"; sfk_git_tracked "$@"', LIB, ...args], { env: env(extra), encoding: 'utf8' })

describe('#69 R2 sfk_git_tracked の判定', { concurrency: 4 }, () => {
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

  it('#69 R2: source した関数と直接実行は同じ結果になる', () => {
    const repo = makeRepo()
    for (const args of [['a.txt'], ['untracked.txt'], ['dir'], ['a*'], ['untracked.txt', 'a.txt']]) {
      const a = runExec([repo, ...args])
      const b = runSourced([repo, ...args])
      assert.equal(a.status, b.status, args.join(' '))
      assert.equal(a.stdout, b.stdout, args.join(' '))
    }
  })
})

describe('#69 R2 判定は 1 か所にまとまっている', () => {
  const read = rel => fs.readFileSync(path.join(KIT_ROOT, rel), 'utf8')
  const callers = ['sync/deploy.sh', 'sync/git-entry.sh', 'sync/init.sh', 'bin/sfk']

  it('#69 R2: 呼び出し元（deploy.sh・git-entry.sh・init.sh・bin/sfk）は git ls-files を直接呼ばず、sfk_git_tracked を使う', () => {
    for (const f of callers) {
      const s = read(f)
      assert.doesNotMatch(s, /ls-files/, `${f} に git ls-files が残っていないこと`)
      assert.match(s, /git-tracked\.sh/, `${f} が git-tracked.sh を読み込むこと`)
      assert.match(s, /sfk_git_tracked /, `${f} が sfk_git_tracked を呼ぶこと`)
    }
  })

  it('#69 R2: upgrade-templates.mjs も git ls-files を直接呼ばず、同じ git-tracked.sh を使う', () => {
    const s = read('scripts/upgrade-templates.mjs')
    assert.doesNotMatch(s, /ls-files/)
    assert.match(s, /git-tracked\.sh/)
  })

  it('#69 R2: sync/git-tracked.sh に実行権限がある', () => {
    fs.accessSync(LIB, fs.constants.X_OK)
  })
})

describe('#69 R2 upgrade-templates の判定も sfk_git_tracked と同じ', { concurrency: 2 }, () => {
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

  it('#69 R2: .worktreeinclude を追跡していなければ .gitignore に足す', async () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n')
    assert.equal(await gitignorePlanned(repo), true)
  })
})
