#!/usr/bin/env node
/**
 * init のときに、`.sfk/config.json` の `commands.typecheck` が pyright で、pyright が PATH に無ければ空にする（#33 R3）。
 * init.sh が `.sfk/config.json` を作ったときだけ呼ぶ。
 *
 * 使い方: node init-typecheck.mjs <導入先のルート>
 * 失敗しても init を止めない（読めないときは何もせず、書けないときは 1 行知らせて 0 で終わる）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** typecheck のコマンドが pyright を先頭で使うか */
export function usesPyright(typecheck) {
  return typeof typecheck === 'string' && /^\s*pyright(\s|$)/.test(typecheck)
}

/**
 * PATH から実行できる name を探す（command -v と同じく、PATH の各ディレクトリの実行できるファイル）。
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function findOnPath(name, env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    const file = path.join(dir, name)
    try {
      const st = fs.statSync(file)
      if (st.isFile()) {
        fs.accessSync(file, fs.constants.X_OK)
        return file
      }
    }
    catch {}
  }
  return null
}

/**
 * config の typecheck を空にすべきか。
 * @param {unknown} config .sfk/config.json の中身
 * @param {{ hasPyright: boolean }} options
 */
export function shouldClearTypecheck(config, { hasPyright }) {
  return !hasPyright && usesPyright(config?.commands?.typecheck)
}

function main(argv, env) {
  const root = argv[0]
  if (!root) return 0
  const file = path.join(root, '.sfk', 'config.json')
  let config
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return 0
  }
  if (!shouldClearTypecheck(config, { hasPyright: findOnPath('pyright', env) !== null })) return 0
  config.commands.typecheck = ''
  try {
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
  }
  catch (error) {
    process.stderr.write(`[sfk init] 警告: commands.typecheck を空にできませんでした（.sfk/config.json に書き込めない: ${error.code || error.message}）\n`)
    return 0
  }
  process.stdout.write('  調整: pyright が見つからないため、commands.typecheck を空にしました\n')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2), process.env)
}
