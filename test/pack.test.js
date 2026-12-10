import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildZip, buildCrx3, crxIdFromPublicKey, firefoxManifest, GECKO_ID } from '../tools/pack-lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))

test('firefoxManifest adapts Chrome MV3 manifest to Firefox MV3', () => {
  const fx = firefoxManifest(chromeManifest)
  assert.equal(fx.manifest_version, 3)
  assert.equal(fx.version, chromeManifest.version)
  assert.equal('minimum_chrome_version' in fx, false)
  assert.equal('key' in fx, false)
  assert.equal('side_panel' in fx, false)
  assert.deepEqual(fx.background, { scripts: ['background.js'], type: 'module' })
  assert.equal(fx.permissions.includes('offscreen'), false)
  assert.equal(fx.permissions.includes('sidePanel'), false)
  assert.equal(fx.permissions.includes('alarms'), true)
  assert.equal(fx.permissions.includes('declarativeNetRequestWithHostAccess'), true)
  assert.equal(fx.sidebar_action.default_panel, 'panel/panel.html?side=1')
  assert.equal(fx.sidebar_action.open_at_install, false)
  assert.equal(fx.browser_specific_settings.gecko.id, GECKO_ID)
  assert.deepEqual(fx.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] })
})

test('buildZip produces deterministic archive bytes', () => {
  const files = [{ name: 'manifest.json', data: Buffer.from('{"manifest_version":3}\n') }, { name: 'a.txt', data: Buffer.from('hello') }]
  const a = buildZip(files)
  const b = buildZip(files)
  assert.deepEqual(a, b)
  assert.equal(a.subarray(0, 4).toString('hex'), '504b0304')
})

test('manifest.json key derives the pinned extension id', () => {
  const der = Buffer.from(chromeManifest.key, 'base64')
  assert.equal(crxIdFromPublicKey(der), 'jdgbljijjeomaehnjeelfehggfhbhbld')
})

test('buildCrx3 creates a valid signed CRX3 archive and rejects mismatched manifest keys', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  const zip = buildZip([{ name: 'manifest.json', data: Buffer.from('{}') }])
  const { crx, id, publicKeyBase64 } = buildCrx3(zip, pem, spkiDer.toString('base64'))
  assert.equal(id, crxIdFromPublicKey(spkiDer))
  assert.equal(publicKeyBase64, spkiDer.toString('base64'))
  assert.equal(crx.subarray(0, 4).toString('ascii'), 'Cr24')
  assert.equal(crx.readUInt32LE(4), 3)
  const headerLen = crx.readUInt32LE(8)
  const payload = crx.subarray(12 + headerLen)
  assert.deepEqual(payload, zip)

  // verify signature inside the protobuf header against the generated public key
  const header = crx.subarray(12, 12 + headerLen)
  const readVarint = (buf, pos) => {
    let val = 0
    let shift = 0
    while (pos < buf.length) {
      const b = buf[pos++]
      val += (b & 0x7f) * 2 ** shift
      if (!(b & 0x80)) return [val, pos]
      shift += 7
    }
    throw new Error('truncated varint')
  }
  const fields = new Map()
  let pos = 0
  while (pos < header.length) {
    const [tag, p1] = readVarint(header, pos)
    const [len, p2] = readVarint(header, p1)
    fields.set(tag >>> 3, header.subarray(p2, p2 + len))
    pos = p2 + len
  }
  const proof = fields.get(2)
  const signedHeaderData = fields.get(10000)
  assert.ok(proof && signedHeaderData)
  const proofFields = new Map()
  pos = 0
  while (pos < proof.length) {
    const [tag, p1] = readVarint(proof, pos)
    const [len, p2] = readVarint(proof, p1)
    proofFields.set(tag >>> 3, proof.subarray(p2, p2 + len))
    pos = p2 + len
  }
  assert.deepEqual(proofFields.get(1), spkiDer)
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32LE(signedHeaderData.length, 0)
  const signedPayload = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'ascii'), lenBuf, signedHeaderData, zip])
  assert.equal(crypto.verify('sha256', signedPayload, publicKey, proofFields.get(2)), true)

  // mismatched manifest key must throw
  assert.throws(() => buildCrx3(zip, pem, chromeManifest.key), /does not match manifest\.json/)
})
