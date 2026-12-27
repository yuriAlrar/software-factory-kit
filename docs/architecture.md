# アーキテクチャ設計（sfk）

## 1. 2 層分離（共通プロセス vs PJ 固有規約）

| 層 | 管理場所 | Git 管理（導入 PJ 側） | 内容 |
| --- | --- | --- | --- |
| **共通プロセス層** | `sfk` が自動同期・管理 | `.gitignore`（自動展開） | `.sfk/kit/`、`.sfk/.githooks/`、`.claude/CLAUDE.md`、`.claude/agents/*.md`、`.claude/skills/harness-issues/`、`.agents/plugins/sfk/`、`.worktreeinclude`（未追跡時） |
| **PJ 固有設定・規約層** | 各 PJ が保守 | Git 管理（`sfk` は上書きしない） | ルート `CLAUDE.md`、`.sfk/config.json`、PJ 固有スキル（`.claude/skills/<custom>/`）、`docs/adr/`、`GLOSSARY.md`、`.claude/launch.json` |

自動同期（`sync.sh`）は `.gitignore` 対象の共通プロセス層（ハーネス本体・シム実体・Git フック実体 `.sfk/.githooks/`）だけを更新するため、作業中ブランチの `git status` を汚しません。起動トリガーや宣言的権限を持つ Git 管理テンプレート（`.claude/settings.json`・`.agents/hooks.json`・`orca.yaml`・`.vscode/tasks.json` 等）に未反映の変更がある場合は自動検知して通知し、開発者が **`./.sfk/sfk update`** を実行すると `scripts/upgrade-templates.mjs` が PJ 固有設定を壊さずに非破壊自動マージします（`kit.autoUpgradeTemplates: true` にすれば自動同期時に即適用も可能）。
いずれも AI エージェントからの書き込みは禁止します（§4）。

## 2. 2 段階同期（Fetch と Deploy の分離）

`.sfk/sync.sh` は、複数 PJ および Orca の並列 Worktree で高速・安全に動くよう、処理を 2 段階に分けています。

1. **Step 1: Fetch（ネットワーク確認・グローバルキャッシュ更新）**
   - キャッシュ先: `${XDG_CACHE_HOME:-$HOME/.cache}/sfk`（サンドボックス等で書き込めない場合は `.sfk/.cache` に自動フォールバック）。
   - 前回取得から `kit.syncIntervalSeconds`（既定 3600 秒）以内であればネットワークへ一切アクセスしません。
   - TTL 超過時・初回・`--force` 指定時のみ GitHub API（`commits/<ref>`）でリモート SHA を確認し、差分があるときだけ `https://github.com/<repo>/archive/<ref>.tar.gz` を取得・展開します（ブランチ名 `main` でも将来のタグ `v1.0.0` でも同一形式で取得可能）。
   - タイムアウト（5 秒 / tarball 15 秒）やオフライン時は警告のみで既存キャッシュを継続利用します（フェイルオープン）。
   - **版の正本は版のタグ**（`v<数>.<数>.<数>`。sfk 本体の main へのマージごとに `.github/workflows/sfk-version.yml` が付ける）。`VERSION` は手で上げない。`VERSION` は展開済みの目印に使い、版としては使わない（タグが取れないときは `unknown`）。同期がネットワークに出るときだけ、`git ls-remote --tags` の一覧（待つのは 5 秒まで）から展開するコミットに付いた版を調べ、`.sfk/.last-deploy` の `version=` に書きます（付いていない・取れないときは前に調べた結果、それも無ければ `unknown`）。`./.sfk/sfk version` は `<版>（<コミット>）` を出します。

