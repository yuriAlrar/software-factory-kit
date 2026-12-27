// #33 R2: python プリセットの lint は、変更した *.py だけを既定の対象にする。対象が無いときは成功で終える。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { KIT_ROOT, cleanupTempDirs, git, initRepo, isolatedEnv, makeTempDir, touch } from './helpers/preset-init.mjs'
import { pathWithoutPython, writeFakePython, writeFakeRuff } from './helpers/python-path.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

const SCRIPT = path.join(KIT_ROOT, 'scripts', 'python-preset.sh')
const preset = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'templates/sfk/presets/python.json'), 'utf8'))

function setup({ commit = true } = {}) {
  const base = makeTempDir(tempDirs, 'sfk-py-r2-')
  const home = path.join(base, 'home')
  const repo = path.join(base, 'proj')
  const extra = path.join(base, 'extra-bin')
  for (const d of [home, repo, extra]) fs.mkdirSync(d)
  const env = isolatedEnv(home)
  env.PATH = pathWithoutPython(path.join(base, 'bin'), [extra])
  initRepo(repo, env)
  fs.writeFileSync(path.join(repo, '.gitignore'), '.venv/\nignored.py\n')
  for (const f of ['a.py', 'c.py', 'd.py', 'pkg/e.py', 'notes.txt']) touch(repo, f)
  if (commit) {
    git(repo, ['add', '-A'], env)
    git(repo, ['commit', '-q', '-m', 'init'], env)
  }
  return { repo, extra, env }
}

const run = (cwd, env, args = []) => spawnSync('bash', [SCRIPT, 'ruff-changed', ...args], { cwd, env, encoding: 'utf8', timeout: 30000 })

describe('#33 R2 python プリセットの lint', () => {
  it('lint は python-preset.sh の ruff-changed を使う（全体にかけない）', () => {
    assert.equal(preset.commands.lint, 'bash .sfk/kit/scripts/python-preset.sh ruff-changed')
  })

  it('変更・追加・ステージした *.py だけを ruff check に渡す（消したもの・変えていないもの・*.py 以外・無視したものは渡さない）', () => {
    const { repo, env } = setup()
    writeFakeRuff(path.join(repo, '.venv/bin/ruff'))
    fs.writeFileSync(path.join(repo, 'a.py'), 'x = 1\n')
    fs.writeFileSync(path.join(repo, 'pkg/e.py'), 'y = 1\n')
    git(repo, ['add', 'pkg/e.py'], env)
    fs.rmSync(path.join(repo, 'd.py'))
    touch(repo, 'new dir/b.py')
    touch(repo, 'ignored.py')
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'changed\n')
    const r = run(repo, env)
    assert.equal(r.status, 0, r.stderr)
    const line = r.stdout.trim()
    assert.match(line, /^RUFF \[check\] \[--force-exclude\] \[--\] /)
    const files = [...line.slice(line.indexOf('[--] ') + 5).matchAll(/\[([^\]]*)\]/g)].map(m => m[1]).sort()
    assert.deepEqual(files, ['a.py', 'new dir/b.py', 'pkg/e.py'])
  })

  it('変更した *.py が無ければ ruff を呼ばずに 0 で終わる', () => {
    const { repo, env } = setup()
    writeFakeRuff(path.join(repo, '.venv/bin/ruff'))
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'changed\n')
    const r = run(repo, env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /変更した \*\.py が無い/)
  })

  it('ruff が無くても、変更した *.py が無ければ 0 で終わる', () => {
    const { repo, env } = setup()
    const r = run(repo, env)
    assert.equal(r.status, 0, r.stderr)
  })

  it('追加の引数は ruff check に渡す', () => {
    const { repo, extra, env } = setup()
    writeFakeRuff(path.join(extra, 'ruff'))
    fs.writeFileSync(path.join(repo, 'c.py'), 'z = 1\n')
    const r = run(repo, env, ['--fix'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'RUFF [check] [--force-exclude] [--fix] [--] [c.py]')
  })

  it('ruff が PATH に無く .venv にも無ければ、python -m ruff を使う', () => {
    const { repo, extra, env } = setup()
    writeFakePython(path.join(extra, 'python3'), { hasRuff: true })
    fs.writeFileSync(path.join(repo, 'c.py'), 'z = 1\n')
    const r = run(repo, env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'RUFF [check] [--force-exclude] [--] [c.py]')
  })

  it('ruff がどこにも無ければ、入れ方を示して 0 以外で止まる', () => {
    const { repo, env } = setup()
    fs.writeFileSync(path.join(repo, 'c.py'), 'z = 1\n')
    const r = run(repo, env)
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /ruff が見つからない/)
    assert.match(r.stderr, /\.venv\/bin\/pip install ruff/)
  })

  it('まだコミットが無いときは、追跡しているもの・追跡していないものの *.py を対象にする', () => {
    const { repo, env } = setup({ commit: false })
    writeFakeRuff(path.join(repo, '.venv/bin/ruff'))
    git(repo, ['add', 'a.py'], env)
    const r = run(repo, env)
    assert.equal(r.status, 0, r.stderr)
    const files = [...r.stdout.slice(r.stdout.indexOf('[--] ') + 5).matchAll(/\[([^\]]*)\]/g)].map(m => m[1]).sort()
    assert.deepEqual(files, ['a.py', 'c.py', 'd.py', 'pkg/e.py'])
  })

  it('親から GIT_LITERAL_PATHSPECS=1 を受け継いでも、変更した *.py を拾う', () => {
    const { repo, env } = setup()
    writeFakeRuff(path.join(repo, '.venv/bin/ruff'))
    fs.writeFileSync(path.join(repo, 'pkg/e.py'), 'y = 2\n')
    const r = run(repo, { ...env, GIT_LITERAL_PATHSPECS: '1' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'RUFF [check] [--force-exclude] [--] [pkg/e.py]')
  })
})
