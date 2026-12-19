// #33 R1: python プリセットの test・preCommitTest は .venv の Python を優先し、無ければ python3。
//         どちらも使えなければ作り方を示して 0 以外で止まる。候補は「pytest を import できるか」で選ぶ（issue のコメント）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { KIT_ROOT, cleanupTempDirs, git, initRepo, isolatedEnv, makeTempDir, touch } from './helpers/preset-init.mjs'
import { pathWithoutPython, writeFakePython } from './helpers/python-path.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

const SCRIPT = path.join(KIT_ROOT, 'scripts', 'python-preset.sh')
const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/presets/python.json'), 'utf8'))

function setup() {
  const base = makeTempDir(tempDirs, 'sfk-py-r1-')
  const home = path.join(base, 'home')
  const repo = path.join(base, 'proj')
  const extra = path.join(base, 'extra-bin')
  fs.mkdirSync(home)
  fs.mkdirSync(repo)
  fs.mkdirSync(extra)
  const env = isolatedEnv(home)
  env.PATH = pathWithoutPython(path.join(base, 'bin'), [extra])
  initRepo(repo, env)
  return { base, repo, extra, env }
}

const run = (cwd, env, args) => spawnSync('bash', [SCRIPT, ...args], { cwd, env, encoding: 'utf8', timeout: 30000 })

describe('#33 R1 python プリセットのテストコマンド', () => {
  it('test・preCommitTest は python-preset.sh の pytest を使う（python を直接呼ばない）', () => {
    for (const key of ['test', 'preCommitTest']) {
      assert.match(preset.commands[key], /^bash \.sfk\/kit\/scripts\/python-preset\.sh pytest\b/)
      assert.doesNotMatch(preset.commands[key], /^python /)
    }
  })

  it('.venv/bin/python が pytest を import できれば、それで pytest を流す（引数を渡す）', () => {
    const { repo, extra, env } = setup()
    writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: true })
    writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
    const r = run(repo, env, ['pytest', '-p', 'no:cacheprovider', '-q'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), `RAN ${path.join(repo, '.venv/bin/python')} -p no:cacheprovider -q`)
  })

  it('.venv が無ければ python3 を使う', () => {
    const { repo, extra, env } = setup()
    writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
    const r = run(repo, env, ['pytest', '-q'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), `RAN ${path.join(extra, 'python3')} -q`)
  })

  it('中身が空の .venv（pytest を import できない）は飛ばして python3 を使う', () => {
    const { repo, extra, env } = setup()
    writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: false })
    writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
    const r = run(repo, env, ['pytest'])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, new RegExp(`^RAN ${path.join(extra, 'python3')}`))
  })

  it('サブディレクトリから流してもルートの .venv を使う', () => {
    const { repo, env } = setup()
    writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: true })
    touch(repo, 'pkg/sub/')
    const r = run(path.join(repo, 'pkg/sub'), env, ['pytest'])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /\.venv\/bin\/python/)
  })

  it('git worktree で worktree に .venv が無ければ、メインのチェックアウトの .venv を使う', () => {
    const { base, repo, env } = setup()
    touch(repo, 'README')
    git(repo, ['add', 'README'], env)
    git(repo, ['commit', '-q', '-m', 'init'], env)
    writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: true })
    const wt = path.join(base, 'wt')
    git(repo, ['worktree', 'add', '-q', '-b', 'feature/issue1', wt], env)
    const r = run(wt, env, ['pytest'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), `RAN ${path.join(repo, '.venv/bin/python')}`)
  })

  describe('上位と下位の候補が両方使えるときの順番', () => {
    function worktreeSetup() {
      const ctx = setup()
      touch(ctx.repo, 'README')
      git(ctx.repo, ['add', 'README'], ctx.env)
      git(ctx.repo, ['commit', '-q', '-m', 'init'], ctx.env)
      const wt = path.join(ctx.base, 'wt')
      git(ctx.repo, ['worktree', 'add', '-q', '-b', 'feature/issue1', wt], ctx.env)
      return { ...ctx, wt }
    }

    it('worktree 自身の .venv が、親の .venv より先に選ばれる', () => {
      const { repo, wt, extra, env } = worktreeSetup()
      writeFakePython(path.join(wt, '.venv/bin/python'), { hasPytest: true })
      writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: true })
      writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
      const r = run(wt, env, ['pytest'])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.trim(), `RAN ${path.join(wt, '.venv/bin/python')}`)
    })

    it('親の .venv が python3 より先に選ばれる', () => {
      const { repo, wt, extra, env } = worktreeSetup()
      writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: true })
      writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
      writeFakePython(path.join(extra, 'python'), { hasPytest: true })
      const r = run(wt, env, ['pytest'])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.trim(), `RAN ${path.join(repo, '.venv/bin/python')}`)
    })

    it('python3 が python より先に選ばれる', () => {
      const { repo, extra, env } = setup()
      writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
      writeFakePython(path.join(extra, 'python'), { hasPytest: true })
      const r = run(repo, env, ['pytest'])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.trim(), `RAN ${path.join(extra, 'python3')}`)
    })

    it('python3 が無いときは python が選ばれる', () => {
      const { repo, extra, env } = setup()
      writeFakePython(path.join(extra, 'python'), { hasPytest: true })
      const r = run(repo, env, ['pytest'])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.trim(), `RAN ${path.join(extra, 'python')}`)
    })
  })

  it('bare リポジトリから作った worktree では、親の .venv を探さない（bare は親のチェックアウトにしない）', () => {
    const { base, repo, extra, env } = setup()
    touch(repo, 'README')
    git(repo, ['add', 'README'], env)
    git(repo, ['commit', '-q', '-m', 'init'], env)
    const bare = path.join(base, 'bare.git')
    git(base, ['clone', '-q', '--bare', repo, bare], env)
    const wt = path.join(base, 'wt-bare')
    git(bare, ['worktree', 'add', '-q', wt, 'main'], env)
    writeFakePython(path.join(extra, 'python3'), { hasPytest: true })
    const r = run(wt, env, ['pytest'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), `RAN ${path.join(extra, 'python3')}`)
  })

  it('どれも使えなければ、作り方を示して 0 以外で止まる', () => {
    const { repo, env } = setup()
    writeFakePython(path.join(repo, '.venv/bin/python'), { hasPytest: false })
    const r = run(repo, env, ['pytest'])
    assert.notEqual(r.status, 0)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /pytest を import できる Python が見つからない/)
    assert.match(r.stderr, /\.venv\/bin\/python: 在るが pytest を import できない/)
    assert.match(r.stderr, /python3: PATH に無い/)
    assert.match(r.stderr, /python3 が PATH にありません/)
    assert.match(r.stderr, /python3 -m venv \.venv && \.venv\/bin\/pip install pytest/)
  })

  it('requirements.txt があれば、作り方にそれを使う', () => {
    const { repo, env } = setup()
    touch(repo, 'requirements.txt')
    const r = run(repo, env, ['pytest'])
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /python3 -m venv \.venv && \.venv\/bin\/pip install -r requirements\.txt pytest/)
  })

  it('pyproject.toml だけがあれば、作り方は pip install -e .', () => {
    const { repo, env } = setup()
    touch(repo, 'pyproject.toml')
    const r = run(repo, env, ['pytest'])
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /python3 -m venv \.venv && \.venv\/bin\/pip install -e \. pytest/)
  })
})
