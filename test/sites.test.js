import test from 'node:test'
import assert from 'node:assert/strict'
import { candidates, hotlinkReferer, refererFor } from '../lib/sites.js'

test('Next.js image optimiser addresses give their original first', () => {
  assert.deepEqual(candidates('https://shop.test/_next/image?url=%2Fimg%2Fa.png&w=640&q=75'), ['https://shop.test/img/a.png', 'https://shop.test/_next/image?url=%2Fimg%2Fa.png&w=640&q=75'])
  assert.deepEqual(candidates('https://shop.test/_next/image?url=https%3A%2F%2Fcdn.test%2Fb.jpg&w=64'), ['https://cdn.test/b.jpg', 'https://shop.test/_next/image?url=https%3A%2F%2Fcdn.test%2Fb.jpg&w=64'])
})

test('weserv proxies give the proxied address', () => {
  assert.deepEqual(candidates('https://images.weserv.nl/?url=example.com/c.jpg&w=300')[0], 'https://example.com/c.jpg')
  assert.deepEqual(candidates('https://wsrv.nl/?url=https://example.com/d.png')[0], 'https://example.com/d.png')
})

test('Wikimedia thumbnails give the original file', () => {
  assert.deepEqual(candidates('https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/320px-Example.jpg'), ['https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg', 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/320px-Example.jpg'])
  for (const other of ['https://upload.wikimedia.org/wikipedia/en/thumb/8/80/Logo.svg/200px-Logo.svg.png', 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Book.pdf/page1-220px-Book.pdf.jpg', 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3a/Clip.webm/220px--Clip.webm.jpg', 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c0/Scan.tif/lossy-page1-220px-Scan.tif.jpg']) {
    assert.deepEqual(candidates(other), [other], 'a thumbnail of another type of file stays the thumbnail')
  }
  assert.deepEqual(candidates('https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg'), ['https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg'], 'an original is left as it is')
})

test('X pictures ask for the original size', () => {
  assert.deepEqual(candidates('https://pbs.twimg.com/media/GAbc123XYZ?format=jpg&name=small')[0], 'https://pbs.twimg.com/media/GAbc123XYZ?format=jpg&name=orig')
  assert.deepEqual(candidates('https://pbs.twimg.com/media/GAbc123XYZ?format=png')[0], 'https://pbs.twimg.com/media/GAbc123XYZ?format=png&name=orig')
  assert.deepEqual(candidates('https://pbs.twimg.com/media/GAbc123XYZ.jpg:large')[0], 'https://pbs.twimg.com/media/GAbc123XYZ.jpg:orig')
  assert.deepEqual(candidates('https://pbs.twimg.com/media/GAbc123XYZ?format=jpg&name=orig'), ['https://pbs.twimg.com/media/GAbc123XYZ?format=jpg&name=orig'])
  assert.deepEqual(candidates('https://pbs.twimg.com/profile_images/1/a_normal.jpg'), ['https://pbs.twimg.com/profile_images/1/a_normal.jpg'], 'only pictures of posts')
})

test('Pinterest sizes give the original', () => {
  assert.deepEqual(candidates('https://i.pinimg.com/736x/12/34/56/123456abcdef.jpg')[0], 'https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg')
  assert.deepEqual(candidates('https://i.pinimg.com/60x60_RS/12/34/56/123456abcdef.jpg')[0], 'https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg')
  assert.deepEqual(candidates('https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg'), ['https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg'])
})

test('Reddit previews give the picture on i.redd.it', () => {
  assert.deepEqual(candidates('https://preview.redd.it/abc123def.jpg?width=640&crop=smart&auto=webp&s=0f'), ['https://i.redd.it/abc123def.jpg', 'https://preview.redd.it/abc123def.jpg?width=640&crop=smart&auto=webp&s=0f'])
  assert.deepEqual(candidates('https://external-preview.redd.it/abc.jpg?s=1'), ['https://external-preview.redd.it/abc.jpg?s=1'], 'another site\'s picture stays')
})

test('other addresses are tried as they are, and nothing that isn\'t a web, blob or data address', () => {
  assert.deepEqual(candidates('https://x.test/a.png'), ['https://x.test/a.png'])
  assert.deepEqual(candidates('blob:https://x.test/1'), ['blob:https://x.test/1'])
  assert.deepEqual(candidates('javascript:1'), [])
})

test('hotlinkReferer matches known anti-hotlink CDNs and refererFor applies fallback safely', async () => {
  await import('../content/attrs.js')
  const C = globalThis.CurioCompanion
  assert.equal(hotlinkReferer('https://i.pximg.net/img-original/img/1_p0.png'), 'https://www.pixiv.net/')
  assert.equal(hotlinkReferer('https://wx1.sinaimg.cn/large/abc.jpg'), 'https://weibo.com/')
  assert.equal(hotlinkReferer('https://i0.hdslb.com/bfs/archive/abc.jpg'), 'https://www.bilibili.com/')
  assert.equal(hotlinkReferer('https://example.com/a.jpg'), null)

  // explicit data-curio-referer wins
  assert.equal(refererFor('https://i.pximg.net/1.png', 'https://blog.test/p', 'https://custom.test/', C), 'https://custom.test/')
  // direct CDN tab or empty pageUrl gets the required site Referer
  assert.equal(refererFor('https://i.pximg.net/1.png', 'https://i.pximg.net/1.png', '', C), 'https://www.pixiv.net/')
  assert.equal(refererFor('https://wx1.sinaimg.cn/large/a.jpg', '', '', C), 'https://weibo.com/')
  // third-party embed of a hotlink CDN gets the CDN's required Referer
  assert.equal(refererFor('https://i.pximg.net/1.png', 'https://aggregator.test/post', '', C), 'https://www.pixiv.net/')
  // already on the CDN's own site keeps the page's origin
  assert.equal(refererFor('https://i.pximg.net/1.png', 'https://www.pixiv.net/artworks/123', '', C), 'https://www.pixiv.net/')
  // private page never leaks Referer to a public host
  assert.equal(refererFor('https://cdn.test/a.png', 'http://127.0.0.1:8000/p', '', C), undefined)
  // private page to same private host keeps Referer
  assert.equal(refererFor('http://127.0.0.1:8000/hotlink.png', 'http://127.0.0.1:8000/page', '', C), 'http://127.0.0.1:8000/')
})
