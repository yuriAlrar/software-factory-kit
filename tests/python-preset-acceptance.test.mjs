// #33 受け入れ条件: python が PATH に無い環境の PJ に python プリセットで init してコミットすると、何をすればよいかが表示される
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { cleanupTempDirs, git, initRepo, isolatedEnv, makeTempDir, runInit, touch } from './helpers/preset-init.mjs'
import { pathWithoutPython } from './helpers/python-path.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

describe('#33 受け入れ条件', () => {
  it('python が PATH に無い PJ に init してコミットすると、仮想環境の作り方が表示されてコミットが止まる', () => {
    const base = makeTempDir(tempDirs, 'sfk-py-acc-')
    const home = path.join(base, 'home')
    const repo = path.join(base, 'proj')
    fs.mkdirSync(home)
    fs.mkdirSync(repo)
    const env = isolatedEnv(home)
    env.PATH = pathWithoutPython(path.join(base, 'bin'))
    assert.notEqual(spawnSync('sh', ['-c', 'command -v python || command -v python3'], { env }).status, 0, '前提: python・python3 が PATH に無い')

    initRepo(repo, env)
    touch(repo, 'pyproject.toml')
    touch(repo, 'requirements.txt')
    touch(repo, 'tests/test_a.py')
    const init = runInit(repo, 'python', env, { skipSync: false })
    assert.equal(init.status, 0, init.stderr)

    git(repo, ['switch', '-q', '-c', 'feature/issue1'], env)
    git(repo, ['add', '-A'], env)
    const r = spawnSync('git', ['commit', '-m', 'sfk を入れる\n\nNo-Issue: test'], { cwd: repo, env, encoding: 'utf8', timeout: 120000 })
    assert.notEqual(r.status, 0, 'コミットが止まること')
    assert.match(r.stderr, /コミットを止めました/)
    assert.match(r.stderr, /pytest を import できる Python が見つからない/)
    assert.match(r.stderr, /python3 が PATH にありません/)
    assert.match(r.stderr, /python3 -m venv \.venv && \.venv\/bin\/pip install -r requirements\.txt pytest/)
  })
})
