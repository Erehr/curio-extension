// @ts-check
// A save button over pictures the pointer rests on. Registered by the worker only while the option is on, so pages pay nothing for it otherwise.
;(function (G) {
  'use strict'
  const C = G.CurioCompanion
  // without the main content script (a page it doesn't run on), there is nothing to save with
  if (!C || !C.draftFrom || C.hovering === C.alive) return
  C.hovering = C.alive

  const SHOWN = new Set(['image', 'video', 'svg', 'canvas'])
  /** @type {WeakRef<Element> | null} */
  let overRef = null
  /** @type {WeakRef<any> | null} */
  let lastTargetRef = null
  /** @type {{ t: any, x: number, y: number } | null} */
  let pending = null
  let raf = 0
  /** @type {[string, any, any][]} */
  const listeners = []
  const on = (type, f, opts) => {
    addEventListener(type, f, opts)
    listeners.push([type, f, opts])
  }
  function hide() {
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
    pending = null
    overRef = null
    lastTargetRef = null
    C.hoverButton.hide()
  }

  function check() {
    raf = 0
    const p = pending
    pending = null
    if (!p) return
    const s = C.known()
    if (!s || !s.on || !s.hover) return hide()
    lastTargetRef = p.t && typeof p.t === 'object' ? new WeakRef(p.t) : null
    // the element under the pointer, its own background picture included
    let found = C.findTarget(p.t, null, s.hoverMin, s.eagle)
    if (!found.el || !SHOWN.has(found.kind)) {
      // galleries lay a transparent layer over their pictures; a background under the pointer is no reason for a button
      found = C.findTarget(p.t, { x: p.x, y: p.y }, s.hoverMin, s.eagle, { skipBackground: true })
      if (!found.el || !SHOWN.has(found.kind) || (!found.marked && !/^(img|video|canvas|svg)$/i.test(found.el.tagName))) return hide()
    }
    if (!found.el.isConnected) return hide()
    // a small picture of a large file, such as an avatar, would be gone under the button
    const box = found.el.getBoundingClientRect()
    if (Math.min(box.width, box.height) < 3 * s.hoverSize) return hide()
    if (found.el === overRef?.deref()) return
    overRef = new WeakRef(found.el)
    C.hoverButton.show(box, s.hoverCorner, s.hoverSize, (ev) => {
      if (!ev.isTrusted) return
      C.draftFrom(found).then((draft) => draft && chrome.runtime.sendMessage({ type: 'page.save', draft, how: 'hover' }).catch(() => {}))
    })
  }

  on('mouseover', (e) => {
    if (!C.alive()) {
      for (const [t, f, o] of listeners) removeEventListener(t, f, o)
      return hide()
    }
    if (C.isOurs(e.target)) return
    const t = e.composedPath()[0]
    if (t && t === lastTargetRef?.deref()) return
    const s = C.known()
    if (!s) return void C.greet()
    if (!s.on || !s.hover) return hide()
    pending = { t, x: e.clientX, y: e.clientY }
    if (!raf) raf = requestAnimationFrame(check)
  }, { capture: true, passive: true })
  // the pointer left the window
  on('mouseout', (e) => !e.relatedTarget && hide(), { capture: true, passive: true })
  on('scroll', hide, { capture: true, passive: true })
  on('resize', hide, { passive: true })
})(globalThis)
