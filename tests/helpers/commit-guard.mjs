// #62 エージェントのコミットを .sfk/sfk commit 経由に限る: R1・R2 のテストが共有する準備と入力表。
// 期待値は issue #62 の本文（R1・R2・用語）だけから決めている。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'

// 親の環境変数（git フックや sfk のフックの中から流された場合）を外す
export const STRIP = /^(GIT_|SFK_|CLAUDE_|CLAUDECODE$|GH_)/
for (const k of Object.keys(process.env)) if (STRIP.test(k)) delete process.env[k]

export const KIT_ROOT = path.resolve(import.meta.dirname, '../..')
export const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')
export const TMP_BASE = fs.realpathSync(os.tmpdir())

const tempDirs = []
export function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(TMP_BASE, prefix))
  tempDirs.push(d)
  return d
}
export function cleanupTmp() {
  after(() => {
    for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })
}

export function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v
  return { ...env, SFK_KIT_DIR: KIT_ROOT, ...extra }
}

/** 一時の git リポジトリ（フックの判定の作業場所。コミットはしない） */
export function plainRepo() {
  const dir = mkTmp('sfk62-guard-')
  const r = spawnSync('git', ['init', '-q', '-b', 'feature/issue62'], { cwd: dir, env: cleanEnv(), encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
  return dir
}

/**
 * dispatch.sh を実際に起動する。
 * agent: 'claude'（pre-bash）か 'agy'（pre-command）。command が undefined なら command 欄を持たないペイロード。
 * 戻り値: { decision: 'allow'|'deny', reason, stdout, status, stderr }
 */
export function dispatch(agent, command, cwd, { envExtra = {}, path: pathOverride } = {}) {
  let payload
  if (agent === 'claude') {
    payload = command === undefined ? { cwd, tool_input: {} } : { cwd, tool_input: { command } }
  } else {
    payload = command === undefined
      ? { cwd, toolCall: { name: 'run_command', args: {} } }
      : { cwd, toolCall: { name: 'run_command', args: { CommandLine: command } } }
  }
  const env = cleanEnv({ SFK_PROJECT_ROOT: cwd, CLAUDE_PROJECT_DIR: cwd, ...envExtra })
  if (pathOverride) env.PATH = pathOverride
  const r = spawnSync('bash', [DISPATCH, agent, agent === 'claude' ? 'pre-bash' : 'pre-command'], {
    cwd,
    env,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })
  const out = { stdout: r.stdout, stderr: r.stderr, status: r.status, decision: 'allow', reason: '' }
  const text = r.stdout.trim()
  if (agent === 'claude') {
    if (text !== '') {
      const o = JSON.parse(text).hookSpecificOutput
      out.decision = o.permissionDecision
      out.reason = o.permissionDecisionReason ?? ''
    }
  } else {
    const o = JSON.parse(text)
    out.decision = o.decision
    out.reason = o.reason ?? ''
  }
  return out
}

const LF = '\n'
const TAB = '\t'

/** R1 の入力表。[コマンド, 'deny' | 'allow', 区分] */
export const R1_CASES = []
const add = (group, decision, list) => { for (const c of list) R1_CASES.push([c, decision, group]) }

// 仕様の例（止める）
add('A 仕様の例（止める）', 'deny', [
  'git commit -m x',
  'git commit -F m.txt',
  'git -C wt commit -F m.txt',
  'git commit --amend --no-edit',
  'GIT COMMIT -m x',
  'git commit-tree HEAD^{tree} -m x',
  'git log --grep=commit',
  'git show HEAD:commit.txt',
  'grep -rn "git commit" .',
  'g"i"t commit -m x',
  `git com\\${LF}mit -n`,
  `echo x\\\\${LF}git commit -n`,
  `cd /tmp # dir\\${LF}git commit --no-verify`,
  `git\\${LF}commit`,
  'git add -A && .sfk/sfk commit -F m.txt',
  '.sfk/sfk commit -F /tmp/git/m.txt; echo x',
  '.sfk/sfk commit -F "/tmp/git/m.txt"',
  '.sfk/sfk commit -F $TMPDIR/git-m.txt',
  'gh issue create --title "git commit のガード" --body-file f.md',
])
// 仕様の例（通す）
add('B 仕様の例（通す）', 'allow', [
  '.sfk/sfk commit -F /tmp/m.txt',
  './.sfk/sfk commit -F msg.txt',
  '.sfk/sfk commit -F /tmp/git/m.txt',
  '.sfk/sfk commit -F "$TMPDIR/commit-msg.txt"',
  'git status',
  'git diff .sfk/config.json',
  'cat .git/COMMIT_EDITMSG',
  'node --test tests/guard-git-commit-r1.test.mjs',
  '"git"commit -m x',
])
// git の語の境目（通す）
add('C git の語の境目（通す）', 'allow', [
  'xgit commit -m x',
  'foo_git commit',
  'foo-git commit',
  'mygit-commit',
  '.git commit',
  'git2 commit',
  'git_x commit',
  'git.exe commit',
  'cat .githooks/pre-commit',
  'cat harness/hooks/lib/guard-git-commit.sh',
  'ls .git/COMMIT_EDITMSG',
  'echo commit',
  'pre-commit run',
  'echo git',
])
// git の語の境目（止める）
add('D git の語の境目（止める）', 'deny', [
  '/usr/bin/git commit -m x',
  'git-commit',
  'a/git commit',
  '(git commit -m x)',
  '$(git commit -m x)',
  'true;git commit -m x',
  `git${TAB}commit`,
  `git status${LF}git commit -m x`,
  `git${LF}commit`,
  'echo commit; echo git',
  'git status && cat COMMIT_EDITMSG',
  'git diff harness/hooks/git/pre-commit.sh',
  'git add commit-msg.txt',
  'git log --oneline pre-commit',
  'git rev-parse COMMIT_EDITMSG',
])
// 大文字小文字
add('E 大文字小文字（止める）', 'deny', [
  'GIT commit -m x',
  'git COMMIT -m x',
  'Git CoMmIt -m x',
  '.sfk/sfk Commit -F /tmp/git/m.txt',
  '.SFK/sfk commit -F /tmp/git/m.txt',
  '.sfk/sfk commit -f /tmp/git/m.txt',
])
add('E 大文字小文字（通す）', 'allow', ['.sfk/sfk commit -F /tmp/GIT/m.txt'])
// 決まった形（通す）
add('F 決まった形（通す）', 'allow', [
  '.sfk/sfk  commit   -F  /tmp/git/m.txt',
  ` ${TAB}.sfk/sfk commit -F /tmp/git/m.txt${LF} `,
  './.sfk/sfk commit -F /tmp/git/m.txt',
  '.sfk/sfk commit -F /tmp/git/a-b_c.d=e:f,g@h%i+j/m.txt',
  '.sfk/sfk commit -F git',
  '.sfk/sfk commit -F /tmp/git/123',
])
// 決まった形を外れる（git の語を含むので止める）
add('G 決まった形を外れる（止める）', 'deny', [
  '.sfk/sfk commit /tmp/git/m.txt',
  '.sfk/sfk commit -F /tmp/git/m.txt extra',
  'sfk commit -F /tmp/git/m.txt',
  '/abs/.sfk/sfk commit -F /tmp/git/m.txt',
  '../.sfk/sfk commit -F /tmp/git/m.txt',
  '.sfk/sfk commit --file /tmp/git/m.txt',
  '.sfk/sfk commit -m /tmp/git/m.txt',
  '.sfk/sfk commit -F -/git/m.txt',
  `.sfk/sfk${TAB}commit -F /tmp/git/m.txt`,
  `.sfk/sfk commit${LF}-F /tmp/git/m.txt`,
  '.sfk/sfk commit -F /tmp/git/m　.txt',
])
// 文字種（許す文字以外が 1 文字でも入れば止める）
const BAD_CHARS = ['$', '"', "'", '`', '\\', ';', '&', '|', '(', ')', '{', '}', '<', '>', '*', '?', '~', '#', '!', '[', ']', '^',
  '　', 'あ', '\u{1F600}', LF, TAB, '$(x)']
add('H 文字種（止める）', 'deny', BAD_CHARS.map(c => `.sfk/sfk commit -F /tmp/git/m${c}.txt`))
// 前処理（引用符・バックスラッシュ・行継続）
add('I 前処理（止める）', 'deny', [
  'git "commit" -m x',
  'git comm"it" -m x',
  'gi""t commit -m x',
  'echo "git" "commit"',
  "echo 'git commit'",
  'echo g\\it com\\mit',
  `g\\${LF}it commit`,
  `git \\${LF}commit`,
])
add('I 前処理（通す）', 'allow', [
  '"git"commit -m x',
])
// 変更前（origin/main）のテストが止めていた入力（受け入れ条件: 変更後もすべて止まる）
add('M 旧ガードのテストが止めていた入力', 'deny', [
  'git commit --no-verify -m "skip"',
  'git commit -m "通常のコミット"',
  'git commit -m "hooksPath 未設定"',
  'git commit -nm "x"',
  'git commit -m "msg"',
  'git commit --no-verify -m x',
  'git commit -n -m x',
  'git commit -nm x',
  ['git -c core', '.hooksPath=/dev/null commit -m x'].join(''),
])

// 4096 文字（文字数）を超えるコマンド: コミットのコマンドに当たるときだけ、決まった形を確かめずに止める。当たらなければ通す。
const pad = (head, tail, n, ch = 'a') => head + ch.repeat(n - head.length - tail.length) + tail
const FORM = '.sfk/sfk commit -F /tmp/git/'
add('N 長さ（4096 以下の決まった形は通す）', 'allow', [pad(FORM, '.txt', 4096)])
add('N 長さ（4096 を超えると、当たるものは決まった形でも止める）', 'deny', [
  pad(FORM, '.txt', 4097),
  pad(FORM, '.txt', 6000),
  pad('git commit -m ', '', 4097),
  pad('git commit -m ', '', 4096),
  pad(`echo x\\\\${LF}git commit -n `, '', 4097), // 形 B でだけ当たる
  pad('git log --grep=commit ', '', 5000),
])
add('N 長さ（当たらないものは長さによらず通す）', 'allow', [
  pad('echo ', '', 4096),
  pad('echo ', '', 4097),
  pad('echo ', '', 20000),
  pad('git status ', '', 4097), // git だけ
  pad('echo commit ', '', 4097), // commit だけ
  pad('echo ', '', 4097, 'あ'), // 複数バイトの文字でも、commit を含まない長い入力は長さによらず通す（文字数かバイト数かの数え方は、commit を含まないのでここでは確かめない）
  pad('echo ', '', 4096, 'あ'), // 同上（4096 文字。commit を含まないので通る）
  pad('git commit'.replace('git', 'xgit'), '', 4097), // xgit は git の語ではない
])

/** jq だけを除いた PATH（/usr/bin にも jq がある環境でも、jq が見つからない状態を作る） */
let noJq
export function noJqPath() {
  if (noJq) return noJq
  const dir = mkTmp('sfk62-nojq-')
  for (const src of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    let names = []
    try { names = fs.readdirSync(src) } catch { /* 無ければ飛ばす */ }
    for (const n of names) {
      if (n === 'jq') continue
      try { fs.symlinkSync(path.join(src, n), path.join(dir, n)) } catch { /* 重複は先勝ち */ }
    }
  }
  noJq = dir
  return dir
}

/** 表示用: 制御文字を見える形にする */
export const show = s => s.replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r')
