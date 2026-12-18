// #56 sfk spec-changes に、未コミットの仕様書の変更も含めて一覧を出す指定（--worktree）を足す
// 期待値は issue #56 の本文（R1・R2・受け入れ条件）だけから決めている。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const SPECS = path.join(KIT_ROOT, 'scripts/policy/specs.mjs')
const TMP_BASE = fs.realpathSync(os.tmpdir())
const ENV_DIR = fs.mkdtempSync(path.join(TMP_BASE, 'sfk56-env-'))
const EMPTY_GLOBAL = path.join(ENV_DIR, 'gitconfig')
fs.writeFileSync(EMPTY_GLOBAL, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n')
after(() => fs.rmSync(ENV_DIR, { recursive: true, force: true }))

/** 親プロセスの GIT_*・SFK_*・CLAUDE_* を除いた環境 */
function env(root) {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) e[k] = v
  return { ...e, HOME: ENV_DIR, GIT_CONFIG_GLOBAL: EMPTY_GLOBAL, GIT_CONFIG_NOSYSTEM: '1', SFK_PROJECT_ROOT: root, SFK_OFFLINE: '1' }
}

let root
const git = (...args) => execFileSync('git', args, { cwd: root, env: env(root), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
const commit = msg => git('-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', msg)

function specChanges(...args) {
  const r = spawnSync('node', [SPECS, 'changes', '--base', 'main', ...args], { cwd: root, env: env(root), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

const itemLines = out => out.split('\n').filter(line => line.startsWith('- ')).sort()

beforeEach(() => {
  root = fs.mkdtempSync(path.join(ENV_DIR, 'repo-'))
  git('init', '-q', '-b', 'main')
  write('.sfk/config.json', JSON.stringify({ policy: { maintainedSpecs: ['core'] } }))
  write('docs/specs/core.md', '# core\n- R1\n- R2\n- R3\n')
  write('docs/specs/core/R1.md', '# R1 一つめ\n本文\n')
  write('docs/specs/core/R2.md', '# R2 二つめ\n本文\n')
  write('docs/specs/core/R3.md', '# R3 三つめ\n本文\n')
  git('add', '-A')
  commit('init')
  git('switch', '-q', '-c', 'feature/issue1')
})

describe('#56 R1 spec-changes --worktree は未コミットの仕様書の変更も一覧に出す', () => {
  it('#56 R1 コミットが無くても、未ステージの変更・ステージ済みの追加・追跡していない追加・削除を足す・変える・消すで出す', () => {
    write('docs/specs/core/R1.md', '# R1 一つめ（直した）\n本文\n') // 未ステージの変更
    write('docs/specs/core/R4.md', '# R4 四つめ\n本文\n')
    git('add', 'docs/specs/core/R4.md') // ステージ済みの追加
    write('docs/specs/core/R5.md', '# R5 五つめ\n本文\n') // 追跡していない追加
    fs.rmSync(path.join(root, 'docs/specs/core/R2.md')) // 未ステージの削除
    git('rm', '-q', 'docs/specs/core/R3.md') // ステージ済みの削除
    write('docs/specs/core.md', '# core\n- R1\n- R4\n- R5\n')

    const out = specChanges('--worktree')
    assert.match(out, /^## 仕様の変更点$/m)
    assert.deepEqual(itemLines(out), [
      '- 変える: core R1 一つめ（直した）',
      '- 消す: core R2 二つめ',
      '- 消す: core R3 三つめ',
      '- 目次・付属のファイル: core.md',
      '- 足す: core R4 四つめ',
      '- 足す: core R5 五つめ',
    ].sort())
  })

  it('#56 R1 コミット済みの変更と未コミットの変更を合わせて出す', () => {
    write('docs/specs/core/R4.md', '# R4 四つめ\n本文\n')
    git('add', '-A')
    commit('add R4')
    write('docs/specs/core/R1.md', '# R1 一つめ（直した）\n本文\n')

    assert.deepEqual(itemLines(specChanges('--worktree')), [
      '- 変える: core R1 一つめ（直した）',
      '- 足す: core R4 四つめ',
    ].sort())
  })

  it('#56 R1 保守する仕様書の外にある追跡していないファイル・無視したファイルは出さない', () => {
    write('.gitignore', 'docs/specs/core/R9.md\n')
    write('docs/specs/core/R9.md', '# R9 無視\n')
    write('docs/specs/other/R1.md', '# R1 対象外\n')
    write('src/a.js', 'x\n')
    const out = specChanges('--worktree')
    assert.equal(out, '')
  })

  it('#56 R1 変更が無ければ何も出さない', () => {
    assert.equal(specChanges('--worktree'), '')
  })
})

describe('#56 R1 既定の出力（コミット済みの差分）は変えない', () => {
  it('#56 R1 --worktree を付けないと、未コミットの変更は出さない', () => {
    write('docs/specs/core/R1.md', '# R1 一つめ（直した）\n本文\n')
    write('docs/specs/core/R5.md', '# R5 五つめ\n本文\n')
    git('add', 'docs/specs/core/R5.md')
    assert.equal(specChanges(), '')
  })

  it('#56 R1 --worktree を付けないと、コミット済みの差分だけを、コミットした時点の見出しで出す', () => {
    write('docs/specs/core/R4.md', '# R4 四つめ\n本文\n')
    git('rm', '-q', 'docs/specs/core/R2.md')
    git('add', '-A')
    commit('add R4, remove R2')
    write('docs/specs/core/R4.md', '# R4 四つめ（未コミット）\n本文\n')
    write('docs/specs/core/R5.md', '# R5 五つめ\n本文\n')

    const out = specChanges()
    assert.match(out, /^## 仕様の変更点$/m)
    assert.deepEqual(itemLines(out), ['- 消す: core R2 二つめ', '- 足す: core R4 四つめ'].sort())
  })
})

describe('#56 R2 code-reviewer の手順はレビューの時点で使える指定を使う', () => {
  it('#56 R2 code-reviewer.md は spec-changes --worktree の一覧と issue を突き合わせる手順になっている', () => {
    const text = fs.readFileSync(path.join(KIT_ROOT, 'harness/agents/code-reviewer.md'), 'utf8')
    const lines = text.split('\n')
    const start = lines.findIndex(l => l.includes('保守する仕様書の変更」が合っているか'))
    assert.ok(start >= 0, '保守する仕様書の突き合わせの項目がある')
    // 項目の本文と、その子の箇条書き（字下げした行）
    const block = [lines[start], ...lines.slice(start + 1).filter((l, i, all) => all.slice(0, i + 1).every(x => /^\s+\S/.test(x)))].join('\n')
    assert.match(block, /\.sfk\/sfk spec-changes --worktree/)
  })
})
