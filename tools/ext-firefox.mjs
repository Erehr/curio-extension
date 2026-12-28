// End-to-end verification of the Firefox MV3 build in real Firefox via WebDriver BiDi.
// Serves test/pages + a lightweight Curio API double on loopback (no desktop Curio required) and verifies:
// extension install, options/popup/sidebar/floating-panel UI, pairing origin, URL & browser-download captures,
// DNR Referer injection (/hotlink.png), cookies (/gated.png), in-page SVG/canvas/blob bytes over runtime.connect,
// iframe frameId preservation, visible-tab screenshots, the event page kept through 30 s idle stops, and offline IndexedDB queue recovery.
// Usage: node tools/ext-firefox.mjs [--show] [--firefox <path>]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PAGES = path.join(ROOT, 'test', 'pages')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))
const EXT_DIR = path.join(ROOT, 'target', `send-to-curio-firefox-${manifest.version}`)
const PROFILE = path.join(ROOT, 'target', 'firefox-test-profile')
const EXT_UUID = '11111111-2222-4333-8444-555555555555'
const EXT_ORIGIN = `moz-extension://${EXT_UUID}`
const BIDI_PORT = 9229
const MARIONETTE_PORT = 2829
const WEB_PORT = 8793
const CURIO_PORT = 41793

const argv = process.argv.slice(2)
const show = argv.includes('--show')
const shotsIdx = argv.indexOf('--shots')
const shotsDir = shotsIdx >= 0 ? path.resolve(argv[shotsIdx + 1]) : null
const fxIdx = argv.indexOf('--firefox')
const FIREFOX = fxIdx >= 0 ? argv[fxIdx + 1] : process.env.FIREFOX_BIN || (process.platform === 'win32' ? 'C:/Program Files/Mozilla Firefox/firefox.exe' : 'firefox')

if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) {
  console.error(`Missing Firefox build at ${path.relative(ROOT, EXT_DIR)}. Run "npm run pack:firefox" first.`)
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const v = await fn()
      if (v) return v
    } catch {}
    await sleep(step)
  }
  return null
}

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (!ok && detail ? `  [${String(detail).slice(0, 350)}]` : ''))
}

// ---- Fixture web server ----

function crc32(buf) {
  let crc = 0xffffffff
  for (const b of buf) {
    let c = (crc ^ b) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function png(w, h, hex, k = '') {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const row = Buffer.alloc(1 + w * 3)
  for (let x = 0; x < w; x++) row.set([r, g, b], 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  const text = k ? [chunk('tEXt', Buffer.from('k\0' + k))] : []
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...text, chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
function wav() {
  const n = 800
  const b = Buffer.alloc(44 + n)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(8000, 28)
  b.writeUInt16LE(1, 32)
  b.writeUInt16LE(8, 34)
  b.write('data', 36)
  b.writeUInt32LE(n, 40)
  b.fill(128, 44)
  return b
}

const webRequests = []
function startWeb() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    webRequests.push({ path: url.pathname + url.search, referer: req.headers.referer || '', cookie: req.headers.cookie || '' })
    const send = (status, type, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers })
      res.end(body)
    }
    if (url.pathname === '/png') return send(200, 'image/png', png(Number(url.searchParams.get('w')) || 10, Number(url.searchParams.get('h')) || 10, url.searchParams.get('c') || '808080', url.searchParams.get('k') || ''))
    if (url.pathname === '/tone.wav') return send(200, 'audio/wav', wav())
    if (url.pathname === '/gated.png') return /fx_session=1/.test(req.headers.cookie || '') ? send(200, 'image/png', png(40, 40, 'aa7700')) : send(403, 'text/plain', 'sign in first')
    if (url.pathname === '/hotlink.png') return String(req.headers.referer || '').startsWith(`http://${req.headers.host}/`) ? send(200, 'image/png', png(44, 44, '0077aa')) : send(403, 'text/plain', 'no hotlinking')
    const file = path.join(PAGES, path.basename(url.pathname === '/' ? 'media.html' : url.pathname))
    if (!file.startsWith(PAGES) || !fs.existsSync(file)) return send(404, 'text/plain', 'none')
    const headers = path.basename(file) === 'signed.html' ? { 'Set-Cookie': 'fx_session=1; SameSite=Lax; Path=/' } : {}
    send(200, file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', fs.readFileSync(file), headers)
  })
  return new Promise((ok) => server.listen(WEB_PORT, '127.0.0.1', () => ok(server)))
}

