import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

// Constants -------------------------------------------------------------------
const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12
const TAG_BYTES = 16
const ENVELOPE_PREFIX = 'v1:aes256gcm:'

// API -------------------------------------------------------------------------
/** Encrypt a plaintext org vault secret using AES-256-GCM derived from `masterKey`. */
export function encryptVaultSecret(plaintext: string, masterKey: string): string {
  const key = deriveAes256Key(masterKey)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const payload = Buffer.concat([iv, tag, encrypted]).toString('base64')
  return `${ENVELOPE_PREFIX}${payload}`
}

/** Decrypt an org vault secret previously encrypted with `encryptVaultSecret`. */
export function decryptVaultSecret(ciphertext: string, masterKey: string): string {
  if (!ciphertext.startsWith(ENVELOPE_PREFIX)) {
    throw new TypeError('Unsupported vault secret ciphertext envelope')
  }
  const raw = Buffer.from(ciphertext.slice(ENVELOPE_PREFIX.length), 'base64')
  if (raw.length < IV_BYTES + TAG_BYTES + 1) {
    throw new TypeError('Corrupted vault secret ciphertext')
  }
  const iv = raw.subarray(0, IV_BYTES)
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const data = raw.subarray(IV_BYTES + TAG_BYTES)
  const key = deriveAes256Key(masterKey)
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

// Helpers ---------------------------------------------------------------------
function deriveAes256Key(masterKey: string): Buffer {
  const trimmed = masterKey.trim()
  if (!trimmed) {
    throw new Error('DIFFLAB_ENCRYPTION_KEY is required for org vault encryption')
  }
  return createHash('sha256').update(trimmed, 'utf8').digest()
}
