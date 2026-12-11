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
| **Git Worktree（共通）** | `.githooks/post-checkout` | `git worktree add` 直後に自動展開（オフライン時は親リポから引き継ぎ） |
| **Orca** | `orca.yaml`（`scripts.setup` + `wait-for-setup`） | 新規 Worktree 作成時、**エージェント起動前**に自動展開 |
| **VSCode** | `.vscode/tasks.json`（`runOn: folderOpen`） | フォルダを開いたときに自動同期 |
| **Claude Code** | `.claude/settings.json`（`SessionStart`）+ `.worktreeinclude` | セッション開始時に自動同期＆issue 本文を注入。Worktree 作成時は親リポからも引き継ぎ |
| **Antigravity (AGY)** | `.agents/hooks.json`（`SessionStart`） | セッション開始時に自動同期＆issue 本文を注入 |
| **手動** | `./.sfk/sfk update` | TTL を無視して今すぐ最新をフェッチ＆再展開 |

## ローカル補助 CLI（`.sfk/sfk`）

```bash
./.sfk/sfk update              # TTL を無視して強制フェッチ＆再展開（alias: fetch）
./.sfk/sfk sync                # 通常同期（TTL 判定付き）
./.sfk/sfk status              # 適用中の版・取得元・同期ファイル数・git hooks 状態
./.sfk/sfk doctor              # 依存ツール・フック・設定ファイルの健全性診断
./.sfk/sfk pr-base --why       # 積み上げ PR の宛先ブランチ判定
./.sfk/sfk spec-changes        # 保守する仕様書の変更点一覧を出力
./.sfk/sfk spec-next <名前>    # 保守する仕様書の次要件番号を採番
./.sfk/sfk wiki pull|path|push # 各 PJ の GitHub Wiki（Review-knowledge）操作
```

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
