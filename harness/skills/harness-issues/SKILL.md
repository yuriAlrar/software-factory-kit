---
name: harness-issues
description: 振り返りで見つけた担当エージェント・ハーネス・フック・sfk 補助ツールの改善点や不具合を、sfk リポジトリ（既定 yuriAlrar/software-factory-kit）の GitHub issue に積む。似た issue があれば新しく立てず、発生の記録をコメントでつなぐ。メインが review-requester を動かしている間に使う（手順 7）。ユーザーが /retro で振り返ったあと、その改善点を積むときにも使う。
---

# ハーネスの改善・不具合を sfk の issue に積む

今の作業（このセッションで進めた issue）を振り返り、**担当エージェント・ハーネス・フック・同期・補助 CLI の改善点や不具合（セルフフィードバック）**を issue に積む。直すのは後の対応で行い、ここでは直さない。

同じ改善要望・不具合が何度起きているかは、優先度を決める大事な材料になる。だから、似た issue があれば新しく立てずに、発生の記録をコメントでつなぐ。

**sfk は公開リポジトリ**。sfk（`kit.feedbackRepo`）に書く題・本文・コメントには、導入先プロジェクトを特定できる情報を書かない（下の「sfk に書かないこと」）。

## 登録先リポジトリの決め方

- **既定（共通のハーネス・エージェント・フック・ポリシー・同期・`sfk` CLI）**:
  `.sfk/config.json` の `kit.feedbackRepo`（既定 `yuriAlrar/software-factory-kit`）に対して `gh issue ... --repo <FEEDBACK_REPO>` で登録する。
- **例外（このプロジェクト固有の設定・独自スキル・`customCommitChecks` 等に完全に閉じたもの）**:
  現在のプロジェクトリポジトリの issue（`--repo` なし、ラベル `harness`）に積む。

迷ったら `sfk` 側（`kit.feedbackRepo`）に積む。

## sfk に書かないこと

sfk（`kit.feedbackRepo`）へ書く題・本文・コメントでは、次を書かない。発生元は「導入先PJ」と書く（sfk 本体の開発中に起きたものだけ「sfk」と書く）。

- 導入先プロジェクトの名前（`.sfk/config.json` の `project.name`、ディレクトリ名、略称）
- 導入先のリポジトリのオーナー名・リポジトリ名・URL
- 導入先の issue・PR の番号（sfk に書くと sfk の別の issue へのリンクになる）
- 導入先のファイルパス・画面名・業務用語・顧客名・ドメイン
- ユーザーの名前・メールアドレス・秘密の値・長いログ

起きたことは「設定 `git.defaultBaseBranch` が `staging` の構成で」「Nuxt のモノレポで」のように、sfk の設定や一般的な技術の言葉に置き換えて書く。

当該 PJ のリポジトリに積む例外のときは、この制限はかからない。

## 1. 材料を集める

会話を思い出すだけでなく、事実で確かめる。

- このセッションのやりとり: ユーザーに直された・言い直された・止められたこと、同じことを 2 回以上やり直したこと、担当（`spec-writer`・`implementer`・`unit-tester`・`code-reviewer`・`review-requester`）の報告の誤りや差し戻し。
- フック・CI・テスト・同期（`.sfk/sync.sh` / `.sfk/sfk`）: 止められた理由（正しく止めたか、誤って止めたか）、サンドボックスで落ちたもの、時間切れ、遅さ。
- 作業の issue のコメントと、レビューの指摘（打ち止め・差し戻しの回数）。
- 決まりの資料（`.claude/CLAUDE.md`・`.claude/agents/`・`.claude/skills/`・`.agents/rules/`）と、実際の動きの食い違い。

## 2. 改善点を選ぶ

候補ごとに「何が起きたか（事実）」「どこを直せば防げるか（ファイル・決まり）」「登録先（sfk / 当該 PJ）」を 1〜2 行で書き、次で絞る。

- **積む**: また起きそうなもの。担当の手順・フック・ポリシースクリプト・同期・CI・資料の食い違いで防げるもの。
- **積まない**:
  - その作業だけの話（特定画面の文言など）。
  - このセッションの中で、もう直したもの。
  - 好みの違い。
  - 作業そのものの残り（それは作業の issue に書く）。
  - コードレビューの観点（各 PJ の Wiki に `code-reviewer` が積む）。

**改善点が無ければ、「振り返り: 改善点なし」と 1 行で報告して終える。** 無理に作らない。

## 3. 似た issue を探す

まず登録先リポジトリを確認する。

```bash
FEEDBACK_REPO=$(jq -r '.kit.feedbackRepo // .kit.repo // "yuriAlrar/software-factory-kit"' .sfk/config.json 2>/dev/null || echo "yuriAlrar/software-factory-kit")
```

改善点ごとに、言葉を 2〜3 個選んで探す（開いているもの・閉じたものの両方）。

