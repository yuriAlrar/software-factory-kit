/**
 * 開発の進め方の決まりの判定（IDD ポリシーエンジン）。Node の組み込みにも依存しない純粋関数。
 * 決まりの表は .sfk/config.json の git / policy セクション。
 * git・gh・ファイルの読み書きは呼ぶ側（check-commit.mjs・check-pr.mjs・spec-write.mjs）が行う。
 */

/** 既定の仕様書ディレクトリ */
export const DEFAULT_SPECS_DIR = 'docs/specs/'

/** policy から正規化済みの specsDir（末尾 `/` 付き）を返す */
export function specsDirOf(policy) {
  const raw = policy?.specsDir ?? DEFAULT_SPECS_DIR
  const trimmed = raw.replace(/\/+$/, '')
  return trimmed ? `${trimmed}/` : DEFAULT_SPECS_DIR
}

/**
 * コミットのメッセージから、決まりの例外の印（`<名前>: <理由>`）を読む。行の頭にあるものだけ。理由が空のものは読まない。
 * `#` で始まる行（git がメッセージの編集で付ける注釈）は読まない。
 * @param {string} message
 * @returns {Map<string, string>} 名前（大文字小文字はそのまま）→ 理由
 */
export function readTrailers(message) {
  const trailers = new Map()
  for (const line of message.split('\n')) {
    if (line.startsWith('#')) continue
    const match = /^([A-Za-z][A-Za-z-]*):[ \t]*(\S.*)$/.exec(line.trim())
    if (match && !trailers.has(match[1])) trailers.set(match[1], match[2].trim())
  }
  return trailers
}

/**
 * ブランチ名から issue の番号を読む。`feature/issue<N>` 等でなければ null。
 * @param {string | null} branch
 * @param {string} pattern policy.issueBranch
 * @returns {number | null}
 */
export function issueNumberOf(branch, pattern) {
  if (branch === null) return null
  const match = new RegExp(pattern).exec(branch)
  return match ? Number(match[1]) : null
}

/**
 * issue 駆動の判定（issue を確かめる前の段階）。
 * - issue ブランチ → check（N の issue があって開いているかを、呼ぶ側が確かめる）
 * - それ以外で `No-Issue: <理由>` がある → exempt
 * - それ以外 → violation
 * @param {string | null} branch 今のブランチ（detached のときは null）
 * @param {Map<string, string>} trailers
 * @param {object} policy
 * @returns {{ kind: 'check', issue: number } | { kind: 'exempt', reason: string } | { kind: 'violation', message: string }}
 */
export function judgeIssueBranch(branch, trailers, policy) {
  const issue = issueNumberOf(branch, policy.issueBranch)
  if (issue !== null) return { kind: 'check', issue }
  const reason = trailers.get(policy.trailers.noIssue)
  if (reason !== undefined) return { kind: 'exempt', reason }
  const branchFrom = policy.branchFrom ?? 'origin/main'
  return {
    kind: 'violation',
    message: `issue のブランチ（feature/issue<N>）ではありません（今: ${branch ?? '(ブランチなし)'}）。`
      + `作業は issue を立て、${branchFrom} から feature/issue<N> を切って行う。設定や資料の小さな直しで issue が要らないときは、コミットのメッセージに「${policy.trailers.noIssue}: <理由>」の行を書く。`,
  }
}

/**
 * issue を読んだ結果から、コミットしてよいかを決める。
 * @param {number} issue
 * @param {{ kind: 'open' } | { kind: 'closed' } | { kind: 'missing' } | { kind: 'unknown', detail: string }} lookup
 * @returns {{ kind: 'ok' } | { kind: 'warning', message: string } | { kind: 'violation', message: string }}
 */
export function judgeIssueLookup(issue, lookup) {
  switch (lookup.kind) {
    case 'open': return { kind: 'ok' }
    case 'closed': return { kind: 'violation', message: `issue #${issue} は閉じています。開いている issue の作業として行うか、新しい issue を立てる。` }
    case 'missing': return { kind: 'violation', message: `issue #${issue} がありません。issue を立ててから、その番号のブランチで作業する。` }
    default: return { kind: 'warning', message: `issue #${issue} を確かめられませんでした（${lookup.detail}）。CI の policy のジョブで確かめます。` }
  }
}

/**
 * パスの型がパスに当たるか。型の書き方:
 * - `/` で終わる → そのディレクトリの下の全て
 * - `{name}` → 区切り 1 つ分（`/` を含まない）。当たった値を返す
 * - それ以外 → そのファイルだけ
 * @param {string} pattern
 * @param {string} path
 * @returns {Record<string, string> | null} 当たれば `{name}` の値（無ければ空）、当たらなければ null
 */