// ---- Curio API double (exact protocol of Curio's HTTP API, togglable offline for queue test) ----

const curioState = {
  online: true,
  // ms each add waits before answering, for the event page's idle stop
  delay: 0,
  token: 'curio_fx_test_token',
  pairings: [],
  adds: [],
}

function startCurioDouble() {
  let seq = 0
  const server = http.createServer(async (req, res) => {
    if (!curioState.online) return req.socket.destroy()
    const origin = req.headers.origin || ''
    const cors = {
      'Access-Control-Allow-Origin': origin || '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Content-Type': 'application/json',
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      return res.end()
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    const url = new URL(req.url, `http://127.0.0.1:${CURIO_PORT}`)
    const json = (status, data) => {
      res.writeHead(status, cors)
      res.end(JSON.stringify(data))
    }
    if (url.pathname === '/api/v1/ping') return json(200, { name: 'Curio', version: '1.1.0-test' })
    if (url.pathname === '/api/v1/pair') {
      curioState.pairings.push({ origin, body })
      return json(200, { token: curioState.token, libraries: ['lib-fx'] })
    }
    if (req.headers.authorization !== 'Bearer ' + curioState.token) return json(401, { error: { code: 'unauthorized', message: 'Bad token' } })
    if (url.pathname === '/api/v1/app/info') return json(200, { name: 'Curio', version: '1.1.0-test' })
    if (url.pathname === '/api/v1/app/operations') {
      return json(200, [
        { name: 'item.add.fromUrls', params: { properties: { cookieJar: {}, thumbnail: {}, alternates: {}, referer: {}, cookies: {} } } },
        { name: 'item.add.fromBytes', params: { properties: { data: {}, upload: {}, name: {} } } },
        { name: 'item.add.bookmark', params: { properties: { url: {}, thumbnail: {} } } },
        { name: 'folder.create', params: { properties: { library: {}, name: {} } } },
      ])
    }
    if (url.pathname === '/api/v1/app/theme') return json(200, { dark: false, tokens: { accent: '#3b9160' } })
    if (url.pathname === '/api/v1/library/list') return json(200, [{ id: 'lib-fx', name: 'Firefox Test', state: 'open', color: '#3b9160' }])
    if (url.pathname === '/api/v1/folder/list') return json(200, [{ id: 10, name: 'Fixtures', parentId: null, icon: 'folder' }])
    if (url.pathname === '/api/v1/tag/list') return json(200, [{ name: 'firefox', count: 1 }])
    if (url.pathname === '/api/v1/tagGroup/list') return json(200, [])
    if (url.pathname === '/api/v1/field/list') return json(200, [])
    if (url.pathname === '/api/v1/events') {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.write(': ok\n\n')
      return
    }
    if (url.pathname === '/api/v1/item/add/fromUrls' || url.pathname === '/api/v1/item/add/fromBytes' || url.pathname === '/api/v1/item/add/bookmark') {
      if (curioState.delay) await new Promise((r) => setTimeout(r, curioState.delay))
      const id = 'item-' + (++seq)
      curioState.adds.push({ op: url.pathname.replace('/api/v1/', '').replace(/\//g, '.'), params: body, id })
      return json(200, { success: true, ids: [id], errors: [] })
    }
    json(404, { error: { code: 'not_found', message: url.pathname } })
  })
  return new Promise((ok) => server.listen(CURIO_PORT, '127.0.0.1', () => ok(server)))
}

// ---- Minimal Marionette client (only to open moz-extension:// tabs via chrome context in Firefox 156+) ----

class Marionette {
  constructor(socket) {
    this.socket = socket
    this.buf = Buffer.alloc(0)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((ok) => (this.onGreet = ok))
    socket.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk])
      for (;;) {
        const colon = this.buf.indexOf(0x3a)
        if (colon < 0) break
        const len = Number(this.buf.subarray(0, colon).toString('ascii'))
        if (!Number.isFinite(len) || this.buf.length < colon + 1 + len) break
        const payload = JSON.parse(this.buf.subarray(colon + 1, colon + 1 + len).toString('utf8'))
        this.buf = this.buf.subarray(colon + 1 + len)
        if (!Array.isArray(payload)) {
          this.onGreet?.(payload)
          this.onGreet = null
        } else if (payload[0] === 1 && this.pending.has(payload[1])) {
          const { ok, no } = this.pending.get(payload[1])
          this.pending.delete(payload[1])
          payload[2] ? no(new Error(payload[2].message || JSON.stringify(payload[2]))) : ok(payload[3])
        }
      }
    })
  }
  send(cmd, params = {}) {
    const id = ++this.id
    const body = Buffer.from(JSON.stringify([0, id, cmd, params]), 'utf8')
    this.socket.write(`${body.length}:`)
    this.socket.write(body)
    return new Promise((ok, no) => this.pending.set(id, { ok, no }))
  }
  close() {
    try { this.socket.destroy() } catch {}
  }
}

