// @ts-check
// Where Curio is, whether it answers, and what the token may do. Needs no chrome.* API, so every context can use it.

/** @typedef {{ port: number, token: string }} Conn */
/** @typedef {{ state: 'up' | 'no-token' | 'refused' | 'off', info?: any, message?: string }} ConnState */

export const base = (conn) => `http://127.0.0.1:${Number(conn.port) || 41733}/api/v1/`

/**
 * One quick call, `app.info`, decides the state.
 * @param {Conn} conn
 * @returns {Promise<ConnState>}
 */
export async function state(conn, timeout = 3000) {
  if (!conn || !conn.token) return { state: 'no-token' }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  const until = Date.now() + timeout
  const ask = () => fetch(base(conn) + 'app/info', { method: 'POST', headers: { Authorization: 'Bearer ' + conn.token, 'Content-Type': 'application/json' }, body: '{}', signal: ctrl.signal })
  let r
  try {
    r = await ask()
    // a Curio busy with other calls is running
    while (r.status === 503 && Date.now() + 250 < until) {
      await new Promise((ok) => setTimeout(ok, 250))
      r = await ask()
    }
  } catch {
    return { state: 'off' }
  } finally {
    clearTimeout(timer)
  }
  let body = null
  try {
    body = await r.json()
  } catch {}
  if (r.status === 200 && body && body.name === 'Curio') return { state: 'up', info: body }
  if ((r.status === 401 || r.status === 403) && body && body.error) return { state: 'refused', message: body.error.message }
  return { state: 'off' }
}

/** @param {Conn} conn */
export function client(conn) {
  return /** @type {any} */ (globalThis).Curio.connect({ token: conn.token, port: Number(conn.port) || 41733, transport: 'fetch' })
}

/** The libraries of this computer and, from a Curio that knows them, those of others. */
export async function libraries(curio) {
  try {
    return await curio.library.list({ network: true })
  } catch (e) {
    if (e?.code !== 'bad_request') throw e
    return curio.library.list()
  }
}

/**
 * What this token may call, from `app.operations`; features are gated on this list, never on versions.
 * @returns {Promise<{ ops: Set<string>, params: Record<string, string[]> }>}
 */
export async function capabilities(curio) {
  const list = await curio.app.operations()
  return { ops: new Set(list.map((o) => o.name)), params: Object.fromEntries(list.map((o) => [o.name, Object.keys(o.params?.properties || {})])) }
}

const accepted = new Map()

/**
 * Whether an operation takes a parameter, asked once per Curio version and token.
 * @param {Conn} conn
 * @param {string} [version] from `app.info`
 */
export async function takes(curio, conn, version, op, param) {
  const key = [conn.port, conn.token, version].join('|')
  if (!accepted.has(key)) accepted.set(key, await capabilities(curio))
  return (accepted.get(key).params[op] || []).includes(param)
}

/**
 * Sends a file past the JSON cap as the body of `POST /upload`, from a page or the sender (XHR, for its progress); answers the id `item.add.fromBytes` takes.
 * @param {Conn} conn
 * @param {Blob} blob
 * @param {(part: number) => void} onProgress
 * @returns {Promise<string>}
 */
export function upload(conn, blob, name, onProgress = () => {}, stallMs = 120000) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest()
    let stall = 0
    const clear = () => clearTimeout(stall)
    const bump = () => {
      clear()
      stall = setTimeout(() => {
        x.abort()
        no(new Error('The upload timed out'))
      }, stallMs)
    }
    x.open('POST', base(conn) + 'upload?name=' + encodeURIComponent(name))
    x.setRequestHeader('Authorization', 'Bearer ' + conn.token)
    x.setRequestHeader('Content-Type', 'application/octet-stream')
    x.upload.onprogress = (e) => {
      bump()
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    x.onload = () => {
      clear()
      let body = null
      try {
        body = JSON.parse(x.responseText)
      } catch {}
      if (x.status === 200 && body?.upload) ok(body.upload)
      else no(Object.assign(new Error(body?.error?.message || `The upload failed (${x.status})`), { code: body?.error?.code }))
    }
    x.onerror = () => (clear(), no(new Error('The upload broke off')))
    x.onabort = () => (clear(), no(new Error('The upload was cancelled')))
    x.ontimeout = () => (clear(), no(new Error('The upload timed out')))
    bump()
    x.send(blob)
  })
}

/** Retries a call while Curio answers `busy`, as a closed library does while it opens: every 2 s for 40 s. */
export async function whileBusy(fn, { every = 2000, upTo = 40000, onBusy = () => {} } = {}) {
  const until = Date.now() + upTo
  for (;;) {
    try {
      return await fn()
    } catch (e) {
      if (e?.code !== 'busy' || Date.now() + every > until) throw e
      onBusy()
      await new Promise((r) => setTimeout(r, every))
    }
  }
}
