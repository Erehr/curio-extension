// @ts-check
// Which folders a save goes to: a click chooses one, Ctrl or a held finger several, and while the filter has text the first match is the one unless the arrows or a click went to another.

/** @typedef {{ key: string, id: number | null, create?: string }} Cursor */

/** What tells one row from another; a folder may be among the recent ones and in the tree. @returns {Cursor} */
export function cursorOf(r) {
  if (r.create) return { key: 'create', id: null, create: r.create }
  return r.all ? { key: 'all', id: null } : { key: (r.recent ? 'recent' : 'tree') + r.f.id, id: r.f.id }
}

export class Selection {
  /** Chosen by hand or remembered, the first deciding where the file lives. @type {number[]} */ chosen = []
  /** Several are being chosen, so one more joins them. */
  many = false
  /** A finger was held, so each tap adds a folder or takes it away. */
  held = false
  /** The row the filter or the arrows are on, which counts as chosen. @type {Cursor | null} */ cursor = null
  /** The person has chosen since the filter changed, so it no longer does. */
  moved = false

  /** Where a save goes now. @returns {number[]} */
  get folders() {
    if (!this.cursor || this.cursor.create) return this.chosen
    const at = this.cursor.id == null ? [] : [this.cursor.id]
    return this.many ? [...new Set([...this.chosen, ...at])] : at
  }

  /** These and no others. */
  set(ids) {
    this.chosen = [...ids]
    this.many = this.held = this.moved = false
    this.cursor = null
  }

  /** A click: this row alone, or the library itself on All. */
  only(row) {
    const at = cursorOf(row)
    this.set(at.id == null ? [] : [at.id])
    this.cursor = at
    this.moved = true
  }

  /** Ctrl and a click, or a tap after a finger was held: one more, or one less. */
  toggle(id) {
    const now = this.folders
    // the filter's own choice is kept by the first click on it
    const off = now.includes(id) && !(this.cursor?.id === id && !this.chosen.includes(id))
    this.chosen = off ? now.filter((x) => x !== id) : [...new Set([...now, id])]
    this.many = this.chosen.length > 0
    this.held = this.held && this.many
    this.cursor = null
    this.moved = true
  }

  /** A held finger: this one too, and taps go on from here. */
  hold(id) {
    this.chosen = [...new Set([...this.folders, id])]
    this.many = this.held = this.moved = true
    this.cursor = null
  }

  /** A folder made just now. */
  add(id) {
    this.chosen = this.many ? [...this.chosen, id] : [id]
    this.typed()
  }

  /** The filter's text changed, so its first match is the one again. */
  typed() {
    this.cursor = null
    this.moved = false
  }

  /** The row the arrows go on from, among `rows`; -1 when it isn't shown. */
  at(rows) {
    if (this.cursor) return this.index(rows)
    return rows.findIndex((r) => (this.chosen.length ? r.f?.id === this.chosen[0] : r.all))
  }

  /** An arrow key went to this row. Several chosen before stay chosen with it. */
  go(row) {
    this.cursor = cursorOf(row)
    if (!this.many) this.chosen = this.folders
    this.moved = true
  }

  /** Up or down over `rows`, as far as their ends. */
  step(rows, by) {
    const at = this.at(rows)
    const to = at < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + by))
    if (rows[to]) this.go(rows[to])
  }

  /** The rows shown now, for `filter`: without a choice of the person's the first folder, or the row that makes one when it is alone. */
  settle(rows, filter) {
    if (this.moved && this.cursor && this.index(rows) < 0) this.moved = false
    if (this.moved) return
    const first = filter.trim() ? rows.find((r) => r.f) || rows[0] : null
    this.cursor = first ? cursorOf(first) : null
  }

  index(rows) {
    return this.cursor ? rows.findIndex((r) => cursorOf(r).key === this.cursor?.key) : -1
  }
}
