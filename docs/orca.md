# Orca 連携（`orca.yaml` で Orca が提供するものと sfk の使い方）

`sfk` はテンプレート `templates/orca/orca.yaml` を導入先 PJ のルートに配ります。この資料は、`orca.yaml` の各キーで Orca が何を提供しているか、`sfk` がどれを使い、どれを使っていないか（その理由）をまとめたものです。

ハーネスに機能を足す前に、Orca がすでに同じことをしていないかをここで確かめます（決まりは `harness/rules/process.md` の手順 1）。

- 調べた Orca: デスクトップアプリ 1.4.310（`orca --version`）と、公開資料 <https://orca.dev/docs/model/orca-yaml>（2026-12-19 時点）。
- Orca の版が上がるとキーや挙動が変わりえます。食い違いに気づいたら、この資料を直します。

---

## 1. `orca.yaml` のトップレベルキーの対応表

| キー | 何をするか | sfk が使っているか | 使っていない理由 |
| --- | --- | --- | --- |
| `scripts` | `scripts.setup`: 新しい Worktree を作ったとき、その Worktree で走るスクリプト（Setup 端末で実行。macOS / Linux では `set -e` の Bash）。`scripts.archive`: Worktree を消す前に、その Worktree を作業ディレクトリにして走るスクリプト。どちらも Orca の承認（信頼）を経てから走る。setup は新しい Worktree 側の `orca.yaml`、archive はメインチェックアウト側の `orca.yaml` から読む。 | `scripts.setup` だけ使う（`bash .sfk/sync.sh` で sfk のハーネスを展開する）。 | `scripts.archive`: Worktree を消すときに sfk が片付けるものが無いため。sfk が Worktree に置くもの（`.sfk/` など）は Worktree ごと消え、同期のキャッシュ（`SFK_CACHE_DIR`）は複数の Worktree・PJ で共有しているので消してはいけない。 |
| `setupAgentStartupPolicy` | `start-immediately`（既定）または `wait-for-setup`。`wait-for-setup` にすると、setup が成功するまでエージェントを起動しない。setup を走らせるかどうかではなく、起動の順番だけを決める。 | 使う（`wait-for-setup`）。 | ―（エージェントが sfk のフック・規約が無いまま動き出さないよう、展開を待たせる） |
| `issueCommand` | Orca の作成画面で GitHub / GitLab の項目（issue など）を紐づけて Worktree を作るときの、コマンドの雛形。`{{artifact_url}}`（項目の URL）と旧形式の `{{issue}}`（番号）が使える。メインチェックアウトの `.orca/issue-command` に中身があればそちらが優先される。 | 使わない。 | issue の本文をエージェントに渡す仕事は、sfk ではセッション開始フック（`SessionStart`）が IDE に依らず行っているため。エージェントへの最初の指示の文面は PJ・利用者の好みで決めるもので、全 PJ 共通の既定を sfk が配る理由が無い。要る PJ は自分の `orca.yaml` に足せばよい（`orca.yaml` は「無ければ作る」扱いで、`sfk update` は既存の中身を上書きしない）。 |
| `defaultTabs` | 新しい Worktree に、最初に開く端末タブを作る（各タブに `title`・`command`・`color` を指定）。作成時に 1 回だけ作り、既存のタブには反映しない。タブのコマンドは setup の完了を待たない。作成画面からエージェントを起動するときは、先頭のタブのコマンドは走らない。 | 使わない。 | タブの並びは利用者・PJ の好みで、sfk の決まり（IDD・ポリシー判定）に関係しないため。タブのコマンドは setup（`sync.sh`）の完了を待たないので、sfk の初期化に使うこともできない。 |
| `environmentRecipes` | Worktree ごとに使い捨ての実行環境（クラウドのサンドボックス・VM・SSH ホスト・ローカルのコンテナ）を作る手順の一覧。各項目に `id`・`name`・`create`（必須）と、`suspend`・`resume`・`destroy`・`timeoutSeconds`・`passEnv` などを書く。確かめるコマンドは `orca vm recipe doctor`。 | 使わない。 | どの実行環境・提供元を使うかは PJ ごとに違い、特定の PJ・提供元に依らないという sfk の原則（ルート `CLAUDE.md` §1）に合わないため。手順のスクリプトも PJ が用意するもの。 |
| `worktree` | `worktree.sharedDirectories`: メインチェックアウトにある gitignore 済みの**ディレクトリ**を、新しい Worktree へリンクで共有する（macOS / Linux はシンボリックリンク、Windows はまずディレクトリジャンクション）。グロブは展開しない。存在しない・gitignore されていないものは警告なしで飛ばす。リンク先に既に何かあれば上書きしない。先頭 100 件まで。`worktree.include`: メインチェックアウトにある**ファイル**を、新しい Worktree へ写す（既にあれば上書きしない）。どちらもメインチェックアウト側の `orca.yaml` から読む。 | `worktree.sharedDirectories` だけ使う（既定は `node_modules`。#35）。 | `worktree.include`: 写すファイルの一覧は、sfk では `.sfk/config.json` の `worktree.include` から `.worktreeinclude` を作って配っているため。`.worktreeinclude` は Orca と Claude Code の両方が読むので、`orca.yaml` にも書くと同じ一覧を 2 か所で持つことになる。また `orca.yaml` の `worktree.include` は公開資料に載っておらず、アプリ本体の処理で確かめられただけ（下の「情報の出どころ」）。 |

