import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const ED25519_PUBKEY_RE = /^ssh-ed25519\s+[A-Za-z0-9+/]+={0,2}(?:\s+[^\r\n]+)?$/

// Types -----------------------------------------------------------------------
/** Input for signing a short-lived OpenSSH user certificate with the Difflab SSH User CA. */
export type SignUserCertInput = {
  readonly caPrivateKeyPem: string
  readonly clientPublicKey: string
  readonly principal: string
  readonly keyId: string
  readonly ttlMinutes?: number
}

/** Generated OpenSSH keypair (private key + public key line). */
export type SshKeypair = {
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

/** Sign `clientPublicKey` with the OpenSSH User CA private key for a short TTL (default 30 min). */
export async function signOpenSshUserCertificate(input: SignUserCertInput): Promise<string> {
  if (!isValidEd25519PublicKey(input.clientPublicKey)) {
    throw new TypeError('Invalid ssh-ed25519 public key')
  }
  const ttlMinutes = Math.min(Math.max(input.ttlMinutes ?? 30, 5), 60)
  const dir = await mkdtemp(join(tmpdir(), 'difflab-ssh-ca-'))
  try {
    const caPath = join(dir, 'ca_key')
    const pubPath = join(dir, 'user.pub')
    const certPath = join(dir, 'user-cert.pub')
    await writeFile(caPath, normalizePem(input.caPrivateKeyPem), { mode: 0o600 })
    await writeFile(pubPath, `${input.clientPublicKey.trim()}\n`, { mode: 0o644 })

    await execFileAsync('ssh-keygen', [
      '-s',
      caPath,
      '-I',
      input.keyId,
      '-n',
      input.principal,
      '-V',
      `-1m:+${ttlMinutes}m`,
      pubPath,
    ])
    const cert = await readFile(certPath, 'utf8')
    return cert.trim()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Generate an ephemeral Ed25519 OpenSSH keypair via `ssh-keygen` (used for dev/test CA or CLI sessions). */
export async function generateEd25519Keypair(comment = 'difflab'): Promise<SshKeypair> {
  const dir = await mkdtemp(join(tmpdir(), 'difflab-ssh-keygen-'))
  try {
    const keyPath = join(dir, 'id_ed25519')
    await execFileAsync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', comment, '-f', keyPath])
    const [privateKey, publicKey] = await Promise.all([
      readFile(keyPath, 'utf8'),
      readFile(`${keyPath}.pub`, 'utf8'),
    ])
    return { privateKey, publicKey: publicKey.trim() }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Helpers ---------------------------------------------------------------------
function normalizePem(raw: string): string {
  const normalized = raw.includes('\\n') ? raw.replaceAll('\\n', '\n') : raw
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`
}
