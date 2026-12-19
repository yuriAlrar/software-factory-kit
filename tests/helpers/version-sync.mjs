// #73 R6・R11 同期のテスト共通部（ネットワーク無し。キットの写しを一時 git リポジトリにして使う）
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { KIT_ROOT, cleanEnv, git, gitInit, mkTmp, spawnAsync } from './version.mjs'

export const REAL_GIT = execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
export const REAL_MKTEMP = execFileSync('bash', ['-c', 'command -v mktemp'], { encoding: 'utf8' }).trim()
export const REAL_CURL = spawnSync('bash', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim()

/** キットの写し（追跡中・ステージ済みのファイルだけ）を git リポジトリにして、1 コミットを作る */
export function makeKitCopy() {
  const dir = mkTmp('sfk73-kit-')
  const files = execFileSync('git', ['-C', KIT_ROOT, 'ls-files', '-z'], { encoding: 'utf8', env: cleanEnv() })
    .split('\0')
    .filter(Boolean)
  for (const f of files) {
    const src = path.join(KIT_ROOT, f)
    if (!fs.existsSync(src) || fs.statSync(src).isDirectory()) continue
    const dst = path.join(dir, f)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    fs.chmodSync(dst, fs.statSync(src).mode)
  }
  gitInit(dir)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'kit copy'])
  return dir
}

export function head(dir) {
  return git(dir, ['rev-parse', 'HEAD'])
}

/** 導入済みの一時プロジェクトを作る */
export function installProject(kitDir, { localSource = true } = {}) {
  const repo = mkTmp('sfk73-proj-')
  gitInit(repo)
  execFileSync('bash', [path.join(kitDir, 'sync/init.sh'), '--preset', 'default', '--target', repo], {
    cwd: repo,
    env: cleanEnv({ HOME: repo, SFK_LOCAL_SOURCE: kitDir, SFK_CACHE_DIR: path.join(repo, '.cache-x') }),
    stdio: 'pipe',
  })
  void localSource
  return repo
}

export function copyDir(src) {
  const dest = path.join(mkTmp('sfk73-copy-'), 'p')
  fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true })
  return dest
}

export function runSync(repo, args = [], extra = {}) {
  return spawnSync('bash', [path.join(repo, '.sfk/sync.sh'), ...args], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 120000,
    env: cleanEnv({ HOME: repo, ...extra }),
  })
}

export function lastDeploy(repo) {
  const p = path.join(repo, '.sfk/.last-deploy')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
}
export const versionLine = (repo) => {
  const t = lastDeploy(repo)
  const m = t && t.match(/^version=(.*)$/m)
  return m ? m[1] : null
}

