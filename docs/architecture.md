# アーキテクチャ設計（sfk）

## 1. 2 層分離（共通プロセス vs PJ 固有規約）

| 層 | 管理場所 | Git 管理（導入 PJ 側） | 内容 |
| --- | --- | --- | --- |
| **共通プロセス層** | `sfk` が自動同期・管理 | `.gitignore`（自動展開） | `.sfk/kit/`、`.claude/CLAUDE.md`、`.claude/agents/*.md`、`.claude/skills/harness-issues/`、`.agents/rules/sfk-process.md` |
| **PJ 固有設定・規約層** | 各 PJ が保守 | Git 管理（`sfk` は上書きしない） | ルート `CLAUDE.md`、`.sfk/config.json`、PJ 固有スキル（`.claude/skills/<custom>/`）、`docs/adr/`、`GLOSSARY.md`、`.claude/launch.json` |

## 2. 2 段階同期（Fetch と Deploy の分離）

`.sfk/sync.sh` は、複数 PJ および Orca の並列 Worktree で高速・安全に動くよう、処理を 2 段階に分けています。

1. **Step 1: Fetch（ネットワーク確認・グローバルキャッシュ更新）**
   - キャッシュ先: `${XDG_CACHE_HOME:-$HOME/.cache}/sfk`（サンドボックス等で書き込めない場合は `.sfk/.cache` に自動フォールバック）。
   - 前回取得から `kit.syncIntervalSeconds`（既定 3600 秒）以内であればネットワークへ一切アクセスしません。
   - TTL 超過時・初回・`--force` 指定時のみ GitHub API（`commits/<ref>`）でリモート SHA を確認し、差分があるときだけ `https://github.com/<repo>/archive/<ref>.tar.gz` を取得・展開します（ブランチ名 `main` でも将来のタグ `v1.0.0` でも同一形式で取得可能）。
   - タイムアウト（5 秒 / tarball 15 秒）やオフライン時は警告のみで既存キャッシュを継続利用します（フェイルオープン）。

2. **Step 2: Deploy（ワークスペースへのマニフェスト管理コピー）**
   - その PJ / Worktree の `.sfk/.last-deploy` とキャッシュの版を比較し、未展開（新規 clone / 新規 Worktree）または版更新時のみ展開します。すでに同版なら ~50ms で終了します。
   - 配置したファイルはすべて `.sfk/.manifest` に記録します。`sfk` 側から削除されたファイルだけを次回同期時に安全掃除し、PJ 固有ファイルには一切触れません。
   - `.githooks/` があり `git config core.hooksPath` が未設定であれば自動で `.githooks` を有効化します。

## 3. シム（ディスパッチャ）方式フックと Worktree 自動引き継ぎ

導入先 PJ の `.claude/settings.json`、`.agents/hooks.json`、`.githooks/{commit-msg,pre-commit,post-checkout}` は、すべて `.sfk/run-hook.sh <tool> <event>` を呼ぶ薄いシムに統一しています。

- 判定ロジックは `harness/hooks/lib/` に 1 本化し、`claude/`・`agy/` は JSON 入出力フォーマットの変換アダプタのみを持ちます（二重管理の解消）。
- `sfk` 側で新しいガードやチェックを追加しても、各 PJ の設定ファイルを変更せずに全 PJ へ反映されます。
- **Worktree 作成時の自動展開・引き継ぎ（3 重の保護）**:
  1. **`.githooks/post-checkout`（全ツール共通）**: `git worktree add` 直後（`$1` がゼロハッシュ）のみ `.sfk/sync.sh` を自動実行し、完全オフラインかつキャッシュ空のときは親リポジトリの `.sfk/kit/` から引き継ぎます（通常の `git switch` / `git checkout` では即終了）。
  2. **`.worktreeinclude`（Claude Code 専用）**: Claude Code が worktree を切る際に、`.gitignore` されたハーネス一式を親リポから自動コピーします。
  3. **`orca.yaml`（Orca 専用）**: `scripts.setup` + `wait-for-setup` によりエージェント起動前に展開完了を保証します。

## 4. 外部依存ゼロ設計

`scripts/*.mjs`・`scripts/policy/*.mjs`・`bin/sfk` はすべて Node.js 標準モジュール＋POSIX シェルのみで動作します。Python プロジェクトやルートに `package.json` が無いモノレポでも `npm install` なしでそのまま利用できます。

PJ 固有の重い検証（例: TypeScript / Vue SFC AST 解析など）が必要な場合は、`.sfk/config.json` の `policy.customCommitChecks` / `policy.customPrChecks` にコマンドを登録して接続します。

## 5. ナレッジとセルフフィードバックの循環

- **各 PJ のレビュー観点**: 各 PJ リポジトリの GitHub Wiki（`Review-knowledge`）に `.sfk/sfk wiki` 経由で蓄積します。定期的に汎用的な観点を吸い出し、`sfk` の `harness/agents/code-reviewer.md` やルールへ還元します。
- **ハーネス・エージェント・フックのセルフフィードバック**: スキル `harness-issues` が既定で `yuriAlrar/software-factory-kit` の GitHub Issue に登録・追記します（公開リポのため PJ の機密情報は抽象化）。
