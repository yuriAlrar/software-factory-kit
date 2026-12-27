import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

// #63: gh pr create の --body-file / -F のパスにある $VAR / ${VAR} / ~ を展開して本文を読み、
// 読めないときは「本文のファイルを読めない」と理由を出して止める（フックの結合テスト）

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')

const tempDirs = []
after(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
})

function tempDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(GIT_|SFK_|CLAUDE_|CLAUDECODE$)/.test(k)) env[k] = v
  }
  return { ...env, SFK_KIT_DIR: KIT_ROOT, ...extra }
}

function makeRepo(branch) {
  const dir = tempDir('sfk-prepr-repo-')
  const env = cleanEnv()
  for (const args of [
    ['init', '-b', branch],
    ['config', 'user.email', 'test@example.com'],
    ['config', 'user.name', 'Test'],
    ['config', 'core.hooksPath', '.githooks'],
  ]) execFileSync('git', args, { cwd: dir, env, stdio: 'pipe' })
  return dir
}

// 本文のファイルを置く場所（フックの環境の TMPDIR と HOME にする）
const repo = makeRepo('feature/issue63')
const tmp = tempDir('sfk-prepr-tmp-')
const home = tempDir('sfk-prepr-home-')
fs.writeFileSync(path.join(tmp, 'pr-body.md'), '## 概要\n\nissue: #63\nsfk: v0.2.0（0123456789ab）\n')
fs.writeFileSync(path.join(tmp, 'wrong-body.md'), '## 概要\n\nissue: #64\nsfk: v0.2.0（0123456789ab）\n')
fs.writeFileSync(path.join(home, 'pr-body.md'), 'issue: #63\nsfk: v0.2.0（0123456789ab）\n')
const hookEnv = { TMPDIR: tmp, HOME: home, SFK_TEST_BODY_DIR: tmp }

function claude(command) {
  const out = execFileSync('bash', [DISPATCH, 'claude', 'pre-bash'], {
    cwd: repo,
    env: cleanEnv({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo, ...hookEnv }),
    input: JSON.stringify({ tool_input: { command } }),
    encoding: 'utf8',
  })
  if (out.trim() === '') return { decision: 'allow', reason: '' }
  const h = JSON.parse(out).hookSpecificOutput
  return { decision: h.permissionDecision, reason: h.permissionDecisionReason || '' }
}

function agy(command) {
  const out = execFileSync('bash', [DISPATCH, 'agy', 'pre-command'], {
    cwd: repo,
    env: cleanEnv({ SFK_PROJECT_ROOT: repo, ...hookEnv }),
    input: JSON.stringify({ cwd: repo, toolCall: { args: { CommandLine: command } } }),
    encoding: 'utf8',
  })
  // AGY は厳密な protojson のみ
  const json = JSON.parse(out)
  return { decision: json.decision, reason: json.reason || '' }
}

const PR = 'gh pr create --title "t"'