// ---- 取得元（リモート）の偽物: curl と git ls-remote ----
const FAKE_CURL = `#!/bin/bash
D="$FAKE_NET_DIR"
printf 'curl %s\\n' "$*" >> "$D/calls.log"
out=""; prev=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done
case "$*" in
  *api.github.com*) [ -e "$D/api_sha" ] && { cat "$D/api_sha"; exit 0; }; exit 22;;
  */archive/*) [ -e "$D/tarball" ] && [ -n "$out" ] && { cp "$D/tarball" "$out"; exit 0; }; exit 22;;
esac
exit 22
`
const FAKE_GIT = `#!/bin/bash
D="$FAKE_NET_DIR"
args=("$@")
i=0
cfg=()
# 先頭の「-c <名前=値>」は読み飛ばしてサブコマンドを判定する（値は記録する）
while [ "\${args[$i]:-}" = "-c" ]; do cfg+=("\${args[$((i+1))]:-}"); i=$((i+2)); done
sub="\${args[$i]:-}"
if [ "$sub" = "ls-remote" ]; then
  rest="\${args[*]:$i}"
  printf 'ls-remote %s\\n' "$rest" >> "$D/calls.log"
  case "$rest" in
    *--tags*)
      printf 'ls-remote-tags\\n' >> "$D/calls.log"
      printf 'env GIT_TERMINAL_PROMPT=%s\\n' "\${GIT_TERMINAL_PROMPT-<unset>}" >> "$D/calls.log"
      for c in "\${cfg[@]}"; do printf 'gitc %s\\n' "$c" >> "$D/calls.log"; done
      n=0; while [ "$n" -lt "\${GIT_CONFIG_COUNT:-0}" ]; do
        k="GIT_CONFIG_KEY_$n"; v="GIT_CONFIG_VALUE_$n"
        printf 'gitc %s=%s\\n' "\${!k}" "\${!v}" >> "$D/calls.log"; n=$((n+1))
      done
      if [ -e "$D/tags_sleep" ]; then
        # 眠りは exec する（親を止めれば止まる）。印は 2 つ: pid（打ち切りで止められたなら、あとでこの pid が無い）と、
        # 眠り切ったときだけ残す tags_slept（打ち切りで止められたなら残らない。負荷で時間が延びても、眠りの長さとの比べで判定できる）
        echo $$ > "$D/tags_pid"
        exec "$NODE_BIN" -e 'setTimeout(() => require("fs").writeFileSync(process.argv[1], ""), Number(process.argv[2]) * 1000)' \
          "$D/tags_slept" "$(cat "$D/tags_sleep")" >/dev/null 2>&1 </dev/null
      fi
      if [ -e "$D/tags_fail" ]; then
        "$NODE_BIN" -e 'console.log(Date.now())' > "$D/tags_exit_ms"
        exit 128
      fi
      [ -e "$D/tags_out" ] && cat "$D/tags_out"
      exit 0;;
    *) [ -e "$D/heads_out" ] && { cat "$D/heads_out"; exit 0; }; exit 128;;
  esac
fi
exec "$REAL_GIT_BIN" "$@"
`

// macOS の /usr/bin/mktemp は TMPDIR を見ず、サンドボックスで書けない /var/folders に作ろうとして失敗する。
// 同期の \`mktemp -d\`・\`mktemp -d -t <接頭辞>\` を、TMPDIR（無ければ /tmp）の下に作る形へ置き換える（テスト用の薄い包み）。
const FAKE_MKTEMP = `#!/bin/bash
for a in "$@"; do case "$a" in *XXX*) exec "$REAL_MKTEMP_BIN" "$@";; esac; done
exec "$REAL_MKTEMP_BIN" -d "\${TMPDIR:-/tmp}/sfk-sync.XXXXXXXXXX"
`

