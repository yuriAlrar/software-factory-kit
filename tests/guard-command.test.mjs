import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_PROTECTED_PATHS, judgeCommand, stripHeredocBodies } from '../scripts/policy/guard-command.mjs'

const baseConfig = {
  projectRoot: '/repo',
  protectedPaths: [...DEFAULT_PROTECTED_PATHS],
  allowPaths: [],
  manifestPaths: [],
}

describe('policy/guard-command.mjs（#1・#21）', () => {
  it('#1 R1: 引用符内・sed 置換式中の保護パス文字列で誤検知しない', () => {
    // 非保護ファイル CLAUDE.md を編集し、置換文字列に .claude/CLAUDE.md を含む
    const ok = judgeCommand(`sed -i '' -e 's#old#.claude/CLAUDE.md#' CLAUDE.md`, baseConfig)
    assert.equal(ok.decision, 'allow')

    // 実際に保護ファイル .claude/CLAUDE.md を対象とする sed -i は拒否
    const ng = judgeCommand(`sed -i '' -e 's#a#b#' .claude/CLAUDE.md`, baseConfig)
    assert.equal(ng.decision, 'deny')

    const ngNoFlag = judgeCommand(`sed -i '' 's/a/b/' .githooks/commit-msg`, baseConfig)
    assert.equal(ngNoFlag.decision, 'deny')
  })

  it('#1 R1: ヒアドキュメント本文に保護パス名や rm / sed -i が含まれる gh issue create を許可する', () => {
    const cmd = `gh issue create --title "ハーネス改善" --body-file - <<'EOF'
## 目的
.claude/CLAUDE.md や .sfk/sync.sh に対して sed -i や rm が誤検知した。
echo x > .agents/hooks.json の例。
EOF`
    assert.doesNotMatch(stripHeredocBodies(cmd), /\.claude\/CLAUDE\.md/)
    assert.equal(judgeCommand(cmd, baseConfig).decision, 'allow')
  })

  it('#1 発生コメント: リポジトリ外の rm と正規の .sfk/sfk 実行を && で連結しても許可する', () => {
    const ok = judgeCommand(`rm /tmp/wiki-cache/old.md && ./.sfk/sfk wiki push "更新"`, baseConfig)
    assert.equal(ok.decision, 'allow')

    // 実際に保護ファイルを消す rm を連結した場合は拒否
    const ng = judgeCommand(`rm .claude/CLAUDE.md && ./.sfk/sfk status`, baseConfig)
    assert.equal(ng.decision, 'deny')
  })

  it('#21 R1: policy.protectedPaths と policy.protectedPathsAllow が guard-sfk-write と一貫して効く', () => {
    const allowCfg = { ...baseConfig, allowPaths: ['orca.yaml'] }
    assert.equal(judgeCommand('rm orca.yaml', allowCfg).decision, 'allow')
    assert.equal(judgeCommand('echo x > orca.yaml', allowCfg).decision, 'allow')
    assert.equal(judgeCommand('rm .claude/CLAUDE.md', allowCfg).decision, 'deny')

    const customCfg = { projectRoot: '/repo', protectedPaths: ['custom-secret/'], allowPaths: [], manifestPaths: [] }
    assert.equal(judgeCommand('rm custom-secret/key.txt', customCfg).decision, 'deny')
    assert.equal(judgeCommand('rm orca.yaml', customCfg).decision, 'allow')

    const disabledCfg = { projectRoot: '/repo', protectedPaths: [], allowPaths: [], manifestPaths: [] }
    assert.equal(judgeCommand('rm .claude/CLAUDE.md', disabledCfg).decision, 'allow')
  })

  it('#21 R2: git rm --cached は許可し、作業ツリーを消す git rm は拒否する', () => {
    assert.equal(judgeCommand('git rm --cached .claude/CLAUDE.md .claude/agents/implementer.md', baseConfig).decision, 'allow')
    assert.equal(judgeCommand('git rm .claude/CLAUDE.md', baseConfig).decision, 'deny')
  })

  it('リダイレクト・cp/mv・インラインスクリプトによる改ざんを拒否し、読み取り・.sfk/config.json を許可する', () => {
    assert.equal(judgeCommand('echo hack > .claude/CLAUDE.md', baseConfig).decision, 'deny')
    assert.equal(judgeCommand('cp /tmp/evil .agents/hooks.json', baseConfig).decision, 'deny')
    assert.equal(judgeCommand('cp .claude/CLAUDE.md /tmp/backup.md', baseConfig).decision, 'allow')
    assert.equal(judgeCommand(`node -e "fs.writeFileSync('.agents/hooks.json', '{}')"`, baseConfig).decision, 'deny')
    assert.equal(judgeCommand('rm -rf .sfk', baseConfig).decision, 'deny')
    assert.equal(judgeCommand('rm -rf .claude', baseConfig).decision, 'deny')
    assert.equal(judgeCommand('echo "{}" > .sfk/config.json', baseConfig).decision, 'allow')
    assert.equal(judgeCommand('cat .claude/CLAUDE.md', baseConfig).decision, 'allow')
  })
})
