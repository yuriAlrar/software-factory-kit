// #90 R1 sfk のシェルの mktemp は、テンプレートを明示して TMPDIR（無ければ /tmp）の下に作る。
// 期待値は issue #90 の本文（R1）だけから決めている。macOS の mktemp は「mktemp」「mktemp -d」「-t <接頭辞>」で TMPDIR を見ないため。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { KIT_ROOT, cleanEnv, cleanup, mkTmp } from './helpers/version.mjs'

after(cleanup)

/** sfk のシェル（配布・導入・同期・フック）。.sfk/・.claude/ の配布済みの写しは正本ではないので見ない */
function sfkShells() {
  const out = []
  const walk = (rel) => {
    const abs = path.join(KIT_ROOT, rel)
    if (!fs.existsSync(abs)) return
    const st = fs.statSync(abs)
    if (st.isDirectory()) {
      for (const n of fs.readdirSync(abs)) walk(path.join(rel, n))
      return
    }
    const head = fs.readFileSync(abs, 'utf8').slice(0, 64)
    if (rel.endsWith('.sh') || /^#!.*\b(ba)?sh\b/.test(head)) out.push(rel)
  }
  for (const r of ['install.sh', 'bin', 'sync', 'templates', 'harness', 'scripts', 'tools']) walk(r)
  return out
}

/** 1 行の中の mktemp の呼び出しを切り出す（コメント行は除く） */
function mktempCalls(file) {
  const calls = []
  const lines = fs.readFileSync(path.join(KIT_ROOT, file), 'utf8').split('\n')
  lines.forEach((line, i) => {
    if (/^\s*#/.test(line)) return
    const re = /\bmktemp\b([^|;&)]*)/g
    let m
    while ((m = re.exec(line))) calls.push({ where: `${file}:${i + 1}`, args: m[1].trim() })
  })
  return calls
}

const TEMPLATED = /^(-d\s+)?"\$\{TMPDIR:-\/tmp\}\/[A-Za-z0-9._-]*X{6,}"/

describe('#90 R1 mktemp の書き方', () => {
  it('#90 R1: sfk のシェルの mktemp は、どれも "${TMPDIR:-/tmp}/<接頭辞>.XXXXXX…" のテンプレートを明示している（mktemp -d・-t の素の形が無い）', () => {
    const files = sfkShells()
    assert.ok(files.includes('sync/sync.sh') && files.includes('templates/sfk/sync.sh') && files.includes('install.sh'), files.join('\n'))
    const calls = files.flatMap(mktempCalls)
    assert.ok(calls.length >= 4, '同期・シム・導入・フックの mktemp が見つかる')
    const bad = calls.filter((c) => !TEMPLATED.test(c.args))
    assert.deepEqual(bad, [], bad.map((c) => `${c.where}: mktemp ${c.args}`).join('\n'))
  })

  it('#90 R1: 同期の本体（sync/sync.sh）とシム（templates/sfk/sync.sh）は、アーカイブ取得の一時ディレクトリを同じテンプレート sfk-sync.XXXXXXXXXX で作る', () => {
    for (const f of ['sync/sync.sh', 'templates/sfk/sync.sh']) {
      const dirs = mktempCalls(f).filter((c) => c.args.startsWith('-d'))
      assert.equal(dirs.length, 1, f)
      assert.match(dirs[0].args, /^-d\s+"\$\{TMPDIR:-\/tmp\}\/sfk-sync\.XXXXXXXXXX"/, f)
    }
  })
})

describe('#90 R1 一時ファイル・ディレクトリは TMPDIR の下にできる', { concurrency: 2 }, () => {
  it('#90 R1: install.sh はアーカイブの置き場を TMPDIR の下に作り、終わったら消す', () => {
    const w = mkTmp('sfk90-inst-')
    const tmpdir = mkTmp('sfk90-tmpdir-')
    fs.copyFileSync(path.join(KIT_ROOT, 'install.sh'), path.join(w, 'install.sh'))
    const bin = path.join(w, 'bin')
    fs.mkdirSync(bin)
    const log = path.join(w, 'curl.log')
    // 取得は失敗させる（ネットワークに出ない）。-o の先だけ記録する
    fs.writeFileSync(
      path.join(bin, 'curl'),
      `#!/bin/bash\nprev=""; for a in "$@"; do [ "$prev" = "-o" ] && echo "$a" >> "$CURL_LOG"; prev="$a"; done\nexit 22\n`,
      { mode: 0o755 },
    )
    const r = spawnSync('bash', [path.join(w, 'install.sh'), '--preset', 'default'], {
      cwd: w,
      encoding: 'utf8',
      env: cleanEnv({ HOME: w, TMPDIR: tmpdir, CURL_LOG: log, PATH: `${bin}${path.delimiter}${process.env.PATH}` }),
    })
    assert.notEqual(r.status, 0, '取得に失敗したら止まる')
    const outs = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
    assert.equal(outs.length, 1, r.stderr)
    assert.ok(outs[0].startsWith(path.join(tmpdir, 'sfk-install.')), outs[0])
    assert.deepEqual(fs.readdirSync(tmpdir), [], '一時ディレクトリは残らない')
  })

  it('#90 R1: run-hook.sh の SessionStart は同期の状態ファイルを TMPDIR の下に作り、読んだら消す', () => {
    const kit = mkTmp('sfk90-kit-')
    fs.mkdirSync(path.join(kit, 'sync'))
    fs.copyFileSync(path.join(KIT_ROOT, 'sync/run-hook.sh'), path.join(kit, 'sync/run-hook.sh'))
    const proj = mkTmp('sfk90-proj-')
    const tmpdir = mkTmp('sfk90-tmpdir-')
    fs.mkdirSync(path.join(proj, '.sfk'))
    const log = path.join(proj, 'sync-args.log')
    fs.writeFileSync(
      path.join(proj, '.sfk/sync.sh'),
      `#!/bin/bash\nprev=""; for a in "$@"; do [ "$prev" = "--status-file" ] && { echo "$a" >> "$ARGS_LOG"; printf 'state=current\\n' > "$a"; }; prev="$a"; done\nexit 0\n`,
      { mode: 0o755 },
    )
    const r = spawnSync('bash', [path.join(kit, 'sync/run-hook.sh'), 'agy', 'session-start'], {
      cwd: proj,
      encoding: 'utf8',
      input: '',
      env: cleanEnv({ HOME: proj, TMPDIR: tmpdir, ARGS_LOG: log, SFK_PROJECT_ROOT: proj }),
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), '{}')
    const files = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
    assert.equal(files.length, 1)
    assert.ok(files[0].startsWith(path.join(tmpdir, 'sfk-status.')), files[0])
    assert.deepEqual(fs.readdirSync(tmpdir), [], '状態ファイルは残らない')
  })
})
