import test from 'node:test'
import assert from 'node:assert/strict'
import { make, advance, again, asksFiling, copyOf, routeOf, callFor, outcome, keepFields, mergeTags, youtubeId, youtubeOembedUrl } from '../lib/captures.js'

const DRAFT = { kind: 'image', src: 'https://cdn.test/a.png', candidates: ['https://cdn.test/big/a.png', 'https://cdn.test/a.png'], inPage: false, pageUrl: 'https://site.test/post', pageTitle: 'Post', link: 'https://site.test/post', title: 'Sky', notes: 'from the page', tags: ['Sky'], rating: 4, fields: { artist: 'X' }, hints: {}, type: '' }
const DEST = { library: 'lib-a', folders: [3, 4], tags: ['web', 'sky'] }

test('a capture moves only forward through its states', () => {
  let r = make({ draft: DRAFT, dest: DEST, trigger: 'menu', tabId: 7 })
  assert.equal(r.state, 'new')
  assert.equal(r.mode, 'file')
  r = advance(r, 'fetching')
  r = advance(r, 'sending')
  r = advance(r, 'added', { ids: ['u1'] })
  assert.deepEqual(r.ids, ['u1'])
  assert.throws(() => advance(r, 'sending'))
  assert.throws(() => again(r))
  const failed = advance(advance(make({ draft: DRAFT, dest: DEST, trigger: 'menu' }), 'fetching'), 'failed', { message: 'no' })
  const back = again(failed, { mode: 'link' })
  assert.equal(back.state, 'new')
  assert.equal(back.message, undefined)
  assert.equal(back.mode, 'link')
})

test('a capture waits for Curio after its bytes, then is sent or fails', () => {
  const waiting = advance(advance(make({ draft: DRAFT, dest: DEST, trigger: 'menu' }), 'fetching'), 'waiting')
  assert.equal(advance(waiting, 'sending').state, 'sending')
  assert.equal(advance(waiting, 'failed').state, 'failed')
  assert.throws(() => advance(waiting, 'added'))
  assert.throws(() => advance(make({ draft: DRAFT, dest: DEST, trigger: 'menu' }), 'waiting'))
})

test('links and pages are saved as links unless the page says file', () => {
  assert.equal(make({ draft: { ...DRAFT, kind: 'link' }, dest: DEST, trigger: 'menu' }).mode, 'link')
  assert.equal(make({ draft: { ...DRAFT, kind: 'page' }, dest: DEST, trigger: 'menu' }).mode, 'link')
  assert.equal(make({ draft: { ...DRAFT, kind: 'link', type: 'file' }, dest: DEST, trigger: 'menu' }).mode, 'file')
  assert.equal(make({ draft: { ...DRAFT, type: 'link' }, dest: DEST, trigger: 'menu' }).mode, 'link')
})

const PRIVATE = (u) => /^https?:\/\/(127\.|localhost|192\.168\.)/.test(u)
const routed = (draft, o = {}) => {
  const rec = make({ draft, dest: DEST, trigger: 'menu' })
  return { ...rec, ...routeOf(rec, { isPrivate: PRIVATE, ...o }) }
}

test('Curio downloads what has a public address; the browser reads the rest', () => {
  assert.deepEqual(routeOf(make({ draft: DRAFT, dest: DEST, trigger: 'menu' }), { isPrivate: PRIVATE }), { via: 'url', urls: ['https://cdn.test/a.png', 'https://cdn.test/big/a.png'] })
  assert.equal(routed({ ...DRAFT, src: 'blob:https://site.test/1', candidates: [], inPage: true }).via, 'bytes', 'only the page has it')
  assert.equal(routed({ ...DRAFT, shot: 's1' }).via, 'bytes')
  assert.equal(routed({ ...DRAFT, src: 'http://192.168.1.5/a.png', candidates: ['http://192.168.1.5/a.png'] }).via, 'bytes', 'Curio downloads only from the internet')
  assert.equal(routed(DRAFT, { browser: true }).via, 'bytes', 'Download through the browser')
  assert.equal(routed({ ...DRAFT, kind: 'link', src: 'https://site.test/other' }).via, 'link')
  assert.equal(routed({ ...DRAFT, kind: 'link', src: 'http://localhost:3000/' }).via, 'bookmark', 'a page on this computer is only kept as a link')
})

test('bytes go with the page as source; tags merge once each', () => {
  const rec = routed({ ...DRAFT, shot: 's1' })
  const { op, params } = callFor(rec, { data: 'data:image/png;base64,AAAA', name: 'Sky.png' })
  assert.equal(op, 'item.add.fromBytes')
  assert.deepEqual(params, { library: 'lib-a', folders: [3, 4], tags: ['web', 'sky'], annotation: 'from the page', rating: 4, fields: { artist: 'X' }, requestId: rec.id, data: 'data:image/png;base64,AAAA', name: 'Sky.png', sourceUrl: 'https://site.test/post', onDuplicate: 'skip' })
})

