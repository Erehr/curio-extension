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
  assert.equal(candidates('https://pbs.twimg.com/media/GAbc123XYZ?format=webp&name=small')[0], 'https://pbs.twimg.com/media/GAbc123XYZ?format=jpg&name=orig', 'the upload, not the WebP made of it')
})

test('Pinterest sizes give the original', () => {
  assert.deepEqual(candidates('https://i.pinimg.com/736x/12/34/56/123456abcdef.jpg')[0], 'https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg')
  assert.deepEqual(candidates('https://i.pinimg.com/60x60_RS/12/34/56/123456abcdef.jpg')[0], 'https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg')
  assert.deepEqual(candidates('https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg'), ['https://i.pinimg.com/originals/12/34/56/123456abcdef.jpg'])
})

test('Pinterest tries the original\'s other types, since a PNG pin has JPEG thumbnails', () => {
  assert.deepEqual(candidates('https://i.pinimg.com/236x/00/06/18/000618e42e74b680d8d5e7b6fea87f8f.jpg'), [
    'https://i.pinimg.com/originals/00/06/18/000618e42e74b680d8d5e7b6fea87f8f.jpg',
    'https://i.pinimg.com/originals/00/06/18/000618e42e74b680d8d5e7b6fea87f8f.png',
    'https://i.pinimg.com/originals/00/06/18/000618e42e74b680d8d5e7b6fea87f8f.gif',
    'https://i.pinimg.com/originals/00/06/18/000618e42e74b680d8d5e7b6fea87f8f.webp',
    'https://i.pinimg.com/236x/00/06/18/000618e42e74b680d8d5e7b6fea87f8f.jpg',
  ])
})

