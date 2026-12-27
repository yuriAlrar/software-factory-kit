# CLAUDE.md — software-factory-kit（sfk）開発規約

このファイルは **`software-factory-kit`（`sfk`）本体を開発・保守するためのプロジェクト固有規約** です。
共通の開発プロセス（IDD・5 担当オーケストレーション・手順 1〜7）は `.claude/CLAUDE.md`（自動同期）を参照してください。

---

## 1. プロジェクト概要と設計原則

`sfk` は、Claude Code・Antigravity（AGY）・VSCode・Orca を横断して使う汎用 AI エージェント開発ハーネスおよび自動配布キットです。

### 絶対に守る原則
1. **外部 npm 依存ゼロ**: `scripts/`・`bin/`・`tests/` は Node.js（v20+）標準モジュールと POSIX / bash シェルのみで動作させる。`package.json` に `dependencies` / `devDependencies` を追加しない。
2. **特定プロジェクト非依存**: `harness/`・`scripts/`・`sync/`・`bin/`・`templates/`・`install.sh` に特定の導入先プロジェクト固有の名称・ドメイン・ビジネスロジックを持ち込まない。
3. **非破壊アップグレード**: 導入先 PJ の `.sfk/config.json`・ルート `CLAUDE.md`・PJ 固有スキル・独自設定を壊さない（JSON テンプレートは `scripts/upgrade-templates.mjs` で非破壊ディープマージする）。
4. **フェイルオープンと安全契約**:
   - 同期（`sync.sh`）はオフライン・タイムアウト時に既存キャッシュで継続し、開発を止めない。
   - AGY フック（`harness/hooks/agy/*.sh`）は必ず厳密な protojson（`{"decision":"allow"}` / `{"decision":"deny","reason":"..."}` / `{"injectSteps":[...]}` / `{}`）のみを stdout に出力し、ログを混ぜない。
5. **公開リポジトリ前提の機密管理**: 本リポジトリは Public のため、Issue・PR・テスト・コメントに導入先プロジェクトの機密情報・顧客名・認証情報を含めない。

---

## 2. ディレクトリ構成

- `bin/sfk`: ローカル補助 CLI 本体
- `harness/rules/`: 共通プロセス正本（`process.md`）および AGY 読み替え（`agy-adapter.md`）
- `harness/agents/`: 5 担当サブエージェント定義（`spec-writer`, `implementer`, `unit-tester`, `code-reviewer`, `review-requester`）
- `harness/skills/`: 共通スキル（`harness-issues`）
- `harness/hooks/`: 統一ディスパッチャ（`dispatch.sh`）・共通ロジック（`lib/`）・アダプタ（`claude/`, `agy/`, `git/`）
- `scripts/`: ポリシー判定（`policy/`）・設定読込（`config.mjs`）・テンプレート自動マージ（`upgrade-templates.mjs`）・PR ベース判定（`pr-base.mjs`）・Wiki 同期（`review-knowledge.mjs`）・依存ディレクトリ診断（`doctor-deps.mjs`）・設定の診断（`doctor-config.mjs`）
- `sync/`: 2 段階同期（`sync.sh`）・配置（`deploy.sh`）・初期化（`init.sh`）・フックランナー本体（`run-hook.sh`）
- `templates/`: 導入先 PJ 向けテンプレートとプリセット（`nuxt` / `python` / `monorepo`）
- `tools/`: 将来のソフトウェアファクトリー用ツール拡張領域
- `.github/scripts/tag-version.sh`: sfk 本体の版付け（main への push で版のタグと Release を作る。導入先へは展開されない）
- `tests/`: `node --test` による単体・フック契約・E2E テスト

---

## 3. 開発・検証コマンド

```bash
# 全テスト実行（外部依存ゼロ・約 2〜3 分）
# tests/run-all.mjs が 2 段で流す: 1 段目はほかのファイルを既定の並列数で、2 段目は時間に依存するファイルだけを並列数を絞って流す。
# 経過時間の上限・下限を確かめるテストを足したら、そのファイルを tests/run-all.mjs の TIMING に足す。
npm test

# CI に近い条件で全件テスト（HOME・git のグローバル設定・PATH を手元から切り離す）
npm run test:ci-like

# 個別テスト実行
node --test tests/hooks.test.mjs

# シェルスクリプト構文チェック
find . -not -path './.git/*' -not -path './.sfk/*' \( -name '*.sh' -o -path './bin/sfk' -o -path './templates/sfk/sfk' -o -path './templates/githooks/*' \) -exec bash -n {} +

# JSON 構文チェック
find . -name '*.json' -not -path './.git/*' -not -path './.sfk/*' -exec sh -c 'jq empty "$1" || exit 1' _ {} \;
```