test('Curio downloads the page\'s address, the larger versions as alternates, and is asked for no notification', () => {
  const rec = routed(DRAFT)
  const { op, params } = callFor(rec, null, { referer: 'https://site.test/', cookies: 'sid=1', userAgent: 'Browser/1' })
  assert.equal(op, 'item.add.fromUrls')
  assert.deepEqual(params.urls, ['https://cdn.test/a.png'])
  assert.deepEqual(params.alternates, ['https://cdn.test/big/a.png'])
  assert.deepEqual([params.wait, 'notify' in params, params.onDuplicate, params.requestId], [false, false, 'skip', rec.id])
  assert.deepEqual([params.sourceUrl, params.name, params.referer, params.cookies, params.userAgent], ['https://site.test/post', 'Sky', 'https://site.test/', 'sid=1', 'Browser/1'])
  assert.equal(callFor({ ...rec, force: true }, null).params.onDuplicate, 'keep', 'asked for again')
  assert.equal('cookies' in callFor(rec, null).params, false)
  const many = routed({ ...DRAFT, candidates: Array.from({ length: 12 }, (_, i) => `https://cdn.test/${i}.png`) })
  assert.equal(callFor(many, null).params.alternates.length, 8)
})

test('a large file goes by its upload id', () => {
  const { op, params } = callFor(routed({ ...DRAFT, shot: 's1' }), { upload: 'f'.repeat(32), name: 'Big.mp4' })
  assert.equal(op, 'item.add.fromBytes')
  assert.equal(params.upload, 'f'.repeat(32))
  assert.equal('data' in params, false)
})

test('a link saves as a bookmark without downloaders, while opting into downloader on a page URL routes to downloaders instead of uploading its thumbnail screenshot', () => {
  const { op, params } = callFor(routed({ ...DRAFT, kind: 'link', src: 'https://site.test/other', title: 'Other' }), null)
  assert.equal(op, 'item.add.fromUrls')
  assert.deepEqual([params.urls, params.as, params.handlers, params.name, params.wait], [['https://site.test/other'], 'link', false, 'Other', false])
  assert.equal('sourceUrl' in params, false)
  assert.equal('cookies' in params, false)
  assert.equal('cookieJar' in params, false)
  const jar = [{ domain: '.site.test', path: '/', secure: true, expires: 1900000000, name: 'sid', value: '1' }]
  const withCookies = callFor(routed({ ...DRAFT, kind: 'link', src: 'https://site.test/watch', title: 'Watch' }), null, { referer: 'https://site.test/', cookies: 'sid=1', cookieJar: jar, userAgent: 'Browser/1' })
  for (const k of ['referer', 'cookies', 'cookieJar', 'userAgent']) assert.equal(k in withCookies.params, false, `${k} is for downloads, and a link is saved without one`)
  const pageDl = make({ draft: { ...DRAFT, kind: 'page', src: 'https://www.reddit.com/r/test/comments/abc/', candidates: [], shot: 's1', type: 'file' }, dest: DEST, trigger: 'command' })
  const pageRoute = { ...pageDl, ...routeOf(pageDl, { isPrivate: PRIVATE, browser: true }) }
  assert.equal(pageRoute.via, 'url', 'opting into Save with downloader on a page routes its URL to Curio downloaders rather than uploading the screenshot')
  const pageCall = callFor(pageRoute, null, { cookies: 'sid=1', cookieJar: jar })
  assert.equal(pageCall.op, 'item.add.fromUrls')
  assert.equal('as' in pageCall.params, false)
  assert.equal('handlers' in pageCall.params, false)
  assert.deepEqual(pageCall.params.cookieJar, jar)
  const local = callFor(routed({ ...DRAFT, kind: 'link', src: 'http://localhost:3000/', title: 'Dev' }), null, { cookies: 'sid=1', cookieJar: jar })
  assert.deepEqual([local.op, local.params.url, local.params.name], ['item.add.bookmark', 'http://localhost:3000/', 'Dev'])
  assert.equal('cookies' in local.params, false)
  assert.equal('cookieJar' in local.params, false)
})

test('a capture sent again has a request id of its own, since Curio answers a repeated one with what the first call did', () => {
  const rec = routed(DRAFT)
  const failed = advance(advance(rec, 'sending'), 'failed', { message: 'no' })
  const back = again(failed, { mode: 'link' })
  assert.notEqual(callFor(back, null).params.requestId, rec.id)
  assert.equal(back.via, undefined, 'routed again')
})

