import { SSH, SshPrivateKey, SshPublicKey } from '@peculiar/ssh'

// Constants -------------------------------------------------------------------
const ED25519_PUBKEY_RE = /^ssh-ed25519\s+([A-Za-z0-9+/]+={0,2})(?:\s+[^\r\n]+)?$/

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
 * using `@peculiar/ssh` (WebCrypto-backed, no `ssh-keygen` binary required).
 */
export async function signOpenSshUserCertificate(input: SignOpenSshUserCertInput): Promise<string> {
  if (!isValidEd25519PublicKey(input.clientPublicKey)) {
    throw new TypeError('Invalid ssh-ed25519 public key')
  }

  const ttlMinutes = Math.min(Math.max(input.ttlMinutes ?? 30, 5), 60)
  const clientKey = await SshPublicKey.fromSSH(input.clientPublicKey.trim())
  const caPrivateKey = await SshPrivateKey.fromSSH(normalizePem(input.caPrivateKeyPem))
  const caPublicKey = await caPrivateKey.getPublicKey()

  const nowSec = Math.floor(Date.now() / 1000)
  const extensions = Object.fromEntries(
    (input.extensions ?? DEFAULT_USER_CERT_EXTENSIONS).map((ext) => [ext, '']),
  )

  const cert = await SSH.createCertificate(clientKey)
    .setType('user')
    .setSerialRandom(8)
    .setKeyId(input.keyId)
    .setValidPrincipals([input.principal])
    .setValidity(BigInt(nowSec - 60), BigInt(nowSec + ttlMinutes * 60))
    .setExtensions(extensions)
    .sign({
      signatureKey: caPublicKey,
      privateKey: caPrivateKey.toWebCrypto(),
    })

  const serialized = (await cert.toSSH()).trim()
  return `${serialized} ${input.keyId}`
}

/** Generate an ephemeral Ed25519 OpenSSH keypair via `@peculiar/ssh`. */
export async function generateEd25519Keypair(comment = 'difflab'): Promise<OpenSshKeypair> {
  const { publicKey, privateKey } = await SSH.createKeyPair('ed25519')
  const [privateKeyPem, publicKeyLine] = await Promise.all([privateKey.toSSH(), publicKey.toSSH()])
  return {
    privateKey: privateKeyPem.endsWith('\n') ? privateKeyPem : `${privateKeyPem}\n`,
    publicKey: `${publicKeyLine.trim()} ${comment}`,
  }
}

// Helpers ---------------------------------------------------------------------
function normalizePem(raw: string): string {
  const normalized = raw.includes('\\n') ? raw.replaceAll('\\n', '\n') : raw
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`
}
