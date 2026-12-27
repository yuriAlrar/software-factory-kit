<!-- このファイルは sfk（software-factory-kit）が AGY プラグイン（.agents/plugins/sfk/rules/AGENTS.md）として自動同期で管理します。プロジェクト固有の規約はリポジトリルートの CLAUDE.md と .sfk/config.json を参照してください。 -->

# 共通開発プロセス（Antigravity / AGY 読み替えガイド）

> **作業開始前の必須確認**: AGY はリポジトリルートの `CLAUDE.md` や `.claude/CLAUDE.md` を自動読み込みしません。コードの調査・変更・レビューに入る前に、必要に応じて以下を `read_file` で確認してください。
> - リポジトリルートの **`CLAUDE.md`**（プロジェクト固有の技術スタック・設計規約・コマンド）
> - **`.sfk/config.json`**（ブランチ・テストコマンド・ポリシー設定）
> - **`.claude/CLAUDE.md`**（共通開発プロセス・手順 1〜7 の詳細正本）

このファイルでは、Antigravity（AGY）で同じ Issue 駆動開発（IDD）とサブエージェント・オーケストレーションを回すための要点と読み替えを定めます。

## issue 駆動とブランチ・コミット

- 作業は GitHub issue で切ります（無ければユーザーと決めて `.github/ISSUE_TEMPLATE/feature.yml` の形で立てる）。
- `.sfk/config.json` の `git.branchFrom`（既定 `origin/main`）から `feature/issue<N>` を切って作業します。
  - 切ったあと、sfk の保護パスに未コミットの差分が残っていないかを `.sfk/sfk doctor` で確かめます（一覧は `.sfk/sfk status`。気になるパスだけなら `git status --short -- <パス>`）。残っていたら直さずに人に伝え、同期の取り込みとしてコミットするか、起点の版に戻すかを決めてもらいます。
- ブランチを切る前に、`run_command` で触るファイルについて `git diff --stat <branchFrom> <defaultBaseBranch> -- <パス>` を見ます。差があれば差の行数を添えてユーザーに起点を確かめます（差が 0 行なら確かめずに進む。起点を宛先にしたときの扱いは `.claude/CLAUDE.md` の手順 1）。
- `main`・`staging` 等のリリースブランチには直接コミットしません。設定や資料の小さな直しで issue が要らないときだけ、コミットメッセージに `No-Issue: <理由>` を書きます。
- 機能の仕様は **作業の issue 本文** に書きます。保守する仕様書（`.sfk/config.json` の `policy.maintainedSpecs`）に触れるときだけ対応する仕様書も直し、PR 本文に `## 仕様の変更点`（`.sfk/sfk spec-changes` の出力）を貼ります。
- コミットはひとまとまりの作業と最終確認が終わった時点で行います（`--no-verify` 等で `.githooks/` を飛ばさない）。
- プッシュと PR は、ユーザーに言われたとき、または手順 7 の条件を満たしたときに `review-requester` に任せて行います。

## 進め方を選ぶ（シングルエージェントか、オーケストレーションか）

作業を始める前にメインが重さを判断し、最初の返答で 1 行だけ伝えます（ユーザー指定があればそれに従う）。

- **シングルエージェント**: UI の微調整、原因が明確なバグ修正、数ファイル・要件追加 1〜2 個までの作業、調査・質問回答、設定変更、試作。
- **オーケストレーション**: 新機能や計算ロジックの追加、要件が多い・曖昧で確認が要る作業、複数画面・ファイルにまたがる変更、テストの独立性を特に保ちたい変更。
- どちらの進め方でも、メインが保守する仕様書を自分で直したら（オーケストレーションの途中でユーザーの小さな追加の指示を受けたときも）、同じ作業で作業の issue の本文の該当する要件と「保守する仕様書の変更」の行も直します（または `spec-writer` に本文だけを直させる）。

## AGY でのサブエージェント・オーケストレーション

5 担当のプロンプト正本は `.claude/agents/<担当>.md` を共用します（二重管理しません）。

### 呼び出し方

1. 呼び出す担当の `.claude/agents/<担当>.md` を `read_file` で読む。
2. frontmatter の説明と本文をそのまま使って `define_subagent` で担当を定義する（同じ会話で 2 回目以降は定義済みを再利用する）。
3. `invoke_subagent` で実行する。完了通知は自動で届くためポーリングしない。