2. **Step 2: Deploy（ワークスペースへのマニフェスト管理コピー）**
   - その PJ / Worktree の `.sfk/.last-deploy` とキャッシュの版を比較し、未展開（新規 clone / 新規 Worktree）・版更新時・展開の欠け（`.sfk/.manifest` に載るファイルが無い、`.sfk/.githooks/` に実行権限が無い）のときに展開します。同版で欠けも無ければ ~50ms で終了します。
   - 配置したファイルはすべて `.sfk/.manifest` に記録します。`sfk` 側から削除されたファイルだけを次回同期時に安全掃除し、PJ 固有ファイルには一切触れません。
   - Git フックの入口として、共通フック置き場（`<git-common-dir>/hooks`）に sfk の中継（`commit-msg`・`pre-commit`・`post-checkout`・`post-merge`・`post-rewrite`）を置きます（中身が同じなら書き直さない）。ローカルの `core.hooksPath` が `.sfk/.githooks`（および旧式の `.githooks`）のときは中継を置いたうえで外します。`.husky` など sfk 以外の `core.hooksPath` と、共通フック置き場にある sfk 以外の同名ファイルには触れません（`sfk doctor` が `[WARN]`）。グローバル・システムにだけ `core.hooksPath` があるときは、ローカルに共通フック置き場の絶対パスを書きます。

### 同期のきっかけ（Git フック）

同期の主なきっかけは Git フックです。共通フック置き場（`<git-common-dir>/hooks`）の中継（`templates/sfk/hook-relay`）が、`post-checkout`（ブランチ切り替え。第 3 引数 `1`）・`post-merge`・`post-rewrite`（第 1 引数 `rebase`）の後に同期を始めるため、エディタに関係なく `pull`・`switch`・`rebase` で最新が届きます。VS Code の `folderOpen` タスクは clone 直後でフックがまだ無いときの最初の 1 回、エージェントのセッション開始の同期は issue 本文の注入を担い、どちらも残します。

- **裏で走る**: フックからの同期は別プロセスで走り、標準入出力を受け継がず（`/dev/null`）、SIGHUP で止まりません。Git の操作は同期を待たず、フックの終了コードにも影響しません。`git worktree add`（作成の合図）の同期だけは待たせます。
- **ロック**: `<git-common-dir>/sfk-sync.lock`（`pid=` と `started=` の 2 行）を全 worktree で共有し、同時に 1 本だけ走らせます。ロックがあれば待たずに抜けます（作成時の同期は最大 30 秒待ち、空かなければロック無しで同期）。`pid=` のプロセスが無い、または `started=` から 600 秒以上たったロックは古いとみなして取り直します。形が壊れたロックは更新時刻で判定します。
- **途中の操作**: rebase・merge・cherry-pick・revert・bisect の途中は、終わるまで（最大 60 秒）待ってから `.sfk/sync.sh --quiet` を呼びます（`kit.autoUpgradeTemplates` が追跡ファイルを書き換えて操作を止めないため）。
- **中継が置かれる前**: clone 直後・この変更を含むキットが初めて届く前は、フックからの同期は走りません。

### 2.1 シムは入口、処理の本体はキット側（#94）

導入先にコミットする `.sfk/sync.sh` は、同期の本体（`sync/sync.sh`）の写しではなく、小さなシム（ひな形 `templates/sfk/sync.sh`）です。処理の本体（TTL の判定・取得・版の解決・展開・Git の入口の整備）は、キット側（展開済みの `.sfk/kit/sync/sync.sh`）にあります。

- シムは、使える `.sfk/kit/sync/sync.sh`（在る・読める・空でない・`bash -n` が通る）があれば、新旧も中身も比べずにそれへ任せます（引数・環境変数はそのまま、プロジェクトのルートは `SFK_PROJECT_ROOT` で渡す）。キットが無い・壊れているときだけ、`SFK_LOCAL_SOURCE`・親のチェックアウトのキット（リンクされた worktree のとき）・キャッシュの順に使える同期の本体を探し、どれも無ければ今と同じ取得先から取って任せます（取れなければ警告して終了コード 0）。
- 同期の本体は、展開するか決める前に、取得元の `sync/sync.sh` と自分のファイルをバイト単位で比べ、違い、取得元のものが使えるときは、それで処理をやり直します（1 回の同期の実行でやり直しは 1 回まで）。そのため、キットが新しくなれば、シムを書き換えなくても新しい同期の処理が動きます。
- `.sfk/sfk` も、使える `.sfk/kit/bin/sfk`（実行権限があり、上と同じ 4 条件を満たす）へ任せます。
- シムを直すのは、任せる手順（上 2 つ）を変えるときだけです。`sync/sync.sh` だけを直しても、`upgrade-templates.mjs --check` にシムの差分は出ません。
- シム（`.sfk/sync.sh`・`.sfk/sfk`・`.sfk/run-hook.sh`）が古いときは、`./.sfk/sfk doctor` が `[WARN]` で知らせ、`./.sfk/sfk update` が書き換えたシムのコミットを案内します。1 人がコミットすれば、全員に届きます。
- **#94 より前のシムの導入先**は、任せる処理を持たないため、一度 `./.sfk/sfk update` を実行して、新しいシムをコミットする必要があります。

