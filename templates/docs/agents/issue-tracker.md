# Issue tracker: GitHub

このリポジトリのタスクおよび機能仕様は GitHub Issues で管理します。操作には `gh` CLI を使用します。

## 基本コマンド

- **Issue 作成**: `gh issue create --title "..." --body-file "<一時フォルダ>/issue.md"`（`<一時フォルダ>` は `mktemp -d "$TMPDIR/issue.XXXXXX"` で作った自分だけのフォルダのパス。`$TMPDIR` の直下に決まった名前で置かない）
- **Issue 参照**: `gh issue view <number> --json number,title,body,labels,comments`
- **Issue 一覧**: `gh issue list --state open --json number,title,labels`
- **コメント追記**: `gh issue comment <number> --body "..."`
- **ラベル操作**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **クローズ**: `gh issue close <number> --comment "..."`

## issue 駆動（IDD）の決まり

コミットフック（`.githooks/`）・エージェントフック（`.sfk/run-hook.sh`）・CI の `policy` ジョブが同じルールを検証します。

- **作業は issue で切る**: 1 つの issue に 1 つのまとまり。大きいものは親 issue と子 issue に分ける。
- **機能の仕様は issue の本文に書く**: `.github/ISSUE_TEMPLATE/feature.yml` の形式（目的・要件 R1, R2…・受け入れ条件・対象外）。変更履歴はコメントに残す。
- **ブランチと PR**: `.sfk/config.json` の `git.branchFrom` から `feature/issue<N>` を切り、PR 本文に `issue: #N` を記載し、次の行に `sfk: <.sfk/sfk version の出力>` の行（PR の作業に使った sfk の版。例: `sfk: v0.2.0（29dc2670074e）`）を書く。宛先がリポジトリのデフォルトブランチの PR には、マージで issue が閉じるよう `Closes #N` も書く（issue を複数 PR に分けて閉じたくないときは `Refs #N`）。デフォルトブランチ以外が宛先の PR には `Closes` を書かない。CI の `policy` ジョブは、デフォルトブランチ宛てで `Closes #N` も `Refs #N` も無い PR に警告を出す。リポジトリ設定で issue の自動クローズを切っていると閉じない。
- **保守する仕様書（オプトイン）**: `.sfk/config.json` の `policy.maintainedSpecs` に登録された対象に触れるときのみ対応する仕様書も更新し、PR 本文に `## 仕様の変更点`（`./.sfk/sfk spec-changes`）を貼る。
- **セルフフィードバック**: ハーネス・エージェント・フックの改善や不具合は、スキル `harness-issues` で `sfk` リポジトリ（`.sfk/config.json` の `kit.feedbackRepo`）の issue に集約する。
- **例外**: 設定や誤字の小さな直しで issue が不要な場合のみ、コミットメッセージに `No-Issue: <理由>` を書く。