async function connectMarionette(port) {
  const sock = await until(
    () =>
      new Promise((ok, no) => {
        const s = net.connect(port, '127.0.0.1')
        s.once('connect', () => ok(s))
        s.once('error', no)
      }),
    15000,
    200,
  )
  if (!sock) throw new Error('Marionette did not start')
  const m = new Marionette(sock)
  await m.ready
  const session = await m.send('WebDriver:NewSession', { webSocketUrl: true })
  await m.send('Marionette:SetContext', { value: 'chrome' })
  return { marionette: m, session }
}

// ---- WebDriver BiDi client ----

function unwrapBidi(v) {
  if (!v || typeof v !== 'object') return v
  if (v.type === 'undefined' || v.type === 'null') return v.type === 'null' ? null : undefined
  if (v.type === 'boolean' || v.type === 'number' || v.type === 'string') return v.value
  if (v.type === 'array') return (v.value || []).map(unwrapBidi)
  if (v.type === 'object') return Object.fromEntries((v.value || []).map(([k, val]) => [typeof k === 'string' ? k : unwrapBidi(k), unwrapBidi(val)]))
  return v.value
}

class BiDi {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.errors = []
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.type === 'event' && m.method === 'log.entryAdded') {
        const p = m.params
        if (p.level === 'error') {
          const text = p.text || ''
          const url = p.stackTrace?.callFrames?.[0]?.url || ''
          if (url.startsWith(EXT_ORIGIN) || text.includes(EXT_ORIGIN)) this.errors.push(`${text} (${url})`)
        }
      }
      if (m.id && this.pending.has(m.id)) {
        const { ok, no, timer } = this.pending.get(m.id)
        clearTimeout(timer)
        this.pending.delete(m.id)
        m.type === 'error' ? no(new Error(`${m.error}: ${m.message}`)) : ok(m.result)
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((ok, no) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        no(new Error(`BiDi timeout: ${method}`))
      }, 30000)
      this.pending.set(id, { ok, no, timer })
    })
  }
  async eval(context, expression) {
    const r = await this.send('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none' })
    if (r.type === 'exception') throw new Error(r.exceptionDetails?.text || 'script exception')
    return unwrapBidi(r.result)
  }
  async openExtensionTab(marionette, relPath) {
    const url = `${EXT_ORIGIN}/${relPath}`
    const before = new Set((await this.send('browsingContext.getTree')).contexts.map((c) => c.context))
    await marionette.send('WebDriver:ExecuteScript', {
      script: 'gBrowser.selectedTab = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });',
      args: [url],
    })
    const ctx = await until(async () => {
      const { contexts } = await this.send('browsingContext.getTree')
      const hit = contexts.find((c) => !before.has(c.context) && c.url === url)
      if (!hit) return null
      const ready = await this.eval(hit.context, `document.readyState === 'complete'`).catch(() => false)
      return ready ? hit.context : null
    }, 10000, 100)
    if (!ctx) throw new Error(`Extension tab did not load: ${url}`)
    return ctx
  }
  async openTab(url) {
    const { context } = await this.send('browsingContext.create', { type: 'tab' })
    await this.send('browsingContext.navigate', { context, url, wait: 'complete' })
    return context
  }
  async closeTab(context) {
    await this.send('browsingContext.close', { context }).catch(() => {})
  }
  async screenshot(context, name) {
    if (!shotsDir) return
    fs.mkdirSync(shotsDir, { recursive: true })
    const { data } = await this.send('browsingContext.captureScreenshot', { context })
    fs.writeFileSync(path.join(shotsDir, name + '.png'), Buffer.from(data, 'base64'))
  }
}

