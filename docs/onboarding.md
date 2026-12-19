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
2. **`orca.yaml` の `worktree.sharedDirectories` を PJ に合わせる（Orca を使う PJ のみ）**
   - 新しい Worktree を作ったとき、依存（`node_modules` 等）が無いままでは Lint・型チェック・テストを 1 つも実行できません。`orca.yaml` に次を書いておくと、Orca が Worktree 作成時にメインチェックアウトの依存ディレクトリへシンボリックリンクを張ります。
     ```yaml
     worktree:
       sharedDirectories:
         - node_modules
     ```
   - 対象は **gitignore 済みのディレクトリのみ**です（ファイルは `worktree.include`）。**グロブは展開されない**ため、monorepo は `apps/web/node_modules` のように列挙します。存在しないエントリは警告なく無視されるため、使わない PJ はそのままで構いません。リンク先に既に実体があれば上書きされません。
   - この一覧が設定の正本です。`./.sfk/sfk doctor` とセッション開始フックは、ここに書かれたディレクトリが Worktree 側に無ければ「初期化が未了」と知らせます（インストールやリンクの実行はしません）。
3. **ルート `CLAUDE.md` にプロジェクト固有規約を記載**
   - 技術スタック・ディレクトリ構成・コーディング規約・ドメイン知識をルート `CLAUDE.md` にまとめます（`.claude/CLAUDE.md` は `sfk` が自動管理します）。