---

## 4. 変更時の整合チェック

- **保護パスを追加・変更したとき**: 以下の 4 箇所をすべて一致させ、5 つ目を確かめること
  1. `harness/hooks/lib/common.sh`（`sfk_default_protected_paths`）
  2. `scripts/policy/guard-command.mjs`（`DEFAULT_PROTECTED_PATHS`）
  3. `templates/claude/settings.json`（`sandbox.filesystem.denyWrite` と `permissions.deny`）
  4. `templates/agents/permissions-snippet.json`（`permissions.deny`）
  5. `harness/hooks/lib/guard-sfk-command.sh`（`DEFAULT_HINT_RE`）: 足したパスが前段の断片に当たることを確かめる。断片は区切り文字（`/`）を含まない短い形にする（例: `\.git`・`\.sfk`）。`.git//hooks`・`".git"/hooks` のような書き方の違いで前段を素通りさせないため
- **設定キーを追加・変更したとき**（`.sfk/config.json` のキー）: 以下の 4 箇所をすべて一致させること。どれかが抜けても構文エラーにはならず、機能が静かに効かなくなるだけなので気づきにくい
  1. `scripts/config.mjs`（`DEFAULT_CONFIG`）
  2. `templates/sfk/config.json`
  3. `templates/sfk/presets/*.json`（`nuxt` / `python` / `monorepo` のすべて）
  4. `docs/config-reference.md`（そのキーの表の行）
  - プリセットで既定値を空にする（空文字・空配列などにして機能を実質止める）ときは、その理由を `docs/config-reference.md` に残すこと
  - キーの集合の整合は `tests/config-keys-consistency.test.mjs` が確かめる。テンプレート・プリセットに載せない既知の例外は、そのテストの一覧に理由とともに足す
- **ガードの高速パス**: Node の判定本体を省く高速パス（例 `guard-sfk-command.sh`）は、判定本体の正規化（`//`・`/./`・引用符の連結・先頭 `./` の除去など）より狭くしない。本体が拒否しうるコマンドは必ず本体へ通す。
- **シェルのガードは判定できない構文を拒否側に倒す**: 自前のシェル解析（`guard-command.mjs` 等）で作業ディレクトリや対象パスを決めきれない構文（解決できない `cd`、予約語・`{ }`・`case`・コメントなど対応が確かでない形）は、許可ではなく拒否側に倒す。誤検知を減らす除外を足すときは、先に issue の仕様を直す。
- **実行権限**: 新規追加した `.sh`・`bin/sfk`・`templates/sfk/{sfk,run-hook.sh}`・`templates/githooks/*`・`scripts/**/*.mjs` には `chmod +x` を付与する。
- **テストの隔離**: テストでは一時ディレクトリと `SFK_LOCAL_SOURCE` / `SFK_CACHE_DIR` / `SFK_OFFLINE` を使い、開発者の `$HOME/.cache` や実 GitHub ネットワークに依存させない。親プロセスの `GIT_*` 環境変数も除去する。
  - git の作者は、一時リポジトリのローカル設定（`git config --local`）か `GIT_AUTHOR_*`・`GIT_COMMITTER_*` で決める。グローバル設定や `GIT_CONFIG_*` に頼らない（#62: `sfk commit` は `GIT_CONFIG*` を外すので作者が消え、`~/.gitconfig` に作者がある手元だけ通った）。
  - コマンドを隠すときは、置き場のディレクトリごと PATH から外さない。隠すコマンド以外をリンクした一時ディレクトリを使う（#4: ubuntu は `gh` と `bash` が同じ `/usr/bin` にあり、`bash` まで消えた）。
  - macOS の `bash` は 3.2、CI は 5。NUL を含む内容を `$(…)` で読むと bash 5 だけが標準エラーに警告を出すなど、標準エラーや細かい挙動が変わる。
  - 新しいテストを書いたら `npm run test:ci-like` で 1 回流す。HOME・`XDG_CONFIG_HOME` を空の一時ディレクトリ（`.gitconfig` は `user.useConfigOnly=true` だけ）にし、`GIT_CONFIG_NOSYSTEM=1`、親の `GIT_*`・`SFK_*` 等を外し、PATH を 1 つの一時ディレクトリにまとめ、bash 5 があればそれを使って `npm test` を流す（`--` の後に任意のコマンドも渡せる）。
- **SHA-256 リポジトリ**: 本リポジトリは Git SHA-256 オブジェクト形式のため、GitHub Actions では `actions/checkout` を直接本リポジトリへ使わず、`git init --object-format=sha256` または `archive/<ref>.tar.gz` 取得を使う。