export function matchPath(pattern, path) {
  const isDir = pattern.endsWith('/')
  const names = []
  const source = pattern.split(/(\{[a-z]+\})/).map((part) => {
    const named = /^\{([a-z]+)\}$/.exec(part)
    if (named) {
      names.push(named[1])
      return '([^/]+)'
    }
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
  const match = new RegExp(`^${source}${isDir ? '' : '$'}`).exec(path)
  if (!match) return null
  return Object.fromEntries(names.map((name, index) => [name, match[index + 1]]))
}

/** `{name}` などを当たった値で置き換える */
function fill(template, captures) {
  return template.replace(/\{([a-z]+)\}/g, (all, name) => captures[name] ?? all)
}

/**
 * パスが、仕様書のどれに当たるか。`<specsDir><名前>.md` か `<specsDir><名前>/...` なら名前、README.md など仕様書でないものとディレクトリ外は null。
 * @param {string} filePath
 * @param {string} [specsDir]
 * @returns {string | null}
 */
export function specNameOf(filePath, specsDir = DEFAULT_SPECS_DIR) {
  const prefix = specsDir.endsWith('/') ? specsDir : `${specsDir}/`
  if (!filePath.startsWith(prefix)) return null
  const rest = filePath.slice(prefix.length)
  const slash = rest.indexOf('/')
  if (slash !== -1) return rest.slice(0, slash)
  if (rest === 'README.md' || !rest.endsWith('.md')) return null
  return rest.slice(0, -'.md'.length)
}

/**
 * 守る場所に触れた差分に、保守する仕様書の差分があるか（cochangeRules）。
 * `Spec-Unchanged: <理由>` があれば全て通す。
 * @param {readonly string[]} files 変わったファイル（リポジトリ直下からのパス）
 * @param {Map<string, string>} trailers
 * @param {object} policy
 * @returns {string[]} 指摘（無ければ空）
 */
export function judgeCochange(files, trailers, policy) {
  const rules = policy.cochangeRules ?? []
  if (rules.length === 0) return []
  if (trailers.has(policy.trailers.specUnchanged)) return []
  const specsDir = specsDirOf(policy)
  const changedSpecs = new Set(files.map(file => specNameOf(file, specsDir)).filter(name => name !== null))
  /** @type {Map<string, { rule: string, specs: string[], files: string[] }>} */
  const groups = new Map()
  for (const file of files) {
    for (const rule of rules) {
      const captures = rule.paths.map(pattern => matchPath(pattern, file)).find(found => found !== null)
      if (!captures) continue
      const specs = rule.specs.map(spec => fill(spec, captures))
      const key = `${rule.name}\n${specs.join(',')}`
      const group = groups.get(key) ?? { rule: rule.name, specs, files: [] }
      group.files.push(file)
      groups.set(key, group)
      break
    }
  }
  const messages = []
  for (const group of groups.values()) {
    if (group.specs.some(spec => changedSpecs.has(spec))) continue
    const shown = group.files.slice(0, 5).join('、') + (group.files.length > 5 ? ` ほか ${group.files.length - 5} 件` : '')
    messages.push(
      `${group.rule}（${shown}）に触れていますが、保守する仕様書（${group.specs.map(spec => `${specsDir}${spec}`).join('・')}）が変わっていません。`
      + `仕様が変わるなら仕様書を直す。変わらない直しなら、コミットのメッセージに「${policy.trailers.specUnchanged}: <理由>」の行を書く。`,
    )
  }
  return messages
}

/**
 * 仕様書の差分の判定。保守する仕様書の表に無い仕様書（機能の仕様書など）を、足した・直したときに指摘する（消すのはよい）。
 * @param {readonly string[]} writtenFiles 足した・直したファイル（消したものは含めない）
 * @param {object} policy
 * @returns {string[]}
 */
export function judgeSpecFiles(writtenFiles, policy) {
  const specsDir = specsDirOf(policy)
  const maintained = new Set(policy.maintainedSpecs ?? [])
  const unknown = new Map()
  for (const file of writtenFiles) {
    const name = specNameOf(file, specsDir)
    if (name === null || maintained.has(name)) continue
    unknown.set(name, [...(unknown.get(name) ?? []), file])
  }
  const messages = []
  for (const [name, specFiles] of unknown) {
    messages.push(
      `${specsDir}${name} は、保守する仕様書の表（.sfk/config.json の policy.maintainedSpecs）にありません（${specFiles[0]}）。`
      + `機能の仕様は issue の本文に書く。保守し続ける仕様書として追加する場合は、ユーザーに確認してから .sfk/config.json の policy.maintainedSpecs に追加する。`,
    )
  }
  return messages
}

/**
 * もう使わない置き場所（retiredPaths）に当たるか。当たれば、その理由。
 * @param {string} filePath
 * @param {object} policy
 * @returns {string | null}
 */
export function retiredReason(filePath, policy) {
  const rule = (policy.retiredPaths ?? []).find((item) => {
    const hit = item.pattern ? new RegExp(item.pattern).test(filePath) : filePath.startsWith(item.prefix)
    return hit && !(item.keep ?? []).includes(filePath)
  })
  return rule ? rule.reason : null
}

/**
 * もう使わない置き場所に、ファイルを足した・直したか（消すのはよい）。
 * @param {readonly string[]} writtenFiles 足した・直したファイル（消したものは含めない）
 * @param {object} policy
 * @returns {string[]}
 */
export function judgeRetiredFiles(writtenFiles, policy) {
  /** @type {Map<string, string[]>} */
  const byReason = new Map()
  for (const file of writtenFiles) {
    const reason = retiredReason(file, policy)
    if (reason !== null) byReason.set(reason, [...(byReason.get(reason) ?? []), file])
  }
  return [...byReason].map(([reason, files]) => `もう使わない置き場所に書いています（${files.slice(0, 5).join('、')}${files.length > 5 ? ' ほか' : ''}）。${reason}`)
}

/**
 * Write・Edit フックで、仕様書（ともう使わない置き場所）を書いてよいか判定する。
 * @param {string} filePath リポジトリ直下からのパス
 * @param {object} policy
 * @returns {{ kind: 'allow' } | { kind: 'deny', reason: string }}
 */
export function judgeSpecWrite(filePath, policy) {
  const retired = retiredReason(filePath, policy)
  if (retired !== null) return { kind: 'deny', reason: retired }
  const specsDir = specsDirOf(policy)
  const name = specNameOf(filePath, specsDir)
  if (name === null || (policy.maintainedSpecs ?? []).includes(name)) return { kind: 'allow' }
  return {
    kind: 'deny',
    reason: `${specsDir}${name} は保守する仕様書の表（.sfk/config.json の policy.maintainedSpecs）にありません。機能の仕様は issue の本文に書く。保守し続ける仕様書として追加する場合は、ユーザーに確認してから表に追加する。`,
  }
}

/**
 * PR の本文（または gh pr create のコマンド）が、issue を指しているか。`#<N>` が、ほかの数字に続かない形で含まれていればよい。
 * @param {string} text
 * @param {number} issue
 */
export function mentionsIssue(text, issue) {
  return new RegExp(`(^|[^0-9A-Za-z_&])#${issue}(?![0-9])`).test(text)
}

/**
 * PR の本文が、GitHub のクローズキーワード（close / closes / closed / fix / fixes / fixed / resolve / resolves / resolved）付きで issue を指しているか。
 * 大文字小文字は問わない。キーワードのあとの `:` も認める（`Closes: #N`）。
 * 本文を Markdown として読まないので、HTML コメントや行内コードの中の `Closes #N` も書いた扱いになる。
 * `owner/repo#N`（ほかのリポジトリの書き方）と、キーワードでない語（`Closing #N` など）は拾わない。
 * @param {string} text
 * @param {number} issue
 */
export function closesIssue(text, issue) {
  return new RegExp(`(^|[^0-9A-Za-z_])(close[sd]?|fix(e[sd])?|resolve[sd]?):?[ \\t]+#${issue}(?![0-9])`, 'im').test(text)
}

/**
 * PR の本文が、issue を閉じずに参照するだけだと明示しているか（`Refs #N`。大文字小文字は問わない。`Refs:` も可）。
 * @param {string} text
 * @param {number} issue
 */
export function refsIssue(text, issue) {
  return new RegExp(`(^|[^0-9A-Za-z_])refs:?[ \\t]+#${issue}(?![0-9])`, 'im').test(text)
}

/**
 * デフォルトブランチ宛ての作業 PR に、issue を閉じる書き方があるかの判定（警告だけ）。
 * - デフォルトブランチが分からない（空・null）→ 知らせない（フェイルオープン）
 * - 宛先がデフォルトブランチでない → 知らせない（閉じるのはリリース PR 側）
 * - 本文に `Closes #N` 等、または `Refs #N`（閉じない明示）がある → 知らせない
 * @param {{ body: string, issue: number | null, baseRef?: string | null, defaultBranch?: string | null }} pr
 * @returns {string | null} 警告の文、無ければ null
 */
export function judgeClosingKeyword({ body, issue, baseRef, defaultBranch }) {
  if (issue === null || !defaultBranch || !baseRef || baseRef !== defaultBranch) return null
  if (closesIssue(body ?? '', issue) || refsIssue(body ?? '', issue)) return null
  return `デフォルトブランチ（${defaultBranch}）宛ての PR の本文に「Closes #${issue}」がありません。このままマージしても issue #${issue} は閉じません。本文に「Closes #${issue}」の行を足す（issue を複数の PR に分けていて閉じたくないときは「Refs #${issue}」と書く）。`
}

/** PR の本文に版の行が無いときの警告の文言（pre-pr.sh の SFK_VERSION_LINE_WARNING と同じ） */
export const VERSION_LINE_WARNING = 'PR の本文に sfk の版の行がありません。本文に「sfk: <.sfk/sfk version の出力>」の行を書く。'

/**
 * PR の本文に、sfk の版の行があるか。行の頭（前の空白は可）が `sfk:` で、そのあとに空白でない文字が 1 つ以上ある行。値の形は確かめない。
 * @param {string} text
 */
export function hasVersionLine(text) {
  return /^[^\S\r\n]*sfk:[^\S\r\n]*\S/m.test(text)
}
