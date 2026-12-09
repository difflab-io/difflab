import { createPrivateKey, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'

// Constants -------------------------------------------------------------------
const ED25519_PUBKEY_RE = /^ssh-ed25519\s+([A-Za-z0-9+/]+={0,2})(?:\s+[^\r\n]+)?$/
const OPENSSH_KEY_MAGIC = 'openssh-key-v1\0'
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const SSH_CERT_TYPE_USER = 1

/** Least-privilege OpenSSH user certificate extensions (no X11 or agent forwarding). */
export const DEFAULT_USER_CERT_EXTENSIONS = [
  'permit-port-forwarding',
  'permit-pty',
  'permit-user-rc',
] as const

// Types -----------------------------------------------------------------------
/** Input for signing a short-lived OpenSSH Ed25519 user certificate. */
export type SignOpenSshUserCertInput = {
  readonly caPrivateKeyPem: string
  readonly clientPublicKey: string
  readonly principal: string
  readonly keyId: string
  readonly ttlMinutes?: number
  readonly extensions?: readonly string[]
}

/** Generated OpenSSH Ed25519 keypair (private key PEM + public key line). */
export type OpenSshKeypair = {
  readonly privateKey: string
  readonly publicKey: string
}

// API -------------------------------------------------------------------------
/** Validate that `key` is a single-line `ssh-ed25519` OpenSSH public key. */
export function isValidEd25519PublicKey(key: string): boolean {
  const trimmed = key.trim()
  if (trimmed.length < 40 || trimmed.length > 512) return false
  return ED25519_PUBKEY_RE.test(trimmed)
}

/**
 * Sign `clientPublicKey` with an unencrypted OpenSSH Ed25519 CA private key
 * using pure `node:crypto` (no `ssh-keygen` binary required).
 */
export async function signOpenSshUserCertificate(input: SignOpenSshUserCertInput): Promise<string> {
  if (!isValidEd25519PublicKey(input.clientPublicKey)) {
    throw new TypeError('Invalid ssh-ed25519 public key')
  }
  const ttlMinutes = Math.min(Math.max(input.ttlMinutes ?? 30, 5), 60)
  const clientPub32 = parseOpenSshEd25519PublicKey(input.clientPublicKey)
  const ca = parseOpenSshEd25519PrivateKey(normalizePem(input.caPrivateKeyPem))

  const nowSec = Math.floor(Date.now() / 1000)
  const validAfter = BigInt(nowSec - 60)
  const validBefore = BigInt(nowSec + ttlMinutes * 60)
  const serial = randomBytes(8).readBigUInt64BE(0)
  const nonce = randomBytes(32)

  const principalsBuf = encodeSshString(input.principal)
  const extensions = input.extensions ?? DEFAULT_USER_CERT_EXTENSIONS
  const extensionsBuf = Buffer.concat(
    extensions.map((ext) =>
      Buffer.concat([encodeSshString(ext), encodeSshString(Buffer.alloc(0))]),
    ),
  )
  const caPubWire = Buffer.concat([encodeSshString('ssh-ed25519'), encodeSshString(ca.publicKey32)])

  const toBeSigned = Buffer.concat([
    encodeSshString('ssh-ed25519-cert-v01@openssh.com'),
    encodeSshString(nonce),
    encodeSshString(clientPub32),
    encodeUint64(serial),
    encodeUint32(SSH_CERT_TYPE_USER),
    encodeSshString(input.keyId),
    encodeSshString(principalsBuf),
    encodeUint64(validAfter),
    encodeUint64(validBefore),
    encodeSshString(Buffer.alloc(0)), // critical options
    encodeSshString(extensionsBuf),
    encodeSshString(Buffer.alloc(0)), // reserved
    encodeSshString(caPubWire),
  ])

  const rawSig = cryptoSign(null, toBeSigned, ca.privateKey)
  const sigWire = Buffer.concat([encodeSshString('ssh-ed25519'), encodeSshString(rawSig)])
  const certBlob = Buffer.concat([toBeSigned, encodeSshString(sigWire)])

  return `ssh-ed25519-cert-v01@openssh.com ${certBlob.toString('base64')} ${input.keyId}`
}

/** Generate an ephemeral Ed25519 OpenSSH keypair via `node:crypto` (no `ssh-keygen` binary required). */
export async function generateEd25519Keypair(comment = 'difflab'): Promise<OpenSshKeypair> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' })
  const pub32 = Buffer.from(spki.subarray(spki.length - 32))
  const seed32 = Buffer.from(pkcs8.subarray(pkcs8.length - 32))

  const pubWire = Buffer.concat([encodeSshString('ssh-ed25519'), encodeSshString(pub32)])
  const publicKeyLine = `ssh-ed25519 ${pubWire.toString('base64')} ${comment}`
  const privateKeyPem = encodeOpenSshEd25519PrivateKey(seed32, pub32, comment)
  return { privateKey: privateKeyPem, publicKey: publicKeyLine }
}

