# `.sfk/config.json` リファレンス

各プロジェクトのリポジトリにコミットし、プロジェクト固有の挙動を定義する設定ファイルです。省略された項目はデフォルト値で補完されます。

## `kit`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `repo` | `string` | `"yuriAlrar/software-factory-kit"` | 同期元の GitHub リポジトリ（`owner/repo`） |
| `ref` | `string` | `"main"` | 同期対象のブランチ名・タグ名（例: `"main"`, `"v1.0.0"`）またはコミット SHA |
| `feedbackRepo` | `string` | `"yuriAlrar/software-factory-kit"` | `harness-issues` スキルがセルフフィードバックを登録する GitHub リポジトリ |
| `autoSync` | `boolean` | `true` | `false` にするとイベント起動時の自動同期を停止（`./.sfk/sfk update` で手動同期は可能） |
| `autoUpgradeTemplates` | `boolean` | `false` | `false`（既定）: 自動同期時は Git 管理テンプレートの更新を検知して通知のみ（`./.sfk/sfk update` で反映）。`true`: 自動同期時に非破壊マージまで即適用 |
| `desktopNotify` | `boolean` | `false` | `true` にすると VSCode / Orca の同期時にテンプレート更新があった場合、OS デスクトップ通知（macOS `osascript` / Linux `notify-send`）も送出 |
| `syncIntervalSeconds` | `number` | `3600` | リモート確認のキャッシュ TTL（秒）。TTL 内はネットワーク接続せずローカルキャッシュを使用 |

## `project`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `name` | `string` | リポジトリディレクトリ名 | プロジェクト名（セルフフィードバック記録等に使用） |
| `docsDir` | `string` | `"docs"` | ドキュメントディレクトリ（例: モノレポで `"_doc"`） |
| `specsDir` | `string` | `"docs/specs"` | 保守する仕様書の配置ディレクトリ（例: `"_doc/specs"`） |

## `git`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `branchFrom` | `string` | `"origin/main"` | 作業ブランチを切り出す基準 ref |
| `defaultBaseBranch` | `string` | `"main"` | PR の既定宛先ブランチ（例: `"staging"`, `"dev-x370"`） |
| `releaseBranches` | `string[]` | `["main", "staging"]` | リリース用ブランチ一覧（これら相互の PR はポリシーチェックをスキップ） |
| `issueBranch` | `string` | `"^feature/issue(\\d+)$"` | issue ブランチ名の正規表現（第 1 キャプチャが issue 番号） |
| `trailers.noIssue` | `string` | `"No-Issue"` | issue 不要コミット用のトレーラー名 |
| `trailers.specUnchanged` | `string` | `"Spec-Unchanged"` | 保守仕様書の変更不要を示すトレーラー名 |

## `commands`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `test` | `string` | `""` | 全件テストコマンド（エージェントが参照） |
| `testChanged` | `string` | `""` | 変更関連テストコマンド（作業中にエージェントが実行） |
| `lint` | `string` | `""` | Lint コマンド |
| `typecheck` | `string` | `""` | 型チェックコマンド |
| `preCommitTest` | `string` | `""` | `.githooks/pre-commit` で実行するテストコマンド。空文字ならスキップ |
| `testWatchPaths` | `string[]` | `[]` | `preCommitTest` を発火させる対象パス。空配列なら全変更を対象 |

## `policy`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `maintainedSpecs` | `string[]` | `[]` | `specsDir` 配下で書き込み・保守を許可する仕様書名の一覧。空ならすべての仕様書は issue 本文のみに書く |
| `cochangeRules` | `Array<{ name, paths, specs }>` | `[]` | 対象パス変更時に同時更新を要求する保守仕様書ルール（`{name}` プレースホルダ対応） |
| `retiredPaths` | `Array<{ prefix?, pattern?, keep?, reason }>` | `history.md` 禁止 | 書き込みを禁止する廃止パスルール |
| `protectedPaths` | `string[]` | `[]`（追加なし。既定の保護パス＝sfk 管理ファイル一式（`.sfk/config.json` を除く）はキットが常に持つ） | **既定の保護パスに追加する**、AI エージェントからの書き込みを禁止するパス（既定を置き換えない）。末尾 `/` はディレクトリ前方一致、それ以外は完全一致またはその配下。`[]` は追加なしの意味で、ガードは無効にならない |
| `protectedPathsAllow` | `string[]` | `[]` | 既定・追加の保護パスの例外（エージェントに編集させたいファイル。例: `["orca.yaml"]`） |
| `customCommitChecks` | `Array<string \| { name?, command, whenPaths? }>` | `[]` | `commit-msg` 時に追加実行する PJ 固有チェックコマンド |
| `customPrChecks` | `Array<string \| { name?, command, whenPaths? }>` | `[]` | CI の `check-pr` 時に追加実行する PJ 固有チェックコマンド |

### `protectedPaths` / `protectedPathsAllow`

既定では `.sfk/kit/`・`.sfk/.cache/`・`.sfk/{sync.sh,run-hook.sh,sfk,.manifest,.last-deploy}`・`.githooks/`・`.agents/`・`.worktreeinclude`・`orca.yaml`・`.vscode/tasks.json`・`.claude/settings.json`・`.claude/settings.local.json`・`.claude/CLAUDE.md`・`.claude/agents/`・`.claude/skills/harness-issues/`・`.github/workflows/sfk-policy.yml` への書き込みを禁止します（読み取りおよび `.sfk/config.json` の編集は既定で許可。人間の編集も制限しません）。詳細は [アーキテクチャ設計 §4](architecture.md) を参照してください。

`protectedPaths` には、既定に**足したい**パスだけを書きます（既定は書き写さない。キットが管理ファイルを足したときも自動で追従します）。`protectedPaths: []` は追加なしの意味で、書き込みガードを無効にしません（既定の保護と `.sfk/.manifest` 記載ファイルの保護は常に効きます）。既定の一部を緩めたいときは `protectedPathsAllow` を使います。

```json
"protectedPaths": [".sfk/config.json", "shared/vendor/"],
"protectedPathsAllow": ["orca.yaml"]
```

実効の保護対象（既定 + 追加 − 例外 + 同期ファイル）は `./.sfk/sfk status` の末尾「保護パス」で確かめられます。既定と重複する要素や `protectedPaths: []` は `./.sfk/sfk doctor` が `[WARN]` で知らせます。

### `customCommitChecks` / `customPrChecks` の設定例

> [!IMPORTANT]
> **外部依存ゼロの制約（`customPrChecks`）**: `.github/workflows/reusable-policy.yml` は言語非依存・高速実行のため `npm ci` / `pip install` 等の依存インストールを行いません（`setup-command` 等も設けません）。
> - **`customPrChecks`** には **外部パッケージに依存しない（Node.js 標準モジュール / POSIX シェルのみの）チェックスクリプト** を登録してください。
> - `typescript` や `vue/compiler-sfc` 等、**npm / Python 依存のあるチェック**は、ローカルの **`customCommitChecks`** に登録し、CI では **PJ 側のワークフロー（依存インストール済みジョブ）** で実行してください。

```json
"customCommitChecks": [
  {
    "name": "game-export surface check",
    "command": "node scripts/policy/surface.mjs --check",
    "whenPaths": ["kabel-games/", "docs/specs/game-export/surface.json"]
  }
]
```

## `wiki`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | GitHub Wiki（`Review-knowledge`）連携の有効 / 無効 |