/** 偽の取得元。net.tags([[名前, sha, 注釈付きなら peeled の sha]…]) などで中身を決める */
export function makeNet() {
  const dir = mkTmp('sfk73-net-')
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'curl'), FAKE_CURL, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'git'), FAKE_GIT, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'mktemp'), FAKE_MKTEMP, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'calls.log'), '')
  const w = (n, c) => fs.writeFileSync(path.join(dir, n), c)
  const rm = (n) => fs.rmSync(path.join(dir, n), { force: true })
  const net = {
    dir,
    env: () => ({
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      FAKE_NET_DIR: dir,
      REAL_GIT_BIN: REAL_GIT,
      REAL_MKTEMP_BIN: REAL_MKTEMP,
      NODE_BIN: process.execPath,
      TMPDIR: process.env.TMPDIR || os.tmpdir(),
    }),
    apiSha: (sha) => (sha ? w('api_sha', `${sha}\n`) : rm('api_sha')),
    tags(list) {
      rm('tags_fail')
      w(
        'tags_out',
        list
          .map(([n, sha, peeled]) => `${sha}\trefs/tags/${n}\n${peeled ? `${peeled}\trefs/tags/${n}^{}\n` : ''}`)
          .join(''),
      )
    },
    tagsFail() {
      w('tags_fail', '')
    },
    tagsSleep(sec) {
      w('tags_sleep', String(sec))
    },
    tarball(kitDir) {
      const stage = mkTmp('sfk73-tar-')
      const top = path.join(stage, 'kit-main')
      fs.cpSync(kitDir, top, { recursive: true, filter: (s) => !s.endsWith(`${path.sep}.git`) })
      execFileSync('tar', ['-czf', path.join(dir, 'tarball'), '-C', stage, 'kit-main'])
    },
    calls: () => fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean),
    tagCalls: () => net.calls().filter((c) => c === 'ls-remote-tags').length,
    reset: () => w('calls.log', ''),
    // 眠る偽 git の印: 始まった（pid が残る）
    started: () => fs.existsSync(path.join(dir, 'tags_pid')),
    // 眠る偽 git が眠り切った（打ち切られずに tagsSleep の秒数を過ごした）
    slept: () => fs.existsSync(path.join(dir, 'tags_slept')),
    // 眠る偽 git（exec した node の眠り）がまだ生きているか。打ち切りで止められたなら false
    sleeperAlive() {
      const f = path.join(dir, 'tags_pid')
      if (!fs.existsSync(f)) return false
      try {
        process.kill(Number(fs.readFileSync(f, 'utf8')), 0)
        return true
      } catch (e) {
        return e.code === 'EPERM'
      }
    },
    killSleeper() {
      try {
        process.kill(Number(fs.readFileSync(path.join(dir, 'tags_pid'), 'utf8')), 'SIGKILL')
      } catch {
        /* もう無い */
      }
    },
    gitConfigs: () => net.calls().filter((c) => c.startsWith('gitc ')).map((c) => c.slice(5)),
    // 即失敗する偽 git が終わった時刻（ミリ秒）。無ければ null
    exitMs: () => (fs.existsSync(path.join(dir, 'tags_exit_ms')) ? Number(fs.readFileSync(path.join(dir, 'tags_exit_ms'), 'utf8')) : null),
  }
  return net
}

/** キャッシュの置き場を作る（キットの写し・.sha・.fetched_at）。repo の `/` `:` は `_` になる */
export function seedCache(cacheRoot, kitDir, { repo = 'acme/kit-fixture', ref = 'main', sha, fetchedAt = 0 } = {}) {
  const slot = path.join(cacheRoot, repo.replace(/[/:]/g, '_'), ref.replace(/[/:]/g, '_'))
  fs.rmSync(slot, { recursive: true, force: true })
  fs.mkdirSync(slot, { recursive: true })
  fs.cpSync(kitDir, path.join(slot, 'src'), { recursive: true, filter: (s) => !s.endsWith(`${path.sep}.git`) })
  if (sha) fs.writeFileSync(path.join(slot, '.sha'), `${sha}\n`)
  fs.writeFileSync(path.join(slot, '.fetched_at'), `${fetchedAt}\n`)
  return slot
}

/** 取得元を acme/kit-fixture@main にした導入済みプロジェクトの写しを返す */
export function remoteProject(tpl) {
  const repo = copyDir(tpl)
  const cfgPath = path.join(repo, '.sfk/config.json')
  const c = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  c.kit = { ...(c.kit || {}), repo: 'acme/kit-fixture', ref: 'main' }
  fs.writeFileSync(cfgPath, `${JSON.stringify(c, null, 2)}\n`)
  return repo
}

/** 取得元から取る同期。SFK_LOCAL_SOURCE は外す */
export function syncRemote(repo, net, cacheRoot, args = ['--quiet'], extra = {}) {
  const t0 = Date.now()
  const r = runSync(repo, args, { ...net.env(), SFK_LOCAL_SOURCE: null, SFK_CACHE_DIR: cacheRoot, ...extra })
  r.elapsed = Date.now() - t0
  return r
}

/** syncRemote の非同期版（待つだけのテストを同時に動かす用） */
export function syncRemoteAsync(repo, net, cacheRoot, args = ['--quiet'], extra = {}) {
  return spawnAsync('bash', [path.join(repo, '.sfk/sync.sh'), ...args], {
    cwd: repo,
    env: cleanEnv({ HOME: repo, ...net.env(), SFK_LOCAL_SOURCE: null, SFK_CACHE_DIR: cacheRoot, ...extra }),
  })
}