### 補足: 上の 6 つ以外にアプリ本体が読むキー

Orca 1.4.310 の `orca.yaml` の読み取り処理（下の「情報の出どころ」の 1）は、上の 6 つのほかに次も読んでいます。公開資料には載っていません。

- `scripts.initialize`・`scripts.refresh`: 画面の文言からは「新しいチェックアウトの初期化」「更新されたチェックアウトのリフレッシュ」で走るスクリプトと読めるが、いつ走るかは**未確認**。sfk は使わない。
- `commands`: 名前つきのプロジェクトコマンド（`name`・`command`・`description`・`port`・`icon`）。画面での使われ方は**未確認**。sfk は使わない。
- `secrets`: 秘密の値の「名前だけ」の宣言（値は `orca.yaml` に書かず、書いても無視される）。sfk は使わない。

---

## 2. sfk が自前で作らずに Orca に任せているもの

#35（worktree を作った直後に依存ディレクトリが無く、Lint・型チェック・テストが 1 つも走らない問題）で、sfk は依存ディレクトリへのシンボリックリンクを自前で張る計画でした。着手前に調べたところ、Orca の `worktree.sharedDirectories` が同じことを（Windows 対応・既にあるものを壊さない飛ばしも含めて）すでに実装していたため、sfk の受け持ちを「設定の配布と、初期化が未了であることの検知」に縮めました。調べていなければ二重に実装していました（#39 はこの反省から立てた issue）。

| Orca に任せているもの | Orca 側の仕組み | sfk が受け持つこと |
| --- | --- | --- |
| 新しい Worktree への依存ディレクトリの共有 | `worktree.sharedDirectories` | テンプレートで配る（設定の正本は `orca.yaml` の 1 か所）。`./.sfk/sfk doctor`（`scripts/doctor-deps.mjs`）とセッション開始フックが、一覧のディレクトリが Worktree に無いとき「初期化が未了」と知らせる（インストールやリンクはしない）。 |
| エージェント起動の前に sfk を展開し終える順番 | `scripts.setup` と `setupAgentStartupPolicy: wait-for-setup` | 展開の中身（`.sfk/sync.sh`）。待ち合わせの仕組みは作らない。 |
| 新しい Worktree への gitignore 済みファイルの写し | `.worktreeinclude`（Orca と Claude Code が読む） | `.sfk/config.json` の `worktree.include` から `.worktreeinclude` を作る。写しは Orca・Claude Code が行う（これらを使わない `git worktree add` のために、sfk も作成時の写しを持つ。`docs/config-reference.md` の `worktree`）。 |

#35 で対象外にしたもの（Orca が持っている、または必要になるまで作らない）:

- コピーオンライトのクローンによる初期化（Orca の設定「Worktree Shared Paths」が macOS の APFS で行う）。
- 既にある Worktree への後からのリンク付与（`sharedDirectories` は作成時だけ働く。`doctor` が知らせるにとどめる）。

---

## 3. 情報の出どころ

1. Orca デスクトップアプリ 1.4.310 の同梱ファイル（macOS の `/Applications/Orca.app/Contents/Resources/`）
   - `app.asar.unpacked/out/shared/workspace-setup/orca-yaml.js`・`orca-yaml-project-fields.js`: `orca.yaml` の読み取り処理。受け付けるキーと値の形（`scripts.{setup,initialize,refresh,archive}`・`setupAgentStartupPolicy`・`issueCommand`・`defaultTabs`・`commands`・`secrets`・`environmentRecipes`・`worktree.{sharedDirectories,include}`）。
   - `app.asar.unpacked/out/shared/agent-launch/startup/setup-agent-startup-policy.js`: `setupAgentStartupPolicy` の既定が `start-immediately` であること。
   - `app.asar` 内の Worktree 作成処理: `worktree.include` がファイルだけを写し、既にあれば上書きしないこと。
   - 画面の文言（`app.asar.unpacked/out/renderer/assets/ja-*.json`）: `issueCommand`・`scripts.initialize`・`scripts.refresh`・`commands` が承認（信頼）の対象であること。
2. `orca` CLI
   - `orca --help`: コマンドの一覧（`vm recipe doctor` など）。
   - `orca skills get orca-per-workspace-env`: `environmentRecipes` の書き方と各手順の決まり。
3. Orca の公開資料
   - <https://orca.dev/docs/model/orca-yaml>（`orca.yaml` & `.worktreeinclude`）: 6 つのキーの意味と既定値、どのチェックアウトから読むか、`sharedDirectories`・`.worktreeinclude`・設定の「Worktree Shared Paths」の違い。
   - <https://orca.dev/docs>（目次。Worktree・端末・エージェントなどの資料）
4. sfk 側: `templates/orca/orca.yaml`、issue #35・#39、`docs/config-reference.md`（`worktree`）、`docs/onboarding.md`。
