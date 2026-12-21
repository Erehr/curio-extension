import test from 'node:test'
import assert from 'node:assert/strict'
import '../content/attrs.js'
import '../content/inspect.js'

const C = globalThis.CurioCompanion

test('srcset candidates, with commas inside addresses', () => {
  const list = C.parseSrcset('a.jpg 320w, https://res.example.com/w_640,h_480/b.jpg 640w,c.jpg 1280w', 'https://example.com/p/')
  assert.deepEqual(list.map((c) => [c.url, c.w]), [['https://example.com/p/a.jpg', 320], ['https://res.example.com/w_640,h_480/b.jpg', 640], ['https://example.com/p/c.jpg', 1280]])
  assert.equal(C.largest(list).url, 'https://example.com/p/c.jpg')
  const dense = C.parseSrcset('one.png, two.png 2x, three.png 1.5x', 'https://example.com/')
  assert.equal(C.largest(dense).url, 'https://example.com/two.png')
})

test('readable names', () => {
  for (const n of ['sunset-over-sea', 'Portrait study', 'IMG cat']) assert.equal(C.readableName(n), true, n)
  for (const n of ['3f9a1c2e4b5d6e7f', '550e8400-e29b-41d4-a716-446655440000', '1234567', 'image', 'AbC123dEf456GhI789', 'x']) assert.equal(C.readableName(n), false, n)
})

test('a title: the page\'s word, alternatives, a readable file name, then the page title', () => {
  assert.equal(C.titleOf({ attr: 'Given', alt: 'Alt' }), 'Given')
  assert.equal(C.titleOf({ alt: '  Alt  text ' }), 'Alt text')
  assert.equal(C.titleOf({ url: 'https://x.test/blue_sky.jpg', pageTitle: 'Page' }), 'blue sky')
  assert.equal(C.titleOf({ url: 'https://x.test/9f86d081884c7d65.jpg', pageTitle: 'Page' }), 'Page')
})

test('addresses that look like files', () => {
  assert.equal(C.looksLikeFile('https://x.test/a/b.JPG'), true)
  assert.equal(C.looksLikeFile('https://x.test/post/12'), false)
  assert.equal(C.directMediaKind('https://x.test/photo.JPG?size=orig'), 'image')
  assert.equal(C.directMediaKind('https://x.test/clip.mp4'), 'video')
  assert.equal(C.directMediaKind('https://x.test/track.flac'), 'audio')
  assert.equal(C.directMediaKind('https://x.test/post/12'), '')
})

test('headIsFresh detects client-side SPA navigation while ignoring section anchors', () => {
  assert.equal(C.headIsFresh('https://www.reddit.com/', 'https://www.reddit.com/'), true)
  assert.equal(C.headIsFresh('https://docs.test/guide#intro', 'https://docs.test/guide'), true)
  assert.equal(C.headIsFresh('https://www.reddit.com/r/ProductDesk/comments/abc/post/', 'https://www.reddit.com/'), false)
  assert.equal(C.headIsFresh('https://www.youtube.com/watch?v=bbbbbbbbbbb', 'https://www.youtube.com/watch?v=aaaaaaaaaaa'), false)
  assert.equal(C.headIsFresh('https://spa.test/#/post/2', 'https://spa.test/#/post/1'), false)
})

function stubEl({ tag = 'DIV', attrs = {}, text = '', bg = '', rect = { width: 120, height: 30 }, parent = null, childNodes = [] }) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    parentElement: parent,
    textContent: text,
    innerText: text,
    href: attrs.href || '',
    childNodes,
    _bg: bg,
    getBoundingClientRect: () => rect,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    matches: (sel) => sel.split(',').some((s) => {
      s = s.trim()
      if (s === 'a[href]') return el.tagName === 'A' && !!attrs.href
      if (/^[a-z]+$/i.test(s)) return el.tagName === s.toUpperCase()
      return false
    }),
  }
  for (const n of childNodes) n.parentElement = el
  return el
}

