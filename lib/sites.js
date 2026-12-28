// @ts-check
// Addresses for a larger version of a picture, tried before the one the page shows. Rules are data; anything beyond a rewrite of the address belongs in a userscript that sets data-curio-src.

/** @typedef {{ name: string, match: (u: URL) => boolean, make: (u: URL) => string[] }} Rule */

/** The address with its path rewritten, the query kept unless `query` is false. */
const withPath = (u, path, query = true) => new URL(path + (query ? u.search : ''), u.origin).href
/** The address without the given query parameters. */
const dropParams = (u, names) => {
  const v = new URL(u.href)
  for (const n of names) v.searchParams.delete(n)
  return v.href
}
/** One address per file type, for an original whose type the thumbnail doesn't tell. */
const exts = (base, list) => list.map((e) => `${base}.${e}`)
/** Hosts whose image service resizes through the query (Tencent Cloud, Qiniu, Aliyun OSS), unless the address is signed. */
const signed = (u) => /(^|&)(q-sign-algorithm|sign|Signature|OSSAccessKeyId|e|token)=/i.test(u.search.slice(1))

/** @type {Rule[]} */
export const RULES = [
  {
    // Next.js and Vercel's image optimiser carry the original in `url`
    name: 'next-image',
    match: (u) => /\/_(next|vercel)\/image\/?$/.test(u.pathname) && u.searchParams.has('url'),
    make: (u) => [new URL(/** @type {string} */ (u.searchParams.get('url')), u).href],
  },
  {
    // images.weserv.nl and wsrv.nl proxies
    name: 'weserv',
    match: (u) => /^(images\.weserv\.nl|wsrv\.nl)$/.test(u.hostname) && u.searchParams.has('url'),
    make: (u) => {
      const raw = /** @type {string} */ (u.searchParams.get('url'))
      return [/^https?:\/\//.test(raw) ? raw : 'https://' + raw.replace(/^\/\//, '')]
    },
  },
  {
    // Wikimedia Commons and Wikipedia: /thumb/a/ab/File.jpg/220px-File.jpg is the original File.jpg scaled
    // only where the thumbnail keeps the original's name and type; a thumb of a PDF, TIFF, video or SVG (File.pdf/…-File.pdf.jpg) would give that file instead of a picture
    name: 'wikimedia',
    match: (u) => {
      const m = u.hostname === 'upload.wikimedia.org' && u.pathname.match(/\/thumb\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+)\/([^/]+)$/)
      return !!m && m[2].endsWith('-' + m[1]) && /\.(jpe?g|png|gif|webp)$/i.test(m[1])
    },
    make: (u) => [new URL(u.pathname.replace(/\/thumb(\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+)\/[^/]+$/, '$1'), u.origin).href],
  },
  {
    // X (Twitter): the size is `name`, or a `:large` suffix on older addresses; `orig` is the upload itself
    name: 'twimg',
    match: (u) => u.hostname === 'pbs.twimg.com' && /^\/(media|ext_tw_video_thumb|amplify_video_thumb)\//.test(u.pathname) && u.searchParams.get('name') !== 'orig' && !/:orig$/.test(u.pathname),
    make: (u) => {
      const v = new URL(u.href)
      if (/:[a-z0-9]+$/i.test(v.pathname)) v.pathname = v.pathname.replace(/:[a-z0-9]+$/i, ':orig')
      else v.searchParams.set('name', 'orig')
      // WebP is only how X shows it, the upload is one of these
      if (v.searchParams.get('format') === 'webp') return ['jpg', 'png', 'webp'].map((f) => (v.searchParams.set('format', f), v.href))
      return [v.href]
    },
  },
  {
    // X profile pictures: the size is a suffix, the upload has none
    name: 'twimg-profile',
    match: (u) => u.hostname === 'pbs.twimg.com' && /^\/profile_images\/.+_(normal|mini|bigger|reasonably_small|x96|\d+x\d+)\.\w+$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/_(normal|mini|bigger|reasonably_small|x96|\d+x\d+)(\.\w+)$/, '$2'), false)],
  },
  {
    // Pinterest: the first folder is the size (236x, 736x, 60x60…); originals holds the upload
    name: 'pinimg',
    // an original may be of another type than its thumbnails, which are JPEG
    match: (u) => u.hostname === 'i.pinimg.com' && /^\/\d+x(\d+)?(_[a-z]+)?\/.+\.(jpe?g|png|webp|gif)$/i.test(u.pathname),
    make: (u) => {
      const base = u.pathname.replace(/^\/[^/]+\//, '/originals/').replace(/\.\w+$/, '')
      const own = u.pathname.split('.').pop().toLowerCase()
      return exts(withPath(u, base, false), [own, ...['jpg', 'png', 'gif', 'webp'].filter((e) => e !== own)])
    },
  },
  {
    // Reddit's resized preview of a picture on i.redd.it has the same name there, after the post's title in newer ones (some-title-v0-<name>)
    name: 'reddit-preview',
    match: (u) => u.hostname === 'preview.redd.it' && /^\/([^/]+-v0-)?[a-z0-9]+\.(jpe?g|png|gif|webp)$/i.test(u.pathname),
    make: (u) => ['https://i.redd.it/' + u.pathname.replace(/^\/([^/]+-v0-)?/, '')],
  },
  {
    // X animated GIFs are MP4 files; their still is the thumbnail the page shows
    name: 'twimg-gif',
    match: (u) => u.hostname === 'pbs.twimg.com' && /^\/tweet_video_thumb\/[\w-]+(\.\w+)?(:\w+)?$/.test(u.pathname),
    make: (u) => ['https://video.twimg.com/tweet_video/' + u.pathname.split('/').pop().replace(/[.:].*$/, '') + '.mp4'],
  },
  {
    // Bluesky: the feed's thumbnail and the full size share the blob
    name: 'bluesky',
    match: (u) => u.hostname === 'cdn.bsky.app' && u.pathname.startsWith('/img/feed_thumbnail/'),
    make: (u) => [withPath(u, u.pathname.replace('/img/feed_thumbnail/', '/img/feed_fullsize/'))],
  },
  {
    // Flickr: a size letter after the secret; _b (1024 px) is the largest that keeps the same secret, so only smaller ones are raised
    name: 'flickr',
    match: (u) => /(^|\.)staticflickr\.com$/.test(u.hostname) && /\/\d+_[0-9a-f]+(_[sqtmnwzc])?\.(jpe?g|png|gif)$/i.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/\/(\d+_[0-9a-f]+)(_[sqtmnwzc])?\.(\w+)$/i, '/$1_b.$3'), false)],
  },
  {
    // ArtStation: the size is a folder (small_square … large, 4k); 4k exists only for large uploads, and the time folder before the size is valid for that size alone
    name: 'artstation',
    match: (u) => /^cdn[a-z]?\.artstation\.com$/.test(u.hostname) && /\/(micro_square|smaller_square|small_square|small|medium|large)\//.test(u.pathname),
    make: (u) => ['4k', 'large'].filter((s) => !u.pathname.includes(`/${s}/`)).map((s) => withPath(u, u.pathname.replace(/\/\d{14}(?=\/)/, '').replace(/\/(micro_square|smaller_square|small_square|small|medium|large)\//, `/${s}/`))),
  },
  {
    // Behance project pictures: the size is a folder; source is the upload, where the owner allows it
    name: 'behance',
    match: (u) => /(^|\.)behance\.net$/.test(u.hostname) && /\/project_modules\/(?!source\/)[^/]+\//.test(u.pathname),
    make: (u) => ['source', 'max_3840', 'fs'].map((s) => withPath(u, u.pathname.replace(/\/project_modules\/[^/]+\//, `/project_modules/${s}/`), false)),
  },
  {
    // Dribbble uploads are resized through the query
    name: 'dribbble',
    match: (u) => u.hostname === 'cdn.dribbble.com' && (u.searchParams.has('resize') || /_(teaser|1x|large_preview)\./.test(u.pathname)),
    make: (u) => [withPath(u, u.pathname.replace(/_(teaser|1x|large_preview)\./, '.'), false)],
  },
  {
    // Pixiv: the original sits under img-original as JPEG, PNG or GIF; the 1200 px master is the next best
    name: 'pixiv',
    match: (u) => u.hostname === 'i.pximg.net' && /\/(img-master|custom-thumb)\/img\/.+_(master|square|custom)1200\.\w+$/.test(u.pathname),
    make: (u) => {
      const orig = u.pathname.replace(/^\/c\/[^/]+\//, '/').replace(/\/(img-master|custom-thumb)\//, '/img-original/').replace(/_(master|square|custom)1200\.\w+$/, '')
      const master = u.pathname.replace(/^\/c\/[^/]+\//, '/').replace('/custom-thumb/', '/img-master/').replace(/_(square|custom)1200\./, '_master1200.')
      return [...exts(withPath(u, orig, false), ['jpg', 'png', 'gif']), ...(master !== u.pathname ? [withPath(u, master, false)] : [])]
    },
  },
  {
    // Tumblr's older files carry the width in the name (tumblr_<id>_500.jpg) beside a 1280 one; newer ones differ per size and come in the page's srcset
    name: 'tumblr',
    match: (u) => /(^|\.)media\.tumblr\.com$/.test(u.hostname) && /\/tumblr_\w+_(75sq|100|250|400|500|540)\.(jpe?g|png|gif)$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/_(75sq|100|250|400|500|540)\.(\w+)$/, '_1280.$2'), false)],
  },
  {
    // Danbooru: previews and samples are named by the post's MD5; the original's type isn't in the address
    name: 'danbooru',
    match: (u) => /(^|\.)donmai\.us$/.test(u.hostname) && /^\/(\d+x\d+|preview|sample)\/[0-9a-f]{2}\/[0-9a-f]{2}\/(sample-)?[0-9a-f]{32}\.\w+$/.test(u.pathname),
    make: (u) => {
      const [, , a, b, file] = u.pathname.split('/')
      return exts(withPath(u, `/original/${a}/${b}/${file.replace(/^sample-/, '').replace(/\.\w+$/, '')}`, false), ['jpg', 'png', 'webp', 'gif'])
    },
  },
  {
    // Gelbooru and the boorus that share its software (Safebooru, Rule 34): thumbnails and samples point to /images/<hash>, in a folder of the hash's start or a number
    name: 'gelbooru',
    match: (u) => /\/(thumbnails|samples)\/([0-9a-f]{2}\/[0-9a-f]{2}|\d+)\/(thumbnail|sample)_[0-9a-f]{32,40}\.\w+$/i.test(u.pathname),
    make: (u) => {
      const base = u.pathname.replace(/\/(thumbnails|samples)\//, '/images/').replace(/\/(thumbnail|sample)_([0-9a-f]+)\.\w+$/i, '/$2')
      const own = u.pathname.split('.').pop().toLowerCase()
      return exts(withPath(u, base, false), [own, ...['jpg', 'png', 'jpeg', 'gif', 'webp'].filter((e) => e !== own)])
    },
  },
  {
    // GIPHY renditions (100w, 200, giphy-downsized…) are files beside giphy.<type>, the upload
    name: 'giphy',
    match: (u) => /^(media\d*|i)\.giphy\.com$/.test(u.hostname) && /\/media\/.+\/(?!giphy\.)[\w-]+\.(gif|webp|mp4)$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/\/[\w-]+\.(gif|webp|mp4)$/, (_, t) => `/giphy.${t}`), false)],
  },
  {
    // Tenor: the four letters after the id are the rendition; AAAAC is the full GIF
    name: 'tenor',
    match: (u) => u.hostname === 'media.tenor.com' && /^\/[\w-]+AAA[A-Za-z0-9]{2}\/[^/]+\.(gif|webp)$/.test(u.pathname) && !/AAAAC\//.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/AAA[A-Za-z0-9]{2}\/([^/]+)\.(gif|webp)$/, 'AAAAC/$1.gif'), false)],
  },
  {
    // Medium: miro sizes the picture through `key:value` folders, the older CDN through /max/<width>
    name: 'medium',
    match: (u) => (u.hostname === 'miro.medium.com' && /^\/v2\/.*[a-z]+:[^/]+\//.test(u.pathname)) || (/^cdn-images-\d\.medium\.com$/.test(u.hostname) && /\/max\/\d+\//.test(u.pathname)),
    make: (u) => [u.hostname === 'miro.medium.com' ? withPath(u, u.pathname.replace(/\/[a-z]+:[^/]+(?=\/)/gi, ''), false) : withPath(u, u.pathname.replace(/\/max\/\d+\//, '/'), false)],
  },
  {
    // Wix: /v1/fill/… after the file is a resize of it
    name: 'wix',
    match: (u) => u.hostname === 'static.wixstatic.com' && /^\/media\/[^/]+\/v1\//.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/^(\/media\/[^/]+)\/v1\/.*$/, '$1'), false)],
  },
  {
    // Substack's image proxy carries the original's address at its end
    name: 'substack',
    match: (u) => u.hostname === 'substackcdn.com' && /^\/image\/fetch\/.+\/https?%3A/i.test(u.pathname),
    make: (u) => [decodeURIComponent(u.pathname.slice(u.pathname.search(/\/https?%3A/i) + 1))],
  },
  {
    // Fandom: /revision/latest/scale-to-width-down/250 is a resize of /revision/latest
    name: 'fandom',
    match: (u) => u.hostname === 'static.wikia.nocookie.net' && /\/revision\/[^/]+\/(scale-to-width(-down)?|smart|top-crop|zoom-crop|thumbnail)(\/|$)/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/(\/revision\/[^/]+)\/.*$/, '$1'))],
  },
  {
    // Google's image servers (Blogger, Google Sites, Play): a size directive after `=` or as a folder; s0 is the upload
    name: 'google',
    match: (u) => /^(lh\d|blogger)\.googleusercontent\.com$/.test(u.hostname) && (/=[swh]\d+[^/]*$/.test(u.pathname) || /\/[swh]\d+(-[a-z]\d*)*\/[^/]+$/.test(u.pathname)),
    make: (u) => [withPath(u, /=[swh]\d+[^/]*$/.test(u.pathname) ? u.pathname.replace(/=[swh]\d+[^/]*$/, '=s0') : u.pathname.replace(/\/[swh]\d+(-[a-z]\d*)*\/([^/]+)$/, '/s0/$2'), false)],
  },
  {
    // Jetpack's image CDN (i0.wp.com/<site>/<path>) serves a site's upload, resized through the query
    name: 'jetpack',
    match: (u) => /^i\d\.wp\.com$/.test(u.hostname) && /^\/[^/]+\.[^/]+\//.test(u.pathname),
    make: (u) => ['https:/' + u.pathname],
  },
  {
    // WordPress keeps the upload beside its sizes (-300x200) and its -scaled copy; Jetpack and WordPress.com resize through the query
    name: 'wordpress',
    match: (u) => /\/wp-content\/(uploads|blogs\.dir)\//.test(u.pathname) && (/-(\d+x\d+|scaled)\.(jpe?g|png|webp|gif|avif)$/i.test(u.pathname) || ['w', 'h', 'resize', 'fit', 'crop'].some((p) => u.searchParams.has(p))),
    make: (u) => {
      const path = u.pathname.replace(/-\d+x\d+(?=\.\w+$)/, '').replace(/-scaled(?=\.\w+$)/, '')
      const out = [withPath(u, path, false)]
      if (/-scaled\.\w+$/.test(u.pathname)) out.push(withPath(u, u.pathname.replace(/-\d+x\d+(?=-scaled)/, ''), false))
      return out.filter((x) => x !== u.href)
    },
  },
  {
    // Shopify: sizes as a file suffix (_400x, _400x400) or as width and height in the query
    name: 'shopify',
    match: (u) => (u.hostname === 'cdn.shopify.com' || u.pathname.startsWith('/cdn/shop/')) && (/_(\d+x\d*|\d*x\d+)(_crop_\w+)?(@\dx)?\.\w+$/.test(u.pathname) || ['width', 'height', 'crop'].some((p) => u.searchParams.has(p))),
    make: (u) => [dropParams(new URL(withPath(u, u.pathname.replace(/_(\d+x\d*|\d*x\d+)(_crop_\w+)?(@\dx)?(?=\.\w+$)/, ''))), ['width', 'height', 'crop'])],
  },
  {
    // Unsplash and Pexels resize through the query; without it they serve the upload
    name: 'unsplash-pexels',
    match: (u) => (u.hostname === 'images.unsplash.com' || u.hostname === 'images.pexels.com') && ['w', 'h', 'fit', 'crop', 'dpr', 'cs'].some((p) => u.searchParams.has(p)),
    make: (u) => [dropParams(u, ['w', 'h', 'fit', 'crop', 'dpr', 'cs', 'q', 'auto'])],
  },
  {
    // Cloudinary: transformation folders (w_300,c_fill …) between /upload/ and the file
    name: 'cloudinary',
    match: (u) => u.hostname === 'res.cloudinary.com' && /\/(image|video)\/upload\/([a-z]{1,3}_[^/]+\/)+/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/(\/(image|video)\/upload\/)(?:[a-z]{1,3}_[^/]+\/)+/, '$1'), false)],
  },
  {
    // imgix resizes through the query; a signed address (s=) would be refused without it
    name: 'imgix',
    match: (u) => /\.imgix\.net$/.test(u.hostname) && !u.searchParams.has('s') && ['w', 'h', 'fit', 'crop', 'dpr'].some((p) => u.searchParams.has(p)),
    make: (u) => [withPath(u, u.pathname, false)],
  },
  {
    // Imgur's own pages show <id>_d.webp, scaled through the query; the picture answers to any type
    name: 'imgur-page',
    match: (u) => u.hostname === 'i.imgur.com' && /^\/[A-Za-z0-9]{5,8}_d\.\w+$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/_d\.\w+$/, '.jpg'), false)],
  },
  {
    // Imgur: a five- or seven-letter id with a size letter after it (s, b, t, m, l, h)
    name: 'imgur',
    match: (u) => u.hostname === 'i.imgur.com' && /^\/([A-Za-z0-9]{5}|[A-Za-z0-9]{7})[sbtmlh]\.(jpe?g|png|gif|webp)$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/[sbtmlh](\.\w+)$/, '$1'), false)],
  },
  {
    // Amazon: ._AC_SX300_ and its like before the type are a resize
    name: 'amazon',
    match: (u) => /^(m\.media-amazon\.com|images-[a-z]{2}\.ssl-images-amazon\.com)$/.test(u.hostname) && /\/images\/I\/[^/]+\._[^/]+_\.\w+$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/\._[^/]+_(\.\w+)$/, '$1'), false)],
  },
  {
    // Taobao, Tmall, 1688 and AliExpress: the size and format follow the file (a.jpg_400x400q90.jpg_.webp)
    name: 'alicdn',
    match: (u) => /(^|\.)alicdn\.com$/.test(u.hostname) && /\.(jpe?g|png|webp)_(\d+x\d+|\.webp|\.avif|q\d+)/i.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/(\.(jpe?g|png|webp))_.*$/i, '$1'), false)],
  },
  {
    // JD: the size is a folder (n0 … n12, s200x200_ before jfs/); imgzone serves the upload, n0 an 800 px copy
    name: 'jd',
    match: (u) => /(^|\.)360buyimg\.com$/.test(u.hostname) && /^\/n\d+\/(s\d+x\d+_)?jfs\//.test(u.pathname),
    make: (u) => {
      const file = u.pathname.replace(/^\/n\d+\/(s\d+x\d+_)?jfs\//, 'jfs/').replace(/!.*$/, '').replace(/(\.\w+)\.avif$/, '$1')
      return [withPath(u, '/imgzone/' + file, false), withPath(u, '/n0/' + file, false)]
    },
  },
  {
    // Bilibili: @672w_378h_1c.webp after the file is a resize
    name: 'bilibili',
    match: (u) => /(^|\.)hdslb\.com$/.test(u.hostname) && /\.\w+@[^/]*$/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/@[^/]*$/, ''), false)],
  },
  {
    // Weibo: the size is a folder (orj360, mw690, thumb150…); large is the upload
    name: 'weibo',
    match: (u) => /(^|\.)sinaimg\.cn$/.test(u.hostname) && /^\/(?!large\/)[a-z]+\d*\/[^/]+\.(jpe?g|png|gif|webp)$/i.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/^\/[a-z]+\d*\//, '/large/'), false)],
  },
  {
    // Douban: the size is a folder (s, m, s_ratio_poster…); l is the largest offered without signing in
    name: 'douban',
    match: (u) => /^img\d*\.doubanio\.com$/.test(u.hostname) && /^\/view\/photo\/(?!l\/|raw\/)[^/]+\/public\//.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/^\/view\/photo\/[^/]+\//, '/view/photo/l/'), false)],
  },
  {
    // Huaban: _fw236 and its like after the key are a resize
    name: 'huaban',
    match: (u) => /^gd-hbimg(-edge)?\.huaban(img)?\.com$/.test(u.hostname) && /_(fw|sq)\d+/.test(u.pathname),
    make: (u) => [withPath(u, u.pathname.replace(/_(fw|sq)\d+\w*(\/format\/\w+)?$/, ''))],
  },
  {
    // RedNote (Xiaohongshu): pictures shown as sns-webpic…/<time>/<hash>/<token>!<style>; the upload is the token on sns-img-bd, or converted to PNG on ci
    name: 'rednote',
    match: (u) => /^sns-(webpic|img)[\w-]*\.(xhscdn|rednotecdn)\.com$/.test(u.hostname) && (u.hostname !== 'sns-img-bd.xhscdn.com' || u.pathname.includes('!')),
    make: (u) => {
      const parts = u.pathname.split('/').filter(Boolean)
      const token = (/^\d{10,14}$/.test(parts[0] || '') && /^[0-9a-f]{20,}$/i.test(parts[1] || '') ? parts.slice(2) : parts).join('/').split('!')[0]
      return token ? [`https://sns-img-bd.xhscdn.com/${token}`, `https://ci.xiaohongshu.com/${token}?imageView2/format/png`] : []
    },
  },
  {
    // Midjourney: 0_0_384_N.webp is a resize of 0_0.png
    name: 'midjourney',
    match: (u) => u.hostname === 'cdn.midjourney.com' && /\/\d+_\d+_\d+_N\.\w+$/.test(u.pathname),
    make: (u) => exts(withPath(u, u.pathname.replace(/_\d+_N\.\w+$/, ''), false), ['png', 'webp']),
  },
  {
    // Tencent Cloud and Qiniu (?imageMogr2/…, ?imageView2/…) and Aliyun OSS (x-oss-process) resize through the query
    name: 'image-services',
    match: (u) => !signed(u) && (/^\?(imageMogr2|imageView2)\//.test(u.search) || u.searchParams.has('x-oss-process')),
    make: (u) => [u.searchParams.has('x-oss-process') ? dropParams(u, ['x-oss-process']) : withPath(u, u.pathname, false)],
  },
]