// Helpers ---------------------------------------------------------------------
function normalizePem(raw: string): string {
  const normalized = raw.includes('\\n') ? raw.replaceAll('\\n', '\n') : raw
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`
}

function encodeUint32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n, 0)
  return b
}

function encodeUint64(n: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(n, 0)
  return b
}

function encodeSshString(data: Buffer | string): Buffer {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  return Buffer.concat([encodeUint32(buf.length), buf])
}

class SshReader {
  private offset = 0
  constructor(private readonly buf: Buffer) {}

  readBytes(len: number): Buffer {
    if (this.offset + len > this.buf.length) {
      throw new Error('Unexpected end of OpenSSH buffer')
    }
    const out = this.buf.subarray(this.offset, this.offset + len)
    this.offset += len
    return out
  }

  readUint32(): number {
    return this.readBytes(4).readUInt32BE(0)
  }

  readString(): Buffer {
    const len = this.readUint32()
    return this.readBytes(len)
  }
}

function parseOpenSshEd25519PublicKey(keyLine: string): Buffer {
  const match = ED25519_PUBKEY_RE.exec(keyLine.trim())
  if (!match?.[1]) throw new TypeError('Invalid ssh-ed25519 public key')
  const reader = new SshReader(Buffer.from(match[1], 'base64'))
  const alg = reader.readString().toString('utf8')
  if (alg !== 'ssh-ed25519') throw new TypeError(`Unsupported SSH public key algorithm: ${alg}`)
  const pub = reader.readString()
  if (pub.length !== 32) throw new TypeError('Invalid Ed25519 public key length')
  return Buffer.from(pub)
}

function parseOpenSshEd25519PrivateKey(pem: string): {
  privateKey: ReturnType<typeof createPrivateKey>
  publicKey32: Buffer
} {
  const b64 = pem
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.startsWith('-----'))
    .join('')
  const raw = Buffer.from(b64, 'base64')
  const reader = new SshReader(raw)
  const magic = reader.readBytes(OPENSSH_KEY_MAGIC.length).toString('utf8')
  if (magic !== OPENSSH_KEY_MAGIC) {
    throw new Error('Unsupported SSH CA private key format (expected openssh-key-v1)')
  }
  const cipher = reader.readString().toString('utf8')
  const kdf = reader.readString().toString('utf8')
  reader.readString() // kdf options
  const numKeys = reader.readUint32()
  if (cipher !== 'none' || kdf !== 'none' || numKeys < 1) {
    throw new Error('SSH CA private key must be an unencrypted OpenSSH Ed25519 key')
  }
  reader.readString() // outer public key
  const privSection = reader.readString()
  const pr = new SshReader(privSection)
  const check1 = pr.readUint32()
  const check2 = pr.readUint32()
  if (check1 !== check2) {
    throw new Error('Corrupt OpenSSH private key check bytes')
  }
  const keyType = pr.readString().toString('utf8')
  if (keyType !== 'ssh-ed25519') {
    throw new Error(`Unsupported SSH CA key type: ${keyType}`)
  }
  const pub32 = Buffer.from(pr.readString())
  const priv64 = pr.readString()
  if (pub32.length !== 32 || priv64.length !== 64) {
    throw new Error('Invalid Ed25519 private key payload')
  }
  const seed32 = priv64.subarray(0, 32)
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, seed32])
  return {
    privateKey: createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' }),
    publicKey32: pub32,
  }
}

function encodeOpenSshEd25519PrivateKey(seed32: Buffer, pub32: Buffer, comment: string): string {
  const pubWire = Buffer.concat([encodeSshString('ssh-ed25519'), encodeSshString(pub32)])
  const check = randomBytes(4).readUInt32BE(0)
  const privBody = Buffer.concat([
    encodeUint32(check),
    encodeUint32(check),
    encodeSshString('ssh-ed25519'),
    encodeSshString(pub32),
    encodeSshString(Buffer.concat([seed32, pub32])),
    encodeSshString(comment),
  ])
  const padLen = (8 - (privBody.length % 8)) % 8
  const pad = Buffer.alloc(padLen)
  for (let i = 0; i < padLen; i++) pad[i] = i + 1
  const full = Buffer.concat([
    Buffer.from(OPENSSH_KEY_MAGIC, 'utf8'),
    encodeSshString('none'),
    encodeSshString('none'),
    encodeSshString(Buffer.alloc(0)),
    encodeUint32(1),
    encodeSshString(pubWire),
    encodeSshString(Buffer.concat([privBody, pad])),
  ])
  const b64 = full.toString('base64')
  const wrapped = b64.match(/.{1,70}/g)?.join('\n') ?? b64
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${wrapped}\n-----END OPENSSH PRIVATE KEY-----\n`
}