// each shown address and the larger ones tried before it, in order; the shown one always comes last
const LARGER = [
  ['https://pbs.twimg.com/tweet_video_thumb/GAbc123.jpg', ['https://video.twimg.com/tweet_video/GAbc123.mp4']],
  ['https://pbs.twimg.com/tweet_video_thumb/GAbc123?format=jpg&name=small', ['https://video.twimg.com/tweet_video/GAbc123.mp4']],
  ['https://pbs.twimg.com/profile_images/1/a_normal.jpg', ['https://pbs.twimg.com/profile_images/1/a.jpg']],
  ['https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:z72i7/bafkrei@jpeg', ['https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72i7/bafkrei@jpeg']],
  ['https://live.staticflickr.com/65535/55703512972_7486ab7b9e_w.jpg', ['https://live.staticflickr.com/65535/55703512972_7486ab7b9e_b.jpg']],
  ['https://live.staticflickr.com/65535/55702967577_c1367f8b70.jpg', ['https://live.staticflickr.com/65535/55702967577_c1367f8b70_b.jpg']],
  ['https://cdna.artstation.com/p/assets/images/images/104/855/174/20261214100001/smaller_square/a.jpg?1797264001', ['https://cdna.artstation.com/p/assets/images/images/104/855/174/4k/a.jpg?1797264001', 'https://cdna.artstation.com/p/assets/images/images/104/855/174/large/a.jpg?1797264001']],
  ['https://cdna.artstation.com/p/assets/images/images/104/855/174/large/a.jpg?1', ['https://cdna.artstation.com/p/assets/images/images/104/855/174/4k/a.jpg?1']],
  ['https://mir-s3-cdn-cf.behance.net/project_modules/max_1200/a1b2.jpg', ['https://mir-s3-cdn-cf.behance.net/project_modules/source/a1b2.jpg', 'https://mir-s3-cdn-cf.behance.net/project_modules/max_3840/a1b2.jpg', 'https://mir-s3-cdn-cf.behance.net/project_modules/fs/a1b2.jpg']],
  ['https://cdn.dribbble.com/userupload/123/file/original-abc.png?resize=400x300&vertical=center', ['https://cdn.dribbble.com/userupload/123/file/original-abc.png']],
  ['https://i.pximg.net/c/480x960/img-master/img/2026/12/12/00/00/27/153120413_p0_master1200.jpg', ['https://i.pximg.net/img-original/img/2026/12/12/00/00/27/153120413_p0.jpg', 'https://i.pximg.net/img-original/img/2026/12/12/00/00/27/153120413_p0.png', 'https://i.pximg.net/img-original/img/2026/12/12/00/00/27/153120413_p0.gif', 'https://i.pximg.net/img-master/img/2026/12/12/00/00/27/153120413_p0_master1200.jpg']],
  ['https://64.media.tumblr.com/abc/tumblr_n1x2y3_500.jpg', ['https://64.media.tumblr.com/abc/tumblr_n1x2y3_1280.jpg']],
  ['https://cdn.donmai.us/360x360/0c/b3/0cb39cc909e7665e882781435c0671fb.jpg', ['jpg', 'png', 'webp', 'gif'].map((e) => `https://cdn.donmai.us/original/0c/b3/0cb39cc909e7665e882781435c0671fb.${e}`)],
  ['https://img4.gelbooru.com/thumbnails/0c/b3/thumbnail_0cb39cc909e7665e882781435c0671fb.jpg', ['jpg', 'png', 'jpeg', 'gif', 'webp'].map((e) => `https://img4.gelbooru.com/images/0c/b3/0cb39cc909e7665e882781435c0671fb.${e}`)],
  ['https://safebooru.org/samples/3941/sample_0cb39cc909e7665e882781435c0671fb.jpg', ['jpg', 'png', 'jpeg', 'gif', 'webp'].map((e) => `https://safebooru.org/images/3941/0cb39cc909e7665e882781435c0671fb.${e}`)],
  ['https://media.giphy.com/media/IZ6ArTxkxDzi4rV59a/200w.webp', ['https://media.giphy.com/media/IZ6ArTxkxDzi4rV59a/giphy.webp']],
  ['https://media.tenor.com/-6UmZQz6VdsAAAAM/name.gif', ['https://media.tenor.com/-6UmZQz6VdsAAAAC/name.gif']],
  ['https://miro.medium.com/v2/resize:fit:400/format:webp/1*xIJzUsAsEZjeRI9VvCM-8A.jpeg', ['https://miro.medium.com/v2/1*xIJzUsAsEZjeRI9VvCM-8A.jpeg']],
  ['https://cdn-images-1.medium.com/max/1080/1*xIJzUsAsEZjeRI9VvCM-8A.jpeg', ['https://cdn-images-1.medium.com/1*xIJzUsAsEZjeRI9VvCM-8A.jpeg']],
  ['https://static.wixstatic.com/media/343a2a_06~mv2.png/v1/fill/w_55,h_54,al_c/wix-3d-logo.png', ['https://static.wixstatic.com/media/343a2a_06~mv2.png']],
  ['https://substackcdn.com/image/fetch/$s_!-u9d!,w_320,h_213,c_fill/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fpublic%2Fimages%2Fe9.png', ['https://substack-post-media.s3.amazonaws.com/public/images/e9.png']],
  ['https://static.wikia.nocookie.net/starwars/images/a/ab/Luke.png/revision/latest/scale-to-width-down/250?cb=2020', ['https://static.wikia.nocookie.net/starwars/images/a/ab/Luke.png/revision/latest?cb=2020']],
  ['https://blogger.googleusercontent.com/img/b/R29v/AVvX/s400/photo.jpg', ['https://blogger.googleusercontent.com/img/b/R29v/AVvX/s0/photo.jpg']],
  ['https://lh3.googleusercontent.com/abcDEF=w400-h300-c', ['https://lh3.googleusercontent.com/abcDEF=s0']],
  ['https://example.org/wp-content/uploads/2024/05/view-300x200.jpg', ['https://example.org/wp-content/uploads/2024/05/view.jpg']],
  ['https://example.org/wp-content/uploads/2024/05/view-scaled.jpg', ['https://example.org/wp-content/uploads/2024/05/view.jpg']],
  ['https://techcrunch.com/wp-content/uploads/2015/02/icon.png?w=180', ['https://techcrunch.com/wp-content/uploads/2015/02/icon.png']],
  ['https://i0.wp.com/example.org/wp-content/uploads/a.jpg?resize=64%2C64', ['https://example.org/wp-content/uploads/a.jpg', 'https://i0.wp.com/example.org/wp-content/uploads/a.jpg']],
  ['https://cdn.shopify.com/s/files/1/01/files/shirt_400x.jpg?v=17&width=200', ['https://cdn.shopify.com/s/files/1/01/files/shirt.jpg?v=17']],
  ['https://images.unsplash.com/photo-1506744038136-46273834b3fb?ixlib=rb-4.0.3&w=400&q=80&fit=crop', ['https://images.unsplash.com/photo-1506744038136-46273834b3fb?ixlib=rb-4.0.3']],
  ['https://images.pexels.com/photos/417074/pexels-photo-417074.jpeg?auto=compress&cs=tinysrgb&w=600', ['https://images.pexels.com/photos/417074/pexels-photo-417074.jpeg']],
  ['https://res.cloudinary.com/demo/image/upload/w_300,c_scale/sample.jpg', ['https://res.cloudinary.com/demo/image/upload/sample.jpg']],
  ['https://res.cloudinary.com/demo/image/upload/c_fill,w_300/f_auto/v1571218039/sample.jpg', ['https://res.cloudinary.com/demo/image/upload/v1571218039/sample.jpg']],
  ['https://assets.imgix.net/hp/snowshoe.jpg?w=300&fit=crop', ['https://assets.imgix.net/hp/snowshoe.jpg']],
  ['https://i.imgur.com/AbCdEfGm.jpg', ['https://i.imgur.com/AbCdEfG.jpg']],
  ['https://i.imgur.com/AbCdEfG_d.webp?maxwidth=760&fidelity=grand', ['https://i.imgur.com/AbCdEfG.jpg']],
  ['https://m.media-amazon.com/images/I/71aFt4OTOL._AC_SX300_SY300_.jpg', ['https://m.media-amazon.com/images/I/71aFt4OTOL.jpg']],
  ['https://ae01.alicdn.com/kf/S1a2b3.jpg_220x220q75.jpg_.avif', ['https://ae01.alicdn.com/kf/S1a2b3.jpg']],
  ['https://img10.360buyimg.com/n1/s200x200_jfs/t1/164806/19/5070/567736/6017d6d6Eab06ec9c/d8ca6e029f495447.jpg', ['https://img10.360buyimg.com/imgzone/jfs/t1/164806/19/5070/567736/6017d6d6Eab06ec9c/d8ca6e029f495447.jpg', 'https://img10.360buyimg.com/n0/jfs/t1/164806/19/5070/567736/6017d6d6Eab06ec9c/d8ca6e029f495447.jpg']],
  ['https://i0.hdslb.com/bfs/archive/5ea0f784.jpg@672w_378h_1c.webp', ['https://i0.hdslb.com/bfs/archive/5ea0f784.jpg']],
  ['https://wx1.sinaimg.cn/orj360/abc123.jpg', ['https://wx1.sinaimg.cn/large/abc123.jpg']],
  ['https://img2.doubanio.com/view/photo/s_ratio_poster/public/p2456564071.jpg', ['https://img2.doubanio.com/view/photo/l/public/p2456564071.jpg']],
  ['https://gd-hbimg.huaban.com/abc123def_fw236webp', ['https://gd-hbimg.huaban.com/abc123def']],
  ['https://sns-webpic-qc.xhscdn.com/202512151230/0a1b2c3d4e5f60718293a4b5c6d7e8f9/1040g2sg31abc!nd_dft_wlteh_webp_3', ['https://sns-img-bd.xhscdn.com/1040g2sg31abc', 'https://ci.xiaohongshu.com/1040g2sg31abc?imageView2/format/png']],
  ['https://sns-webpic-qc.xhscdn.com/202512151230/0a1b2c3d4e5f60718293a4b5c6d7e8f9/spectrum/1040g0k0abc!nd_dft_wlteh_webp_3', ['https://sns-img-bd.xhscdn.com/spectrum/1040g0k0abc', 'https://ci.xiaohongshu.com/spectrum/1040g0k0abc?imageView2/format/png']],
  ['https://sns-img-bd.xhscdn.com/1040g2sg31abc!nd_dft', ['https://sns-img-bd.xhscdn.com/1040g2sg31abc', 'https://ci.xiaohongshu.com/1040g2sg31abc?imageView2/format/png']],
  ['https://cdn.midjourney.com/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/0_0_384_N.webp', ['https://cdn.midjourney.com/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/0_0.png', 'https://cdn.midjourney.com/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/0_0.webp']],
  ['https://pic.example.cn/a/b.jpg?imageMogr2/thumbnail/400x', ['https://pic.example.cn/a/b.jpg']],
  ['https://bucket.oss-cn-hangzhou.aliyuncs.com/a.jpg?x-oss-process=image/resize,w_300', ['https://bucket.oss-cn-hangzhou.aliyuncs.com/a.jpg']],
]

