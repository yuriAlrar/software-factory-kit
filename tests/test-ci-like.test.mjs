// #87 R2 手元で CI に近い条件で流す手段（scripts/test-ci-like.mjs）。
// 「作者をグローバル設定に頼る」「置き場のディレクトリごと PATH から外してコマンドを隠す」形のテストが、
// この手段で落ちることを、小さな一時スクリプトを流させて確かめる。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

const RUNNER = path.resolve(import.meta.dirname, '../scripts/test-ci-like.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk87-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** 一時スクリプトを書いてランナーから node で流す */
function runCiLike(name, body, parentEnv = {}) {
  const file = path.join(tmp, name)
  fs.writeFileSync(file, body)
  const env = { ...process.env, ...parentEnv }
  return spawnSync(process.execPath, [RUNNER, '--', 'node', file], { cwd: tmp, env, encoding: 'utf8', timeout: 60000 })
}

// 一時リポジトリで空のコミットを作る。setup で作者の決め方を変える
const commitScript = (setup) => `
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk87-repo-'))
const env = { ...process.env }
const git = (...a) => execFileSync('git', a, { cwd: repo, env, stdio: 'pipe' })
try {
  git('init', '-q')
  ${setup}
  git('commit', '-q', '--allow-empty', '-m', 'x')
} finally {
  fs.rmSync(repo, { recursive: true, force: true })
}
`

describe('#87 R2 作者をグローバル設定に頼るテストを落とす', () => {
  it('作者を決めずにコミットする形は落ちる（グローバル設定・推測に頼る）', () => {
    const r = runCiLike('global-author.mjs', commitScript(''))
    assert.notEqual(r.status, 0, r.stderr)
  })

  it('親から GIT_CONFIG_GLOBAL で作者を渡す形は落ちる', () => {
    const cfg = path.join(tmp, 'parent.gitconfig')
    fs.writeFileSync(cfg, '[user]\n\tname = t\n\temail = t@example.com\n')
    const r = runCiLike('parent-config.mjs', commitScript(''), { GIT_CONFIG_GLOBAL: cfg })
    assert.notEqual(r.status, 0, r.stderr)
  })

  it('一時リポジトリのローカル設定で作者を決める形は通る', () => {
    const r = runCiLike('local-author.mjs', commitScript(
      "git('config', '--local', 'user.name', 't'); git('config', '--local', 'user.email', 't@example.com')",
    ))
    assert.equal(r.status, 0, r.stderr)
  })

  it('GIT_AUTHOR_*・GIT_COMMITTER_* で作者を決める形は通る', () => {
    const r = runCiLike('env-author.mjs', commitScript(
      "Object.assign(env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })",
    ))
    assert.equal(r.status, 0, r.stderr)
  })
})

// git を隠したうえで bash を呼ぶ。hide で PATH の作り方を変える
const hideScript = (hide) => `
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const dirs = process.env.PATH.split(path.delimiter)
const which = (n) => dirs.map((d) => path.join(d, n)).find((p) => fs.existsSync(p))
${hide}
const git = spawnSync('git', ['--version'], { env: { ...process.env, PATH } })
if (!git.error) { console.error('git が隠れていない'); process.exit(3) }
const bash = spawnSync('bash', ['-c', 'true'], { env: { ...process.env, PATH } })
if (bash.error || bash.status !== 0) { console.error('bash が見つからない'); process.exit(4) }
`

describe('#87 R2 置き場のディレクトリごと PATH から外すテストを落とす', () => {
  it('隠すコマンドの置き場を PATH から外す形は落ちる（bash も消える）', () => {
    const r = runCiLike('drop-dir.mjs', hideScript(
      'const gitDir = path.dirname(which("git"))\nconst PATH = dirs.filter((d) => d !== gitDir).join(path.delimiter)',
    ))
    assert.equal(r.status, 4, r.stderr)
  })

  it('隠すコマンド以外をリンクした一時ディレクトリを使う形は通る', () => {
    const r = runCiLike('link-dir.mjs', hideScript(`
const PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk87-bin-'))
for (const d of dirs) for (const n of fs.readdirSync(d)) {
  if (n === 'git' || fs.existsSync(path.join(PATH, n))) continue
  fs.symlinkSync(path.join(d, n), path.join(PATH, n))
}`))
    assert.equal(r.status, 0, r.stderr)
  })
})

describe('#87 R2 条件と後始末', () => {
  it('HOME・XDG_CONFIG_HOME は一時ディレクトリ、GIT_CONFIG_NOSYSTEM=1、親の GIT_*・SFK_* は渡さず、終われば消す', () => {
    const r = runCiLike('env.mjs', `
import fs from 'node:fs'
const e = process.env
console.log(JSON.stringify({ HOME: e.HOME, XDG: e.XDG_CONFIG_HOME, NOSYS: e.GIT_CONFIG_NOSYSTEM,
  leaked: Object.keys(e).filter((k) => /^(GIT_DIR|GIT_AUTHOR_NAME|SFK_)/.test(k)),
  homeFiles: fs.readdirSync(e.HOME).sort() }))
process.exit(7)
`, { GIT_DIR: '/nonexistent', GIT_AUTHOR_NAME: 'leak', SFK_OFFLINE: '1', HOME: os.homedir() })
    assert.equal(r.status, 7, r.stderr) // 子の終了コードを返す
    const got = JSON.parse(r.stdout.trim().split('\n').pop())
    assert.notEqual(got.HOME, os.homedir())
    assert.ok(got.XDG.startsWith(got.HOME))
    assert.equal(got.NOSYS, '1')
    assert.deepEqual(got.leaked, [])
    assert.deepEqual(got.homeFiles, ['.config', '.gitconfig'])
    assert.equal(fs.existsSync(got.HOME), false)
  })
})
