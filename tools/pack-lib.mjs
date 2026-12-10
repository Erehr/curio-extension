// @ts-check
// Pure packaging helpers: deterministic ZIP builder, Firefox MV3 manifest transform, and CRX3 binary packer.
import crypto from 'node:crypto'
import zlib from 'node:zlib'

export const GECKO_ID = 'send-to-curio@curio.app'
export const GECKO_MIN_VERSION = '142.0'

/**
 * Derives the Firefox MV3 manifest from the Chrome MV3 manifest so version, content scripts, icons and resources stay in sync.
 * @param {Record<string, any>} src
 */
export function firefoxManifest(src) {
  const m = structuredClone(src)
  delete m.minimum_chrome_version
  delete m.key
  delete m.side_panel
  m.background = { scripts: [src.background?.service_worker || 'background.js'], type: 'module' }
  const perms = (src.permissions || []).filter((p) => p !== 'offscreen' && p !== 'sidePanel')
  if (!perms.includes('alarms')) perms.push('alarms')
  m.permissions = perms
  m.sidebar_action = {
    default_title: m.action?.default_title || m.name,
    default_panel: src.side_panel?.default_path || 'panel/panel.html?side=1',
    default_icon: m.action?.default_icon || m.icons,
    open_at_install: false,
  }
  m.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      strict_min_version: GECKO_MIN_VERSION,
      data_collection_permissions: {
        required: ['none'],
      },
    },
  }
  return m
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * Deterministic ZIP archive with fixed DOS timestamps so identical inputs produce identical bytes.
 * @param {{ name: string, data: Buffer }[]} files
 * @returns {Buffer}
 */
export function buildZip(files) {
  const DOS_TIME = 0
  const DOS_DATE = (1 << 5) | 1
  const locals = []
  const central = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8')
    const packed = zlib.deflateRawSync(f.data, { level: 9 })
    const crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, packed)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt16LE(DOS_TIME, 12)
    entry.writeUInt16LE(DOS_DATE, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt32LE(f.data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)
    offset += local.length + name.length + packed.length
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}

/** Encodes a non-negative integer as an unsigned protobuf varint. */
function varint(n) {
  const bytes = []
  let v = n >>> 0
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return Buffer.from(bytes)
}

/** Encodes a protobuf length-delimited bytes field. */
function pbBytes(fieldNumber, buf) {
  return Buffer.concat([varint((fieldNumber << 3) | 2), varint(buf.length), buf])
}

/** Chromium extension id (32 letters a-p) from an SPKI DER public key buffer. */
export function crxIdFromPublicKey(publicKeyDer) {
  const digest = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16)
  let id = ''
  for (const byte of digest) id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 0x0f))
  return id
}

/**
 * Wraps a ZIP buffer in a CRX3 envelope signed with an RSA private key (PEM).
 * When `expectedManifestKey` is given, verifies the private key derives that exact public key so the packed ID matches manifest.json's `key`.
 * @param {Buffer} zipBuf
 * @param {string | Buffer} privateKeyPem
 * @param {string} [expectedManifestKey]
 * @returns {{ crx: Buffer, id: string, publicKeyBase64: string }}
 */
export function buildCrx3(zipBuf, privateKeyPem, expectedManifestKey) {
  const privKey = crypto.createPrivateKey(privateKeyPem)
  if (privKey.asymmetricKeyType !== 'rsa') throw new Error(`CRX3 requires an RSA private key (got ${privKey.asymmetricKeyType})`)
  const pubKey = crypto.createPublicKey(privKey)
  const publicKeyDer = /** @type {Buffer} */ (pubKey.export({ type: 'spki', format: 'der' }))
  const publicKeyBase64 = publicKeyDer.toString('base64')
  if (expectedManifestKey && publicKeyBase64 !== expectedManifestKey.replace(/\s+/g, '')) {
    throw new Error(`CRX3 private key yields extension id ${crxIdFromPublicKey(publicKeyDer)}, which does not match manifest.json's key`)
  }
  const crxIdBytes = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16)
  const signedHeaderData = pbBytes(1, crxIdBytes)
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32LE(signedHeaderData.length, 0)
  const signedPayload = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'ascii'), lenBuf, signedHeaderData, zipBuf])
  const signature = crypto.sign('sha256', signedPayload, privKey)
  const proof = Buffer.concat([pbBytes(1, publicKeyDer), pbBytes(2, signature)])
  const header = Buffer.concat([pbBytes(2, proof), pbBytes(10000, signedHeaderData)])
  const prefix = Buffer.alloc(12)
  prefix.write('Cr24', 0, 'ascii')
  prefix.writeUInt32LE(3, 4)
  prefix.writeUInt32LE(header.length, 8)
  return { crx: Buffer.concat([prefix, header, zipBuf]), id: crxIdFromPublicKey(publicKeyDer), publicKeyBase64 }
}