/**
 * CDNs that return 403 without their own site's Referer, for saves where the page isn't on that site
 * (direct CDN image tabs, third-party embeds, or URLs dropped into the panel).
 * @type {readonly { hosts: readonly string[], referer: string }[]}
 */
export const HOTLINK_REFERERS = [
  { hosts: ['pximg.net'], referer: 'https://www.pixiv.net/' },
  { hosts: ['sinaimg.cn'], referer: 'https://weibo.com/' },
  { hosts: ['hdslb.com'], referer: 'https://www.bilibili.com/' },
]

/**
 * Required Referer for a known hotlink-protected CDN address, or null.
 * @param {string} url
 * @returns {string | null}
 */
export function hotlinkReferer(url) {
  let host
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
  for (const entry of HOTLINK_REFERERS) {
    if (entry.hosts.some((h) => host === h || host.endsWith('.' + h))) return entry.referer
  }
  return null
}

/**
 * The Referer a download should send: explicit page attribute first, then the known CDN Referer when the page
 * isn't already on that CDN's site, then the page's origin (never leaking a private page to a public host).
 * @param {string} url
 * @param {string} pageUrl
 * @param {string} [explicit]
 * @param {{ hostOf: (u: string) => string, isPrivateHost: (h: string) => boolean, sameSite: (a: string, b: string) => boolean }} [helpers]
 * @returns {string | undefined}
 */
export function refererFor(url, pageUrl, explicit, helpers) {
  if (explicit) return explicit
  const cdn = hotlinkReferer(url)
  if (cdn && (!pageUrl || !helpers?.sameSite?.(pageUrl, cdn))) return cdn
  if (!/^https?:/i.test(pageUrl || '')) return undefined
  if (helpers && helpers.isPrivateHost(helpers.hostOf(pageUrl)) && !helpers.sameSite(pageUrl, url)) return undefined
  try {
    return new URL(pageUrl).origin + '/'
  } catch {
    return undefined
  }
}

/**
 * The addresses to try for a picture, largest first, with the one the page shows last.
 * @param {string} src
 * @param {Rule[]} [rules]
 */
export function candidates(src, rules = RULES) {
  const out = []
  let u
  try {
    u = new URL(src)
  } catch {
    return src ? [src] : []
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') {
    for (const r of rules) {
      try {
        if (r.match(u)) out.push(...r.make(u))
      } catch {}
    }
  }
  out.push(src)
  return [...new Set(out.filter((x) => /^(https?|blob|data):/i.test(x)))]
}
