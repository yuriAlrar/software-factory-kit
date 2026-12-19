#!/usr/bin/env node
/**
 * 手元で CI（ubuntu の runner）に近い条件でテストを流す（#87 R2）。
 *
 *   node scripts/test-ci-like.mjs                 # npm test を流す（npm run test:ci-like と同じ）
 *   node scripts/test-ci-like.mjs -- <cmd> [...]  # 任意のコマンドを同じ条件で流す
 *
 * 手元だけで通り CI で落ちるテストの原因になった「開発者の手元の環境」を外す。
 * - HOME・XDG_CONFIG_HOME を空の一時ディレクトリにする。HOME の .gitconfig には
 *   user.useConfigOnly=true だけを置き、作者をグローバル設定やホスト名からの推測で
 *   決めるテストを落とす（GIT_CONFIG_GLOBAL=/dev/null 相当。GIT_* を除いて子を起動する
 *   テストでも HOME の設定は効くため、/dev/null ではなくこの形にしている）。
 * - GIT_CONFIG_NOSYSTEM=1。親の GIT_*・EMAIL・XDG_*・SFK_*・GH_*・GITHUB_*・CLAUDE* は渡さない。
 * - PATH を 1 つの一時ディレクトリにまとめる（元の PATH で最初に見つかる実行ファイルを
 *   すべてリンクする）。ubuntu では gh・git・bash が同じ /usr/bin にあるため、
 *   コマンドを隠そうとして置き場のディレクトリごと PATH から外すテストは bash まで消えて落ちる。
 *   その形を手元でも落とすため。
 * - bash 5 が見つかれば、PATH の bash を bash 5 にする（CI の bash に合わせる）。
 *   SFK_CI_LIKE_BASH で bash のパスを指定できる。
 *
 * 一時ディレクトリは終わったら消す。終了コードは子のものを返す。外部依存ゼロ。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DROP_ENV = /^(GIT_|XDG_|SFK_|GH_|GITHUB_|CLAUDE)|^EMAIL$/

/** 親の環境から、CI に無い手元の設定を除いた環境を作る */
export function ciLikeEnv(parentEnv, { home, binDir }) {
  const env = {}
  for (const [k, v] of Object.entries(parentEnv)) {
    if (!DROP_ENV.test(k)) env[k] = v
  }
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    PATH: binDir,
    npm_config_update_notifier: 'false',
  }
}

/** PATH の各ディレクトリで最初に見つかる実行ファイルを、1 つのディレクトリへリンクする */
export function linkPathInto(binDir, pathValue, overrides = {}) {
  for (const [name, target] of Object.entries(overrides)) {
    fs.symlinkSync(target, path.join(binDir, name))
  }
  for (const dir of (pathValue || '').split(path.delimiter).filter(Boolean)) {
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names) {
      const dest = path.join(binDir, name)
      const src = path.join(dir, name)
      try {
        fs.lstatSync(dest)
        continue // 先に見つかったものを優先する
      } catch { /* まだ無い */ }
      try {
        if (!fs.statSync(src).isFile()) continue
        fs.accessSync(src, fs.constants.X_OK)
        fs.symlinkSync(src, dest)
      } catch { /* 読めない・実行できないものは飛ばす */ }
    }
  }
}

function bashMajor(bin) {
  const r = spawnSync(bin, ['-c', 'echo "${BASH_VERSINFO[0]}"'], { encoding: 'utf8', timeout: 5000 })
  return r.status === 0 ? Number(r.stdout.trim()) : 0
}

/** bash 5 以上を探す（無ければ null） */
export function findBash5(env = process.env) {
  if (env.SFK_CI_LIKE_BASH) return env.SFK_CI_LIKE_BASH
  const candidates = [
    ...(env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'bash')),
    '/opt/homebrew/bin/bash',
    '/usr/local/bin/bash',
  ]
  for (const c of [...new Set(candidates)]) {
    try { fs.accessSync(c, fs.constants.X_OK) } catch { continue }
    if (bashMajor(c) >= 5) return c
  }
  return null
}

function main(argv) {
  const sep = argv.indexOf('--')
  const command = sep >= 0 ? argv.slice(sep + 1) : ['npm', 'test']
  if (command.length === 0) {
    process.stderr.write('使い方: node scripts/test-ci-like.mjs [-- <command> [args...]]\n')
    return 2
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-ci-like-'))
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true })
  let env
  try {
    const home = path.join(root, 'home')
    const binDir = path.join(root, 'bin')
    fs.mkdirSync(path.join(home, '.config'), { recursive: true })
    fs.mkdirSync(binDir)
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n')

    const bash5 = findBash5()
    linkPathInto(binDir, process.env.PATH, bash5 ? { bash: bash5 } : {})
    env = ciLikeEnv(process.env, { home, binDir })

    process.stderr.write(
      `[test:ci-like] HOME=${home} GIT_CONFIG_NOSYSTEM=1 PATH=${binDir}（1 ディレクトリにまとめた）\n` +
      `[test:ci-like] bash: ${bash5 ? `${bash5}（bash 5）` : 'bash 5 が見つからないため、手元の bash で流す'}\n` +
      `[test:ci-like] 実行: ${command.join(' ')}\n`,
    )
  } catch (e) {
    cleanup()
    throw e
  }

  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      env,
      stdio: 'inherit',
    })
    // 子が終わるまで待ってから後始末する（Ctrl-C は端末から子にも届く）
    const forward = (sig) => { try { child.kill(sig) } catch { /* 終了済み */ } }
    process.on('SIGINT', forward)
    process.on('SIGTERM', forward)
    child.on('error', (e) => {
      process.stderr.write(`[test:ci-like] 起動できません: ${e.message}\n`)
      cleanup()
      resolve(127)
    })
    child.on('exit', (code, signal) => {
      cleanup()
      resolve(code ?? (signal ? 128 + (os.constants.signals[signal] || 0) : 1))
    })
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
