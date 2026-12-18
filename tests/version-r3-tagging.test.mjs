// #73 R3 タグの付け方・R5 Release・R10 失敗のとき。偽の gh でスクリプトを流して確かめる。
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { OTHER, S, cleanup, prJson, runTagScript } from './helpers/version.mjs'

after(cleanup)

const minorPr = [prJson(12, ['sfk-semver:minor'])]

describe('#73 R3 タグの付け方', () => {
  it('#73 R3 T01 軽量タグ: refs/tags/<版> を push されたコミットへ直接作り、タグのオブジェクトは作らない', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr })
    assert.equal(r.status, 0)
    assert.equal(r.tagPosts.length, 1)
    assert.match(r.tagPosts[0], /ref=refs\/tags\/v0\.4\.0/)
    assert.ok(r.tagPosts[0].includes(`sha=${S}`))
    assert.ok(!r.calls.some((c) => /git\/tags/.test(c)), 'git/tags（注釈付きタグ）を作らない')
  })

  it('#73 R3 T02 push されたコミットに既に版のタグ・Release 無し → タグは作らず、付いている版を notice に出し、Release だけ作る', () => {
    const r = runTagScript({ tags: [`v0.2.0 ${S}`, `v0.1.0 ${OTHER}`], prs: minorPr })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.tagPosts.length, 0)
    assert.match(r.notices.join('\n'), /v0\.2\.0/)
    assert.equal(r.releasePosts.length, 1)
    assert.match(r.releasePosts[0], /tag_name=v0\.2\.0/)
  })

  it('#73 R3 T03 既に版のタグも Release もある → 何も作らず成功', () => {
    const r = runTagScript({ tags: [`v0.2.0 ${S}`], prs: minorPr, releases: ['v0.2.0'] })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.tagPosts.length, 0)
    assert.equal(r.releasePosts.length, 0)
    assert.match(r.notices.join('\n'), /v0\.2\.0/)
  })

  it('#73 R3 T04 版のタグが 2 つ付いているとき、いちばん大きい版を「付いている版」にする', () => {
    const r = runTagScript({ tags: [`v0.2.0 ${S}`, `v0.10.0 ${S}`, `v0.9.0 ${S}`], prs: minorPr })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.tagPosts.length, 0)
    assert.match(r.notices.join('\n'), /v0\.10\.0/)
    assert.match(r.releasePosts[0] ?? '', /tag_name=v0\.10\.0/)
  })

  it('#73 R3 T05 別のコミットに最新の版が付いているだけなら、新しい版を付ける', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr })
    assert.equal(r.createdTag(), 'v0.4.0')
  })

  it('#73 R3 T06 push されたコミットに版でないタグだけ付いていても、新しい版を付ける', () => {
    const r = runTagScript({ tags: [`release-1 ${S}`, `v0.2.0-rc1 ${S}`, `v0.1.0 ${OTHER}`], prs: minorPr })
    assert.equal(r.createdTag(), 'v0.2.0')
  })

  it('#73 R3 T07 トークンは環境変数 GH_TOKEN で gh に渡り、引数には出ない', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr })
    assert.ok(r.tokens.length > 0 && r.tokens.every((t) => t === 'dummy-token-73'), r.tokens.join(','))
    assert.ok(!r.calls.some((c) => c.includes('dummy-token-73')))
  })

  it('#73 R3 T08 gh 以外の GitHub 操作（git clone・git push・curl）を使わず、gh api だけで済む（未知の gh 呼び出しが無い）', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr })
    assert.equal(r.status, 0)
    assert.equal(r.unknown, '')
    assert.ok(r.calls.every((c) => /^api\b/.test(c)), r.calls.join('\n'))
  })
})

