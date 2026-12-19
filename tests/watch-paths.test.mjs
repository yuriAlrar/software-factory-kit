// init のときに testWatchPaths を実在するパスだけに絞る共通の仕組み（#3 R3・#33 R4）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { pruneWatchPaths } from '../scripts/watch-paths.mjs'
import { cleanupTempDirs, makeTempDir, touch } from './helpers/preset-init.mjs'

const tempDirs = []
afterEach(() => cleanupTempDirs(tempDirs))

describe('pruneWatchPaths', () => {
  it('実在するパスだけを、元の順で残す（ファイル・ディレクトリ・末尾 / ・先頭 ./ を区別しない）', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'src/')
    touch(root, 'pyproject.toml')
    const r = pruneWatchPaths(root, ['tests', './src/', 'service', 'pyproject.toml'])
    assert.deepEqual(r.paths, ['./src/', 'pyproject.toml'])
    assert.deepEqual(r.dropped, ['tests', 'service'])
  })

  it('パターン（* ? [ を含む・: で始まる）は確かめずに残す', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'package.json')
    const r = pruneWatchPaths(root, ['app', '*.ts', 'package.json', ':(glob)**/*.vue', 'file?.js', '[ab].mjs'])
    assert.deepEqual(r.paths, ['*.ts', 'package.json', ':(glob)**/*.vue', 'file?.js', '[ab].mjs'])
  })

  it('実在するパスが 1 つも無ければ、パターンがあっても空にする', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    assert.deepEqual(pruneWatchPaths(root, ['app', '*.ts']).paths, [])
    assert.deepEqual(pruneWatchPaths(root, []).paths, [])
  })

  it('ルートの外を指すもの（絶対パス・.. を含む）は外す', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'src/')
    const r = pruneWatchPaths(root, [path.dirname(root), '../', 'src/../src', 'src'])
    assert.deepEqual(r.paths, ['src'])
  })

  it('壊れたシンボリックリンクも実在するものとして残す（git はリンク自体を追跡する）', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    fs.symlinkSync('nowhere', path.join(root, 'link'))
    assert.deepEqual(pruneWatchPaths(root, ['link']).paths, ['link'])
  })

  it('配列でない・文字列でない要素は無視する', () => {
    const root = makeTempDir(tempDirs, 'sfk-wp-')
    touch(root, 'a')
    assert.deepEqual(pruneWatchPaths(root, null).paths, [])
    assert.deepEqual(pruneWatchPaths(root, [1, '', 'a']).paths, ['a'])
  })
})