## 3. シム（ディスパッチャ）方式フックと Worktree 自動引き継ぎ

導入先 PJ の `.claude/settings.json`、`.agents/hooks.json`、共通フック置き場の中継（`.git/hooks/{commit-msg,pre-commit,post-checkout,post-merge,post-rewrite}`）と、そこから呼ばれる `.sfk/.githooks/*` のうち `commit-msg`・`pre-commit` は、`.sfk/run-hook.sh <tool> <event>` を呼ぶ薄いシムに統一しています（`post-merge`・`post-rewrite` の実体は何もせず、同期は中継が行います）。

- 判定ロジックは `harness/hooks/lib/` に 1 本化し、`claude/`・`agy/` は JSON 入出力フォーマットの変換アダプタのみを持ちます（二重管理の解消）。
- `sfk` 側で新しいガードやチェックを追加しても、各 PJ の設定ファイルを変更せずに全 PJ へ反映されます。
- **Worktree 作成時の自動展開・引き継ぎ（3 重の保護）**:
  1. **共通フック置き場の中継（全ツール共通）**: `git worktree add` はどのツールから作っても共通フック置き場の `post-checkout` を通ります。中継は新しい worktree の `.sfk/sync.sh` を流し（`$1` がゼロハッシュのとき＝作成の合図）、完全オフラインかつキャッシュ空のときは親リポジトリの `.sfk/kit/` から引き継ぎ、その worktree の `.sfk/.githooks/<フック>` へ処理を渡します（無ければ何もせず 0 で終わるフェイルオープン）。`commit-msg`・`pre-commit` の中継も同じ作りで、worktree に `.sfk/.githooks/` が無いときは同期してから実行します。作成の合図の同期では、`.sfk/config.json` の `worktree.include`（PJ の写す一覧）も親から写します（写すのは作成の合図のときだけ）。
  2. **`.worktreeinclude`（Claude Code 専用）**: Claude Code が worktree を切る際に、`.gitignore` されたハーネス一式を親リポから自動コピーします。
  3. **`orca.yaml`（Orca 専用）**: `scripts.setup` + `wait-for-setup` によりエージェント起動前に展開完了を保証します。

## 4. sfk 管理ファイルへの書き込みガード（読み取り・`.sfk/config.json` 編集は許可）

`sfk` が管理するファイル（ハーネスのシムと自動同期ファイル）は、**AI エージェントからの書き込みだけを禁止し、読み取りは制限しません**（設定の確認・提案はできる）。人間の開発者による編集は制限しません。
エージェントが設定やフックを書き換えてガードを無効化してしまうこと、および自動同期で消える変更を書き込んでしまうことを防ぐためです。

- **既定の保護対象**（`harness/hooks/lib/common.sh` の `sfk_default_protected_paths`）: `.sfk/kit/`、`.sfk/.cache/`、`.sfk/{sync.sh,run-hook.sh,sfk,.manifest,.last-deploy}`、`.githooks/`、`.git/hooks/`（共通フック置き場の中継）、`.agents/`、`.worktreeinclude`、`orca.yaml`、`.vscode/tasks.json`、`.claude/{settings.json,settings.local.json,CLAUDE.md}`、`.claude/agents/`、`.claude/skills/harness-issues/`、`.github/workflows/sfk-policy.yml`（加えて `.sfk/.manifest` 記載ファイルも動的保護）。
- **既定で編集を許可する例外**: **`.sfk/config.json`**（PJ 固有設定の更新と即時反映のため）、ルート `CLAUDE.md`、`docs/agents/*.md`、`.github/ISSUE_TEMPLATE/`、PJ 固有スキル。
- PJ 側で `.sfk/config.json` の `policy.protectedPaths` / `policy.protectedPathsAllow` により、既定への追加・例外指定ができます（既定は置き換わらない。`.sfk/config.json` 自体も閉じたい場合は `policy.protectedPaths` に足すだけでよい）。実効の保護対象は `./.sfk/sfk status` で確認できます。

