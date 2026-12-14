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

## `deps`

worktree へ共有する依存ディレクトリの所在を宣言します。リンクを張る処理そのものは Orca の `orca.yaml` の `worktree.sharedDirectories` が担い（#35）、`sfk` は `./.sfk/sfk doctor` とセッション開始フックで「未初期化・設定漏れ・食い違い」の検知のみを行います。

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `sharedDirs` | `string[]` | `[]` | worktree へ共有する依存ディレクトリ（例: `["node_modules"]`）。グロブは使えないため monorepo は `apps/web/node_modules` のように列挙する。空配列なら診断そのものを省略 |
| `manifests` | `string[]` | `[]` | 依存定義の一致判定に使うファイル（例: `["package.json", "package-lock.json"]`）。共有リンクの元と内容ハッシュを突き合わせる |
| `cachePaths` | `string[]` | `[]` | 共有ディレクトリ配下のビルド・テストキャッシュ（例: `["node_modules/.cache"]`）。複数 worktree での競合を警告する |

`sharedDirs` の一覧は `orca.yaml` の `worktree.sharedDirectories` と一致させてください。食い違っていると新しく作る worktree へ共有されないため、`doctor` が警告します。`sharedDirs` が空のときは診断そのものを省略します。

プリセットの既定値は次のとおりです。

| プリセット | `sharedDirs` の既定 | 理由 |
| --- | --- | --- |
| `nuxt` | `["node_modules"]` | gitignore 済みのディレクトリで、メインチェックアウトと共有して安全 |
| `python` | `[]`（共有しない） | `.venv` は `pyvenv.cfg` と `bin/*` の shebang に絶対パスを埋め込み、worktree 側の `pip install` がメインの venv を書き換える。壊れたときの復旧も重いため、共有するかは PJ 判断に委ねる（`manifests` と未初期化の検知は効く） |
| `monorepo` | `[]`（PJ ごとに列挙） | 共有対象が PJ の構成によって変わり、`sharedDirectories` はグロブを展開しないため `apps/web/node_modules` のように列挙が要る |

`sharedDirs` を空のままにした PJ では D1〜D4 の検知が働きません。共有している依存ディレクトリがあるなら、必ず `sharedDirs` にも書いてください。

```json
"deps": {
  "sharedDirs": ["node_modules"],
  "manifests": ["package.json", "package-lock.json"],
  "cachePaths": ["node_modules/.cache", "node_modules/.vite"]
}
```

```yaml
# orca.yaml（Orca が Worktree 作成時にシンボリックリンクを張る。対象は gitignore 済みのディレクトリのみ）
worktree:
  sharedDirectories:
    - node_modules
```

依存が未インストールのまま作業しようとしたときは、`doctor` が `[NG]` を出して終了コードを非ゼロにし、セッション開始フックが担当エージェント向けに 1 行を加えます。いずれも検知と通知のみで、インストールやリンクの実行はしません。

## `policy`

| キー | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `maintainedSpecs` | `string[]` | `[]` | `specsDir` 配下で書き込み・保守を許可する仕様書名の一覧。空ならすべての仕様書は issue 本文のみに書く |
| `cochangeRules` | `Array<{ name, paths, specs }>` | `[]` | 対象パス変更時に同時更新を要求する保守仕様書ルール（`{name}` プレースホルダ対応） |
| `retiredPaths` | `Array<{ prefix?, pattern?, keep?, reason }>` | `history.md` 禁止 | 書き込みを禁止する廃止パスルール |
| `protectedPaths` | `string[]` | sfk 管理ファイル一式（`.sfk/config.json` を除く） | AI エージェントからの書き込みを禁止するパス。末尾 `/` はディレクトリ前方一致、それ以外は完全一致またはその配下。**キーを書くと既定値を置き換える**（`[]` にするとガード無効） |
| `protectedPathsAllow` | `string[]` | `[]` | `protectedPaths` の例外（エージェントに編集させたいファイル。例: `["orca.yaml"]`） |
| `customCommitChecks` | `Array<string \| { name?, command, whenPaths? }>` | `[]` | `commit-msg` 時に追加実行する PJ 固有チェックコマンド |
| `customPrChecks` | `Array<string \| { name?, command, whenPaths? }>` | `[]` | CI の `check-pr` 時に追加実行する PJ 固有チェックコマンド |

### `protectedPaths` / `protectedPathsAllow`

既定では `.sfk/kit/`・`.sfk/.cache/`・`.sfk/{sync.sh,run-hook.sh,sfk,.manifest,.last-deploy}`・`.githooks/`・`.agents/`・`.worktreeinclude`・`orca.yaml`・`.vscode/tasks.json`・`.claude/settings.json`・`.claude/settings.local.json`・`.claude/CLAUDE.md`・`.claude/agents/`・`.claude/skills/harness-issues/`・`.github/workflows/sfk-policy.yml` への書き込みを禁止します（読み取りおよび `.sfk/config.json` の編集は既定で許可。人間の編集も制限しません）。詳細は [アーキテクチャ設計 §4](architecture.md) を参照してください。

```json
"protectedPaths": [".sfk/kit/", ".githooks/", ".agents/", "orca.yaml"],
"protectedPathsAllow": ["orca.yaml"]
```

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