describe('#73 R5 GitHub Release', () => {
  it('#73 R5 R01 タグを付けたら Release を作る: 題はタグ名・自動生成のリリースノート・下書きでもプレリリースでもない', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr })
    assert.equal(r.releasePosts.length, 1)
    const c = r.releasePosts[0]
    assert.match(c, /tag_name=v0\.4\.0/)
    assert.match(c, /name=v0\.4\.0/)
    assert.match(c, /generate_release_notes=true/)
    assert.match(c, /draft=false/)
    assert.match(c, /prerelease=false/)
  })
  it('#73 R5 R02 previous_tag_name は渡さない（最初の版でも、それ以降でも）', () => {
    for (const tags of [[], [`v0.3.4 ${OTHER}`]]) {
      const r = runTagScript({ tags, prs: minorPr })
      assert.equal(r.releasePosts.length, 1)
      assert.ok(!r.calls.some((c) => /previous_tag_name/.test(c)), r.calls.join('\n'))
    }
  })
  it('#73 R5 R04 タグ作成のあとに Release を作る', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr })
    const iTag = r.calls.findIndex((c) => /git\/refs/.test(c) && /POST/.test(c))
    const iRel = r.calls.findIndex((c) => /releases/.test(c) && /POST/.test(c))
    assert.ok(iTag >= 0 && iRel > iTag)
  })
})

describe('#73 R10 版付けのジョブの失敗', () => {
  it('#73 R10 F01 タグの一覧を取れない → 失敗（0 以外）・::error:: に理由・タグも Release も作らない', () => {
    const r = runTagScript({ tagsFail: true, prs: minorPr })
    assert.notEqual(r.status, 0)
    assert.ok(r.errors.length >= 1 && r.errors.every((e) => e.length > 0))
    assert.equal(r.tagPosts.length, 0)
    assert.equal(r.releasePosts.length, 0)
  })
  it('#73 R10 F01b タグの一覧の失敗は「タグ無し」とみなして v0.1.1 / v0.2.0 を付けない（PR の API 失敗とは扱いが違う）', () => {
    const r = runTagScript({ tagsFail: true, prs: [] })
    assert.notEqual(r.status, 0)
    assert.equal(r.createdTag(), null)
  })
  for (const [name, msg] of [
    ['F02 同じ名前のタグがもうある（422）', 'HTTP 422: Reference already exists'],
    ['F03 権限が無い（403）', 'HTTP 403: Resource not accessible by integration'],
  ]) {
    it(`#73 R10 ${name} → 失敗・::error::・既存タグを付け替えない/消さない・再試行しない・Release を作らない`, () => {
      const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr, refsFail: msg })
      assert.notEqual(r.status, 0)
      assert.ok(r.errors.length >= 1)
      assert.equal(r.tagPosts.length, 1, '再試行しない')
      assert.ok(!r.calls.some((c) => /DELETE|PATCH|--method delete|-X delete/i.test(c)), '付け替え・削除をしない')
      assert.equal(r.releasePosts.length, 0)
    })
  }
  it('#73 R10 F04 タグは付いたが Release を作れない → 失敗・::error::・タグは消さず再試行もしない', () => {
    const r = runTagScript({ tags: [`v0.3.4 ${OTHER}`], prs: minorPr, releaseFail: true })
    assert.notEqual(r.status, 0)
    assert.ok(r.errors.length >= 1)
    assert.equal(r.tagPosts.length, 1)
    assert.equal(r.releasePosts.length, 1, '再試行しない')
    assert.ok(!r.calls.some((c) => /DELETE/i.test(c)))
  })
  it('#73 R10 F05 F04 のあと流し直す（タグは S に付いている・Release 無し）→ Release だけ作って成功', () => {
    const r = runTagScript({ tags: [`v0.4.0 ${S}`, `v0.3.4 ${OTHER}`], prs: minorPr })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(r.tagPosts.length, 0)
    assert.equal(r.releasePosts.length, 1)
    assert.match(r.releasePosts[0], /tag_name=v0\.4\.0/)
  })
  it('#73 R10 F07 タグが 0 件（本当に空）は起点から付ける。取得の失敗とは別', () => {
    const r = runTagScript({ tags: [], prs: minorPr })
    assert.equal(r.status, 0)
    assert.equal(r.createdTag(), 'v0.2.0')
  })
})