async function run() {
  const web = await startWeb()
  const curio = await startCurioDouble()
  fs.rmSync(PROFILE, { recursive: true, force: true })
  fs.mkdirSync(PROFILE, { recursive: true })
  fs.writeFileSync(
    path.join(PROFILE, 'user.js'),
    [
      'user_pref("xpinstall.signatures.required", false);',
      `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ 'send-to-curio@curio.app': EXT_UUID }))});`,
      `user_pref("marionette.port", ${MARIONETTE_PORT});`,
      'user_pref("remote.active-protocols", 1);',
      'user_pref("browser.shell.checkDefaultBrowser", false);',
      'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
      'user_pref("datareporting.policy.firstRunURL", "");',
    ].join('\n') + '\n',
  )

  const argvFx = ['-no-remote', '-profile', PROFILE, '-marionette', `--remote-debugging-port=${BIDI_PORT}`]
  if (!show) argvFx.unshift('-headless')
  const fx = spawn(FIREFOX, argvFx, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } })
  const fxStderr = []
  fx.stderr.on('data', (d) => fxStderr.push(d.toString()))

  let bidi
  let marionette
  try {
    const conn = await connectMarionette(MARIONETTE_PORT)
    marionette = conn.marionette
    const { capabilities } = conn.session
    console.log(`Firefox ${capabilities.browserVersion} (${capabilities.platformName})`)
    const wsUrl = capabilities.webSocketUrl || `ws://127.0.0.1:${BIDI_PORT}/session/${conn.session.sessionId}`
    const ws = await new Promise((ok, no) => {
      const s = new WebSocket(wsUrl)
      s.onopen = () => ok(s)
      s.onerror = () => no(new Error('BiDi WebSocket failed: ' + wsUrl))
    })
    bidi = new BiDi(ws)
    await bidi.send('session.subscribe', { events: ['log.entryAdded'] })

    const installed = await bidi.send('webExtension.install', { extensionData: { type: 'path', path: EXT_DIR } })
    check('Firefox installs the MV3 extension cleanly', installed?.extension === 'send-to-curio@curio.app', JSON.stringify(installed))

    // 1. Options page + Firefox API surface + pairing origin
    const opts = await bidi.openExtensionTab(marionette, 'options/options.html')
    await sleep(400)
    const env = await bidi.eval(opts, `({
      id: chrome.runtime.id,
      hasOffscreen: !!chrome.offscreen,
      hasSidebar: !!globalThis.browser?.sidebarAction?.open && !!globalThis.browser?.sidebarAction?.isOpen,
      hasOpenShortcuts: typeof globalThis.browser?.commands?.openShortcutSettings === 'function',
      hasAlarms: !!chrome.alarms?.create,
      hasDnr: !!chrome.declarativeNetRequest?.updateSessionRules,
      hasSession: !!chrome.storage?.session?.get,
      title: document.title,
    })`)
    check('Firefox environment capabilities match MV3 expectations', env.id === 'send-to-curio@curio.app' && !env.hasOffscreen && env.hasSidebar && env.hasOpenShortcuts && env.hasAlarms && env.hasDnr && env.hasSession, JSON.stringify(env))

    // Test pairing sends moz-extension://<uuid> origin and "Send to Curio (Firefox)" name
    const paired = await bidi.eval(opts, `import('../lib/pairing.js').then((p) => p.pair(${CURIO_PORT}, '4242'))`)
    check('Pairing uses moz-extension://<uuid> origin and names Firefox', paired?.token === curioState.token && curioState.pairings[0]?.origin === EXT_ORIGIN && curioState.pairings[0]?.body?.name === 'Send to Curio (Firefox)', JSON.stringify({ paired, req: curioState.pairings[0] }))

    // Configure connection, destination, cookies, loopbackPort
    const dest = { last: { library: 'lib-fx', folders: [10], tags: ['fx-e2e'] }, recents: [], perLibrary: {}, perSite: {}, aliases: {}, recentTags: [], rules: [] }
    await bidi.eval(opts, `chrome.storage.local.set({
      conn: { port: ${CURIO_PORT}, token: ${JSON.stringify(curioState.token)} },
      settings: { v: 1, off: [], minSize: 24, eagle: true, makeFolders: false, keepTags: false, cookies: true, browserDownload: false, loopbackPort: ${WEB_PORT} },
      dest: ${JSON.stringify(dest)},
    })`)
    await bidi.send('browsingContext.reload', { context: opts, wait: 'complete' })
    await sleep(500)
    const connText = await bidi.eval(opts, `document.getElementById('connStatus').textContent`)
    check('Options page connects to Curio and shows version', connText.includes('Connected to Curio 1.1.0-test'), connText)
    await bidi.screenshot(opts, 'firefox-options')

    // 2. Popup page shows "Open sidebar"
    const pop = await bidi.openExtensionTab(marionette, 'popup/popup.html')
    await sleep(400)
    const popupButtons = await bidi.eval(pop, `[...document.querySelectorAll('button.item .label')].map((e) => e.textContent)`)
    check('Popup renders Firefox "Open sidebar" entry', popupButtons.includes('Open sidebar') && popupButtons.includes('Save page as link'), JSON.stringify(popupButtons))
    await bidi.screenshot(pop, 'firefox-popup')
    await bidi.closeTab(pop)

    // 3. Sidebar panel page (?side=1) loads libraries and renders drop card
    const side = await bidi.openExtensionTab(marionette, 'panel/panel.html?side=1')
    const sideReady = await until(() => bidi.eval(side, `document.documentElement.dataset.view === 'drops' && !!document.querySelector('#dropFolders [data-id="10"]')`), 10000)
    check('Sidebar panel loads library and renders folder drop targets', !!sideReady)
    await bidi.screenshot(side, 'firefox-sidebar')
    await bidi.closeTab(side)

    const waitCapture = async (beforeCount, predicate = (r) => ['added', 'queued', 'failed'].includes(r.state)) => {
      return until(async () => {
        const all = await bidi.eval(opts, `chrome.storage.session.get(null)`)
        const caps = Object.entries(all)
          .filter(([k]) => k.startsWith('capture:'))
          .map(([, v]) => v)
          .sort((a, b) => a.at - b.at)
        const rec = caps[beforeCount]
        return rec && predicate(rec) ? rec : null
      }, 15000, 150)
    }
    const captureCount = () => bidi.eval(opts, `chrome.storage.session.get(null).then((a) => Object.keys(a).filter((k) => k.startsWith('capture:')).length)`)

    // 4. Standard URL capture on media.html (via: 'url')
    const mediaUrl = `http://127.0.0.1:${WEB_PORT}/media.html`
    const mediaTab = await bidi.openTab(mediaUrl)
    await sleep(500)
    const mediaTabId = await bidi.eval(opts, `chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === ${JSON.stringify(mediaUrl)})?.id)`)
    check('Content script injects on http:// page in Firefox', typeof mediaTabId === 'number')

    let n = await captureCount()
    const plainInfo = await bidi.eval(mediaTab, `fixture.menuInfo('plain')`)
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${mediaTabId}, info: ${JSON.stringify(plainInfo)}, ask: false })`)
    const plainRec = await waitCapture(n)
    const plainAdd = curioState.adds.find((a) => a.params.requestId === plainRec?.id)
    check('Standard image capture routes via URL with Referer and User-Agent', plainRec?.state === 'added' && plainAdd?.op === 'item.add.fromUrls' && plainAdd.params.referer === `http://127.0.0.1:${WEB_PORT}/` && /Firefox/.test(plainAdd.params.userAgent), JSON.stringify({ state: plainRec?.state, add: plainAdd?.params }))

    // the panel's name field: a title and pasted text are fitted to a file name, refused characters aren't typed
    await bidi.eval(opts, `chrome.storage.session.get('capture:${plainRec.id}').then((s) => { s['capture:${plainRec.id}'].draft.title = 'Studio/tool: A "fast" one?'; return chrome.storage.session.set(s) })`)
    const form = await bidi.openExtensionTab(marionette, `panel/panel.html?capture=${plainRec.id}`)
    const nameIs = () => bidi.eval(form, `document.getElementById('name').value + '|' + document.getElementById('nameTip').hidden`)
    const keys = (actions) => bidi.send('input.performActions', { context: form, actions: [{ type: 'key', id: 'keys', actions }] })
    const press = (text) => keys([...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]))
    const ctrl = (value) => keys([{ type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value }, { type: 'keyUp', value }, { type: 'keyUp', value: '\uE009' }])
    await until(async () => !(await nameIs()).startsWith('|'), 10000)
    check('Name: a title loses what a file name can\'t have', (await nameIs()) === 'Studio-tool- A -fast- one-|true', await nameIs())
    await bidi.eval(form, `document.getElementById('name').select()`)
    await press('a/b:')
    check('Name: refused characters aren\'t typed, and the note shows', (await nameIs()) === 'ab|false', await nameIs())
    // a headless Firefox has a clipboard of its own
    if (!show) {
      await bidi.eval(form, `(() => { const n = document.getElementById('notes'); n.value = 'one/two: three'; n.focus(); n.select() })()`)
      await ctrl('c')
      await bidi.eval(form, `document.getElementById('name').select()`)
      await ctrl('v')
      check('Name: pasted text is fitted', (await nameIs()) === 'one-two- three|false', await nameIs())
      await ctrl('z')
      check('Name: undo takes the pasted text back', (await nameIs()).startsWith('ab|'), await nameIs())
    }
    const picked = () => bidi.eval(form, `[...new Set([...document.querySelectorAll('#folders .p-row.on')].map((r) => r.dataset.all ? 'All' : r.querySelector('.name').textContent))].join()`)
    const firstFolder = await bidi.eval(form, `document.querySelector('#folders .p-row[data-id] .name').textContent`)
    await bidi.eval(form, `document.getElementById('folderFilter').focus()`)
    await press(firstFolder.slice(0, 4))
    check('Folders: typing chooses the first match', (await picked()) === firstFolder, `${firstFolder}: ${await picked()}`)
    await press('\uE00C')
    await bidi.eval(form, `document.querySelector('#folders .p-row[data-all]').click()`)
    await press('\uE015')
    check('Folders: Down goes from All to the first folder', (await picked()) === firstFolder, `${firstFolder}: ${await picked()}`)
    await bidi.closeTab(form)

    // 5. In-page SVG + Canvas + Blob bytes over runtime.connect ('bytes:' port -> Firefox in-process sender)
    for (const caseName of ['svg', 'canvas', 'blob']) {
      const p = await bidi.eval(mediaTab, `fixture.locate(${JSON.stringify(caseName)})`)
      await bidi.send('input.performActions', {
        context: mediaTab,
        actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(p.x), y: Math.round(p.y) }, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }] }],
      })
      await sleep(150)
      n = await captureCount()
      const info = await bidi.eval(mediaTab, `fixture.menuInfo(${JSON.stringify(caseName)})`)
      await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${mediaTabId}, info: ${JSON.stringify(info)}, ask: false })`)
      const rec = await waitCapture(n)
      const add = curioState.adds.find((a) => a.params.requestId === rec?.id)
      check(`In-page ${caseName} streams bytes over runtime.connect to Firefox sender`, rec?.state === 'added' && add?.op === 'item.add.fromBytes' && typeof add.params.data === 'string' && add.params.data.startsWith('data:'), JSON.stringify({ state: rec?.state, msg: rec?.message, op: add?.op }))
    }

    // 6. In-page floating panel (?frame=1) — verifies location.ancestorOrigins and Firefox content-script postMessage fixes
    n = await captureCount()
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${mediaTabId}, info: ${JSON.stringify(plainInfo)}, ask: true })`)
    const askRec = await waitCapture(n, (r) => r.state === 'new')
    const panelOpen = await until(async () => {
      const tree = await bidi.send('browsingContext.getTree', { root: mediaTab })
      const child = (tree.contexts[0].children || []).find((c) => c.url.includes('/panel/panel.html?frame=1'))
      if (!child) return null
      const ready = await bidi.eval(child.context, `document.documentElement.dataset.view === 'form' && !document.getElementById('card').hidden && !document.getElementById('send').disabled`).catch(() => false)
      return ready ? child.context : null
    }, 8000)
    check('In-page floating panel opens and grants inside Firefox page', !!askRec && !!panelOpen)
    if (panelOpen) {
      await bidi.screenshot(mediaTab, 'firefox-floating-panel')
      await bidi.eval(panelOpen, `document.getElementById('cancel').click()`)
      await sleep(300)
    }

    // 7. Visible-tab screenshot (captureVisibleTab + localSender keepShot + M.shotData)
    n = await captureCount()
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'command.run', name: 'capture-visible', tabId: ${mediaTabId} })`)
    const shotRec = await waitCapture(n, (r) => r.state === 'new')
    const shotData = shotRec?.draft?.shot ? await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'shot.data', id: ${JSON.stringify(shotRec.draft.shot)} })`) : null
    check('Visible-tab screenshot captures and serves shot.data from Firefox event page', !!shotRec?.draft?.shot && typeof shotData === 'string' && shotData.startsWith('data:image/png;base64,'), JSON.stringify({ shot: shotRec?.draft?.shot, prefix: shotData?.slice?.(0, 40) }))
    await bidi.closeTab(mediaTab)

    // 8. Signed page: Cookie forwarding + Browser-side DNR Referer injection (/hotlink.png)
    const signedUrl = `http://127.0.0.1:${WEB_PORT}/signed.html`
    const signedTab = await bidi.openTab(signedUrl)
    await sleep(500)
    const signedTabId = await bidi.eval(opts, `chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === ${JSON.stringify(signedUrl)})?.id)`)

    // 8a. Cookie forwarding on via: 'url'
    n = await captureCount()
    const cookieInfo = await bidi.eval(signedTab, `fixture.menuInfo('cookie')`)
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${signedTabId}, info: ${JSON.stringify(cookieInfo)}, ask: false })`)
    const cookieRec = await waitCapture(n)
    const cookieAdd = curioState.adds.find((a) => a.params.requestId === cookieRec?.id)
    check('Firefox cookies.getAll forwards session cookie and cookieJar', cookieRec?.state === 'added' && /fx_session=1/.test(cookieAdd?.params?.cookies || '') && Array.isArray(cookieAdd?.params?.cookieJar) && cookieAdd.params.cookieJar.some((c) => c.name === 'fx_session'), JSON.stringify({ cookies: cookieAdd?.params?.cookies, jar: cookieAdd?.params?.cookieJar }))

    // 8b. DNR Referer injection on browser-side download (browserDownload: true -> /hotlink.png)
    await bidi.eval(opts, `chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, browserDownload: true } }))`)
    await sleep(200)
    const reqBefore = webRequests.length
    n = await captureCount()
    const hotlinkInfo = await bidi.eval(signedTab, `fixture.menuInfo('referer')`)
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${signedTabId}, info: ${JSON.stringify(hotlinkInfo)}, ask: false })`)
    const hotlinkRec = await waitCapture(n)
    const hotlinkAdd = curioState.adds.find((a) => a.params.requestId === hotlinkRec?.id)
    const hotlinkReq = webRequests.slice(reqBefore).find((r) => r.path === '/hotlink.png')
    const remainingRules = await bidi.eval(opts, `chrome.declarativeNetRequest.getSessionRules()`)
    check(
      'Firefox DNR session rule injects Referer on browser fetch and cleans up after',
      hotlinkRec?.state === 'added' && hotlinkAdd?.op === 'item.add.fromBytes' && hotlinkReq?.referer === `http://127.0.0.1:${WEB_PORT}/` && remainingRules.length === 0,
      JSON.stringify({ state: hotlinkRec?.state, msg: hotlinkRec?.message, op: hotlinkAdd?.op, req: hotlinkReq, rules: remainingRules }),
    )
    await bidi.eval(opts, `chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, browserDownload: false } }))`)
    await bidi.closeTab(signedTab)

    // 9. Iframe capture preserves non-zero frameId
    const framesUrl = `http://127.0.0.1:${WEB_PORT}/frames.html`
    const framesTab = await bidi.openTab(framesUrl)
    await sleep(500)
    const framesTabId = await bidi.eval(opts, `chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === ${JSON.stringify(framesUrl)})?.id)`)
    const tree = await bidi.send('browsingContext.getTree', { root: framesTab })
    const innerCtx = tree.contexts[0].children?.[0]?.context
    check('Iframe fixture loaded child context', !!innerCtx)
    if (innerCtx) {
      const frames = await bidi.eval(opts, `chrome.scripting.executeScript({ target: { tabId: ${framesTabId}, allFrames: true }, func: () => location.pathname }).then((rs) => rs.map((r) => ({ frameId: r.frameId, path: r.result })))`)
      const innerFrame = frames.find((f) => f.path === '/frame-inner.html')
      n = await captureCount()
      const innerInfo = { mediaType: 'image', srcUrl: `http://127.0.0.1:${WEB_PORT}/png?w=80&h=80&c=ff0088&k=iframe`, pageUrl: framesUrl, frameUrl: `http://127.0.0.1:${WEB_PORT}/frame-inner.html`, frameId: innerFrame?.frameId }
      await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${framesTabId}, info: ${JSON.stringify(innerInfo)}, ask: false })`)
      const frameRec = await waitCapture(n)
      check('Iframe capture keeps non-zero frameId in Firefox', frameRec?.state === 'added' && frameRec.frameId === innerFrame?.frameId && frameRec.frameId !== 0, JSON.stringify({ got: frameRec?.frameId, want: innerFrame?.frameId, state: frameRec?.state }))
    }
    await bidi.closeTab(framesTab)

    // 10. Firefox ends an event page after 30 s without extension events; the keep-alive alarm holds it while a screenshot is kept and while a send waits on Curio
    const idleTab = await bidi.openTab(mediaUrl)
    await sleep(400)
    const idleTabId = await bidi.eval(opts, `chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === ${JSON.stringify(mediaUrl)})?.id)`)
    n = await captureCount()
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'command.run', name: 'capture-visible', tabId: ${idleTabId} })`)
    const keptShot = await waitCapture(n, (r) => r.state === 'new')
    // nothing reaches the event page for longer than its idle limit
    await sleep(40000)
    const keptData = keptShot?.draft?.shot ? await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'shot.data', id: ${JSON.stringify(keptShot.draft.shot)} }).then((d) => typeof d === 'string' && d.startsWith('data:image/'))`) : false
    check('A screenshot outlasts 40 s of idle event page', keptData === true, JSON.stringify({ shot: keptShot?.draft?.shot, keptData }))
    curioState.delay = 40000
    n = await captureCount()
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${idleTabId}, info: ${JSON.stringify(plainInfo)}, ask: false })`)
    await sleep(42000)
    const slowRec = await waitCapture(n, (r) => r.state === 'added')
    check('A send Curio answers after 40 s still settles', slowRec?.state === 'added', JSON.stringify({ state: (await bidi.eval(opts, `chrome.storage.session.get(null)`).then((a) => Object.values(a).filter((v) => v?.id).sort((a, b) => a.at - b.at).at(-1)?.state)) }))
    curioState.delay = 0
    await bidi.closeTab(idleTab)

    // 11. Offline queue: pause Curio -> waits in IndexedDB + keep-alive alarm -> resume Curio -> drains automatically
    // a short sender idle and none of the screenshots above still to be sent, so they no longer hold the alarm once the queue drains
    await bidi.eval(opts, `chrome.storage.session.get(null).then((all) => chrome.storage.session.remove(Object.keys(all).filter((k) => all[k]?.draft?.shot)))`)
    await bidi.eval(opts, `chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, senderIdle: 1000 } }))`)
    const qTab = await bidi.openTab(mediaUrl)
    await sleep(400)
    const qTabId = await bidi.eval(opts, `chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === ${JSON.stringify(mediaUrl)})?.id)`)
    curioState.online = false
    n = await captureCount()
    await bidi.eval(opts, `chrome.runtime.sendMessage({ type: 'menu.click', tabId: ${qTabId}, info: ${JSON.stringify(plainInfo)}, ask: false })`)
    const waitRec = await waitCapture(n, (r) => r.state === 'waiting')
    const alarm = await bidi.eval(opts, `chrome.alarms.get('curio-keepalive')`)
    const queuedLen = await bidi.eval(opts, `import('../lib/queue.js').then((q) => q.all().then((a) => a.length))`)
    check('Offline capture queues in IndexedDB and keeps the keep-alive alarm', waitRec?.state === 'waiting' && queuedLen === 1 && !!alarm, JSON.stringify({ state: waitRec?.state, queuedLen, alarm }))
    curioState.online = true
    const drained = await until(async () => {
      const rec = await bidi.eval(opts, `chrome.storage.session.get(${JSON.stringify('capture:' + waitRec?.id)}).then((o) => o[${JSON.stringify('capture:' + waitRec?.id)}])`)
      return rec?.state === 'added' ? rec : null
    }, 10000, 300)
    const alarmCleared = await until(async () => !(await bidi.eval(opts, `chrome.alarms.get('curio-keepalive')`)), 5000, 200)
    check('Offline queue flushes automatically when Curio returns and clears alarm', drained?.state === 'added' && !!alarmCleared, JSON.stringify({ state: drained?.state, alarmCleared }))
    await bidi.closeTab(qTab)

    check('No uncaught extension errors in Firefox', bidi.errors.length === 0, bidi.errors.join(' | '))
    await bidi.closeTab(opts)
  } finally {
    try {
      marionette?.close()
      await bidi?.send('browser.close')
    } catch {}
    await sleep(300)
    fx.kill()
    web.close()
    curio.close()
  }
  console.log(failures ? `${failures} failed` : 'all Firefox checks passed')
  process.exit(failures ? 1 : 0)
}

run().catch((e) => {
  console.error(e)
  process.exit(1)
})
