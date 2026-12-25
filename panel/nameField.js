// @ts-check
// The name field: characters a file name can't have are stopped as they are typed, and a note under the field says which.
import { REFUSED, fitFileName } from '../lib/naming.js'
import { S } from '../lib/strings.js'

const TIP_MS = 4000

/**
 * @param {HTMLInputElement} field
 * @param {HTMLElement} tip
 */
export function guardName(field, tip) {
  let timer = 0
  const hide = () => {
    clearTimeout(timer)
    tip.hidden = true
  }
  const show = () => {
    clearTimeout(timer)
    tip.textContent = S.nameRefused
    tip.hidden = false
    timer = setTimeout(hide, TIP_MS)
  }
  field.addEventListener('beforeinput', (e) => {
    const text = e.data ?? e.dataTransfer?.getData('text/plain')
    if (!text || !REFUSED.test(text)) return hide()
    // text a keyboard is still composing can't be stopped, the characters are taken out once it is done
    if (!e.cancelable || e.isComposing) return
    e.preventDefault()
    const fit = text.length > 1 ? fitFileName(text) : ''
    // a command keeps the field's undo
    if (fit) document.execCommand('insertText', false, fit)
    show()
  })
  field.addEventListener('input', (e) => {
    if (/** @type {InputEvent} */ (e).isComposing || !REFUSED.test(field.value)) return
    const strip = (/** @type {string} */ s) => s.replace(new RegExp(REFUSED, 'g'), '')
    const caret = strip(field.value.slice(0, field.selectionStart ?? undefined)).length
    field.value = strip(field.value)
    field.setSelectionRange(caret, caret)
    show()
  })
  field.addEventListener('compositionend', () => REFUSED.test(field.value) && field.dispatchEvent(new Event('input', { bubbles: true })))
  field.addEventListener('blur', hide)
}
