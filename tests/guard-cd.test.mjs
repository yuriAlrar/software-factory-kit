import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { DEFAULT_PROTECTED_PATHS, judgeCommand } from '../scripts/policy/guard-command.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const DISPATCH = path.join(KIT_ROOT, 'harness/hooks/dispatch.sh')

const tempDirs = []
function makeRoot() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-cd-test-')))
  tempDirs.push(dir)
  for (const d of ['shared/vendor/lib', 'src', '.sfk/kit', 'a b']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  return dir
}
after(() => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
})

// ---- 単体（judgeCommand） ----
describe('#51 judgeCommand の cd 解決（R1・R2・R3）', () => {
  let root
  let cfg
  const HOME_OUT = '/nonexistent-home-for-sfk-test'
  before(() => {
    root = makeRoot()
    cfg = {
      projectRoot: root,
      protectedPaths: [...DEFAULT_PROTECTED_PATHS, 'shared/vendor/'],
      allowPaths: [],
      manifestPaths: [],
    }
  })
  // SFK_HOOK_CWD などの環境に左右されないよう、始まりの作業ディレクトリを常に明示する
  const run = (cmd, options = {}) => judgeCommand(cmd, cfg, { home: HOME_OUT, cwd: root, ...options }).decision
  const expectAll = (decision, cmds, options) => {
    for (const c of cmds) assert.equal(run(c, options), decision, c)
  }

  it('#51 R1: 解決できる cd のあとの相対パスへの書き込みを、移った先から解決して拒否する', () => {
    expectAll('deny', [
      `cd shared/vendor && sed -i '' 's/A/B/' lib/a.ts`,
      'cd shared/vendor && echo x > lib/a.ts',
      'cd shared/vendor/lib && echo x | tee a.ts',
      'cd shared && rm -rf vendor',
      'cd shared/vendor && rm -rf .',
      'cd .sfk && echo x > kit/t.txt',
      `cd "${root}/shared/vendor" && echo x > a.ts`,
      'cd src && echo x > ../shared/vendor/a.ts',
      'cd ./shared/vendor && echo x > a.ts',
      'cd shared/x/.. && cd vendor && echo x > a.ts',
      "cd 'shared/vendor' && echo x > a.ts",
      'cd "shared/vendor" && echo x > a.ts',
      'cd -L shared/vendor && echo x > a.ts',
      'cd -P shared/vendor && echo x > a.ts',
      'cd -- shared/vendor && echo x > a.ts',
      'builtin cd shared/vendor && echo x > a.ts',
      'command cd shared/vendor && echo x > a.ts',
    ])
  })

  it('#51 R1: 保護パス外・ルート外に解決される書き込みは許可し、書き込みでないものも許可する', () => {
    expectAll('allow', [
      `cd src && sed -i '' 's/A/B/' lib/a.ts`,
      'cd shared/vendor/.. && echo x > a.ts',
      'cd .. && echo x > a.ts',
      'cd ../.. && echo x > a.ts',
      'cd /tmp && echo x > shared/vendor/a.ts',
      'cd ~ && echo x > a.ts',
      'cd && echo x > a.ts',
      'cd shared/vendor && cat lib/a.ts',
      'cd "a b" && echo x > a.ts',
      "cd 'a b' && echo x > a.ts",
    ])
  })

  it('#51 R1: cd ~ ・引数なし cd は HOME（options.home）から解決する', () => {
    assert.equal(run('cd ~/shared/vendor && echo x > a.ts', { home: root }), 'deny')
    assert.equal(run('cd && echo x > .sfk/kit/a', { home: root }), 'deny')
    assert.equal(run('cd ~ && echo x > a.ts', { home: root }), 'allow')
  })

  it('#51 R1: 始まりの作業ディレクトリ（options.cwd）から相対パスを解決する', () => {
    const vendor = path.join(root, 'shared/vendor')
    assert.equal(run(`sed -i '' 's/A/B/' lib/a.ts`, { cwd: vendor }), 'deny')
    assert.equal(run('echo x > ../../src/a.ts', { cwd: vendor }), 'allow')
    assert.equal(run('echo x > a.ts', { cwd: path.join(root, 'src') }), 'allow')
    assert.equal(run('cd .. && echo x > .sfk/kit/a', { cwd: path.join(root, 'src') }), 'deny')
    assert.equal(run('echo x > a.ts'), 'allow')
    assert.equal(run('echo x > shared/vendor/a.ts'), 'deny')
  })

  it('#51 R1: 拒否の理由は今の形を保ち、cd 後は解決後のパスを併記する', () => {
    const r = judgeCommand(`cd shared/vendor && sed -i '' 's/A/B/' lib/a.ts`, cfg, { home: HOME_OUT, cwd: root })
    assert.equal(r.decision, 'deny')
    assert.match(r.reason, /^\[sfk\] /)
    assert.ok(r.reason.includes('lib/a.ts（shared/vendor/lib/a.ts）'), r.reason)
    assert.ok(r.reason.includes('保護対象: shared/vendor/'), r.reason)
    const r2 = judgeCommand('echo x > shared/vendor/a.ts', cfg, { home: HOME_OUT, cwd: root })
    assert.ok(r2.reason.includes('shared/vendor/a.ts（保護対象: shared/vendor/）'), r2.reason)
    assert.ok(!r2.reason.includes('shared/vendor/a.ts（shared/vendor/a.ts）'))
    const r3 = judgeCommand('cd .sfk && echo x > kit/t.txt', cfg, { home: HOME_OUT, cwd: root })
    assert.ok(r3.reason.includes('保護対象: .sfk/kit/'), r3.reason)
  })

  it('#51 R1: 例外（allowPaths）は cd 解決後のパスにも優先する', () => {
    const c = { ...cfg, allowPaths: ['shared/vendor/README.md'] }
    assert.equal(judgeCommand('cd shared/vendor && echo x > README.md', c, { home: HOME_OUT, cwd: root }).decision, 'allow')
    assert.equal(judgeCommand('cd shared/vendor && echo x > a.ts', c, { home: HOME_OUT, cwd: root }).decision, 'deny')
  })

  it('#51 R2: cd をいくつ重ねても、それぞれの時点の作業ディレクトリで解決する', () => {
    expectAll('deny', [
      'cd src && echo x > a.ts; cd ../shared/vendor && echo x > b.ts',
      'cd shared/vendor && cd lib && echo x > a.ts',
      'cd shared/vendor; cd ..; echo x > a.ts',
      'cd nodir; echo x > .sfk/kit/a',
      'cd nodir && echo x > .sfk/kit/a',
      'cd shared/vendor | cat; echo x > a.ts',
      'cd src || echo x > ../shared/vendor/a.ts',
    ])
    expectAll('allow', [
      'cd shared/vendor && cd /tmp && echo x > a.ts',
      'cd shared/vendor && cd .. && echo x > a.ts',
      'mkdir -p d && cd d && echo x > f',
      'cd src && echo x > a.ts',
    ])
  })

  it('#51 R2: && で続く存在するディレクトリへの cd は、移った先だけを候補にする', () => {
    // 候補に移る前（ルート）が残っていると .sfk/kit/ に当たってしまう例
    assert.equal(run('cd src && echo x > a.ts'), 'allow')
    // 区切りが && 以外なら、移る前のルートでも判定する
    assert.equal(run('cd src; echo x > shared/vendor/a.ts'), 'deny')
    assert.equal(run('cd src & echo x > shared/vendor/a.ts'), 'deny')
  })

  it('#51 R2: サブシェル ( … ) の中の cd は ) までだけ効く', () => {
    expectAll('deny', [
      '(cd shared/vendor && rm lib/a.ts)',
      '(cd src && echo x > a.ts); echo x > shared/vendor/a.ts',
      '(cd src && (cd ../shared/vendor && rm a.ts))',
      '(pushd x && echo x > a.ts)',
    ])
    expectAll('allow', [
      '(cd src && rm a.ts)',
      '(cd shared/vendor) && rm a.ts',
      '(cd shared/vendor); echo x > a.ts',
      '(cd src && (cd .. ) && echo x > a.ts)',
      '(pushd x && ls); echo x > a.ts',
    ])
  })

  it('#51 R3: 解決できない移動のあとの相対パスへの書き込みを拒否する', () => {
    expectAll('deny', [
      'pushd shared/vendor && echo x > a.ts',
      'popd && echo x > a.ts',
      `cd "$DIR" && sed -i '' 's/A/B/' a.ts`,
      'cd - && echo x > a.ts',
      'cd ~user && echo x > a.ts',
      'cd $(git rev-parse --show-toplevel)/x && echo x > a.ts',
      'cd shar* && echo x > a.ts',
      'cd a b && echo x > c.ts',
      'cd -x shared && echo x > a.ts',
      'cd "$DIR" && cd src && echo x > a.ts',
      `cd "$DIR" && echo x > "${root}/.sfk/kit/a"`,
      'echo "$(cd x && pwd)" > a.ts',
      'echo `cd x && pwd` > a.ts',
    ])
  })

  it('#51 R3: 絶対パス・書き込み無し・移動の前の書き込み・cd 絶対パスでの復帰は許可する', () => {
    expectAll('allow', [
      'cd "$DIR" && echo x > /tmp/a.ts',
      'cd "$DIR" && ls && cat a.ts',
      'cd "$DIR" && cd /tmp && echo x > a.ts',
      'echo x > a.ts && pushd src',
      `cd "$DIR" && cd "${root}/src" && echo x > a.ts`,
    ])
    assert.equal(run(`cd "$DIR" && cd "${root}/shared/vendor" && echo x > a.ts`), 'deny')
  })

  it('#51 R3: HOME が無いとき cd ・cd ~ ・cd ~/x は解決できない移動', () => {
    const saved = process.env.HOME
    delete process.env.HOME
    try {
      for (const c of ['cd && echo x > a.ts', 'cd ~ && echo x > a.ts', 'cd ~/x && echo x > a.ts']) {
        assert.equal(judgeCommand(c, cfg, { cwd: root }).decision, 'deny', c)
      }
    }
    finally {
      process.env.HOME = saved
    }
  })

  it('#51 R3: 拒否理由に、決められなかった移動・書き込みの対象・書き直しの案内が入る', () => {
    const r = judgeCommand('pushd shared/vendor && echo x > a.ts', cfg, { home: HOME_OUT, cwd: root })
    assert.equal(r.decision, 'deny')
    assert.match(r.reason, /^\[sfk\] /)
    assert.ok(r.reason.includes('pushd'), r.reason)
    assert.ok(r.reason.includes('a.ts'), r.reason)
    assert.match(r.reason, /cd を使わず/)
    const r2 = judgeCommand('cd "$DIR" && echo x > a.ts', cfg, { home: HOME_OUT, cwd: root })
    assert.ok(r2.reason.includes('$DIR'), r2.reason)
  })

  it('#51 R1・R2: 予約語や { が前に付いた cd も解決する', () => {
    expectAll('deny', [
      '{ cd shared/vendor && rm lib/a.ts; }',
      'if cd shared/vendor; then rm lib/a.ts; fi',
      'if cd shared/vendor && rm lib/a.ts; then :; fi',
      '! cd shared/vendor; rm lib/a.ts',
      'time cd shared/vendor && rm lib/a.ts',
      'while cd shared/vendor; do rm lib/a.ts; break; done',
    ])
    expectAll('allow', [
      '{ cd src && rm a.ts; }',
      'time cd src && rm a.ts',
    ])
  })

  it('#51 R2: サブシェル内の偽の ) （case 文・コメント）で ( … ) の範囲を誤らない', () => {
    expectAll('deny', [
      '(cd shared/vendor; case y in y) rm lib/a.ts;; esac)',
      '(cd shared/vendor\n#)\nrm lib/a.ts)',
    ])
  })

  it('#51 R3: 解決できない移動のあと、/ も . も含まない名前へのインラインスクリプト書き込みも拒否する', () => {
    expectAll('deny', [
      `cd "$K" && python3 -c "open('VERSION','w').write('x')"`,
      `cd "$K" && node -e "require('fs').writeFileSync('sfk','')"`,
    ])
  })

  it('#51 R2: 候補が 256 件を超えたら解決できない移動として扱う', () => {
    const chain = n => Array.from({ length: n }, (_, i) => `cd nd${i};`).join(' ')
    // 存在しない行き先 + ; 区切りで候補が倍々に増える
    assert.equal(run(`${chain(3)} echo x > a.ts`), 'allow')
    const over = judgeCommand(`${chain(10)} echo x > a.ts`, cfg, { home: HOME_OUT, cwd: root })
    assert.equal(over.decision, 'deny')
    assert.match(over.reason, /^\[sfk\] /)
    // 上限超えのあとでも絶対パスの書き込みは今どおり
    assert.equal(run(`${chain(10)} echo x > /tmp/a.ts`), 'allow')
  })

  it('#51 R2: cd を大量に含む長い入力でも判定が数秒以内に終わる', () => {
    const t0 = Date.now()
    const ok = Array.from({ length: 1000 }, () => 'cd src && cd ..').join(' && ')
    assert.equal(run(`${ok} && echo x > a.ts`), 'allow')
    assert.equal(run(`${ok} && echo x > shared/vendor/a.ts`), 'deny')
    const many = Array.from({ length: 2000 }, (_, i) => `cd nd${i};`).join(' ')
    // 候補が上限を超え、解決できない移動になるため、相対パスへの書き込みは拒否（R2・R3）
    assert.equal(run(`${many} echo x > a.ts`), 'deny')
    const elapsed = Date.now() - t0
    assert.ok(elapsed < 5000, `判定に ${elapsed}ms かかった`)
  })

  it('#51 R5: cd を含まないコマンドの判定は従来どおり', () => {
    expectAll('deny', ['echo x > .claude/CLAUDE.md', 'rm -rf .sfk/kit', 'echo x > shared/vendor/a.ts'])
    expectAll('allow', ['echo x > src/a.ts', 'cat .claude/CLAUDE.md', 'echo x > .sfk/config.json'])
  })
})

