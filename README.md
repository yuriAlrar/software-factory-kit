# sfk（software-factory-kit）

Claude Code・Antigravity（AGY）・VSCode・Orca に対応した、汎用 AI エージェント開発ハーネス＆自動配布キットです。

Issue 駆動開発（IDD）、5 担当サブエージェント・オーケストレーション、Git / エージェント / CI 連動ポリシーガード、GitHub Wiki レビューナレッジ管理、セルフフィードバック集約を、**外部 npm 依存ゼロ**で各プロジェクトへ自動配布・最新化できます。

## クイックスタート

対象プロジェクトのルートで以下を実行するだけで、ブートストラップ・各 IDE / エージェントフック・初期設定が配置され、最新版のハーネスが展開されます。

```bash
# Nuxt / TypeScript プロジェクト
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset nuxt

# Python プロジェクト
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset python

# マルチアプリ / モノレポ
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset monorepo
```

導入後、環境診断を実行してください：

```bash
./.sfk/sfk doctor
```

## 自動同期の仕組み（イベント駆動ブートストラップ）

各プロジェクトのリポジトリには最小限のシムと PJ 固有設定（`.sfk/config.json`）だけをコミットし、ハーネス本体は `.gitignore` 管理で自動展開します。

| ツール | 発火トリガー | 動作 |
| --- | --- | --- |
| **Git フック（共通・主なきっかけ）** | 共通フック置き場の中継（`post-checkout` のブランチ切り替え・`post-merge`・`post-rewrite` の rebase） | `git pull`・`git switch`・`git rebase` などの後に、エディタに関係なく裏で自動同期 |
| **Git Worktree（共通）** | 共通フック置き場の中継（`post-checkout`） | `git worktree add` 直後に自動展開（オフライン時は親リポから引き継ぎ） |
| **Orca** | `orca.yaml`（`scripts.setup` + `wait-for-setup`） | 新規 Worktree 作成時、**エージェント起動前**に自動展開 |
| **VSCode** | `.vscode/tasks.json`（`runOn: folderOpen`） | フォルダを開いたときに自動同期（clone 直後でフックがまだ無いときの最初の 1 回を担う） |
| **Claude Code** | `.claude/settings.json`（`SessionStart`）+ `.worktreeinclude` | セッション開始時に自動同期＆issue 本文を注入（issue 本文の注入を担う）。Worktree 作成時は親リポからも引き継ぎ |
| **Antigravity (AGY)** | `.agents/hooks.json`（`SessionStart`） | セッション開始時に自動同期＆issue 本文を注入 |
| **手動** | `./.sfk/sfk update` | TTL を無視して今すぐ最新をフェッチ＆再展開 |

**Git フックからの同期の挙動**
- 同期の主なきっかけは Git フックです（`post-checkout` のブランチ切り替え・`post-merge`・`post-rewrite` の rebase）。VS Code 以外のエディタやターミナルだけで作業していても最新が届きます。取りに行く間隔は `kit.syncIntervalSeconds` に従います。
- フックからの同期は別プロセスで裏に回り、Git の操作を待たせません。標準入出力は `/dev/null` につなぎ、端末を閉じても止まりません。`git worktree add` の同期だけは、展開と写しが終わるまで待たせます。
- 同時に走る同期は 1 本だけです。ロックは `<git-common-dir>/sfk-sync.lock`（全 worktree 共通）に置き、残っていても `pid=` のプロセスが無い・`started=` から 600 秒以上たったロックは古いとみなして取り直します（形が壊れたロックは更新時刻で見ます）。ロックがあれば同期せずに抜け、次のきっかけで追いつきます。
- rebase・merge・cherry-pick・revert・bisect の途中は、終わるまで（最大 60 秒）待ってから同期します。
- 中継が置かれる前（clone 直後・この変更を含むキットが初めて届く前）は、フックからの同期は走りません。最初の 1 回は VS Code のタスク・セッション開始・`sfk init`・worktree 作成のどれかが担います。

## 自動同期とアップグレード（コマンドは `./.sfk/sfk update` 1 本）

- **日常の更新（自動同期）**: ハーネス本体（`.sfk/kit/`・エージェント定義・ルール・シム実体）に加え、**Git フック本体（`.sfk/.githooks/`）や `.worktreeinclude` も `.gitignore` 側で自動同期**されます。新フックやルール改修は作業ツリーの `git status` を汚さず全 PJ へ自動反映されます。
- **Git 管理テンプレート（`.claude/settings.json` 等）に変更があるとき**:
  - 自動同期時に差分を自動検知し、**Claude Code（画面通知 `systemMessage`）・Antigravity（チャット内 `user_markdown`）・VSCode / Orca（タスク / Setup ログ。`kit.desktopNotify: true` で OS 通知も可）** でアナウンスします。
  - 開発者は **いつでも `./.sfk/sfk update` 1 コマンドを実行するだけ** で、キット最新化・不足ファイル補完・`.claude/settings.json` 等の **非破壊自動マージ**（PJ 固有設定を保持したまま不足キーだけ追記）まで完了します。

