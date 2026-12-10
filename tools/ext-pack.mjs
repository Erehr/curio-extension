// Packs the extension for Chrome/Chromium and Firefox: every shipped file and the licence, into target/.
// Chrome:  target/send-to-curio-<version>.zip (+ unpacked dir; --store omits manifest.json's key; --crx <pem> or CHROME_CRX_KEY also builds .crx).
// Firefox: target/send-to-curio-firefox-<version>.zip, .xpi (unsigned) and unpacked dir (with Firefox MV3 manifest).
// Pass --target chrome or --target firefox to build a single target.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildZip, buildCrx3, firefoxManifest } from './pack-lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = ROOT
const OUT = path.join(ROOT, 'target')
// tests, store texts, tools, this repository's own files and the editor's module flag never ship
const LEAVE = new Set(['test', 'store', 'tools', 'target', 'node_modules', 'package.json', 'package-lock.json', 'README.md', 'LICENSE', 'CHANGELOG.md'])
// Chrome-only offscreen document files omitted from the Firefox package
const CHROME_ONLY = new Set(['sender/sender.html', 'sender/sender.js'])

const argv = process.argv.slice(2)
const store = argv.includes('--store')
const targetIdx = argv.indexOf('--target')
const onlyTarget = targetIdx >= 0 ? argv[targetIdx + 1] : null
const crxIdx = argv.indexOf('--crx')
const crxArg = crxIdx >= 0 ? argv[crxIdx + 1] : null

if (onlyTarget && !['chrome', 'firefox'].includes(onlyTarget)) {
  console.error(`Unknown --target ${onlyTarget} (expected chrome or firefox)`)
  process.exit(1)
}

function walk(dir, rel = '') {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.name.startsWith('.') || (!rel && LEAVE.has(e.name))) continue
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r))
    else if (e.isFile()) out.push(r)
  }
  return out
}

function assertComplete(manifest, files, extra) {
  const named = [
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
    ...Object.values(manifest.sidebar_action?.default_icon || {}),
    manifest.background?.service_worker,
    ...(manifest.background?.scripts || []),
    manifest.options_ui?.page,
    manifest.action?.default_popup,
    manifest.side_panel?.default_path,
    manifest.sidebar_action?.default_panel,
    ...(manifest.content_scripts || []).flatMap((c) => [...(c.js || []), ...(c.css || [])]),
    ...(manifest.web_accessible_resources || []).flatMap((w) => w.resources),
    ...extra,
  ].filter(Boolean).map((p) => p.split('?')[0])
  const have = new Set(files.map((f) => f.name))
  const missing = named.filter((p) => !have.has(p))
  if (missing.length) {
    console.error('missing from the package: ' + missing.join(', '))
    process.exit(1)
  }
}

function writeUnpacked(dir, files) {
  fs.rmSync(dir, { recursive: true, force: true })
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f.name)), { recursive: true })
    fs.writeFileSync(path.join(dir, f.name), f.data)
  }
}

function readCrxKey() {
  if (crxArg) return fs.readFileSync(path.resolve(crxArg), 'utf8')
  const env = process.env.CHROME_CRX_KEY?.trim()
  if (!env) return null
  if (env.includes('-----BEGIN')) return env
  if (fs.existsSync(env)) return fs.readFileSync(env, 'utf8')
  throw new Error('CHROME_CRX_KEY is neither PEM text nor an existing file path')
}

const chromeManifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'))
const baseFiles = walk(SRC).map((name) => ({ name, data: fs.readFileSync(path.join(SRC, name)) }))
baseFiles.push({ name: 'LICENSE', data: fs.readFileSync(path.join(ROOT, 'LICENSE')) })
fs.mkdirSync(OUT, { recursive: true })

if (!onlyTarget || onlyTarget === 'chrome') {
  const files = baseFiles.map((f) => ({ ...f }))
  assertComplete(chromeManifest, files, ['content/hover.js', 'sender/sender.html', 'sender/sender.js', 'sender/engine.js'])
  const base = `send-to-curio-${chromeManifest.version}`
  const dir = path.join(OUT, base)
  writeUnpacked(dir, files)

  const zipFiles = files.map((f) => ({ ...f }))
  if (store) {
    const storeManifest = structuredClone(chromeManifest)
    delete storeManifest.key
    const i = zipFiles.findIndex((f) => f.name === 'manifest.json')
    zipFiles[i] = { name: 'manifest.json', data: Buffer.from(JSON.stringify(storeManifest, null, 2) + '\n') }
  }
  const zipBuf = buildZip(zipFiles)
  const zip = path.join(OUT, `${base}${store ? '-store' : ''}.zip`)
  fs.writeFileSync(zip, zipBuf)
  console.log(`chrome:  ${zipFiles.length} files, ${Math.round(zipBuf.length / 1024)} KB: ${path.relative(ROOT, zip)}`)
  console.log(`         unpacked: ${path.relative(ROOT, dir)}`)

  const pem = readCrxKey()
  if (pem) {
    // CRX3 derives the extension id from the signing key; verify it matches manifest.json's `key` unless --store omitted it
    const { crx, id } = buildCrx3(zipBuf, pem, store ? undefined : chromeManifest.key)
    const crxPath = path.join(OUT, `${base}.crx`)
    fs.writeFileSync(crxPath, crx)
    console.log(`         crx3 (${id}), ${Math.round(crx.length / 1024)} KB: ${path.relative(ROOT, crxPath)}`)
  }
}

if (!onlyTarget || onlyTarget === 'firefox') {
  const fxManifest = firefoxManifest(chromeManifest)
  const files = baseFiles
    .filter((f) => !CHROME_ONLY.has(f.name))
    .map((f) => (f.name === 'manifest.json' ? { name: 'manifest.json', data: Buffer.from(JSON.stringify(fxManifest, null, 2) + '\n') } : { ...f }))
  assertComplete(fxManifest, files, ['content/hover.js', 'sender/engine.js'])
  const base = `send-to-curio-firefox-${fxManifest.version}`
  const dir = path.join(OUT, base)
  writeUnpacked(dir, files)

  const zipBuf = buildZip(files)
  const zip = path.join(OUT, `${base}.zip`)
  const xpi = path.join(OUT, `${base}.xpi`)
  fs.writeFileSync(zip, zipBuf)
  fs.writeFileSync(xpi, zipBuf)
  console.log(`firefox: ${files.length} files, ${Math.round(zipBuf.length / 1024)} KB: ${path.relative(ROOT, zip)} + ${path.relative(ROOT, xpi)}`)
  console.log(`         unpacked: ${path.relative(ROOT, dir)}`)
}
