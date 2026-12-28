// @ts-check
// What known sites' pages tell of the post an element belongs to: its address (where a streamed video is fetched from, and the item's source), a name from its author and text, and a larger file where the page lists one.
// A page's own data-curio-* attributes come first; this fills only what they leave empty. Selectors follow each site's markup and fail quietly when it changes.
;(function (G) {
  'use strict'
  const C = G.CurioCompanion
  if (!C || C.siteHints) return

  /** The nearest ancestor (or the element) matching `sel`, through shadow roots. */
  function up(el, sel) {
    for (let e = el; e; e = e.parentElement || /** @type {any} */ (e.getRootNode?.())?.host || null) if (e.nodeType === 1 && e.matches(sel)) return e
    return null
  }
  /** The first element under `root` matching `sel` whose nearest `owner` is `root`, so a quoted post's parts aren't taken for its quoter's. */
  function own(root, sel, owner) {
    for (const e of root.querySelectorAll(sel)) if (up(e.parentElement, owner) === root || !up(e.parentElement, owner)) return e
    return null
  }
  const abs = (href) => (href ? C.httpUrl(href, document.baseURI) || '' : '')
  const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim()
  const words = (el) => clean(el?.textContent)
  /** `@author - text`, either alone when the other is missing. */
  const titled = (author, text) => [author ? '@' + String(author).replace(/^@/, '') : '', text].filter(Boolean).join(' - ')
  const here = (re) => (re.test(location.pathname + location.search) ? location.href : '')

  /** @type {{ hosts: string[], of: (el: Element) => { post?: string, title?: string, src?: string } }[]} */
  const SITES = [
    {
      hosts: ['x.com', 'twitter.com'],
      of(el) {
        const owners = '[data-testid="quoteTweet"], div[role="link"], article'
        const owner = up(el, owners)
        // the picture viewer lies over the page, outside the post its address names
        const viewed = !owner && location.pathname.match(/^\/([^/]+)\/status\/\d+/)
        if (viewed) return { post: location.origin + viewed[0], title: titled(viewed[1], '') }
        if (!owner) return {}
        const a = [...owner.querySelectorAll('a[href*="/status/"]')].find((x) => x.querySelector('time') && up(x, owners) === owner)
        const m = a && abs(a.getAttribute('href')).match(/^(https:\/\/[^/]+\/([^/]+)\/status\/\d+)/)
        if (!m) return {}
        const text = words(own(owner, '[data-testid="tweetText"]', owners))
        return { post: m[1], title: titled(m[2], text) }
      },
    },
    {
      hosts: ['instagram.com'],
      of(el) {
        const pick = 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"], a[href*="/tv/"]'
        const a = up(el, pick) || up(el, 'article')?.querySelector(pick)
        const href = a ? abs(a.getAttribute('href')) : here(/\/(p|reels?|tv)\/[\w-]+/)
        const m = href.match(/\/(p|reels?|tv)\/([\w-]+)/)
        return m ? { post: `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/` } : {}
      },
    },
    {
      hosts: ['pinterest.com', 'pinterest.co.uk', 'pinterest.ca', 'pinterest.de', 'pinterest.fr', 'pinterest.es', 'pinterest.it', 'pinterest.jp', 'pinterest.com.au', 'pinterest.com.mx', 'pinterest.at', 'pinterest.ch', 'pinterest.cl', 'pinterest.co.kr', 'pinterest.dk', 'pinterest.ie', 'pinterest.nz', 'pinterest.ph', 'pinterest.pt', 'pinterest.se'],
      of(el) {
        const card = up(el, '[data-test-pin-id]')
        const a = up(el, 'a[href*="/pin/"]') || up(el, '[data-grid-item], [role="listitem"]')?.querySelector('a[href*="/pin/"]')
        const id = card?.getAttribute('data-test-pin-id') || (a ? abs(a.getAttribute('href')) : here(/\/pin\/\d+/)).match(/\/pin\/(\d+)/)?.[1]
        return id ? { post: `https://www.pinterest.com/pin/${id}/` } : {}
      },
    },
    {
      hosts: ['facebook.com'],
      of(el) {
        // a video's own address first: what a downloader takes; else the post's
        const video = 'a[href*="/reel/"], a[href*="/videos/"], a[href*="/watch/?v="], a[href*="/watch?v="]'
        const post = 'a[href*="/posts/"], a[href*="/permalink.php"], a[href*="story_fbid="]'
        const box = up(el, '[role="article"], [aria-posinset], [role="dialog"]')
        const a = up(el, video) || box?.querySelector(video) || up(el, post) || box?.querySelector(post)
        const href = a ? abs(a.getAttribute('href')) : here(/\/(reel|videos|watch)\b/)
        if (!href) return {}
        const u = new URL(href)
        // tracking parameters aside; a watch address keeps its video id
        for (const k of [...u.searchParams.keys()]) if (!['v', 'story_fbid', 'id', 'fbid'].includes(k)) u.searchParams.delete(k)
        return { post: u.href }
      },
    },
    {
      hosts: ['xiaohongshu.com', 'rednote.com'],
      of(el) {
        // a note's address as its downloader takes it (www.xiaohongshu.com/explore/<id>), keeping the xsec_token without which the note doesn't open
        const noteUrl = (href) => {
          const m = href && href.match(/\/([0-9a-f]{24})\/?(\?[^#]*)?(#|$)/i)
          return m ? `https://www.xiaohongshu.com/explore/${m[1]}${m[2] || ''}` : ''
        }
        const card = up(el, 'section.note-item')
        if (card) {
          const a = card.querySelector('a[href*="/explore/"], a[href*="/discovery/item/"], a[href*="/search_result/"], a[href*="/user/profile/"], a.cover[href]')
          return { post: noteUrl(a ? abs(a.getAttribute('href')) : ''), title: titled(words(card.querySelector('.author .name, a.author')), words(card.querySelector('.footer .title, a.title'))) }
        }
        const note = up(el, '#noteContainer, .note-container')
        const post = noteUrl(here(/\/(explore|discovery\/item|search_result|user\/profile\/[^/]+)\/[0-9a-f]{24}/i))
        if (!note && !post) return {}
        const scope = note || document
        return { post, title: titled(words(scope.querySelector('.author-wrapper .username, .author .name, a.name')), words(scope.querySelector('#detail-title, .note-content .title, div.title, h1.title'))) }
      },
    },
    {
      hosts: ['tiktok.com'],
      of(el) {
        const pick = 'a[href*="/video/"], a[href*="/photo/"]'
        const a = up(el, pick) || up(el, '[data-e2e="recommend-list-item-container"], [data-e2e="user-post-item"], article')?.querySelector(pick)
        const href = a ? abs(a.getAttribute('href')) : here(/\/(video|photo)\/\d+/)
        const m = href.match(/^(https:\/\/[^/]+\/@[^/]+\/(video|photo)\/\d+)/)
        return m ? { post: m[1] } : {}
      },
    },
    {
      hosts: ['reddit.com'],
      of(el) {
        const p = up(el, 'shreddit-post')
        if (p) return { post: abs(p.getAttribute('permalink') || ''), title: clean(p.getAttribute('post-title')) }
        const thing = up(el, '.thing[data-permalink]')
        if (thing) return { post: abs(thing.getAttribute('data-permalink') || ''), title: words(thing.querySelector('a.title')) }
        return {}
      },
    },
    {
      hosts: ['youtube.com'],
      of(el) {
        // a preview playing in a list belongs to its card; the watch page's own player is the page
        const card = up(el, 'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, ytd-playlist-video-renderer, yt-lockup-view-model, ytm-shorts-lockup-view-model')
        const a = card?.querySelector('a#thumbnail[href], a[href*="/watch?v="], a[href*="/shorts/"]')
        if (!a) return {}
        const u = new URL(abs(a.getAttribute('href')))
        for (const k of [...u.searchParams.keys()]) if (k !== 'v') u.searchParams.delete(k)
        return { post: u.href, title: words(card.querySelector('#video-title, h3 a, .yt-lockup-metadata-view-model__title')) }
      },
    },
    {
      hosts: ['bsky.app'],
      of(el) {
        const item = up(el, '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]')
        const a = item?.querySelector('a[href*="/post/"]')
        const href = a ? abs(a.getAttribute('href')) : here(/\/profile\/[^/]+\/post\/\w+/)
        const m = href.match(/^(https:\/\/[^/]+\/profile\/([^/]+)\/post\/\w+)/)
        if (!m) return {}
        const text = item ? words(item.querySelector('[data-testid="postText"]')) : ''
        return { post: m[1], title: titled(m[2], text) }
      },
    },
    {
      hosts: ['bing.com'],
      of(el) {
        // Bing Images keeps each result's original address (murl), name (t) and page (purl) in the link's m attribute
        const a = up(el, 'a[m], a[data-m]')
        if (!a) return {}
        let m
        try {
          m = JSON.parse(a.getAttribute('m') || a.getAttribute('data-m') || '')
        } catch {
          return {}
        }
        return { src: abs(m?.murl || ''), title: clean(m?.t), post: abs(m?.purl || '') }
      },
    },
    {
      hosts: ['dribbble.com'],
      of(el) {
        // a shot's video plays from its teaser; the full video is named on its holder
        const holder = up(el, '[data-video-teaser-original]')
        return holder ? { src: abs(holder.getAttribute('data-video-teaser-original') || '') } : {}
      },
    },
  ]

  /**
   * What a known site's page tells of the post `el` belongs to; empty for other sites.
   * @param {Element | null} el
   * @param {string} pageUrl
   * @returns {{ post?: string, title?: string, src?: string }}
   */
  C.siteHints = function (el, pageUrl) {
    if (!el) return {}
    let host
    try {
      host = new URL(pageUrl).hostname.toLowerCase()
    } catch {
      return {}
    }
    const site = SITES.find((s) => s.hosts.some((h) => host === h || host.endsWith('.' + h)))
    if (!site) return {}
    try {
      const out = site.of(el) || {}
      return Object.fromEntries(Object.entries(out).filter(([, v]) => typeof v === 'string' && v))
    } catch {
      return {}
    }
  }
})(globalThis)