// ---- フック結合 ----
function cleanEnv(extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v
  }
  return { ...env, SFK_KIT_DIR: KIT_ROOT, ...extra }
}

function makeHookRepo(policy) {
  const dir = makeRoot()
  const env = cleanEnv()
  execFileSync('git', ['init', '-b', 'feature/issue51'], { cwd: dir, env, stdio: 'pipe' })
  if (policy) fs.writeFileSync(path.join(dir, '.sfk/config.json'), JSON.stringify({ policy }))
  return dir
}

function hookDecision(tool, repo, command, hookCwd = repo) {
  const payload = tool === 'claude'
    ? { cwd: hookCwd, tool_input: { command } }
    : { cwd: hookCwd, toolCall: { name: 'run_command', args: { CommandLine: command } } }
  const out = execFileSync('bash', [DISPATCH, tool, tool === 'claude' ? 'pre-bash' : 'pre-command'], {
    cwd: repo,
    env: cleanEnv({ SFK_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: repo }),
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })
  if (tool === 'claude') return out.trim() === '' ? 'allow' : JSON.parse(out).hookSpecificOutput.permissionDecision
  return JSON.parse(out).decision
}

for (const tool of ['claude', 'agy']) {
  describe(`#51 R4 フック結合 (${tool})`, () => {
    let repo
    before(() => {
      repo = makeHookRepo({ protectedPaths: ['shared/vendor/'] })
    })

    it('#51 R4: cd <保護パス> のあとの書き込みを拒否する', () => {
      for (const c of [
        `cd shared/vendor && sed -i '' 's/A/B/' lib/a.ts`,
        'cd shared/vendor && echo x > lib/a.ts',
        'cd shared/vendor/lib && tee a.ts',
        '(cd shared/vendor && rm lib/a.ts)',
      ]) assert.equal(hookDecision(tool, repo, c), 'deny', c)
    })

    it('#51 R4: 保護パス外への cd のあとの書き込みは許可する', () => {
      for (const c of [
        '(cd src && rm a.ts)',
        `cd src && sed -i '' 's/A/B/' lib/a.ts`,
      ]) assert.equal(hookDecision(tool, repo, c), 'allow', c)
    })

    it('#51 R4: フック入力の cwd が保護パスのとき相対パスへの書き込みを拒否する', () => {
      assert.equal(hookDecision(tool, repo, `sed -i '' 's/A/B/' lib/a.ts`, path.join(repo, 'shared/vendor')), 'deny')
      assert.equal(hookDecision(tool, repo, `sed -i '' 's/A/B/' a.ts`, path.join(repo, 'src')), 'allow')
    })

    it('#51 R4: 既定の保護パスでも cd .sfk && echo x > kit/t.txt を拒否する', () => {
      assert.equal(hookDecision(tool, repo, 'cd .sfk && echo x > kit/t.txt'), 'deny')
    })

    it('#51 R1・R2: 予約語・{ ; } 付きの cd とインラインスクリプト（代表例）', () => {
      assert.equal(hookDecision(tool, repo, '{ cd shared/vendor && rm lib/a.ts; }'), 'deny')
      assert.equal(hookDecision(tool, repo, 'if cd shared/vendor; then rm lib/a.ts; fi'), 'deny')
      assert.equal(hookDecision(tool, repo, `cd "$K" && python3 -c "open('VERSION','w').write('x')"`), 'deny')
    })

    it('#51 R3: 解決できない移動のあとの相対パスへの書き込みを拒否する', () => {
      assert.equal(hookDecision(tool, repo, 'pushd src && echo x > a.ts'), 'deny')
      assert.equal(hookDecision(tool, repo, 'cd "$DIR" && echo x > /tmp/a.ts'), 'allow')
    })

    it('#51 R6: 追加の保護パスが無い PJ でも、cd・pushd を含むコマンドと cwd がルート外のコマンドを取りこぼさない', () => {
      const plain = makeHookRepo()
      assert.equal(hookDecision(tool, plain, 'pushd x && echo y > z'), 'deny')
      assert.equal(hookDecision(tool, plain, 'cd .sfk && echo x > kit/a'), 'deny')
      assert.equal(hookDecision(tool, plain, 'echo x > kit/a', path.join(plain, '.sfk')), 'deny')
      assert.equal(hookDecision(tool, plain, 'echo x > a', path.join(plain, 'src')), 'allow')
      assert.equal(hookDecision(tool, plain, 'echo x > a.ts'), 'allow')
    })
  })
}