describe('#63 R1: --body-file のパスの $VAR / ${VAR} / ~ を展開して本文を読む', () => {
  const allowCases = [
    `${PR} --body-file "$TMPDIR/pr-body.md"`,
    `${PR} --body-file "\${TMPDIR}/pr-body.md"`,
    `${PR} --body-file $TMPDIR/pr-body.md`,
    `${PR} --body-file=$TMPDIR/pr-body.md`,
    `${PR} -F "$TMPDIR/pr-body.md"`,
    `${PR} --body-file "$SFK_TEST_BODY_DIR/pr-body.md"`,
    `${PR} --body-file ~/pr-body.md`,
    `${PR} --body-file "${tmp}/pr-body.md"`,
    // 引用符の直後に文字が続く形（引用符を外して連結する）
    `${PR} --body-file "$TMPDIR"/pr-body.md`,
    `${PR} --body-file '${tmp}'/"pr-body.md"`,
  ]

  it('#63 R1: 展開した先の本文に issue: #N があれば、Claude Code の pre-bash が通す', () => {
    for (const c of allowCases) assert.deepEqual(claude(c), { decision: 'allow', reason: '' }, c)
  })

  it('#63 R1: 展開した先の本文に issue: #N があれば、AGY の pre-command が通す', () => {
    for (const c of allowCases) assert.equal(agy(c).decision, 'allow', c)
  })

  it('#63 R1: 展開した先の本文が別の issue を指していれば、「issue を指していない」で止める', () => {
    const c = `${PR} --body-file "$TMPDIR/wrong-body.md"`
    const res = claude(c)
    assert.equal(res.decision, 'deny')
    assert.match(res.reason, /issue #63 を指していません/)
    assert.doesNotMatch(res.reason, /読めません/)
  })

  it('#63 R1: --body-file を 2 回書いたときは gh と同じく後ろのファイルで判定する', () => {
    const later = claude(`${PR} --body-file "$TMPDIR/pr-body.md" --body-file "$TMPDIR/wrong-body.md"`)
    assert.equal(later.decision, 'deny')
    assert.match(later.reason, /issue #63 を指していません/)
    assert.equal(claude(`${PR} -F "$TMPDIR/wrong-body.md" --body-file=$TMPDIR/pr-body.md`).decision, 'allow')
  })

  it('#63 R1: 引用符の中の本文にある --body-file・-F の語は、オプションとして読まない', () => {
    const cases = [
      `${PR} --body "issue: #63 --body-file の扱いを直す\nsfk: v0.2.0（0123456789ab）"`,
      `${PR} --body 'issue: #63 -F x と --body-file=y\nsfk: v0.2.0（0123456789ab）'`,
      `${PR} --body "$(cat <<'EOF'\nissue: #63\nsfk: v0.2.0（0123456789ab）\ngrep -F でも拾う\n--body-file も書ける\nEOF\n)"`,
      `${PR} -t "-F は使わない" --body "issue: #63\nsfk: v0.2.0（0123456789ab）"`,
    ]
    for (const c of cases) assert.deepEqual(claude(c), { decision: 'allow', reason: '' }, c)
  })

  it('#63 R1: パスを eval しない（$( ) は実行されず、そのパスは読めないとして止める）', () => {
    const marker = path.join(tmp, 'evaluated')
    const c = `${PR} --body-file "$(touch ${marker})/pr-body.md"`
    const res = claude(c)
    assert.equal(fs.existsSync(marker), false)
    assert.equal(res.decision, 'deny')
    assert.match(res.reason, /読めません/)
  })
})

describe('#63 R2: --body-file のファイルを開けないときは「読めない」の理由で止める', () => {
  const missing = [
    `${PR} --body-file "$TMPDIR/no-such-body.md"`,
    `${PR} --body-file /nonexistent-sfk-dir/pr-body.md`,
    `${PR} -F "$SFK_TEST_UNSET_VAR_63/pr-body.md"`,
  ]

  it('#63 R2: 存在しないパスは、ファイルのパスを示して「読めません」と止め、「issue を指していない」とは言わない', () => {
    for (const c of missing) {
      const res = claude(c)
      assert.equal(res.decision, 'deny', c)
      assert.match(res.reason, /本文のファイル .* を読めません/, c)
      assert.doesNotMatch(res.reason, /issue #63 を指していません/, c)
    }
    // コマンドに書かれたままのパス（変数名）を示す
    assert.match(claude(missing[0]).reason, /\$TMPDIR\/no-such-body\.md/)
  })

  it('#63 R2: 拒否理由に、展開した環境変数の値を出さない', () => {
    const c = `${PR} --body-file "$SFK_TEST_SECRET_63/pr-body.md"`
    const secret = 'ghp_sfk_test_secret_value_63'
    const out = execFileSync('bash', [DISPATCH, 'claude', 'pre-bash'], {
      cwd: repo,
      env: cleanEnv({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo, ...hookEnv, SFK_TEST_SECRET_63: secret }),
      input: JSON.stringify({ tool_input: { command: c } }),
      encoding: 'utf8',
    })
    const h = JSON.parse(out).hookSpecificOutput
    assert.equal(h.permissionDecision, 'deny')
    assert.match(h.permissionDecisionReason, /読めません/)
    assert.match(h.permissionDecisionReason, /\$SFK_TEST_SECRET_63/)
    assert.doesNotMatch(out, new RegExp(secret))
  })

  it('#63 R2: --body-file - （標準入力）や、gh pr create より前の別コマンドの -F は「読めない」にしない', () => {
    const cases = [
      `${PR} --body-file - <<'EOF'\nissue: #63\nsfk: v0.2.0（0123456789ab）\nEOF`,
      `grep -F x /nonexistent-sfk-file; ${PR} --body "issue: #63\nsfk: v0.2.0（0123456789ab）"`,
    ]
    for (const c of cases) assert.equal(claude(c).decision, 'allow', c)
  })

  it('#63 R2: AGY の pre-command も、protojson の deny で「読めません」を返す', () => {
    for (const c of missing) {
      const res = agy(c)
      assert.equal(res.decision, 'deny', c)
      assert.match(res.reason, /本文のファイル .* を読めません/, c)
    }
  })
})

describe('#63 R1: 引数の語分けが、どんな入力でも時間内に終わる', () => {
  const PRE_PR = path.join(KIT_ROOT, 'harness/hooks/lib/pre-pr.sh')
  const utf8 = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'

  it('#63 R1: UTF-8 のロケールで不正なバイト（\\xff・\\xed\\xa0\\x80）があっても止まらず、その後ろの --body-file まで読む', () => {
    for (const bytes of ['\\377', '\\355\\240\\200']) {
      // 不正なバイトは JSON を通らないので、pre-pr.sh にじかに渡す
      const script = `c=$(printf 'gh pr create --title t --body x${bytes}y"z${bytes}" --body-file "$TMPDIR/no-such-body.md"'); exec bash "$0" "$c"`
      const res = spawnSync('bash', ['-c', script, PRE_PR], {
        cwd: repo,
        env: cleanEnv({ SFK_PROJECT_ROOT: repo, LC_ALL: utf8, ...hookEnv }),
        encoding: 'utf8',
        timeout: 10000,
      })
      assert.equal(res.error, undefined, `時間内に終わらない: ${bytes}`)
      assert.equal(res.status, 1, bytes)
      assert.match(res.stdout, /本文のファイル .* を読めません/, bytes)
    }
  })

  // pre-bash の上限（30 秒）より短い時間で終わらなければ失敗にする。
  // 全件テストを並列に流して遅くなっても誤って落ちないよう、1 回ごとの上限で見る
  // （直す前は特別な文字の数×長さで遅くなり、80K 文字では単独でも 1 分を超えていた）
  function claudeWithin(command, timeout) {
    const res = spawnSync('bash', [DISPATCH, 'claude', 'pre-bash'], {
      cwd: repo,
      env: cleanEnv({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo, ...hookEnv }),
      input: JSON.stringify({ tool_input: { command } }),
      encoding: 'utf8',
      timeout,
    })
    assert.equal(res.error, undefined, `${timeout}ms 以内に終わらない`)
    if (res.stdout.trim() === '') return { decision: 'allow', reason: '' }
    const h = JSON.parse(res.stdout).hookSpecificOutput
    return { decision: h.permissionDecision, reason: h.permissionDecisionReason || '' }
  }

  const lines = []
  for (let i = 0; i < 3000; i++) lines.push(`line ${i} (a) $x foo "bar" baz`)

  it('#63 R1: 各行に (a) と $x を含む 80K 文字の本文を --body "$(cat <<EOF …)" で渡しても時間内に判定し、後ろの --body-file まで読む', () => {
    const body = `"$(cat <<'EOF'\n${lines.join('\n')}\nEOF\n)"`
    assert.ok(body.length > 80000)
    // 本文に #63 は無いので、通るのは後ろの --body-file を読めたとき
    assert.deepEqual(claudeWithin(`${PR} --body ${body} --body-file "$TMPDIR/pr-body.md"`, 25000), { decision: 'allow', reason: '' })
  })

  it('#63 R1: 二重引用符の中にじかに書いた 80K 文字の本文でも時間内に判定し、後ろの --body-file まで読む', () => {
    const quoted = `"issue: #63\n${lines.join('\n').replaceAll('"', '\\"')}"`
    assert.ok(quoted.length > 80000)
    const res = claudeWithin(`${PR} --body ${quoted} --body-file "$TMPDIR/no-such-body.md"`, 25000)
    assert.equal(res.decision, 'deny')
    assert.match(res.reason, /本文のファイル .* を読めません/)
  })
})