4. **既存設定ファイルのマージと旧ハーネス整理（既存 PJ の場合）**
   - `init.sh` / `./.sfk/sfk update` は既存の `.claude/settings.json`・`.agents/hooks.json`・`.agents/skills.json`・`.vscode/tasks.json` を壊さずに非破壊マージします（`sfk` フックや `sandbox.filesystem.denyWrite` 等の不足分のみ追記）。
   - 旧ハーネスから移行する場合は、下記の「[§4. 既存ハーネスからの移行チェックリスト](#4-既存ハーネスからの移行チェックリスト既存-pj-向け)」に沿って退避ファイル・追跡残存・旧フックを整理してください。
5. **診断してコミット**
   ```bash
   ./.sfk/sfk doctor
   ```
   問題がなければ、生成されたシム・設定・`.gitignore` 変更をコミットします（自動同期ファイルは `.gitignore` されるため差分に出ません）。
   - プリセットのままの `.sfk/config.json` が PJ と食い違っていると `[WARN]` が出ます（無いブランチ・スクリプト・パス、見つからないコマンド、GitHub 側で無効な Wiki、型の違うキー。詳細は [設定リファレンス](config-reference.md#doctor-が確かめる設定の中身)）。PJ に合わせて直してください。

---

## 2. 開発者のセットアップ（clone 後の初回）

プロジェクトに `sfk` が導入済みであれば、開発者は以下のいずれかで自動的に最新ハーネスが配置されます。

### 必要なローカルツール
- `git`, `node`（v20 以上）, `jq`, `curl`, `tar`, `gh`（GitHub CLI・認証済み）

### ツール別の初回設定

- **Git Worktree（手動 `git worktree add` を含む全ツール）**:
  - 共通フック置き場（`.git/hooks/`）の sfk の中継が、新規 worktree 作成時（`post-checkout`）に自動でハーネスを展開し、Git フック（`.sfk/.githooks/`）を使えるようにします（オフラインかつキャッシュ空のときは親リポから自動引き継ぎ）。導入先固有の git 管理外ファイル（`.env` など）は `.sfk/config.json` の `worktree.include` に書くと、作成時にだけ親から写されます。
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

- **`.sfk/config.json` は既定で編集許可**しています（PJ 固有コマンド・ブランチ・ポリシーの調整と即時反映のため）。`.sfk/config.json` も禁止したい場合は `policy.protectedPaths` に `".sfk/config.json"` を足すだけでかまいません（既定の保護は保たれます）。実効の保護対象は `./.sfk/sfk status` で確認できます。
- エージェントが Bash / `run_command` から保護ファイルを直接書き換える操作は、Claude Code では `sandbox.filesystem.denyWrite`＋フック、AGY では `PreToolUse` フック（`guard-sfk-command.sh`）でブロックされます。
- AGY のグローバル設定（`~/.gemini/antigravity-cli/settings.json`）でツール権限レベルの上乗せ保護を行いたい場合は、`.sfk/kit/templates/agents/permissions-snippet.json` を取り込めます。
- 対象の一覧と層構成は [アーキテクチャ設計 §4](architecture.md) を参照してください。

---

## 4. 既存ハーネスからの移行チェックリスト（既存 PJ 向け）

すでに独自ハーネス（旧 `.claude/CLAUDE.md`・`.claude/hooks/*`・`.agents/hooks/*`・`.githooks/*` 等）を運用しているプロジェクトへ `sfk` を導入する際は、`install.sh` 実行後に以下の 4 点を確認してください。

1. **退避された旧 `.claude/CLAUDE.md` の移設**
   - 非 `sfk` 管理の `.claude/CLAUDE.md` が存在した場合、`sfk` は上書き前に `.claude/CLAUDE.md.pre-sfk.bak` へ自動退避します。
   - 退避ファイルにプロジェクト固有の規約・コマンドが含まれていればルート `CLAUDE.md` へ移設し、完了後に `.claude/CLAUDE.md.pre-sfk.bak` を削除してください。
2. **自動同期ファイルの Git 追跡解除**
   - `.gitignore` に自動同期ファイル（`.claude/CLAUDE.md`・`.claude/agents/*` 等）を追記しても、過去にコミット済みのファイルは Git 追跡が残ります。
   - `./.sfk/sfk doctor` が `[WARN]` と `git rm --cached ...` コマンドを案内するので、そのまま実行してインデックスからのみ外してください（ローカルのファイル実体は残ります）。
3. **旧フックの重複整理**
   - 非破壊マージにより、旧フック定義が `.claude/settings.json` や `.agents/hooks.json` に残る場合があります（`./.sfk/sfk doctor` が `sfk` 以外の併存フックを `[WARN]` で一覧表示します）。
   - `sfk` の `.sfk/run-hook.sh` と役割が重複する旧フックエントリおよび不要になった旧スクリプト（`.claude/hooks/*`・`.agents/hooks/*` 等）を手動で削除してください（PJ 固有の独自フックはそのまま残して問題ありません）。
   - **参照を外したあとの旧フックの整理**: `.claude/settings.json`・`.agents/hooks.json` から旧フックの参照を外しても、スクリプト本体と旧 `.githooks/` はリポジトリに残ります。`./.sfk/sfk update` は PJ 固有のファイルを誤って消さないよう、これらを消しません。次の順で片付けます。
     1. `./.sfk/sfk doctor` を実行します。次のものが残っていると `[WARN]` で一覧にし、消すコマンドを出します。
        - どこからも参照されていない `.claude/hooks/*.sh`・`.agents/hooks/*.sh`（`.claude/settings.json`・`.claude/settings.local.json`・`.agents/hooks.json`・`.sfk/config.json`（`customCommitChecks` など）に `hooks/<名前>` の形で書かれたもの、およびそれらが名前で読み込むスクリプトは、参照されているとみなして挙げません）
        - `.sfk/.githooks` の sfk のフックが中継から動いているのに残っている旧 `.githooks/`（git が `core.hooksPath` で `.githooks` を使っているあいだは挙げません。先にこのチェックリストの「`core.hooksPath` を設定する既存スクリプトの確認」に沿って外します）
     2. doctor が見るのは上の 4 つの設定ファイルだけです。一覧のものが PJ 固有のフックとして使われていないことを、`package.json` のスクリプトや CI から呼んでいないかも含めて確かめます。
     3. PJ のルートで、案内のコマンドを実行して消し、コミットします。追跡しているものは `git rm -r -- ':(literal)<パス>'...`（`[ ]` や `*` を含む名前でも、ほかのファイルに当たらない形）、追跡していないものは `rm -r -- '<パス>'...` です。git が見つからない・失敗して追跡を確かめられないものは、doctor が `git rm -r -- ':(literal)<パス>'` を 1 件ずつ案内します。先にそれを 1 件ずつ試し（追跡していないパスが混ざると、まとめて渡したコマンドは全体が止まります）、追跡していないと言われたものだけを `rm -r` で消します。
     4. もう一度 `./.sfk/sfk doctor` を実行し、`[WARN]` が消えたことを確かめます。
4. **`core.hooksPath` を設定する既存スクリプトの確認**
   - sfk の Git フックは共通フック置き場（`.git/hooks/`）の中継から動きます。`package.json` の `prepare` やセットアップスクリプトに `git config core.hooksPath .githooks`（や `.husky` 等）のような設定が残っていると、`core.hooksPath` が設定された時点で中継が使われなくなり、コミットの決まりが動きません（`./.sfk/sfk doctor` が `[WARN]`、エージェントのコミットも止まります）。`core.hooksPath` を設定するスクリプトは消してください。
