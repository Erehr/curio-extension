// @ts-check
// The offscreen document (Chromium): hosts the sender engine outside the service worker, since adds may wait two minutes and a worker stops after 30 s of waiting (S3).
import { M, fromExtension } from '../lib/messages.js'
import { createSender } from './engine.js'

const BASE = chrome.runtime.getURL('')
const sender = createSender({
  report: (msg) => chrome.runtime.sendMessage(msg).catch(() => {}),
  getCookies: (id) => chrome.runtime.sendMessage({ type: M.cookies, id }),
  onIdle: (since, shot) => chrome.runtime.sendMessage({ type: M.senderIdle, since, shot }).catch(() => {}),
})

chrome.runtime.onConnect.addListener((port) => sender.onConnect(port))

chrome.runtime.onMessage.addListener((msg, msgSender, reply) => {
  if (!msg || !fromExtension(msgSender, BASE)) return false
  const res = sender.handleMessage(msg)
  if (!res.handled) return false
  if ('promise' in res && res.promise) {
    res.promise.then(reply, () => reply(null))
    return true
  }
  if ('value' in res) reply(res.value)
  return false
})