| 層 | 止められる経路 | 対象ツール | 無効化の条件 |
| --- | --- | --- | --- |
| **1. `PreToolUse` フック（`guard-sfk-write.sh` / `guard-sfk-command.sh`）** | ファイル編集ツール（`Write` / `Edit` / `write_file` / `edit_file`）およびシェルコマンド経由の書き換え（リダイレクト・`sed -i`・`rm`・`mv`・`cp`・インラインスクリプト等） | Claude Code・AGY | `jq` / キット未展開時はフェイルオープン（設定で全面無効にはできない） |
| **2. `permissions.deny`（`Edit(...)` / `Write(...)` / `write_file(...)`）** | ファイル編集ツール（フックより前段、ツール単位の宣言的拒否） | Claude Code（リポジトリの `.claude/settings.json`）・AGY（任意でグローバル設定に `templates/agents/permissions-snippet.json` を追加） | 設定ファイルを書き換えない限り有効 |
| **3. `sandbox.filesystem.denyWrite`** | シェル経由の書き換えを OS レベル（macOS Seatbelt / Linux bubblewrap）で拒否 | Claude Code | `sandbox.enabled: false` にしない限り有効 |

- 層 1 は `sfk` 側のコードなので、新しい保護対象を足しても各 PJ の設定ファイルを変更せずに全 PJ へ反映されます。層 2・3 は Git 管理の `.claude/settings.json` にあるため、既存 PJ では手動マージが必要です（`./.sfk/sfk doctor` が不足を `[WARN]` で知らせます）。
- 自動同期（`SessionStart` / `post-checkout` / `orca.yaml` / VSCode タスク）はフックとして動き、サンドボックス外で実行されるため影響を受けません。一方、**エージェントが Bash から `./.sfk/sfk update` を実行すると層 3 で止まります**（更新は人間または自動同期に任せる運用）。
- AGY にはリポジトリ単位で配布できる `sandbox.filesystem.denyWrite` が無いため、層 1 の `guard-sfk-command.sh` でシェル経由の改ざんを検知・拒否し、必要に応じてグローバル設定へ `templates/agents/permissions-snippet.json` を追加して強化します。

## 5. 外部依存ゼロ設計

`scripts/*.mjs`・`scripts/policy/*.mjs`・`bin/sfk` はすべて Node.js 標準モジュール＋POSIX シェルのみで動作します。Python プロジェクトやルートに `package.json` が無いモノレポでも `npm install` なしでそのまま利用できます。

PJ 固有の重い検証（例: TypeScript / Vue SFC AST 解析など）が必要な場合は、`.sfk/config.json` の `policy.customCommitChecks` / `policy.customPrChecks` にコマンドを登録して接続します。

## 6. ナレッジとセルフフィードバックの循環

- **各 PJ のレビュー観点**: 各 PJ リポジトリの GitHub Wiki（`Review-knowledge`）に `.sfk/sfk wiki` 経由で蓄積します。定期的に汎用的な観点を吸い出し、`sfk` の `harness/agents/code-reviewer.md` やルールへ還元します。
  - 読むときは二段読みにします: 索引（`Review-knowledge.md`、`wiki push` が全項目の見出し文から自動生成）と `Review-knowledge-guide` を読み、今回の変更に関係する ID の項目だけを `.sfk/sfk wiki item <ID>...` で抜き出して読みます（`### <ID>` の行から次の `#`〜`###` の見出しの手前まで）。20KB 未満の観点ページは全文読みでよく、変更履歴（`Review-knowledge-history`）はナレッジを更新・統合・廃止するときだけ読みます。
- **ハーネス・エージェント・フックのセルフフィードバック**: スキル `harness-issues` が既定で `yuriAlrar/software-factory-kit` の GitHub Issue に登録・追記します（公開リポのため PJ の機密情報は抽象化）。