```bash
gh issue list --repo "$FEEDBACK_REPO" --state all --limit 100 --json number,title,state,stateReason,labels --jq '.[] | "#\(.number) [\(.state)/\(.stateReason // "")] \(.title)"'
gh issue list --repo "$FEEDBACK_REPO" --state all --search "<言葉> in:title,body" --limit 20 --json number,title,state --jq '.[] | "#\(.number) [\(.state)] \(.title)"'
```

似ているかは題だけで決めず、候補の本文を `gh issue view --repo "$FEEDBACK_REPO" <番号> --json title,body,comments` で読んで決める。「同じ所を直せば防げるか」で判断する。

## 4. issue に積む

| 見つかったもの | すること |
| --- | --- |
| 開いている似た issue | その issue にコメントで発生の記録を足す（下の形）。新しく立てない |
| 閉じた似た issue（直したのに、また起きた） | 新しい issue を立て、本文に `#<閉じた番号> と同じことが再び起きた` と書く。閉じた issue にも、新しい issue を指すコメントを 1 つ残す |
| 閉じた似た issue（対応しないと決めたもの。not planned） | その issue にコメントで発生の記録を足すだけ（開き直さない） |
| 似た issue が無い | 新しい issue を立てる（下の形） |

本文のファイルは、`mktemp -d "$TMPDIR/harness-issues.XXXXXX"` で作った自分だけのフォルダ（以下 `<一時フォルダ>`）に置く。`$TMPDIR` の直下に決まった名前で置かない（並列に動く担当と上書きし合うため）。`<一時フォルダ>` は、作ったときに出たパスを控えて、次のコマンドからそのまま書く（コマンドをまたぐとシェルの変数が残らない環境があるため）。

発生の記録のコメント（`gh issue comment --repo "$FEEDBACK_REPO" <番号> --body-file "<一時フォルダ>/harness-comment.md"`）:

```markdown
発生: YYYY-MM-DD（導入先PJ）
- 構成: <関係する sfk の設定や技術スタックを一般的な言葉で（あれば）>
- 何が起きたか: <事実を 1〜2 行>
- 影響: <手戻りの大きさ・ユーザーの手間>
```

新しい issue（`gh issue create --repo "$FEEDBACK_REPO" --title "ハーネス: <直すことを 1 行で>" --body-file "<一時フォルダ>/harness-issue.md"`。ラベル `harness` / `bug` が存在すれば付与）。見出しは sfk の雛形 `.github/ISSUE_TEMPLATE/harness.yml`（ハーネスの改善・不具合）とそろえる:

```markdown
## 目的

<何が起きて、何が困るか。事実で>

## 要件

- R1: <直し方の案。決まり・手順・フック・スクリプトのどこを、どう変えるか>

## 受け入れ条件

- <同じことが起きないと言える条件>

## 対象外

- <あれば>

## 発生の記録

- YYYY-MM-DD（導入先PJ）: <何が起きたか 1 行>
```

- 1 つの issue に 1 つの改善点。まとめて 1 つにしない。
- 上の「sfk に書かないこと」を守る。

### 投稿の前に検査する

sfk に投稿する前に、題と本文のファイルを次で検査する。何か出たら、その語を書き換えてから投稿する（何も出なければ投稿してよい）。

```bash
WORK_DIR="<一時フォルダ>"   # 4 で作ったフォルダのパスをそのまま書く
CURRENT_REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)
if [ "$CURRENT_REPO" != "$FEEDBACK_REPO" ]; then
  for word in "$(jq -r '.project.name // empty' .sfk/config.json 2>/dev/null)" \
              "$(basename "$(git rev-parse --show-toplevel)")" \
              "${CURRENT_REPO#*/}" \
              "$([ "${CURRENT_REPO%%/*}" != "${FEEDBACK_REPO%%/*}" ] && echo "${CURRENT_REPO%%/*}")" \
              "$(git remote get-url origin 2>/dev/null)"; do
    [ -n "$word" ] && grep -n -i -F -- "$word" "$WORK_DIR/harness-issue.md" "$WORK_DIR/harness-comment.md" 2>/dev/null
  done
  grep -n -E '#[0-9]+' "$WORK_DIR/harness-issue.md" "$WORK_DIR/harness-comment.md" 2>/dev/null
fi
```

- 最後の `grep` は `#<番号>` を全部出す。sfk の issue を指す番号だけが残っていることを目で確かめる（導入先の issue・PR の番号は消す）。
- 題も同じ語を含んでいないか確かめる。

## 5. 報告する

- 立てた issue（リポジトリ・番号・題・URL）と、コメントを足した issue（リポジトリ・番号・題・何回目の発生か）。
- 積まなかった候補があれば、その理由を 1 行ずつ。
- 改善点が無ければ「振り返り: 改善点なし」。
