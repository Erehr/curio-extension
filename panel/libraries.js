// @ts-check
// The library selector: a button over a hidden select, whose list shows each library's icon in the colour of its state. A library here whose folder is gone can't be chosen; one of another computer can, as saves wait for that computer. A chosen one that is off the list shows as missing.
import { libraryKey, openLibrary } from '../lib/destinations.js'
import { S } from '../lib/strings.js'
import { icon, iconsFor } from './icons.js'

/** What each selector's list shows, by its select. @type {WeakMap<HTMLSelectElement, any[]>} */
const listed = new WeakMap()

/**
 * @param {HTMLSelectElement} select
 * @param {any[]} list
 * @param {string | null} chosen
 */
export function render(select, list, chosen) {
  const options = list.map((l) => {
    const o = new Option(l.name, libraryKey(l))
    o.disabled = l.state === 'offline' && !l.computer
    return o
  })
  if (chosen && !list.some((l) => libraryKey(l) === chosen)) {
    const o = new Option(S.missingLibrary, chosen)
    o.disabled = true
    options.unshift(o)
  }
  select.replaceChildren(...options)
  if (chosen) select.value = chosen
  listed.set(select, list)
  show(select)
  iconsFor(list).then(() => show(select))
}

const tip = (l) => (!l ? '' : l.state !== 'offline' ? (l.computer ? S.onComputer(l.computer.name) : '') : l.computer ? S.away(l.computer.name) : S.folderAway)

function face(l, text) {
  const i = icon(l?.icon || (l?.computer ? 'server' : 'books'), 15)
  i.classList.add('state', l && l.state !== 'offline' ? 'up' : 'away')
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = text
  return [i, name]
}

/** Draws the button and the list as the select stands. */
export function show(select) {
  const box = /** @type {HTMLElement} */ (select.parentElement)
  const button = /** @type {HTMLElement} */ (box.querySelector('button'))
  const list = listed.get(select) || []
  const of = (key) => list.find((l) => libraryKey(l) === key)
  const option = select.selectedOptions[0]
  button.hidden = !option
  if (!option) return
  button.replaceChildren(...face(of(option.value), option.text), icon('chevron-down', 13))
  button.title = [tip(of(option.value)), S.libraryTip].filter(Boolean).join('\n')
  const names = list.map((l) => l.name.toLowerCase())
  const rows = [...select.options].flatMap((o, i) => {
    const l = of(o.value)
    const row = document.createElement('div')
    row.className = 'p-row' + (o.selected ? ' on' : '') + (o.disabled ? ' off' : '')
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(o.selected))
    if (o.disabled) row.setAttribute('aria-disabled', 'true')
    row.dataset.key = o.value
    row.title = tip(l)
    row.append(...face(l, o.text))
    if (l?.computer && names.filter((n) => n === l.name.toLowerCase()).length > 1) {
      const where = document.createElement('span')
      where.className = 'parent'
      where.textContent = l.computer.name
      row.append(where)
    }
    const first = i > 0 && l?.computer && !of(select.options[i - 1].value)?.computer
    return first ? [document.createElement('hr'), row] : [row]
  })
  box.querySelector('.p-list')?.replaceChildren(...rows)
}

/** Has the button open the list, for the pointer and the keyboard. `done` is called once a library was chosen or the list closed. */
export function wire(select, done = () => {}) {
  const box = /** @type {HTMLElement} */ (select.parentElement)
  const button = /** @type {HTMLElement} */ (box.querySelector('button'))
  const list = /** @type {HTMLElement} */ (box.querySelector('.p-list'))
  const rows = () => /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.p-row:not(.off)')])
  const active = () => rows().find((r) => r.classList.contains('act'))
  const light = (row) => {
    active()?.classList.remove('act')
    row?.classList.add('act')
    row?.scrollIntoView({ block: 'nearest' })
  }
  const open = (on) => {
    list.hidden = !on
    button.setAttribute('aria-expanded', String(on))
    if (on) light(rows().find((r) => r.classList.contains('on')))
  }
  const choose = (row) => {
    open(false)
    if (row && row.dataset.key !== select.value) {
      select.value = row.dataset.key
      show(select)
      select.dispatchEvent(new Event('change'))
    }
    done()
  }
  button.addEventListener('click', () => open(!!list.hidden))
  button.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (list.hidden) {
      if (!['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
      open(true)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const all = rows()
      const at = all.indexOf(/** @type {HTMLElement} */ (active()))
      light(all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length])
    } else if (e.key === 'Enter' || e.key === ' ') choose(active())
    else if (e.key === 'Escape') choose(null)
    else return
    e.preventDefault()
    e.stopPropagation()
  })
  button.addEventListener('blur', () => open(false))
  // the button keeps the keyboard while the list is used
  list.addEventListener('mousedown', (e) => e.preventDefault())
  list.addEventListener('pointermove', (e) => {
    const row = /** @type {HTMLElement} */ (e.target).closest('.p-row:not(.off)')
    if (row && row !== active()) light(row)
  })
  list.addEventListener('click', (e) => {
    const row = /** @type {HTMLElement} */ (e.target).closest('.p-row:not(.off)')
    if (row) choose(row)
  })
}

/**
 * The library to start with: the one wanted, else the one in the Curio window used last, else the last one saved to, else the default one; never another in place of one that is gone.
 * `live` is whether the list is Curio's own answer, since what was open when it last answered says nothing of now.
 */
export function firstChoice(list, wanted, last, live = true) {
  if (wanted) return wanted
  const open = live && openLibrary(list)
  if (open) return open
  if (last) return last
  const d = list.find((l) => l.default && l.state !== 'offline') || list.find((l) => l.state !== 'offline')
  return d ? libraryKey(d) : null
}
