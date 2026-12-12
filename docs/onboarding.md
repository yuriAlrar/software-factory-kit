# プロジェクト導入・開発者オンボーディングガイド

## 1. 新規・既存プロジェクトへの導入（管理者が 1 回実施）

対象プロジェクトのルートディレクトリで `install.sh` を実行します。

```bash
# Nuxt / TypeScript 向け
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset nuxt

# Python 向け
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset python

# マルチアプリ / モノレポ向け
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset monorepo
```

### 導入後に確認・調整すること

1. **`.sfk/config.json` をプロジェクトに合わせて調整**
   - `git.branchFrom` / `git.defaultBaseBranch`（例: `staging`, `main`, `dev-x370` 等）
   - `commands`（`test`, `testChanged`, `lint`, `typecheck`, `preCommitTest`, `testWatchPaths`）
   - 保守する仕様書がある PJ のみ `policy.maintainedSpecs`・`policy.cochangeRules`
   - PJ 固有の追加チェック（例: `surface.mjs` 等）があれば `policy.customCommitChecks` / `customPrChecks`
2. **ルート `CLAUDE.md` にプロジェクト固有規約を記載**
   - 技術スタック・ディレクトリ構成・コーディング規約・ドメイン知識をルート `CLAUDE.md` にまとめます（`.claude/CLAUDE.md` は `sfk` が自動管理します）。
3. **既存設定ファイルのマージ（既存 PJ の場合）**
   - `init.sh` は既存の `.claude/settings.json`・`.agents/hooks.json`・`.vscode/tasks.json`・`orca.yaml`・`.githooks/*` を上書きしません。既存ファイルがある場合は `.sfk/kit/templates/` を参考にフック呼び出し（`.sfk/run-hook.sh` / `.sfk/sync.sh`）と、`.claude/settings.json` の `sandbox.filesystem.denyWrite` / `permissions.deny`（sfk 管理ファイルの書き込み禁止）をマージしてください。
4. **診断してコミット**
   ```bash
   ./.sfk/sfk doctor
   ```
   問題がなければ、生成されたシム・設定・`.gitignore` 変更をコミットします（自動同期ファイルは `.gitignore` されるため差分に出ません）。

---

## 2. 開発者のセットアップ（clone 後の初回）

プロジェクトに `sfk` が導入済みであれば、開発者は以下のいずれかで自動的に最新ハーネスが配置されます。

### 必要なローカルツール
- `git`, `node`（v20 以上）, `jq`, `curl`, `tar`, `gh`（GitHub CLI・認証済み）

### ツール別の初回設定

- **Git Worktree（手動 `git worktree add` を含む全ツール）**:
  - `.githooks/post-checkout` が新規 worktree 作成時を検知し、自動でハーネスを展開します（オフラインかつキャッシュ空のときは親リポから自動引き継ぎ）。
- **Orca IDE**:
  - `orca.yaml` がリポジトリに含まれていれば、新規 Worktree 作成時に自動で `.sfk/sync.sh` が完了してからエージェントが起動します（追加設定不要）。
- **VSCode**:
  - フォルダを開くと初回に「Automatic Tasks in Folder」を許可するか確認が表示されます。許可すると、以降はフォルダを開くたびにバックグラウンドで自動同期されます（コマンドパレット → `Tasks: Manage Automatic Tasks` でも変更可能）。
- **Claude Code**:
  - セッション開始時（`SessionStart`）に自動同期されます。また、`.worktreeinclude` により Claude Code の worktree 作成時にも親リポから自動コピーされます。
  - なお、Claude Code 直接起動時に更新が発生した場合、エージェント定義・`.claude/CLAUDE.md` の変更は次回セッションから反映されます（更新時はメッセージで 1 行通知されます）。すぐに反映したい場合はセッションを再起動してください。
- **Antigravity (AGY)**:
  - セッション開始時（`SessionStart`）に自動同期され、AGY ローカルプラグイン（`.agents/plugins/sfk/rules/AGENTS.md`）として共通プロセスが常時自動ロードされます（`.agents/skills.json`・`.agents/hooks.json` も有効）。
  - プロジェクト固有のルート `CLAUDE.md` も AGY 起動時に自動インラインしたい場合は、任意でルート `AGENTS.md` に `@[プロジェクト固有規約](CLAUDE.md)` を記載してください（`AGENTS.md` が無い場合でもプラグイン側ルールから `CLAUDE.md` 参照を案内します）。
- **手動ですぐ最新化したいとき**:
  ```bash
  ./.sfk/sfk update
  ./.sfk/sfk status
  ```

---

## 3. 導入済み PJ のアップグレード

普段のハーネス・フック実体（`.sfk/.githooks/` 含む）・エージェント定義の更新は**完全自動**です。
`.claude/settings.json` などの Git 管理テンプレート側に新しい設定（例: `sandbox.filesystem.denyWrite` の追加など）が入った場合は、各ツールの起動時に自動で通知が出ます：

- **Claude Code**: セッション開始時に `systemMessage` で画面通知
- **Antigravity (AGY)**: セッション開始時にチャット内マークダウン（`user_markdown`）で通知
- **VSCode / Orca**: `folderOpen` タスク / Setup ログに出力（`.sfk/config.json` で `kit.desktopNotify: true` にすると OS デスクトップ通知も発火）

通知が出たら、プロジェクトルートで **`./.sfk/sfk update`** を実行して変更をコミットするだけです（`init.sh` の再実行や手動マージは不要です）。

```bash
./.sfk/sfk update   # 最新キット取得 ＋ 不足ファイル補完 ＋ JSON 非破壊自動マージ
git diff            # 差分を確認してコミット
```

### sfk 管理ファイルへの書き込み禁止（AI 向けガード）

`.sfk/kit/`・`.sfk/{sync.sh,run-hook.sh,sfk}`・`.githooks/`・`.agents/`・`orca.yaml`・`.claude/settings.json` などは、AI エージェントからの書き込みを禁止しています（読み取りはすべて可能。人間の編集は制限しません）。

- **`.sfk/config.json` は既定で編集許可**しています（PJ 固有コマンド・ブランチ・ポリシーの調整と即時反映のため）。`.sfk/config.json` も禁止したい場合は `policy.protectedPaths` に追加してください。
- エージェントが Bash / `run_command` から保護ファイルを直接書き換える操作は、Claude Code では `sandbox.filesystem.denyWrite`＋フック、AGY では `PreToolUse` フック（`guard-sfk-command.sh`）でブロックされます。
- AGY のグローバル設定（`~/.gemini/antigravity-cli/settings.json`）でツール権限レベルの上乗せ保護を行いたい場合は、`.sfk/kit/templates/agents/permissions-snippet.json` を取り込めます。
- 対象の一覧と層構成は [アーキテクチャ設計 §4](architecture.md) を参照してください。