test('a copy is a capture of its own that Curio adds whatever it holds', () => {
  const rec = { ...make({ draft: DRAFT, dest: { library: 'l', folders: [2], tags: [] }, trigger: 'menu', tabId: 4 }), state: 'added', existing: true, ids: ['u1'] }
  const copy = copyOf(rec)
  assert.equal(copy.state, 'new')
  assert.equal(copy.replaces, rec.id)
  assert.equal(copy.ids, undefined)
  assert.equal(callFor(copy, { data: 'x', name: 'a.png' }).params.onDuplicate, 'keep')
  assert.ok(asksFiling(rec))
  assert.ok(!asksFiling({ ...rec, dest: { library: 'l', folders: [], tags: [] }, draft: { ...DRAFT, notes: '', tags: [], rating: 0, fields: { shelf: null } } }))
  assert.ok(asksFiling({ ...rec, dest: { library: 'l', folders: [], tags: [] }, draft: { ...DRAFT, notes: '', tags: [], rating: 4, fields: {} } }))
})

test('a call with no answer goes back to waiting', () => {
  const sending = advance(advance(make({ draft: DRAFT, dest: DEST, trigger: 'menu' }), 'fetching'), 'sending')
  assert.equal(advance(sending, 'waiting').state, 'waiting')
  assert.deepEqual(outcome({ success: true, ids: [], errors: [], duplicates: [{ of: 'u9', skipped: true }] }), { state: 'added', ids: ['u9'], existing: true, message: undefined }, 'a file skipped as a duplicate is the item it duplicates, which was left as it is')
  assert.deepEqual(outcome({ success: true, ids: [], errors: [], duplicates: [{ of: 'u9', skipped: true }] }, true), { state: 'added', ids: ['u9'], message: undefined }, 'a resend skipped as a duplicate is what the first call added')
})

test('answers', () => {
  assert.deepEqual(outcome({ success: true, ids: ['a'], errors: [] }), { state: 'added', ids: ['a'], message: undefined })
  assert.deepEqual(outcome({ success: true, queued: true }), { state: 'queued' })
  assert.equal(outcome({ success: true, ids: [], errors: [], handed: [{ plugin: 'p' }] }).state, 'handed')
  assert.equal(outcome({ success: true, ids: [], errors: ['bad'] }).message, 'bad')
  assert.equal(outcome(null).state, 'unknown')
})

test('fields the library doesn\'t define or index are dropped and named', () => {
  assert.deepEqual(keepFields({ artist: 'X', mood: 'calm' }, [{ key: 'artist' }]), { kept: { artist: 'X' }, dropped: ['mood'] })
  assert.deepEqual(keepFields({ artist: 'X', seed: 7 }, [{ key: 'artist', indexed: true }, { key: 'seed', indexed: false }]), { kept: { artist: 'X' }, dropped: ['seed'] })
  assert.deepEqual(mergeTags(['A', 'b'], ['a', 'C']), ['A', 'b', 'C'])
})

test('favorite and explicit flags pass through to add calls only when set', () => {
  const rec = routed({ ...DRAFT, favorite: true, explicit: true })
  const { params } = callFor(rec, null)
  assert.equal(params.favorite, true)
  assert.equal(params.explicit, true)
  const plain = callFor(routed({ ...DRAFT, favorite: false, explicit: false }), null).params
  assert.equal('favorite' in plain, false)
  assert.equal('explicit' in plain, false)
})

test('inline thumbnail passes through on link and bookmark calls only', () => {
  const thumb = 'data:image/jpeg;base64,/9j/4AAQ'
  const link = callFor(routed({ ...DRAFT, kind: 'page', src: 'https://site.test/post', shot: 's1' }), null, { thumbnail: thumb })
  assert.equal(link.op, 'item.add.fromUrls')
  assert.equal(link.params.thumbnail, thumb)
  const local = callFor(routed({ ...DRAFT, kind: 'link', src: 'http://localhost:3000/', shot: 's1' }), null, { thumbnail: thumb })
  assert.equal(local.op, 'item.add.bookmark')
  assert.equal(local.params.thumbnail, thumb)
  const img = callFor(routed(DRAFT), null, { thumbnail: thumb })
  assert.equal('thumbnail' in img.params, false)
})

test('youtubeId extracts video ids from all supported YouTube URL shapes', () => {
  assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube.com/watch?list=PL123&v=dQw4w9WgXcQ&t=42'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ?si=abc'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube.com/@channel'), null)
  assert.equal(youtubeId('https://x.test/?to=https://youtu.be/dQw4w9WgXcQ'), null, 'an address inside another site\'s')
  assert.equal(youtubeId('https://notyoutube.com/watch?v=dQw4w9WgXcQ'), null)
  assert.equal(youtubeId('https://www.reddit.com/r/ProductDesk/'), null)
})

test('youtubeOembedUrl normalizes video URLs to the public oEmbed endpoint', () => {
  const expected = 'https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json'
  assert.equal(youtubeOembedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), expected)
  assert.equal(youtubeOembedUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), expected)
  assert.equal(youtubeOembedUrl('https://youtu.be/dQw4w9WgXcQ?t=12'), expected)
  assert.equal(youtubeOembedUrl('https://www.youtube.com/@channel'), null)
})