```bash
./.sfk/sfk update   # ハーネス最新化 ＋ シム・設定テンプレートの非破壊自動マージ
./.sfk/sfk doctor   # 健全性確認
```

**シムは入口で、処理の本体はキット側（`.sfk/kit/`）にあります。** コミットされた `.sfk/sync.sh`・`.sfk/sfk` は、キットの同期の本体・CLI に処理を任せる小さなシムなので、キットが自動同期で新しくなれば、シムを書き換えたりコミットしたりしなくても最新の同期処理が動きます。シムを直すのは、任せる手順を変えるときだけです。シムが古いと `./.sfk/sfk doctor` が `[WARN]` を出し、`./.sfk/sfk update` が書き換えたシムのコミットを案内します（1 人がコミットすれば全員に届きます）。**#94 より前のシムの導入先は、一度 `./.sfk/sfk update` を実行して、新しいシムをコミットしてください。**

## sfk 管理ファイルの保護（AI の書き込み禁止）

`.sfk/kit/`・`.sfk/{sync.sh,run-hook.sh,sfk}`・`.githooks/`・`.agents/`・`orca.yaml`・`.claude/settings.json`・`.claude/agents/` などの sfk 管理ファイルは、**AI エージェントからの書き込みを禁止し、読み取りは許可**します（**`.sfk/config.json` は PJ 固有設定の更新用に例外として書き込み許可**）。Claude Code では `PreToolUse` フック・`permissions.deny`・`sandbox.filesystem.denyWrite` の 3 層、AGY では `PreToolUse` フック（ファイル編集＋シェルコマンド改ざん検知）および任意のグローバル権限スニペット（`templates/agents/permissions-snippet.json`）で止めます。対象の調整は `.sfk/config.json` の `policy.protectedPaths`（既定に追加）/ `policy.protectedPathsAllow`（例外）で行い、実効の保護対象は `./.sfk/sfk status` で確認できます。詳細は [アーキテクチャ設計 §4](docs/architecture.md) を参照してください。

## ローカル補助 CLI（`.sfk/sfk`）

```bash
./.sfk/sfk update              # TTL を無視して強制フェッチ＆再展開（alias: fetch）
./.sfk/sfk sync                # 通常同期（TTL 判定付き）
./.sfk/sfk status              # 適用中の版・取得元・同期ファイル数・git hooks 状態
./.sfk/sfk doctor              # 依存ツール・フック・設定ファイル（中身が PJ と合うかも）・依存ディレクトリの健全性診断
./.sfk/sfk pr-base --why       # 積み上げ PR の宛先ブランチ判定
./.sfk/sfk spec-changes        # 保守する仕様書の変更点一覧を出力
./.sfk/sfk spec-next <名前>    # 保守する仕様書の次要件番号を採番
./.sfk/sfk wiki pull|path|push # 各 PJ の GitHub Wiki（Review-knowledge）操作
./.sfk/sfk wiki item <ID>...   # Wiki 写しの観点ページから `### <ID>` の項目だけを抜き出す
```

`doctor` は、PJ にコミットすべきシム（`.sfk/config.json`・`.sfk/{sfk,sync.sh,run-hook.sh}`・`.claude/settings.json`・`.agents/{hooks,skills}.json`・`.vscode/tasks.json`・`orca.yaml`・`.github/` のテンプレート・`docs/agents/`・`.gitignore`）が git で追跡されているかも確かめ、置かれているのに未追跡なら `[WARN]` とコミットのための `git add` のコマンドを出します。`.gitignore` で外しているシムは `[INFO]` で知らせるだけです。git のリポジトリでないときは確かめず、git が失敗したときは「確かめられませんでした」の `[WARN]` を出します。`init` も最後に、コミットすべきファイルの一覧を出します。

## ナレッジとフィードバックの循環

- **レビュー観点**: 各プロジェクトの GitHub Wiki（`Review-knowledge`）に蓄積し、複数 PJ で共通する観点は定期的に `sfk` 側へ吸い上げて還元します。
- **ハーネス・エージェント・フックの振り返り・不具合**: スキル `harness-issues` により、既定で本リポジトリ（`yuriAlrar/software-factory-kit`）の Issue に発生元 PJ 名付きで集約します。

## ディレクトリ構成

- `bin/`: ローカル補助 CLI 本体（`sfk`）
- `harness/`: ルール正本（`rules/`）、5 担当サブエージェント（`agents/`）、共通スキル（`skills/`）、Claude/AGY/Git 共通フック（`hooks/`）
- `scripts/`: 外部依存ゼロの Node ESM ポリシー・運用スクリプト群
- `sync/`: 2 段階 Fetch/Deploy 同期エンジン・初期化スクリプト
- `templates/`: PJ 初回導入テンプレート・プリセット（`nuxt` / `python` / `monorepo`）
- `tools/`: 将来のソフトウェアファクトリー用ツール拡張領域
- `tests/`: `node --test` による自動テスト一式

## ドキュメント

- [アーキテクチャ設計](docs/architecture.md)
- [プロジェクト導入・開発者オンボーディング](docs/onboarding.md)
- [`.sfk/config.json` リファレンス](docs/config-reference.md)

## キット自身のテスト実行

```bash
npm test
```
