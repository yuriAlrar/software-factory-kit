// init のときに testWatchPaths を実在するパスだけに絞る共通の仕組み（#3 R3・#33 R4）と、doctor との判定の一致
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { diagnoseConfig } from '../scripts/doctor-config.mjs'
import { classifyWatchPath, pruneWatchPaths } from '../scripts/watch-paths.mjs'
import { KIT_ROOT, cleanupTempDirs, isolatedEnv, makeTempDir, touch } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

describe('#3 R3・#33 R4 pruneWatchPaths', () => {
  it('#3 R3・#33 R4: 実在するパスだけを、元の順で残す（ファイル・ディレクトリ・末尾 / ・先頭 ./ を区別しない）', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'src/')
    touch(root, 'pyproject.toml')
    const r = pruneWatchPaths(root, ['tests', './src/', 'service', 'pyproject.toml'])
    assert.deepEqual(r.paths, ['./src/', 'pyproject.toml'])
    assert.deepEqual(r.dropped, ['tests', 'service'])
  })

  it('#3 R3・#33 R4: パターン（* ? [ を含む・: で始まる）は確かめずに残す', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'package.json')
    const r = pruneWatchPaths(root, ['app', '*.ts', 'package.json', ':(glob)**/*.vue', 'file?.js', '[ab].mjs'])
    assert.deepEqual(r.paths, ['*.ts', 'package.json', ':(glob)**/*.vue', 'file?.js', '[ab].mjs'])
  })

  it('#3 R3・#33 R4: 実在するパスが 1 つも無ければ、パターンがあっても空にする', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    assert.deepEqual(pruneWatchPaths(root, ['app', '*.ts']).paths, [])
    assert.deepEqual(pruneWatchPaths(root, []).paths, [])
  })

  it('#3 R3・#33 R4: ルートの外を指すもの（絶対パス・.. を含む）は外す', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'src/')
    const r = pruneWatchPaths(root, [path.dirname(root), '../', 'src/../src', 'src'])
    assert.deepEqual(r.paths, ['src'])
  })

  it('#3 R3・#33 R4: 壊れたシンボリックリンクも実在するものとして残す（git はリンク自体を追跡する）', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    fs.symlinkSync('nowhere', path.join(root, 'link'))
    assert.deepEqual(pruneWatchPaths(root, ['link']).paths, ['link'])
  })

  it('#3 R3・#33 R4: 配列でない・文字列でない要素は無視する', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'a')
    assert.deepEqual(pruneWatchPaths(root, null).paths, [])
    assert.deepEqual(pruneWatchPaths(root, [1, '', 'a']).paths, ['a'])
  })

  it('#3 R3・#33 R4: 前後に空白がある要素は、空白を外した値で判定し、外した値で残す', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'src/')
    const r = pruneWatchPaths(root, [' src ', '  nothere', ' *.py '])
    assert.deepEqual(r.paths, ['src', '*.py'])
    assert.deepEqual(r.dropped, ['nothere'])
  })
})

describe('#3 R3・#33 R4 init の CLI（watch-paths.mjs）', () => {
  it('#3 R3・#33 R4: .sfk/config.json に書き込めなければ 1 行知らせ、0 で終わる', { skip: process.getuid?.() === 0 }, () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    const home = makeTempDir(tempDirs, 'sfk-wp-home-')
    fs.mkdirSync(path.join(root, '.sfk'))
    const file = path.join(root, '.sfk/config.json')
    fs.writeFileSync(file, JSON.stringify({ commands: { testWatchPaths: ['nothere'] } }))
    fs.chmodSync(file, 0o444)
    const r = spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts/watch-paths.mjs'), root], { env: isolatedEnv(home), encoding: 'utf8' })
    assert.equal(r.status, 0)
    const lines = r.stderr.trim().split('\n')
    assert.equal(lines.length, 1)
    assert.match(lines[0], /testWatchPaths を絞れませんでした/)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).commands.testWatchPaths, ['nothere'])
  })
})

describe('#3 R3・#33 R4 doctor と init の判定の一致', () => {
  it('#3 R3・#33 R4: classifyWatchPath の判定どおりに doctor が WARN を出す（壊れたリンクは在る・.. は無いとみなす）', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    fs.mkdirSync(path.join(root, '.sfk'))
    fs.symlinkSync('nowhere', path.join(root, 'link'))
    touch(root, 'src/')
    const entries = ['link', ' src ', 'src/../src', 'nothere', '*.py']
    fs.writeFileSync(path.join(root, '.sfk/config.json'), JSON.stringify({ wiki: { enabled: false }, commands: { testWatchPaths: entries } }))
    assert.deepEqual(entries.map(e => classifyWatchPath(root, e).kind), ['present', 'present', 'outside', 'missing', 'pattern'])
    const r3 = diagnoseConfig(root, { env: { ...process.env, SFK_OFFLINE: '1' } }).filter(f => f.code === 'R3')
    const warn = r3.filter(f => f.level === 'WARN')
    assert.equal(warn.length, 1)
    assert.match(warn[0].message, /src\/\.\.\/src, nothere/)
    assert.doesNotMatch(warn[0].message, /link/)
    assert.equal(r3.filter(f => f.level === 'INFO').length, 1)
  })
})