test('larger versions on known image hosts come first, the shown address last', () => {
  for (const [shown, larger] of LARGER) assert.deepEqual(candidates(shown), [...larger, shown], shown)
})

test('addresses already at their largest, or signed, are left as they are', () => {
  for (const kept of [
    'https://live.staticflickr.com/65535/55703512972_7486ab7b9e_b.jpg',
    'https://live.staticflickr.com/65535/55703512972_7486ab7b9e_k.jpg',
    'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72i7/bafkrei@jpeg',
    'https://media.tenor.com/-6UmZQz6VdsAAAAC/name.gif',
    'https://media.giphy.com/media/IZ6ArTxkxDzi4rV59a/giphy.gif',
    'https://img2.doubanio.com/view/photo/l/public/p2456564071.jpg',
    'https://wx1.sinaimg.cn/large/abc123.jpg',
    'https://sns-img-bd.xhscdn.com/1040g2sg31abc',
    'https://assets.imgix.net/hp/snowshoe.jpg?w=300&s=0f9e8d',
    'https://pic.example.cn/a/b.jpg?imageMogr2/thumbnail/400x&sign=abc',
    'https://i.imgur.com/AbCdEfG.jpg',
    'https://mir-s3-cdn-cf.behance.net/project_modules/source/a1b2.jpg',
  ]) assert.deepEqual(candidates(kept), [kept], kept)
})

test('Reddit previews give the picture on i.redd.it', () => {
  assert.deepEqual(candidates('https://preview.redd.it/abc123def.jpg?width=640&crop=smart&auto=webp&s=0f'), ['https://i.redd.it/abc123def.jpg', 'https://preview.redd.it/abc123def.jpg?width=640&crop=smart&auto=webp&s=0f'])
  assert.equal(candidates('https://preview.redd.it/some-long-title-v0-abc123def.jpeg?width=640&s=0f')[0], 'https://i.redd.it/abc123def.jpeg', 'with the title of the post')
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