| 担当（`Name`） | プロンプト正本 | `EnableWriteTools` | 推奨 `Model` | 役割と情報の隔離 |
| --- | --- | --- | --- | --- |
| `spec-writer` | `.claude/agents/spec-writer.md` | `true` | `pro`（または `inherit`） | 機能の仕様を issue 本文へ、保守対象のみ `<specsDir>` へ書く |
| `implementer` | `.claude/agents/implementer.md` | `true` | `inherit` | 確定した仕様どおりに実装する（テスト・仕様書・issue は触らない） |
| `unit-tester` | `.claude/agents/unit-tester.md` | `true` | `inherit` | 仕様だけからテスト計画を issue のコメントに出し、そのあと仕様と「要件と関数の対応表」だけから単体テストを書く（実装の説明を渡さない） |
| `code-reviewer` | `.claude/agents/code-reviewer.md` | `true` | `pro`（または `inherit`） | 実装・テストをレビューし、この PJ の Wiki（`.sfk/sfk wiki`）を更新する（実装・テスト・仕様書は触らない） |
| `review-requester` | `.claude/agents/review-requester.md` | `true` | `flash` | ブランチを push して `.sfk/sfk pr-base` 宛てに PR を出す（コード・仕様・issue は触らない） |

### 手順（1〜7）

手順 1〜7（1: 仕様 → 2: 実装とテスト計画 → 3: テスト → 4: 判定 → 5: レビュー（3 回差し戻しで打ち止め）→ 6: 最終確認 → 7: レビュー依頼と振り返り）は `.claude/CLAUDE.md` に従います。

- ハーネス（`sfk`）に機能を足す作業では、仕様を決める前に、IDE（Claude Code・Antigravity・VSCode・Orca）がすでに同じ機能を持っていないかを資料で確かめます（参照先は `.claude/CLAUDE.md` の手順 1。Orca は `sfk` リポジトリの `docs/orca.md`）。
- オーケストレーション時は、メインは仕様・実装・テストを自分で書かず、受け渡し・判定・最終確認・振り返りを担います。
- 手順 1 の最初と、フォローアップの作業を提案する前に、`run_command` で `gh pr list --state open --json number,title,headRefName,files` を実行して開いた PR を見ます。変更するファイルや目的が重なる PR があれば、仕様と提案にその PR 番号と関係（前提・衝突・重複）を書きます。
- 手順 2 では、互いに独立した要件ごとに `implementer` を複数 `invoke_subagent` で並列に動かし（触るファイルを担当ごとに分ける）、同時に `unit-tester` にテスト計画を出させます（直列にするときは理由を 1 行伝える）。
- `implementer` の報告の「判断したところ」に「許可側に緩める判断」があれば、手順 1 に戻って緩めてよいかをユーザーに確かめます。
- `unit-tester` へは、計画の段階では「issue 番号（と保守仕様書のパス）」だけを、テストを書く段階ではそれに加えて「`implementer` 報告の『要件と関数の対応表』」だけを渡します。実装の中身・説明・想定ケースは渡しません。計画を確かめ、ユーザーの承認を待つかを決めてからテストを書かせます。
- `code-reviewer` からの差し戻しは、「実装担当への指摘」を `implementer` に、「テスト担当への指摘」を `unit-tester` に、それぞれ該当箇所だけを渡します。
- 手順 7 では `review-requester` を `invoke_subagent` でバックグラウンド起動し、その間にメインがスキル `harness-issues`（`.claude/skills/harness-issues/SKILL.md`）で振り返り、改善点があれば `sfk` リポジトリの issue に積みます。

### `.claude/` の記述の AGY 向け読み替え

`.claude/CLAUDE.md`・`.claude/agents/*.md` の中で Claude Code 固有の名前が出た場合は以下のように読み替えます。

- ツール名: `Read` → `read_file`、`Write` → `write_file`、`Edit` → `edit_file`、`Bash` → `run_command`
- スキル: `.agents/skills.json` 経由で `.claude/skills/`（`harness-issues` および PJ 固有スキル）が読み込まれる
- フック: `.agents/hooks.json` が `.sfk/run-hook.sh` 経由で `.claude/settings.json` と同一のガード・同期を行う
- PR 本文末尾の署名行は任意（AGY で作成した場合は `🤖 Generated with Antigravity` としてもよい）
