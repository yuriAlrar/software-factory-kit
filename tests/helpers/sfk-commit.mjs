// #62 R3〜R6: sfk commit を一時プロジェクトで実際に動かすための準備。
// 期待値は issue #62 の本文だけから決めている。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { KIT_ROOT, STRIP, TMP_BASE, cleanupTmp, mkTmp } from './commit-guard.mjs'

export { KIT_ROOT, cleanupTmp, mkTmp }

export const REAL_GIT = (() => {
  for (const d of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const f = path.join(d, 'git')
    try {
      fs.accessSync(f, fs.constants.X_OK)
      if (fs.statSync(f).isFile()) return f
    } catch { /* 次の候補へ */ }
  }
  throw new Error('git が PATH から見つからない（テストには本物の git が要る）')
})()

/** 親の環境から GIT_*・SFK_*・CLAUDE_*・GH_* を外した基本の環境。HOME は一時ディレクトリ。 */
export function baseEnv(home, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v
  env.HOME = home
  env.GIT_TERMINAL_PROMPT = '0'
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete env[k]
    else env[k] = v
  }
  return env
}

export function git(cwd, args, extra = {}, home) {
  const r = spawnSync(REAL_GIT, args, { cwd, env: baseEnv(home ?? path.join(TMP_BASE, 'no-home-62'), extra), encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失敗: ${r.stderr}`)
  return r.stdout.trim()
}

// フックのスタブ。macOS は新しく作った実行ファイルの初回実行が遅い（約 0.4 秒）ので、
// プロセスで 1 回だけ作ってハードリンクで各プロジェクトに置く（中身はプロジェクトに依存しない）。
// 印の書き先は環境変数 T62_MARKS、印の名前は作業ツリーのルートのディレクトリ名（MAIN・WT）。
const HOOK_SRC = {
  'pre-commit': `#!/bin/sh
root=$(pwd -P)
echo "pre-commit:$(basename "$root")" >> "$T62_MARKS"
if [ -e "$root/FAIL_PRE" ]; then echo "pre-commit-failed-msg" >&2; echo "pre-commit-stdout-msg"; exit 1; fi
exit 0
`,
  'commit-msg': `#!/bin/sh
root=$(pwd -P)
echo "commit-msg:$(basename "$root"):$(head -1 "$1")" >> "$T62_MARKS"
if grep -q 'REJECT' "$1"; then echo "commit-msg-rejected-msg" >&2; exit 1; fi
exit 0
`,
}
const hookTpl = {}
function templateHook(name) {
  if (!hookTpl[name]) {
    const f = path.join(mkTmp('sfk62-hooktpl-'), name)
    fs.writeFileSync(f, HOOK_SRC[name], { mode: 0o755 })
    spawnSync(f, [], { env: { T62_MARKS: '/dev/null' }, cwd: TMP_BASE }) // 初回実行の遅さをここで払う
    hookTpl[name] = f
  }
  return hookTpl[name]
}

// git の包み（呼び出しを T62_LOG に記録して本物の git に渡す）。フックと同じ理由でハードリンクで配る
let shimTpl
function templateShim() {
  if (!shimTpl) {
    const f = path.join(mkTmp('sfk62-shimtpl-'), 'git')
    fs.writeFileSync(f, `#!/bin/sh
{ printf 'CWD=%s\\n' "$(pwd -P)"; for a in "$@"; do printf 'ARG=%s\\n' "$a"; done; env | sed -n 's/^\\(GIT_[A-Za-z0-9_]*\\)=.*/ENV=\\1/p'; printf 'END\\n'; } >> "$T62_LOG"
exec ${JSON.stringify(REAL_GIT)} "$@"
`, { mode: 0o755 })
    spawnSync(f, ['--version'], { env: { T62_LOG: '/dev/null' }, cwd: TMP_BASE })
    shimTpl = f
  }
  return shimTpl
}

/** .sfk/.githooks/<name> を置く（共有のスタブへのハードリンク）。権限を変えるテストは ownHook で自分用の写しにする */
export function writeHook(root, name) {
  const dir = path.join(root, '.sfk/.githooks')
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, name)
  fs.rmSync(f, { force: true })
  fs.linkSync(templateHook(name), f)
  return f
}

/** ハードリンクを、自分だけの写し（別の inode）に置き換える。chmod するテストはこれを先に呼ぶ */
export function ownHook(root, name, mode = 0o755) {
  const f = path.join(root, '.sfk/.githooks', name)
  const body = fs.readFileSync(f)
  fs.rmSync(f)
  fs.writeFileSync(f, body, { mode })
  fs.chmodSync(f, mode)
  return f
}

/**
 * プロジェクト（git リポジトリ。導入先と同じ .sfk/sfk のスタブと .sfk/kit を持つ）を作る。
 * 戻り値: { root, home, marks, shimLog, shimDir, tag }
 */
export function mkProject({ hooks = true, tag = 'MAIN', branch = 'main' } = {}) {
  const base = mkTmp('sfk62-proj-')
  const root = path.join(base, 'MAIN')
  const home = path.join(base, 'home')
  const aux = path.join(base, 'aux')
  fs.mkdirSync(root)
  fs.mkdirSync(home)
  fs.mkdirSync(aux)
  const marks = path.join(aux, 'marks.log')
  fs.writeFileSync(marks, '')
  const shimLog = path.join(aux, 'git-calls.log')
  fs.writeFileSync(shimLog, '')
  const shimDir = path.join(aux, 'shim')
  fs.mkdirSync(shimDir)
  fs.linkSync(templateShim(), path.join(shimDir, 'git'))
  const proj = { root, home, marks, shimLog, shimDir, tag, aux, base }

  git(root, ['init', '-q', '-b', branch], {}, home)
  git(root, ['config', 'user.email', 'test@example.com'], {}, home)
  git(root, ['config', 'user.name', 'Test'], {}, home)
  installSfk(root)
  fs.writeFileSync(path.join(root, '.gitignore'), '.sfk/\nFAIL_PRE\n')
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n')
  git(root, ['add', '-A'], {}, home)
  git(root, ['-c', ['core', 'hooksPath'].join('.') + '=/dev/null', 'commit', '-q', '-m', 'init'], {}, home)
  if (hooks) {
    writeHook(root, 'pre-commit')
    writeHook(root, 'commit-msg')
  }
  return proj
}

/** 導入先と同じ形: .sfk/sfk（スタブ）と .sfk/kit（このリポジトリへ）を置く */
export function installSfk(root) {
  fs.mkdirSync(path.join(root, '.sfk'), { recursive: true })
  fs.copyFileSync(path.join(KIT_ROOT, 'templates/sfk/sfk'), path.join(root, '.sfk/sfk'))
  fs.chmodSync(path.join(root, '.sfk/sfk'), 0o755)
  const kit = path.join(root, '.sfk/kit')
  if (!fs.existsSync(kit)) fs.symlinkSync(KIT_ROOT, kit)
}

/** 作業ツリーに変更を作ってステージする */
export function stage(proj, name = 'w.txt', content = `w ${Math.random()}\n`, root = proj.root) {
  fs.writeFileSync(path.join(root, name), content)
  git(root, ['add', name], {}, proj.home)
}

export function writeMsg(dir, name, content) {
  const f = path.join(dir, name)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, content)
  return f
}

/**
 * sfk commit を流す。
 * cwd: 流すディレクトリ（既定はプロジェクトのルート）
 * sfkRoot: どの .sfk/sfk を流すか（既定は proj.root。worktree は wt のルートを渡す）
 * envExtra: 追加の環境変数（null で外す）。shim: false なら git の包みを使わない。
 */
export function runCommit(proj, args, { cwd, sfkRoot, envExtra = {}, shim = true, timeout = 60000 } = {}) {
  const root = sfkRoot ?? proj.root
  const env = baseEnv(proj.home, { T62_MARKS: proj.marks, T62_LOG: proj.shimLog, ...envExtra })
  if (shim) env.PATH = `${proj.shimDir}:${env.PATH}`
  const r = spawnSync('bash', [path.join(root, '.sfk/sfk'), 'commit', ...args], {
    cwd: cwd ?? root,
    env,
    encoding: 'utf8',
    timeout,
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, signal: r.signal }
}

export const headOf = (proj, root = proj.root) => git(root, ['rev-parse', 'HEAD'], {}, proj.home)
export const countOf = (proj, root = proj.root, ref = 'HEAD') => Number(git(root, ['rev-list', '--count', ref], {}, proj.home))
export const marksOf = proj => fs.readFileSync(proj.marks, 'utf8').split('\n').filter(Boolean)

/** 包みに記録された git の呼び出し: [{ cwd, args: [...] }] */
export function gitCalls(proj) {
  const calls = []
  let cur = null
  for (const line of fs.readFileSync(proj.shimLog, 'utf8').split('\n')) {
    if (line.startsWith('CWD=')) cur = { cwd: line.slice(4), args: [], env: [] }
    else if (line.startsWith('ARG=')) cur.args.push(line.slice(4))
    else if (line.startsWith('ENV=') && cur) cur.env.push(line.slice(4))
    else if (line === 'END' && cur) { calls.push(cur); cur = null }
  }
  return calls
}
/** commit を実行しに行った git の呼び出し */
export const commitCalls = proj => gitCalls(proj).filter(c => c.args.includes('commit'))

/** 拒否の共通の確認（R3・R4）: 終了コード 2、コミット無し、git で commit を流していない、フックの印が無い */
export function assertRejected(assert, proj, r, before, { root } = {}) {
  assert.equal(r.status, 2, `終了コードが 2 でない: ${r.status}\n${r.stderr}`)
  assert.equal(headOf(proj, root), before, 'HEAD が動いた（コミットが作られた）')
  assert.deepEqual(commitCalls(proj), [], 'git commit が呼ばれた')
  assert.deepEqual(marksOf(proj), [], 'フックが動いた')
  assert.notEqual(r.stderr.trim(), '', '標準エラーに理由が無い')
}
