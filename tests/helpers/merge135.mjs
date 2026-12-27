// #135 マージのコミットでの pre-commit（全件テスト）のテスト共通部。
// 一時ディレクトリにリポジトリを作り、.git/hooks/pre-commit から sfk の pre-commit 本体を呼ぶ。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { KIT_ROOT, cleanEnv, git, gitInit, mkTmp } from './version.mjs'

export { cleanup } from './version.mjs'
export { KIT_ROOT, git }

export const SKIP_LINE = 'マージのコミットなので、全件テストは流していません'

/**
 * main と topic の 2 本を作ったリポジトリを返す。
 * conflict が true なら両方で同じ行を変え、false なら別ファイルを変える。
 * test: 'pass' | 'fail' | null（null は commands.preCommitTest を置かない）
 */
export function setupRepo({ conflict, test = 'pass', watch = null }) {
  const dir = mkTmp('sfk135-')
  gitInit(dir)
  fs.writeFileSync(path.join(dir, '.git/info/exclude'), '.sfk/\n')
  const marker = path.join(dir, '.git', 'test-ran')
  fs.mkdirSync(path.join(dir, '.sfk'))
  const commands = {}
  if (test === 'pass') commands.preCommitTest = `echo ran >> '${marker}'`
  if (test === 'fail') commands.preCommitTest = `echo ran >> '${marker}'; echo 'not ok 1 - broken'; exit 1`
  if (watch) commands.testWatchPaths = watch
  fs.writeFileSync(path.join(dir, '.sfk/config.json'), JSON.stringify({ commands }, null, 2))

  fs.writeFileSync(path.join(dir, 'a.txt'), 'base\n')
  fs.writeFileSync(path.join(dir, 'b.txt'), 'base\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'init'])
  git(dir, ['switch', '-q', '-c', 'topic'])
  fs.writeFileSync(path.join(dir, 'a.txt'), 'topic\n')
  git(dir, ['commit', '-q', '-am', 'topic'])
  git(dir, ['switch', '-q', 'main'])
  fs.writeFileSync(path.join(dir, conflict ? 'a.txt' : 'b.txt'), 'main\n')
  git(dir, ['commit', '-q', '-am', 'main'])
  // 下準備のコミットが済んでからフックを置く
  fs.writeFileSync(
    path.join(dir, '.git/hooks/pre-commit'),
    `#!/bin/bash\nexec bash '${path.join(KIT_ROOT, 'harness/hooks/git/pre-commit.sh')}' "$@"\n`,
    { mode: 0o755 },
  )
  return { dir, marker }
}

/** git merge --no-commit topic（ぶつかっても例外にしない） */
export function mergeNoCommit(dir) {
  return spawnSync('git', ['-C', dir, 'merge', '--no-commit', '--no-ff', 'topic'], {
    env: cleanEnv({ HOME: dir }),
    encoding: 'utf8',
  })
}

/** フックを通す git commit */
export function commit(dir, msg = 'merge topic') {
  return spawnSync('git', ['-C', dir, 'commit', '-m', msg], { env: cleanEnv({ HOME: dir }), encoding: 'utf8' })
}

export function hasAutoMerge(dir) {
  return spawnSync('git', ['-C', dir, 'rev-parse', '-q', '--verify', 'AUTO_MERGE'], { env: cleanEnv({ HOME: dir }) }).status === 0
}

export function mergeHeadExists(dir) {
  return spawnSync('git', ['-C', dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'], { env: cleanEnv({ HOME: dir }) }).status === 0
}

export function gitPath(dir, name) {
  return path.resolve(dir, git(dir, ['rev-parse', '--git-path', name]))
}

export function ran(marker) {
  return fs.existsSync(marker)
}
