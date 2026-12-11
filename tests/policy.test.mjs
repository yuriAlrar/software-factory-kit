import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { loadConfig, toPolicyObject } from '../scripts/config.mjs'
import {
  issueNumberOf,
  judgeCochange,
  judgeIssueBranch,
  judgeIssueLookup,
  judgeRetiredFiles,
  judgeSpecFiles,
  judgeSpecWrite,
  matchPath,
  mentionsIssue,
  readTrailers,
  specNameOf,
} from '../scripts/policy/lib.mjs'

const basePolicy = {
  specsDir: 'docs/specs/',
  branchFrom: 'origin/main',
  defaultBaseBranch: 'staging',
  issueBranch: '^feature/issue(\\d+)$',
  trailers: { noIssue: 'No-Issue', specUnchanged: 'Spec-Unchanged' },
  maintainedSpecs: ['core-api', 'widget'],
  cochangeRules: [
    { name: '共通コア', paths: ['packages/core/'], specs: ['core-api'] },
    { name: '各ウィジェット', paths: ['widgets/{name}/'], specs: ['{name}'] },
  ],
  retiredPaths: [
    { prefix: 'docs/legacy/', keep: ['docs/legacy/README.md'], reason: '廃止ディレクトリ' },
    { pattern: '^docs/specs/[^/]+/history\\.md$', reason: 'history.md は禁止' },
  ],
}

describe('config.mjs', () => {
  it('設定ファイルが無いディレクトリでもデフォルト設定で読み込める', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-cfg-'))
    try {
      const cfg = loadConfig(dir)
      assert.equal(cfg.kit.repo, 'yuriAlrar/software-factory-kit')
      assert.equal(cfg.kit.ref, 'main')
      assert.equal(cfg.project.name, path.basename(dir))
      assert.equal(cfg.project.specsDir, 'docs/specs')
      const policy = toPolicyObject(cfg)
      assert.deepEqual(policy.maintainedSpecs, [])
      assert.deepEqual(policy.cochangeRules, [])
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('.sfk/config.json の部分指定をデフォルトとディープマージする', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfk-cfg-'))
    try {
      fs.mkdirSync(path.join(dir, '.sfk'), { recursive: true })
      fs.writeFileSync(path.join(dir, '.sfk/config.json'), JSON.stringify({
        project: { name: 'oem-mono', docsDir: '_doc', specsDir: '_doc/specs/' },
        git: { defaultBaseBranch: 'dev-x370' },
      }))
      const cfg = loadConfig(dir)
      assert.equal(cfg.project.name, 'oem-mono')
      assert.equal(cfg.project.specsDir, '_doc/specs')
      assert.equal(cfg.git.defaultBaseBranch, 'dev-x370')
      assert.equal(cfg.git.trailers.noIssue, 'No-Issue')
      assert.equal(toPolicyObject(cfg).specsDir, '_doc/specs/')
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('policy/lib.mjs', () => {
  it('トレーラーを正しく抽出し、コメント行と空値を無視する', () => {
    const msg = 'タイトル\n\n# No-Issue: コメント\nNo-Issue: 誤字修正\nSpec-Unchanged:   \n'
    const t = readTrailers(msg)
    assert.equal(t.get('No-Issue'), '誤字修正')
    assert.equal(t.has('Spec-Unchanged'), false)
  })

  it('issue ブランチと No-Issue の判定を行う', () => {
    assert.equal(issueNumberOf('feature/issue42', basePolicy.issueBranch), 42)
    assert.equal(issueNumberOf('main', basePolicy.issueBranch), null)

    const ok = judgeIssueBranch('feature/issue42', new Map(), basePolicy)
    assert.deepEqual(ok, { kind: 'check', issue: 42 })

    const exempt = judgeIssueBranch('main', new Map([['No-Issue', '設定修正']]), basePolicy)
    assert.equal(exempt.kind, 'exempt')

    const ng = judgeIssueBranch('main', new Map(), basePolicy)
    assert.equal(ng.kind, 'violation')
    assert.match(ng.message, /origin\/main/)
  })

  it('issue lookup の各状態を判定する', () => {
    assert.equal(judgeIssueLookup(1, { kind: 'open' }).kind, 'ok')
    assert.equal(judgeIssueLookup(1, { kind: 'closed' }).kind, 'violation')
    assert.equal(judgeIssueLookup(1, { kind: 'missing' }).kind, 'violation')
    assert.equal(judgeIssueLookup(1, { kind: 'unknown', detail: 'offline' }).kind, 'warning')
  })

  it('matchPath と cochangeRules がプレースホルダ含め機能し、空ルールでも動く', () => {
    assert.deepEqual(matchPath('widgets/{name}/', 'widgets/clock/index.ts'), { name: 'clock' })
    assert.equal(matchPath('packages/core/', 'packages/other/a.ts'), null)

    const violations = judgeCochange(['packages/core/a.ts'], new Map(), basePolicy)
    assert.equal(violations.length, 1)

    const satisfied = judgeCochange(['packages/core/a.ts', 'docs/specs/core-api/R1.md'], new Map(), basePolicy)
    assert.equal(satisfied.length, 0)

    const exempted = judgeCochange(['packages/core/a.ts'], new Map([['Spec-Unchanged', 'リファクタ']]), basePolicy)
    assert.equal(exempted.length, 0)

    const emptyRules = judgeCochange(['packages/core/a.ts'], new Map(), { ...basePolicy, cochangeRules: [] })
    assert.equal(emptyRules.length, 0)
  })

  it('仕様書ファイル・retiredPaths・カスタム specsDir を正しく判定する', () => {
    assert.equal(specNameOf('docs/specs/core-api/R1.md'), 'core-api')
    assert.equal(specNameOf('docs/specs/README.md'), null)
    assert.equal(specNameOf('_doc/specs/foo.md', '_doc/specs/'), 'foo')

    assert.equal(judgeSpecFiles(['docs/specs/core-api/R1.md'], basePolicy).length, 0)
    assert.equal(judgeSpecFiles(['docs/specs/unknown/R1.md'], basePolicy).length, 1)

    assert.equal(judgeRetiredFiles(['docs/legacy/README.md'], basePolicy).length, 0)
    assert.equal(judgeRetiredFiles(['docs/legacy/old.md'], basePolicy).length, 1)
    assert.equal(judgeRetiredFiles(['docs/specs/core-api/history.md'], basePolicy).length, 1)

    assert.equal(judgeSpecWrite('docs/specs/core-api/R1.md', basePolicy).kind, 'allow')
    assert.equal(judgeSpecWrite('docs/specs/unknown.md', basePolicy).kind, 'deny')
    assert.equal(judgeSpecWrite('docs/specs/core-api/history.md', basePolicy).kind, 'deny')
  })

  it('PR 本文中の issue 番号参照を厳密に判定する', () => {
    assert.equal(mentionsIssue('issue: #12', 12), true)
    assert.equal(mentionsIssue('issue: #123', 12), false)
    assert.equal(mentionsIssue('fix #12.', 12), true)
  })
})
