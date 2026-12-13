import { execFile, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { MuxBackend } from 'difflab-db'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// Types -----------------------------------------------------------------------
/** Remote sandbox connection handle returned by `POST /api/sandboxes/acquire`. */
export type RemoteSandboxHandle = {
  readonly sandboxId: string
  readonly sessionId: string
  readonly instanceName: string
  readonly transport: {
    readonly kind: 'ssh'
    readonly host: string
    readonly port: number
    readonly user: string
    readonly hostPublicKey: string
    readonly signedUserCert: string
    readonly proxyCommand?: string
  }
  readonly mux: {
    readonly backend: MuxBackend
    readonly session: string
    readonly attachCommand: string
  }
  readonly status: 'ready' | 'bootstrapping'
  readonly needsBootstrap?: boolean
}

/** Options for acquiring a remote sandbox over HTTPS from `difflab-web`. */
export type AcquireRemoteSandboxOptions = {
  readonly apiUrl: string
  readonly token: string
  readonly orgSlug: string
  readonly workspaceKey: string
  readonly muxBackend?: MuxBackend
  readonly flowRunId?: string
  readonly home?: string
  readonly fetchImpl?: typeof fetch
}

// API -------------------------------------------------------------------------
/** Acquire a remote sandbox handle and short-lived SSH User CA certificate from `difflab-web`. */
export async function acquireRemoteSandbox(options: AcquireRemoteSandboxOptions): Promise<{
  readonly handle: RemoteSandboxHandle
  readonly keyPath: string
  readonly certPath: string
  readonly knownHostsPath: string
  readonly sshConfigPath: string
}> {
  const home = resolve(options.home ?? homedir())
  const sshDir = join(home, '.difflab', 'ssh')
  await mkdir(sshDir, { recursive: true, mode: 0o700 })
  const keyPath = join(sshDir, 'id_ed25519')
  const pubPath = `${keyPath}.pub`

  try {
    await readFile(pubPath, 'utf8')
  } catch {
    await execFileAsync('ssh-keygen', [
      '-t',
      'ed25519',
      '-N',
      '',
      '-C',
      'difflab-cli',
      '-f',
      keyPath,
    ])
  }
  const clientPublicKey = (await readFile(pubPath, 'utf8')).trim()

  const fetchImpl = options.fetchImpl ?? fetch
  const url = `${options.apiUrl.replace(/\/+$/, '')}/api/sandboxes/acquire`
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${options.token}`,
    'x-difflab-api-version': '0.18.0',
  }
  const bypassHeader = process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim()
  const bypassValue = process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim()
  if (bypassHeader && bypassValue) {
    headers[bypassHeader] = bypassValue
  }
  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      orgSlug: options.orgSlug,
      workspaceKey: options.workspaceKey,
      clientPublicKey,
      muxBackend: options.muxBackend,
      flowRunId: options.flowRunId,
    }),
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`Sandbox acquire failed (HTTP ${response.status}): ${text}`)
  }

  const handle = (await response.json()) as RemoteSandboxHandle
  const certPath = join(sshDir, `${handle.instanceName}-cert.pub`)
  const knownHostsPath = join(sshDir, `${handle.instanceName}.known_hosts`)
  const sshConfigPath = join(sshDir, 'config')

  await writeFile(certPath, `${handle.transport.signedUserCert.trim()}\n`, { mode: 0o600 })
  const knownHostLine = handle.transport.hostPublicKey
    ? `[${handle.transport.host}]:${handle.transport.port} ${handle.transport.hostPublicKey}\n${handle.transport.host} ${handle.transport.hostPublicKey}\n`
    : ''
  await writeFile(knownHostsPath, knownHostLine, { mode: 0o600 })
  await chmod(keyPath, 0o600).catch(() => {})

  const hostBlock = [
    `Host ${handle.instanceName}`,
    `  HostName ${handle.transport.host}`,
    `  Port ${handle.transport.port}`,
    `  User ${handle.transport.user}`,
    `  IdentityFile ${keyPath}`,
    `  CertificateFile ${certPath}`,
    `  UserKnownHostsFile ${knownHostsPath}`,
    `  StrictHostKeyChecking ${handle.transport.hostPublicKey ? 'yes' : 'accept-new'}`,
    ...(handle.transport.proxyCommand ? [`  ProxyCommand ${handle.transport.proxyCommand}`] : []),
    '',
  ].join('\n')
  await writeFile(sshConfigPath, hostBlock, { mode: 0o600 })

  return { handle, keyPath, certPath, knownHostsPath, sshConfigPath }
}

/** Build the OpenSSH argument list for zero-TOFU certificate-authenticated SSH commands. */
export function buildZeroTofuSshArgs(input: {
  readonly handle: RemoteSandboxHandle
  readonly keyPath: string
  readonly certPath: string
  readonly knownHostsPath: string
  readonly tty?: boolean
  readonly remoteCommand?: string
}): string[] {
  const args: string[] = []
  if (input.tty) args.push('-t')
  args.push(
    '-i',
    input.keyPath,
    '-o',
    `CertificateFile=${input.certPath}`,
    '-o',
    `UserKnownHostsFile=${input.knownHostsPath}`,
    '-o',
    `StrictHostKeyChecking=${input.handle.transport.hostPublicKey ? 'yes' : 'accept-new'}`,
    '-o',
    'BatchMode=yes',
    '-p',
    String(input.handle.transport.port),
  )
  if (input.handle.transport.proxyCommand) {
    args.push('-o', `ProxyCommand=${input.handle.transport.proxyCommand}`)
  }
  args.push(`${input.handle.transport.user}@${input.handle.transport.host}`)
  if (input.remoteCommand) {
    args.push('--', input.remoteCommand)
  }
  return args
}

/** Attach interactively to a remote sandbox over SSH (native Herdr remote machine or `ssh -t`). */
export async function attachToRemoteSandbox(input: {
  readonly handle: RemoteSandboxHandle
  readonly keyPath: string
  readonly certPath: string
  readonly knownHostsPath: string
  readonly directSsh?: boolean
}): Promise<number> {
  const sshArgs = buildZeroTofuSshArgs({
    handle: input.handle,
    keyPath: input.keyPath,
    certPath: input.certPath,
    knownHostsPath: input.knownHostsPath,
    tty: true,
    remoteCommand: input.handle.mux.attachCommand,
  })
  return await new Promise<number>((resolveExit, reject) => {
    const child = spawn('ssh', sshArgs, { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => resolveExit(code ?? 0))
  })
}

/** Create a temporary directory for ephemeral SSH materials and clean it up after `fn` completes. */
export async function withTempSshDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'difflab-ssh-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
