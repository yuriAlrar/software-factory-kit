// #5 R1 R2: doctor と init が使うシムの一覧（common.sh の sfk_committed_shim_paths）が、
// scripts/upgrade-templates.mjs が置くもの ＋ init が作る .sfk/config.json と一致する。
// 片方だけ直したときに気づくためのテスト。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { planAndApply } from '../scripts/upgrade-templates.mjs'

const KIT_ROOT = path.resolve(import.meta.dirname, '..')
const BASH = ['/bin/bash', '/usr/bin/bash'].find(p => fs.existsSync(p)) ?? 'bash'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-shimlist5-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

function shimList() {
  const r = spawnSync(BASH, ['-c', '. "$1"; sfk_committed_shim_paths', 'bash', path.join(KIT_ROOT, 'harness/hooks/lib/common.sh')], { encoding: 'utf8', timeout: 30000 })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.split('\n').filter(Boolean)
}

describe('#5 シムの一覧と配置の一覧の突き合わせ', () => {
  it('#5 R1 R2: sfk_committed_shim_paths は、upgrade-templates.mjs が空の PJ に置くファイルと .sfk/config.json をちょうど含む', () => {
    // git でない空のディレクトリでは、git の入口（git:*）以外の、置くものがすべて「作る」として挙がる
    const placed = planAndApply({ projectRoot: tmp, kitDir: KIT_ROOT, apply: false })
      .map(c => c.file)
      .filter(f => !f.startsWith('git:'))
    const expected = [...new Set([...placed, '.sfk/config.json'])].sort()
    assert.deepEqual([...shimList()].sort(), expected)
  })

  it('#5: 一覧に重複が無い', () => {
    const list = shimList()
    assert.equal(new Set(list).size, list.length)
  })
})
