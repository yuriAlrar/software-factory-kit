# sfk（software-factory-kit）

AI エージェントと進める開発の「決まり」と「道具」を、各プロジェクトに配って最新に保つキットです。Claude Code・Antigravity（AGY）・VSCode・Orca で使えます。外部の npm パッケージには依存しません。

## できること

- **issue 駆動で進める**: 作業は GitHub の issue から始め、仕様（要件 R1, R2…）は issue の本文に書きます。ブランチ・コミット・PR を issue に結び付けます。
- **担当エージェントに分けて進める**: 仕様・実装・テスト・レビュー・レビュー依頼（PR 作成）の担当を用意しています。テストは実装ではなく仕様から書かせます。軽い作業はメインのエージェントだけで進めることもできます。
- **決まりを機械で守らせる**: 同じ判定を git フック（コミット時）・エージェントのフック・CI の 3 か所でかけます。issue に結び付かないコミット、テストが落ちたままのコミット、フックの飛ばし（`--no-verify`）などを止めます。
- **sfk が置くファイルを守る**: エージェントが sfk の管理ファイルを書き換えないようにします。プロジェクト固有の設定（`.sfk/config.json`）は書き換えられます。
- **いつも最新にそろう**: ブランチの切り替え・pull・worktree の作成・エディタやエージェントの起動のたびに、裏で最新の sfk に同期します。オフラインのときは手元の版で続けます。
- **レビューの知見を貯める**: レビューで見つけた観点を、プロジェクトの GitHub Wiki に貯めて次のレビューで使います。
- **振り返りを集める**: 進め方・フック・エージェントの改善点を、sfk の issue に集めます（導入先を特定できる情報は書きません）。

## 導入

プロジェクトのルートで、構成に合うプリセットを選んで実行します。

```bash
# Nuxt / TypeScript
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset nuxt

# Python
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset python

# マルチアプリ / モノレポ
curl -fsSL https://raw.githubusercontent.com/yuriAlrar/software-factory-kit/main/install.sh | bash -s -- --preset monorepo
```

導入したら、環境を診断します。

```bash
./.sfk/sfk doctor
```

導入後に確かめること、チームの開発者の初回設定、既存のハーネスからの移行は [導入ガイド](docs/onboarding.md) にあります。

## コマンド

`./.sfk/sfk <コマンド>` で使います。

| コマンド | すること |
| --- | --- |
| `update` | 今すぐ最新の sfk を取り込み、コミットする設定ファイル（`.claude/settings.json` など）の更新を、プロジェクトの設定を残したまま反映する |
| `sync` | 通常の同期（前回から一定時間たっていれば最新を取りに行く） |
| `status` | 使っている版・取得元・同期の状態・守っているファイルを表示する |
| `doctor` | 依存ツール・フック・設定ファイルが正しく置かれているかを診断する |
| `version` | 使っている sfk の版を表示する |
| `pr-base [--why]` | PR の宛先ブランチを決める（ブランチを積み重ねているときは下のブランチ） |
| `spec-changes` | 保守する仕様書の変更点の一覧を出す（PR の本文に貼る） |
| `spec-next <名前>` | 保守する仕様書で、次に使う要件番号を出す |
| `wiki pull` / `path` / `push "<理由>"` | レビューの知見を貯める GitHub Wiki の写しを取得・確認・反映する |
| `wiki item <ID>...` | Wiki から指定した観点の項目だけを出す |
| `help` | コマンドの一覧を出す |

ふだんは同期が自動で走るので、手で使うのは主に `update` と `doctor` です。

## 資料

- [導入ガイド](docs/onboarding.md): 導入・開発者のセットアップ・アップグレード・移行
- [設定リファレンス](docs/config-reference.md): `.sfk/config.json` の各キー
- [Orca での使い方](docs/orca.md)
- [仕組み](docs/architecture.md): 同期・フック・書き込みガードの作り