test('findTarget prefers a dragged text link (including its text node) over a background poster or video underneath', () => {
  const poster = stubEl({ tag: 'DIV', bg: 'url("https://i.ytimg.com/vi/abc12345678/maxresdefault.jpg")', rect: { width: 640, height: 360 } })
  const chromeTop = stubEl({ tag: 'DIV', bg: 'url("data:image/png;base64,AAAA")', rect: { width: 640, height: 60 } })
  const textNode = { nodeType: 3, textContent: 'Video title', parentElement: null }
  const link = stubEl({ tag: 'A', attrs: { href: 'https://www.youtube.com/watch?v=abc12345678' }, text: 'Video title', parent: chromeTop, childNodes: [textNode] })
  const emptyShield = stubEl({ tag: 'A', attrs: { href: 'https://example.com/post/1' }, text: '', rect: { width: 640, height: 360 } })
  const srOnly = stubEl({ tag: 'SPAN', text: 'Open', rect: { width: 1, height: 1 } })
  const srShield = stubEl({ tag: 'A', attrs: { href: 'https://example.com/post/1' }, text: 'Open', rect: { width: 640, height: 360 }, childNodes: [srOnly] })
  const img = stubEl({ tag: 'IMG', rect: { width: 640, height: 360 } })

  const prevDoc = globalThis.document
  const prevStyle = globalThis.getComputedStyle
  globalThis.getComputedStyle = (el) => ({ backgroundImage: el?._bg || 'none' })
  globalThis.document = { elementsFromPoint: () => [poster, img] }
  try {
    assert.deepEqual(C.findTarget(link, { x: 40, y: 20 }, 48, true), { el: link, kind: 'link' })
    assert.deepEqual(C.findTarget(textNode, { x: 40, y: 20 }, 48, true), { el: link, kind: 'link' })
    assert.deepEqual(C.findTarget(emptyShield, { x: 40, y: 20 }, 48, true), { el: poster, kind: 'image' })
    assert.deepEqual(C.findTarget(srShield, { x: 40, y: 20 }, 48, true), { el: poster, kind: 'image' })
  } finally {
    globalThis.document = prevDoc
    globalThis.getComputedStyle = prevStyle
  }
})

test('skipMetaNotes skips automatic page description notes on YouTube hosts only', () => {
  for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://m.youtube.com/shorts/abc12345678', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ']) {
    assert.equal(C.skipMetaNotes(url), true, url)
  }
  for (const url of ['https://example.com/watch?v=1', 'https://notyoutube.com/watch?v=1', 'https://vimeo.com/12345']) {
    assert.equal(C.skipMetaNotes(url), false, url)
  }
})

test('draftOf omits YouTube meta description from notes while keeping it for other sites and explicit annotations', () => {
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevLoc = globalThis.location
  const run = (href, metaDesc, bodyAttrs = {}) => {
    const body = { attributes: Object.entries(bodyAttrs).map(([name, value]) => ({ name, value })) }
    globalThis.location = { href }
    globalThis.window = { top: null }
    globalThis.window.top = globalThis.window
    globalThis.document = {
      title: 'Test Page',
      baseURI: href,
      body,
      documentElement: { attributes: [] },
      querySelector: (sel) => (sel === 'meta[property="og:description"]' && metaDesc ? { getAttribute: () => metaDesc } : null),
      querySelectorAll: () => [],
    }
    return C.draftOf({ el: null, kind: 'page' }, { eagle: true })
  }
  try {
    assert.equal(run('https://www.youtube.com/watch?v=dQw4w9WgXcQ', '00:00 Intro\nPatreon: https://patreon.com/x').notes, '')
    assert.equal(run('https://www.youtube.com/watch?v=dQw4w9WgXcQ', '00:00 Intro', { 'data-curio-annotation': 'Manual note' }).notes, 'Manual note')
    assert.equal(run('https://example.com/article', 'A real article summary.').notes, 'A real article summary.')
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.location = prevLoc
  }
})
