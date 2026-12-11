# `.sfk/config.json` リファレンス

各プロジェクトのリポジトリにコミットし、プロジェクト固有の挙動を定義する設定ファイルです。省略された項目はデフォルト値で補完されます。

## `kit`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `repo` | `string` | `"yuriAlrar/software-factory-kit"` | 同期元の GitHub リポジトリ（`owner/repo`） |
| `ref` | `string` | `"main"` | 同期対象のブランチ名・タグ名（例: `"main"`, `"v1.0.0"`）またはコミット SHA |
| `feedbackRepo` | `string` | `"yuriAlrar/software-factory-kit"` | `harness-issues` スキルがセルフフィードバックを登録する GitHub リポジトリ |
| `autoSync` | `boolean` | `true` | `false` にするとイベント起動時の自動同期を停止（`./.sfk/sfk update` で手動同期は可能） |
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
| `customCommitChecks` | `Array<string \| { name?, command, whenPaths? }>` | `[]` | `commit-msg` 時に追加実行する PJ 固有チェックコマンド |
| `customPrChecks` | `Array<string \| { name?, command, whenPaths? }>` | `[]` | CI の `check-pr` 時に追加実行する PJ 固有チェックコマンド |

### `customCommitChecks` / `customPrChecks` の設定例（`kabel-app-001` の `surface.mjs` 連携）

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
