// Signs the packed Firefox build via AMO's unlisted (self-hosted) channel using web-ext.
// Reads AMO_JWT_ISSUER and AMO_JWT_SECRET from the environment, or prompts interactively without echoing.
// Requires AMO API keys: https://addons.mozilla.org/developers/addon/api/key/
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))
const version = manifest.version
const sourceDir = path.join(ROOT, 'target', `send-to-curio-firefox-${version}`)
const artifactsDir = path.join(ROOT, 'target', 'signed')

if (!fs.existsSync(path.join(sourceDir, 'manifest.json'))) {
  console.error(`Missing Firefox build at ${path.relative(ROOT, sourceDir)}. Run "node tools/ext-pack.mjs --target firefox" first.`)
  process.exit(1)
}

function promptHidden(label) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    let muted = false
    rl._writeToOutput = (s) => {
      if (!muted) rl.output.write(s)
    }
    rl.question(label, (answer) => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer.trim())
    })
    setImmediate(() => {
      muted = true
    })
  })
}

const issuer = (process.env.AMO_JWT_ISSUER || '').trim() || (await promptHidden('AMO JWT issuer: '))
if (!issuer) {
  console.error('Aborted: missing AMO_JWT_ISSUER')
  process.exit(1)
}
const secret = (process.env.AMO_JWT_SECRET || '').trim() || (await promptHidden('AMO JWT secret (hidden): '))
if (!secret) {
  console.error('Aborted: missing AMO_JWT_SECRET')
  process.exit(1)
}

fs.rmSync(artifactsDir, { recursive: true, force: true })
fs.mkdirSync(artifactsDir, { recursive: true })

// the keys go by environment, never on a command line other processes can read; Windows runs npx.cmd only through its shell
const win = process.platform === 'win32'
const args = ['--yes', 'web-ext@10.8.0', 'sign', '--channel=unlisted', '--source-dir', sourceDir, '--artifacts-dir', artifactsDir, '--no-input']
const opts = { cwd: ROOT, stdio: /** @type {const} */ ('inherit'), env: { ...process.env, WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret } }
const child = win ? spawn(['npx', ...args.map((x) => (/\s/.test(x) ? `"${x}"` : x))].join(' '), { ...opts, shell: true }) : spawn('npx', args, opts)

const code = await new Promise((ok) => {
  child.once('error', (err) => (console.error(err), ok(1)))
  child.once('exit', (c) => ok(c ?? 1))
})

if (code !== 0) process.exit(code)

const xpi = fs.readdirSync(artifactsDir).find((n) => n.endsWith('.xpi'))
if (!xpi) {
  console.error('web-ext sign succeeded but no .xpi was produced')
  process.exit(1)
}
const dest = path.join(ROOT, 'target', `send-to-curio-firefox-${version}-signed.xpi`)
fs.copyFileSync(path.join(artifactsDir, xpi), dest)
// the unsigned .xpi is the .zip's bytes under another name; with a signed one there is no use for it
fs.rmSync(path.join(ROOT, 'target', `send-to-curio-firefox-${version}.xpi`), { force: true })
console.log(`Signed Firefox XPI: ${path.relative(ROOT, dest)}`)
