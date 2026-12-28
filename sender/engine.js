// @ts-check
// The sender engine: fetches bytes Curio can't download itself, holds captures in IndexedDB while Curio is closed, and sends every add call.
// Runs in the offscreen document on Chromium (sender.js) and directly inside the event page on Firefox (background.js).
import '../curio.js'
import '../content/attrs.js'
import { M, BYTES_PORT } from '../lib/messages.js'
import { callFor, outcome, keepFields, MAX_BYTES, MAX_UPLOAD, MAX_HELD } from '../lib/captures.js'
import { fileName } from '../lib/naming.js'
import { state, client, takes, whileBusy, upload } from '../lib/connection.js'
import { resolvePaths } from '../lib/destinations.js'
import { refererFor } from '../lib/sites.js'
import * as queue from '../lib/queue.js'
import { S } from '../lib/strings.js'

const C = /** @type {any} */ (globalThis).CurioCompanion
// pages and error texts come back where a file was expected, but for an address that names such a file
const NOT_A_FILE = /^(text\/html|text\/plain|application\/json|application\/xhtml)/i
const TEXT_TYPE = /^(text\/plain|application\/json)/i
const TEXT_FILE = /^https?:[^?#]*\.(txt|md|json|csv|srt|vtt|log)([?#]|$)/i
/** How often what waits for another computer is tried again. */
const AWAY_MS = 30000

class TooLarge extends Error {
  constructor(size) {
    super(S.tooLarge(Math.round(size / 1e6)))
    this.size = size
  }
}

function bytesOf(base64) {
  const text = atob(base64)
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}

function dataUrl(blob) {
  return new Promise((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => no(r.error)
    r.readAsDataURL(blob)
  })
}

/** Makes the folders of a path that don't exist yet, from the top. */
async function makePath(curio, library, path, folders) {
  let parent = null
  for (const name of path.split(' / ')) {
    let f = folders.find((x) => (x.parentId ?? null) === parent && x.name.toLowerCase() === name.toLowerCase())
    if (!f) {
      const made = await curio.folder.create({ library, name, ...(parent != null ? { parent } : {}) })
      f = { id: made.id, parentId: parent, name }
      folders.push(f)
    }
    parent = f.id
  }
  return parent
}

/**
 * Creates a sender instance wired to the host context's messaging and cookie reader.
 * @param {{ report: (msg: any) => void, getCookies: (id: string) => Promise<any>, onIdle?: (since: number, shot: number) => void, onActivity?: () => void }} host
 */
export function createSender({ report: sendReport, getCookies, onIdle = undefined, onActivity = undefined }) {
  /** Captures waiting for bytes from their page, by id. @type {Map<string, { tabId: number | null, ok: (v: any) => void, no: (e: Error) => void }>} */
  const waiting = new Map()
  /** Captures that wait for Curio to start, or for the computer of their library, with their bytes, by id; `next` is when to try one again at the earliest. @type {Map<string, { rec: any, conn: any, file: any, next?: number }>} */
  const held = new Map()
  /** Captures taken out of `held` whose run hasn't settled; still Curio's to answer, never lost. */
  const resuming = new Set()
  /** Screenshots by id, kept a while for a capture sent again from the panel. @type {Map<string, Blob>} */
  const shots = new Map()

  /** Sends in progress, and when anything last happened, for closing the offscreen document when idle. */
  let busy = 0
  let lastUse = Date.now()
  let lastShot = 0
  /** Latest connection settings pushed by the worker, so port/token updates reach queued captures. */
  let latestConn = null
  /** Until when a launch was asked for: checked every 500 ms until then, every 3 s otherwise. */
  let launchUntil = 0
  let watching = false
  /** Ends the pause between two looks at once. @type {(() => void) | null} */
  let look = null

  const track = (p) => {
    busy++
    lastUse = Date.now()
    onActivity?.()
    return p.finally(() => {
      busy--
      lastUse = Date.now()
      onActivity?.()
    })
  }
  const report = (type, id, extra = {}) => sendReport({ type, ...(id !== undefined ? { id } : {}), ...extra })

  if (onIdle) {
    // what waits for Curio keeps the offscreen document open however long; the worker decides how long a screenshot is kept for
    setInterval(() => {
      if (busy || held.size || resuming.size || waiting.size || watching) return
      onIdle(Date.now() - lastUse, lastShot ? Date.now() - lastShot : 1e12)
    }, 5000)
  }

  /** What the queue kept from before this context started (a browser restart, an extension reload), held again with the connection the worker gives. One that failed stays where it is until the person sends it again. */
  async function restore(conn) {
    latestConn = conn
    for (const e of await queue.all()) if (e.why !== 'failed' && !held.has(e.id) && !resuming.has(e.id)) held.set(e.id, { rec: e.rec, conn, file: e.file, shot: e.shot, why: e.why, stored: true })
    for (const h of held.values()) h.conn = conn
    onActivity?.()
    if (held.size) watch()
  }

  /** Keeps a screenshot for its capture, half an hour at most and the newest handful. */
  function keepInMemory(id, blob) {
    shots.delete(id)
    shots.set(id, blob)
    lastShot = Date.now()
    onActivity?.()
    setTimeout(() => shots.get(id) === blob && shots.delete(id), 30 * 60 * 1000)
    // those of captures being sent again are all still needed
    if (!resuming.size) for (const old of [...shots.keys()].slice(0, Math.max(0, shots.size - 12))) shots.delete(old)
  }

  /** A link's or page's screenshot, which is its thumbnail rather than its file, and lives only here. */
  const shotOf = (rec, file) => (!file && rec.draft.shot && shots.get(rec.draft.shot)) || null

  /** Keeps a capture until Curio answers, in the queue as well, so it outlasts this context. */
  async function hold(rec, conn, file, why, finish) {
    const shot = shotOf(rec, file)
    const next = why === 'away' ? Date.now() + AWAY_MS : 0
    const size = file?.blob?.size || shot?.size || 0
    const kept = (await queue.size().catch(() => 0)) - ((await queue.get(rec.id).catch(() => null))?.size || 0)
    if (kept + size > MAX_HELD) return finish('failed', { message: S.heldFull })
    const stored = await store({ id: rec.id, rec, file, shot, size, at: Date.now(), why })
    held.set(rec.id, { rec, conn: latestConn || conn, file, shot, why, stored, next })
    onActivity?.()
    report(M.progress, rec.id, { state: 'waiting', why, unsaved: !stored })
    watch()
  }

  /** Writes an entry to the queue; false when the browser refused it, so nobody is told it is safe. */
  const store = (entry) => queue.put(entry).then(() => true, (e) => (console.error(e), false))

  /** What the queue couldn't take is offered to it again, as room may have been made since. */
  async function storeAgain() {
    for (const [id, h] of held) {
      if (h.stored !== false || !(await store({ id, rec: h.rec, file: h.file, shot: h.shot, size: h.file?.blob?.size || h.shot?.size || 0, at: Date.now(), why: h.why }))) continue
      // sent or removed meanwhile
      if (held.get(id) !== h) await queue.drop(id).catch(() => {})
      else {
        h.stored = true
        report(M.progress, id, { state: 'waiting', why: h.why, unsaved: false })
      }
    }
  }

  /** Keeps the bytes of a capture that failed, as the page they came from may be gone; false when they couldn't be kept. */
  async function keepFailed(rec, file, message) {
    const shot = shotOf(rec, file)
    if (!file && !shot) return true
    const size = file?.blob.size || shot.size
    const others = (await queue.size().catch(() => 0)) - ((await queue.get(rec.id).catch(() => null))?.size || 0)
    return others + size <= MAX_HELD && store({ id: rec.id, rec, file, shot, size, at: Date.now(), why: 'failed', message })
  }

  /** The bytes kept when a capture failed, under the name it has now; its screenshot is put back where a new one would be. */
  async function keptFile(rec) {
    const e = await queue.get(rec.id).catch(() => null)
    if (e?.why === 'failed' && e.shot && !shots.has(rec.draft.shot)) keepInMemory(rec.draft.shot, e.shot)
    const d = rec.draft
    return e?.why === 'failed' && e.file ? { blob: e.file.blob, name: fileName({ title: d.title || d.pageTitle || (d.shot ? 'Screenshot' : ''), url: /^https?:/i.test(d.src) && !d.shot ? d.src : '', type: e.file.blob.type }) } : null
  }

  /** Watches for Curio while captures wait or a launch was asked for, and sends what waited once it answers, however it was started. */
  async function watch(conn = null) {
    if (conn) {
      latestConn = conn
      launchUntil = Date.now() + 30000
    }
    if (watching) return look?.()
    watching = true
    let pause = 3000
    onActivity?.()
    try {
      while (held.size || Date.now() < launchUntil) {
        await new Promise((r) => {
          look = () => r(undefined)
          setTimeout(r, Date.now() < launchUntil ? 500 : pause)
        })
        pause = 3000
        const c = latestConn || held.values().next().value?.conn || conn
        if (!c) break
        await storeAgain()
        const st = await state(c, 1500)
        if (st.state === 'up') {
          launchUntil = 0
          // three at a time, as each has its bytes in memory; taken out before it is sent, so another look never sends it twice
          const ids = [...held.keys()].values()
          const next = async () => {
            for (const id of ids) {
              const h = held.get(id)
              if (!h || h.next > Date.now()) continue
              held.delete(id)
              resuming.add(id)
              await track(run(h.rec, latestConn || h.conn, h).finally(() => resuming.delete(id)))
            }
          }
          await Promise.all([next(), next(), next()])
          continue
        }
        if (st.state !== 'off') {
          // refused or missing token: keep queued captures intact until the user re-pairs, which looks again at once
          launchUntil = 0
          pause = 30000
          continue
        }
        if (launchUntil && Date.now() >= launchUntil) {
          launchUntil = 0
          report(M.launchTimeout, undefined, { ids: [...held.keys()] })
        }
      }
    } finally {
      watching = false
      look = null
      onActivity?.()
    }
  }

  /** A screenshot cut to the marked area, a YouTube video's cover poster, or a page-declared thumbnail URL; the image's width over the page's width gives the device pixels per CSS pixel. A `small` one is the panel's preview, at most 480 pixels across. */
  async function keepShot({ id, data, crop, small, youtube, url, pageUrl, sameSite }) {
    let blob
    if (youtube) {
      for (const name of ['maxresdefault', 'hqdefault', 'mqdefault']) {
        try {
          const r = await fetch(`https://i.ytimg.com/vi/${youtube}/${name}.jpg`, { credentials: 'omit', signal: AbortSignal.timeout(4000) })
          if (!r.ok) continue
          const b = await r.blob()
          const bmp = await createImageBitmap(b)
          try {
            // maxresdefault is missing for some videos and returns a 120x90 placeholder
            if (bmp.width > 200) {
              blob = b
              break
            }
          } finally {
            bmp.close()
          }
        } catch {}
      }
      if (!blob) throw new Error('No YouTube thumbnail')
    } else if (url) {
      const r = await fetch(url, { credentials: sameSite ? 'include' : 'omit', signal: AbortSignal.timeout(5000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      if (r.redirected && !C.fetchable(r.url, pageUrl)) throw new Error('Not fetched from there')
      const b = await r.blob()
      const bmp = await createImageBitmap(b)
      bmp.close()
      blob = b
    } else {
      blob = await (await fetch(data)).blob()
    }
    if (crop) {
      const bmp = await createImageBitmap(blob)
      try {
        const scale = bmp.width / crop.vw
        const x = Math.max(0, Math.round(crop.x * scale))
        const y = Math.max(0, Math.round(crop.y * scale))
        const w = Math.min(bmp.width - x, Math.round(crop.w * scale))
        const h = Math.min(bmp.height - y, Math.round(crop.h * scale))
        if (w < 1 || h < 1) throw new Error('Nothing in the marked area')
        const k = small ? Math.min(1, 480 / Math.max(w, h)) : 1
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)))
        canvas.getContext('2d')?.drawImage(bmp, x, y, w, h, 0, 0, canvas.width, canvas.height)
        blob = await canvas.convertToBlob(small ? { type: 'image/jpeg', quality: 0.85 } : { type: 'image/png' })
      } finally {
        bmp.close()
      }
    }
    keepInMemory(id, blob)
  }

  /** The browser's own fetch: with the browser's sign-ins, except for an address a page's attribute named on another site, and for a private window or a container, whose sign-ins are others. */
  async function fetchFile(url, rec) {
    const d = rec.draft
    const credentials = rec.incognito || rec.cookieStore || (d.srcFromAttr && !C.sameSite(url, d.pageUrl)) ? 'omit' : 'include'
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 120000)
    try {
      let r
      if (credentials === 'include') {
        try {
          // a redirect is followed with cookies only from an address on the page's own site
          r = await fetch(url, { credentials: 'include', redirect: 'error', signal: ctrl.signal })
        } catch {
          if (ctrl.signal.aborted) return null
          // a signed-in site's download link that hands over to its file server still needs the person's cookies
          r = await fetch(url, { credentials: C.sameSite(url, d.pageUrl) ? 'include' : 'omit', signal: ctrl.signal })
        }
      } else {
        r = await fetch(url, { credentials: 'omit', signal: ctrl.signal })
      }
      if (!r.ok) return null
      if (r.redirected && r.url && !C.fetchable(r.url, d.pageUrl)) return null
      const type = r.headers.get('content-type') || ''
      if (NOT_A_FILE.test(type) && !(TEXT_TYPE.test(type) && TEXT_FILE.test(url))) return null
      const length = Number(r.headers.get('content-length') || 0)
      if (length > MAX_UPLOAD) throw new TooLarge(length)
      const blob = await r.blob()
      if (!blob.size) return null
      if (blob.size > MAX_UPLOAD) throw new TooLarge(blob.size)
      return { blob, name: fileName({ title: d.title, url, type: blob.type || type, disposition: r.headers.get('content-disposition') || '' }) }
    } catch (e) {
      if (e instanceof TooLarge) throw e
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** Bytes only the page can read, over a port its content script opens to this context. */
  async function fromPage(rec) {
    const d = rec.draft
    const got = await new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error('The page didn\'t answer')), 120000)
      waiting.set(rec.id, { tabId: rec.tabId, ok: (v) => (clearTimeout(timer), ok(v)), no: (e) => (clearTimeout(timer), no(e)) })
      report(M.bytesRequest, rec.id, { captureId: rec.id, inPageId: d.inPageId })
    }).finally(() => waiting.delete(rec.id))
    if (!got.blob.size) throw new Error('Nothing to save')
    if (got.blob.size > MAX_UPLOAD) throw new TooLarge(got.blob.size)
    const type = got.type || (d.kind === 'svg' ? 'image/svg+xml' : d.kind === 'canvas' ? 'image/png' : 'application/octet-stream')
    return { blob: got.blob.type ? got.blob : new Blob([got.blob], { type }), name: fileName({ title: d.title || d.pageTitle, url: /^https?:/i.test(d.src) ? d.src : '', type }) }
  }

  /** The ladder, for what Curio doesn't download itself: the browser's fetch for each candidate, then the page, then Curio's own download (left to the call). */
  async function bytes(rec) {
    const d = rec.draft
    if (d.shot) {
      const blob = shots.get(d.shot)
      if (!blob) throw new Error(S.shotGone)
      return { blob, name: fileName({ title: d.title || d.pageTitle || 'Screenshot', type: 'image/png' }) }
    }
    let tooLarge = null
    for (const url of d.candidates.filter((c) => /^(https?|data):/i.test(c))) {
      try {
        const f = await fetchFile(url, rec)
        if (f) return f
      } catch (e) {
        if (e instanceof TooLarge) tooLarge = e
      }
    }
    const pageMayRead = d.inPageId && rec.tabId != null && (d.inPage || (/^https?:/i.test(d.src) && new URL(d.src).origin === new URL(d.pageUrl || d.src).origin))
    if (pageMayRead && !tooLarge) {
      try {
        return await fromPage(rec)
      } catch (e) {
        if (e instanceof TooLarge) tooLarge = e
        else if (d.inPage) throw e
      }
    }
    if (tooLarge && !rec.urls?.length) throw tooLarge
    return null
  }

  /** The cookies for the download's address, from the worker, where the setting allows it. */
  async function cookiesFor(rec) {
    const r = await getCookies(rec.id).catch(() => null)
    const out = {}
    if (typeof r?.cookies === 'string' && r.cookies) out.cookies = r.cookies
    if (Array.isArray(r?.cookieJar) && r.cookieJar.length) out.cookieJar = r.cookieJar
    return out
  }

  /**
   * Fetches the bytes Curio can't download while the page still has them, holds the capture when Curio isn't running, and otherwise sends it.
   * @param {{ file: any, shot?: Blob | null, why?: string, stored?: boolean } | null} got what an earlier run fetched before it was held
   */
  async function run(rec, conn, got = null) {
    let file = got ? got.file : null
    if (got?.shot && !shots.has(rec.draft.shot)) keepInMemory(rec.draft.shot, got.shot)
    const finish = async (st, extra = {}) => {
      // another copy of a screenshot can only come from here
      if (extra.existing && file && rec.draft.shot) keepInMemory(rec.draft.shot, file.blob)
      const kept = st !== 'failed' || (await keepFailed(rec, file, extra.message))
      if (st !== 'failed') queue.drop(rec.id).catch(() => {})
      return report(M.done, rec.id, { state: st, ...extra, ...(kept ? {} : { notKept: true }) })
    }
    try {
      const before = !got && (rec.via === 'bytes' || rec.draft.shot) ? await keptFile(rec) : null
      if (before && rec.via === 'bytes') file = before
      const st = await state(conn)
      if (st.state === 'refused' || st.state === 'no-token') return await finish('failed', { message: st.state === 'refused' ? S.refused : S.noToken, conn: st.state })
      if (!got && !before && rec.via === 'bytes') {
        report(M.progress, rec.id, { state: 'fetching' })
        file = await bytes(rec)
        if (!file && !rec.urls?.length) return finish('failed', { message: 'Couldn\'t get the file' })
      }
      if (st.state === 'off') return hold(rec, conn, file, 'off', finish)
      const curio = client(conn)
      const busyNote = () => report(M.progress, rec.id, { opening: true })
      const library = rec.dest.library
      const extra = {}
      // a computer that may be away is asked something small first, so nothing is said of a save that goes on waiting, and no large file goes halfway in vain
      if (got?.why === 'away' || file?.blob.size > MAX_BYTES) await whileBusy(() => curio.tagGroup.list({ library }), { onBusy: busyNote })
      if (rec.dest.folderPaths?.length) {
        const folders = await whileBusy(() => curio.folder.list({ library }), { onBusy: busyNote })
        let { ids, missing } = resolvePaths(rec.dest.folderPaths, folders)
        if (missing.length && rec.makeFolders) {
          for (const path of missing) ids.push(await makePath(curio, library, path, folders))
          missing = []
        }
        if (missing.length) return finish('failed', { message: S.folderMissing(missing[0]), needsPanel: true })
        rec = { ...rec, dest: { ...rec.dest, folders: [...new Set([...ids, ...rec.dest.folders])], folderPaths: undefined } }
        extra.folders = rec.dest.folders
      }
      if (rec.draft.fields && Object.keys(rec.draft.fields).length) {
        const defined = await whileBusy(() => curio.field.list({ library }), { onBusy: busyNote })
        const { kept, dropped } = keepFields(rec.draft.fields, defined)
        rec = { ...rec, draft: { ...rec.draft, fields: kept } }
        if (dropped.length) extra.dropped = dropped
      }
      report(M.progress, rec.id, { state: 'sending' })
      let sent = null
      if (file && file.blob.size <= MAX_BYTES) sent = { data: await dataUrl(file.blob), name: file.name }
      else if (file) {
        let last = -1
        const progress = (part) => {
          const percent = Math.floor(part * 100)
          if (percent >= last + 5) report(M.progress, rec.id, { percent: (last = percent) })
        }
        try {
          sent = { upload: await whileBusy(() => upload(conn, file.blob, file.name, progress), { onBusy: busyNote }), name: file.name }
        } catch (e) {
          // nothing was added when an upload breaks off
          return finish('failed', { message: e && e.message ? e.message : String(e), ...extra })
        }
      }
      // a Curio that restarted since the first call forgot its requestId, so the bytes decide
      const onDuplicate = rec.called ? 'skip' : undefined
      // read now, never kept: they go in this call only
      const targetUrl = rec.urls?.[0] || rec.draft.src
      const download = sent || rec.mode === 'link' ? {} : { referer: refererFor(targetUrl, rec.draft.pageUrl, rec.draft.referer, C), userAgent: navigator.userAgent, ...(await cookiesFor(rec)) }
      // a Curio without the cookie jar refuses the whole call for it, and takes the header alone
      if (download.cookieJar && !(await takes(curio, conn, st.info?.version, 'item.add.fromUrls', 'cookieJar').catch(() => false))) delete download.cookieJar
      const shot = rec.mode === 'link' && rec.draft.shot ? shots.get(rec.draft.shot) : null
      const baseCall = callFor(rec, sent, { ...download, onDuplicate })
      // Send the link's thumbnail inline when Curio accepts it so Curio stores it atomically without fetching a background link preview.
      const inlineThumb = !!shot && (await takes(curio, conn, st.info?.version, baseCall.op, 'thumbnail').catch(() => false))
      const { op, params } = inlineThumb ? callFor(rec, sent, { ...download, onDuplicate, thumbnail: await dataUrl(shot) }) : baseCall
      let answer
      try {
        answer = await whileBusy(() => curio.call(op, params), { onBusy: busyNote })
      } catch (e) {
        // the call left and nothing came back: it may have been added, so it is sent again, and Curio answers the repeat with what the first did
        if (e && (e.code === 'network' || e.code === 'unreachable')) return hold({ ...rec, called: true }, conn, file, e.code === 'network' ? 'unknown' : 'away', finish)
        return finish('failed', { message: e && e.message ? e.message : String(e), ...extra })
      }
      const o = outcome(answer, !!rec.called)
      // Fallback for older Curio builds that don't accept `thumbnail` on add calls yet.
      if (shot && !inlineThumb && o.ids?.length && !o.existing) await curio.item.setThumbnail({ library, ids: o.ids, data: await dataUrl(shot) }).catch((e) => console.error(e))
      await finish(o.state, { ...o, via: op, ...extra })
    } catch (e) {
      if (e && e.code === 'unreachable') {
        if (got?.why !== 'away' || !got.stored) return hold(rec, conn, file, 'away', finish)
        // kept already, with its bytes
        held.set(rec.id, { ...got, conn: latestConn || conn, next: Date.now() + AWAY_MS })
        watch()
        return
      }
      await finish('failed', { message: e && e.message ? e.message : String(e) })
    }
  }

  /** Accepts a content script's `bytes:<captureId>` port for bytes only the page can read. */
  function onConnect(port) {
    if (!port.name.startsWith(BYTES_PORT)) return
    const w = waiting.get(port.name.slice(BYTES_PORT.length))
    if (!w || port.sender?.tab?.id !== w.tabId) return port.disconnect()
    const parts = []
    let type = ''
    let total = 0
    let done = false
    const close = () => {
      parts.length = 0
      done = true
      try {
        port.disconnect()
      } catch {}
    }
    port.onMessage.addListener((m) => {
      if (done) return
      if (m.t === 'meta') {
        type = String(m.type || '')
        if (Number(m.size) > MAX_UPLOAD) {
          close()
          w.no(new TooLarge(Number(m.size)))
        }
      } else if (m.t === 'chunk' && typeof m.data === 'string') {
        const chunk = bytesOf(m.data)
        total += chunk.byteLength
        if (total > MAX_UPLOAD) {
          close()
          w.no(new TooLarge(total))
          return
        }
        parts.push(chunk)
      } else if (m.t === 'end') {
        const blob = new Blob(parts, { type })
        close()
        w.ok({ blob, type })
      } else if (m.t === 'error') {
        close()
        w.no(new Error(String(m.message || 'The page couldn\'t read it')))
      }
    })
    port.onDisconnect.addListener(() => {
      if (done) return
      parts.length = 0
      done = true
      w.no(new Error('Page closed'))
    })
  }

  /**
   * Handles a sender message from the worker or panel.
   * Returns `{ handled: false }` if not a sender message (or an unknown shot id), or `{ handled: true, promise?, value? }`.
   */
  function handleMessage(msg) {
    if (!msg) return { handled: false }
    lastUse = Date.now()
    if (msg.type === M.shot) return { handled: true, promise: keepShot(msg).then(() => true, (e) => (console.error(e), false)) }
    if (msg.type === M.shotData) {
      const blob = shots.get(String(msg.id))
      if (!blob) return { handled: false }
      return { handled: true, promise: dataUrl(blob).catch(() => null) }
    }
    if (msg.type === M.send) {
      track(run(msg.capture, msg.conn))
      return { handled: true }
    }
    if (msg.type === M.resume) return { handled: true, promise: restore(msg.conn).then(() => true, () => false) }
    if (msg.type === M.connChanged && msg.conn) {
      latestConn = msg.conn
      for (const h of held.values()) h.conn = msg.conn
      if (held.size) watch()
      return { handled: true }
    }
    if (msg.type === M.queueDrop) {
      held.delete(String(msg.id))
      onActivity?.()
      return { handled: true }
    }
    if (msg.type === M.launch) {
      latestConn = msg.conn
      for (const h of held.values()) Object.assign(h, { conn: msg.conn, next: 0 })
      watch(msg.conn)
      return { handled: true }
    }
    if (msg.type === M.held) return { handled: true, value: [...held.keys(), ...resuming] }
    return { handled: false }
  }

  /** Whether anything is under way or waiting, and when the last screenshot was kept (0 for none). */
  const activity = () => ({ working: !!(busy || held.size || resuming.size || waiting.size || watching), lastShot })

  return { handleMessage, onConnect, activity }
}
