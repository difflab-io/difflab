import { randomBytes } from 'node:crypto'
import sshpk from 'sshpk'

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
 * using `sshpk` (no `ssh-keygen` binary required).
 */
export async function signOpenSshUserCertificate(input: SignOpenSshUserCertInput): Promise<string> {
  if (!isValidEd25519PublicKey(input.clientPublicKey)) {
    throw new TypeError('Invalid ssh-ed25519 public key')
  }

  const ttlMinutes = Math.min(Math.max(input.ttlMinutes ?? 30, 5), 60)
  const clientKey = sshpk.parseKey(input.clientPublicKey.trim(), 'ssh')
  const caKey = sshpk.parsePrivateKey(normalizePem(input.caPrivateKeyPem), 'openssh')

  const nowMs = Date.now()
  const extensions = (input.extensions ?? DEFAULT_USER_CERT_EXTENSIONS).map((name) => ({
    critical: false,
    name,
    data: Buffer.alloc(0),
  }))

  // sshpk's @types/sshpk omits `signatures` on Certificate constructor options, though openssh-cert.js reads `signatures.openssh.{keyId,exts}`.
  const cert = new sshpk.Certificate({
    subjects: [sshpk.identityForUser(input.principal)],
    issuer: sshpk.identityForUser('difflab-ca'),
    subjectKey: clientKey,
    issuerKey: caKey.toPublic(),
    serial: randomBytes(8),
    validFrom: new Date(nowMs - 60_000),
    validUntil: new Date(nowMs + ttlMinutes * 60_000),
    signatures: {
      openssh: {
        keyId: input.keyId,
        exts: extensions,
      },
    },
  } as unknown as ConstructorParameters<typeof sshpk.Certificate>[0])

  cert.signWith(caKey)
  return cert.toString('openssh', { comment: input.keyId })
}

/** Generate an ephemeral Ed25519 OpenSSH keypair via `sshpk`. */
export async function generateEd25519Keypair(comment = 'difflab'): Promise<OpenSshKeypair> {
  const privateKey = sshpk.generatePrivateKey('ed25519')
  const privateKeyPem = privateKey.toString('openssh')
  const publicKeyLine = privateKey.toPublic().toString('ssh', { comment })
  return {
    privateKey: privateKeyPem.endsWith('\n') ? privateKeyPem : `${privateKeyPem}\n`,
    publicKey: publicKeyLine.trim(),
  }
}

// Helpers ---------------------------------------------------------------------
function normalizePem(raw: string): string {
  const normalized = raw.includes('\\n') ? raw.replaceAll('\\n', '\n') : raw
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`
}
