import { execFile, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { MuxBackend } from 'difflab-db'
import { createMuxAdapter, normalizeMuxSession } from '../mux/adapter.js'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

/** Dedicated Herdr session name used when running Difflab flows in a local user-machine sandbox. */
export const LOCAL_HERDR_SANDBOX_SESSION = 'difflab'
const DEFAULT_LOCAL_DOCKER_IMAGE = 'debian:bookworm-slim'

// Types -----------------------------------------------------------------------
/** Options for `difflab sandbox bootstrap`. */
export type BootstrapWorkstationOptions = {
  readonly instanceName: string
  readonly home?: string
  readonly miseTomlPath?: string
  readonly fnoxTomlPath?: string
  readonly caPubPath?: string
  readonly skipInstall?: boolean
}

/** Result of `difflab sandbox bootstrap`. */
export type BootstrapWorkstationResult = {
  readonly instanceName: string
  readonly miseConfigPath: string
  readonly starshipConfigPath: string
  readonly fnoxConfigPath: string | null
}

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

/** Options for dispatching a flow locally (`host` or `docker`) or remotely (`--remote`). */
export type DispatchFlowToSandboxOptions = {
  readonly flowName: string
  readonly command: string
  readonly cwd: string
  readonly remote: boolean
  readonly localMode: 'host' | 'docker'
  readonly muxBackend: MuxBackend
  readonly dockerImage?: string
  readonly dockerContainerName?: string
  readonly home?: string
  readonly syncCommand?: string
  readonly remoteConfig?: Omit<AcquireRemoteSandboxOptions, 'muxBackend' | 'flowRunId' | 'home'>
}

/** Execution summary returned by `dispatchFlowToSandbox`. */
export type DispatchFlowToSandboxResult = {
  readonly flowDir: string
  readonly flowFile: string
  readonly executionLine: string
  readonly session: string
  readonly syncEnabled?: boolean
  readonly handle?: RemoteSandboxHandle
}

// API -------------------------------------------------------------------------
/** Format the plain Markdown execution metadata line written into `FLOW.md`. */
export function formatFlowExecutionLine(input: {
  mode: 'local' | 'remote'
  localMode?: 'host' | 'docker'
  provider?: string
  instanceName?: string
  muxBackend: MuxBackend
  session: string
}): string {
  if (input.mode === 'remote') {
    return `- **Execution:** remote (${input.provider ?? 'sandbox'}, instance \`${input.instanceName ?? 'remote'}\`, mux \`${input.muxBackend}\`, session \`${input.session}\`)`
  }
  return `- **Execution:** local (${input.localMode ?? 'host'}, mux \`${input.muxBackend}\`, session \`${input.session}\`)`
}

/** Bootstrap mandatory base config, org `mise.toml`, optional `fnox.toml`, and `starship` instance prompt. */
export async function bootstrapWorkstation(
  options: BootstrapWorkstationOptions,
): Promise<BootstrapWorkstationResult> {
  const home = resolve(options.home ?? homedir())
  const miseDir = join(home, '.config', 'mise')
  const starshipPath = join(home, '.config', 'starship.toml')
  const misePath = join(miseDir, 'config.toml')

  await mkdir(miseDir, { recursive: true })
  const orgMise = options.miseTomlPath ? await readFile(options.miseTomlPath, 'utf8') : ''
  const mergedMise = [
    '# Managed by difflab sandbox bootstrap (mandatory base layer)',
    '[env]',
    'DIFFLAB_WORKSTATION = "1"',
    `DIFFLAB_INSTANCE_NAME = ${JSON.stringify(options.instanceName)}`,
    '',
    orgMise.trim(),
    '',
  ].join('\n')
  await writeFile(misePath, mergedMise, 'utf8')

  const starshipToml = [
    '# Managed by difflab sandbox bootstrap',
    'format = "[${env_var.DIFFLAB_INSTANCE_NAME}](bold cyan) $directory$git_branch$character"',
    '',
    '[env_var.DIFFLAB_INSTANCE_NAME]',
    `default = ${JSON.stringify(options.instanceName)}`,
    'format = "[$env_value]($style)"',
    '',
  ].join('\n')
  await writeFile(starshipPath, starshipToml, 'utf8')

  let fnoxConfigPath: string | null = null
  if (options.fnoxTomlPath) {
    const fnoxContent = await readFile(options.fnoxTomlPath, 'utf8')
    fnoxConfigPath = join(home, 'fnox.toml')
    await writeFile(fnoxConfigPath, fnoxContent, 'utf8')
  }

  if (!options.skipInstall) {
    try {
      await execFileAsync('mise', ['trust', misePath])
      await execFileAsync('mise', ['install', '--yes'])
    } catch {
      // Allow bootstrap to succeed in minimal test containers without full tool registry access.
    }
  }

  return {
    instanceName: options.instanceName,
    miseConfigPath: misePath,
    starshipConfigPath: starshipPath,
    fnoxConfigPath,
  }
}

/** Ensure a persistent local Docker workstation container mounting host `~` is running. */
export async function ensureLocalDockerWorkstation(options: {
  home?: string
  image?: string
  containerName?: string
  instanceName?: string
}): Promise<{ containerName: string; reused: boolean }> {
  const home = resolve(options.home ?? homedir())
  const image = options.image ?? DEFAULT_LOCAL_DOCKER_IMAGE
  const username = sanitizeContainerName(userInfo().username || 'dev')
  const containerName = options.containerName ?? `difflab-workstation-${username}`
  const instanceName = options.instanceName ?? containerName

  try {
    const { stdout } = await execFileAsync('docker', [
      'inspect',
      '-f',
      '{{.State.Running}}',
      containerName,
    ])
    if (stdout.trim() === 'true') {
      return { containerName, reused: true }
    }
    await execFileAsync('docker', ['start', containerName])
    return { containerName, reused: true }
  } catch {
    // Container does not exist yet; create persistent workstation mounting host ~.
  }

  await execFileAsync('docker', [
    'run',
    '-d',
    '--name',
    containerName,
    '-v',
    `${home}:${home}`,
    '-w',
    home,
    '-e',
    `HOME=${home}`,
    '-e',
    `DIFFLAB_INSTANCE_NAME=${instanceName}`,
    image,
    'sleep',
    'infinity',
  ])
  return { containerName, reused: false }
}

/** Acquire a remote sandbox handle and short-lived SSH User CA certificate from `difflab-web`. */
export async function acquireRemoteSandbox(options: AcquireRemoteSandboxOptions): Promise<{
  handle: RemoteSandboxHandle
  keyPath: string
  certPath: string
  knownHostsPath: string
  sshConfigPath: string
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
  handle: RemoteSandboxHandle
  keyPath: string
  certPath: string
  knownHostsPath: string
  tty?: boolean
  remoteCommand?: string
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
  handle: RemoteSandboxHandle
  keyPath: string
  certPath: string
  knownHostsPath: string
  directSsh?: boolean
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

/** Dispatch a Difflab flow locally (`host` or persistent `docker`) or remotely (`--remote`), recording execution metadata in `FLOW.md`. */
export async function dispatchFlowToSandbox(
  options: DispatchFlowToSandboxOptions,
): Promise<DispatchFlowToSandboxResult> {
  const now = new Date()
  const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  const runSlug = `${yymmdd}-${normalizeMuxSession(options.flowName)}`
  const session = normalizeMuxSession(`flow-${runSlug}`)
  const flowDir = join(options.cwd, '.difflab', 'flows', runSlug)
  const flowFile = join(flowDir, 'FLOW.md')
  const logsFile = join(flowDir, 'logs.txt')
  await mkdir(flowDir, { recursive: true })

  if (options.remote) {
    if (!options.remoteConfig) {
      throw new Error(
        'Remote flow execution requires API URL, auth token, orgSlug, and workspaceKey',
      )
    }
    const acquired = await acquireRemoteSandbox({
      ...options.remoteConfig,
      muxBackend: options.muxBackend,
      flowRunId: runSlug,
      home: options.home,
    })
    const executionLine = formatFlowExecutionLine({
      mode: 'remote',
      provider: 'sandbox',
      instanceName: acquired.handle.instanceName,
      muxBackend: acquired.handle.mux.backend,
      session: acquired.handle.mux.session,
    })
    await writeFile(
      flowFile,
      `# Flow run: ${options.flowName}\n\n- **Status:** in progress\n${executionLine}\n`,
      'utf8',
    )
    await writeFile(
      logsFile,
      `[${yymmdd}] Remote flow started on ${acquired.handle.instanceName}\n`,
      'utf8',
    )

    const mux = createMuxAdapter(acquired.handle.mux.backend)
    const bootstrapStep = acquired.handle.needsBootstrap
      ? [`difflab sandbox bootstrap --instance ${JSON.stringify(acquired.handle.instanceName)}`]
      : []
    const wrappedRemoteCmd = [
      '(while true; do sleep 15; difflab sync >/dev/null 2>&1 || true; done) &',
      'SYNC_PID=$!',
      "trap 'kill $SYNC_PID 2>/dev/null || true; difflab sync >/dev/null 2>&1 || true' EXIT",
      ...bootstrapStep,
      options.command,
    ].join('\n')
    const remoteShell = mux.remoteLaunchShellCommand(
      acquired.handle.mux.session,
      wrappedRemoteCmd,
      '$HOME',
    )
    const sshArgs = buildZeroTofuSshArgs({
      handle: acquired.handle,
      keyPath: acquired.keyPath,
      certPath: acquired.certPath,
      knownHostsPath: acquired.knownHostsPath,
      remoteCommand: remoteShell,
    })
    await execFileAsync('ssh', sshArgs)
    return {
      flowDir,
      flowFile,
      executionLine,
      session: acquired.handle.mux.session,
      handle: acquired.handle,
    }
  }

  const localSession = options.muxBackend === 'herdr' ? LOCAL_HERDR_SANDBOX_SESSION : session
  const syncEnabled = await hasLocalCloudCredentials(options.home)
  const localCommand = syncEnabled
    ? wrapCommandWithSyncHeartbeat(options.command, options.syncCommand ?? 'difflab sync')
    : options.command

  const executionLine = formatFlowExecutionLine({
    mode: 'local',
    localMode: options.localMode,
    muxBackend: options.muxBackend,
    session: localSession,
  })
  await writeFile(
    flowFile,
    `# Flow run: ${options.flowName}\n\n- **Status:** in progress\n${executionLine}\n`,
    'utf8',
  )
  await writeFile(
    logsFile,
    `[${yymmdd}] Local (${options.localMode}) flow started in ${options.muxBackend} (session ${localSession})\n`,
    'utf8',
  )

  if (options.localMode === 'docker') {
    const { containerName } = await ensureLocalDockerWorkstation({
      home: options.home,
      image: options.dockerImage,
      containerName: options.dockerContainerName,
    })
    await execFileAsync('docker', [
      'exec',
      '-w',
      options.cwd,
      containerName,
      'bash',
      '-lc',
      localCommand,
    ])
    return { flowDir, flowFile, executionLine, session: localSession, syncEnabled }
  }

  const mux = createMuxAdapter(options.muxBackend)
  await mux.launchCommand(localSession, localCommand, options.cwd)
  return { flowDir, flowFile, executionLine, session: localSession, syncEnabled }
}

// Helpers ---------------------------------------------------------------------
async function hasLocalCloudCredentials(home?: string): Promise<boolean> {
  if (process.env.DIFFLAB_API_TOKEN?.trim()) return true
  const baseHome = home ?? process.env.DIFFLAB_HOME ?? homedir()
  for (const candidate of [
    join(baseHome, 'credentials.json'),
    join(baseHome, '.difflab', 'credentials.json'),
  ]) {
    try {
      const raw = await readFile(candidate, 'utf8')
      if (raw.trim().length > 2) return true
    } catch {
      // Missing or unreadable credential file means offline/local-only mode.
    }
  }
  return false
}

function wrapCommandWithSyncHeartbeat(command: string, syncCommand: string): string {
  const script = [
    `(while true; do sleep 15; (${syncCommand}) >/dev/null 2>&1 || true; done) &`,
    'SYNC_PID=$!',
    `trap 'kill $SYNC_PID 2>/dev/null || true; (${syncCommand}) >/dev/null 2>&1 || true' EXIT`,
    command,
  ].join('\n')
  return `bash -lc '${script.replaceAll("'", "'\\''")}'`
}
function sanitizeContainerName(value: string): string {
  return value.toLowerCase().replaceAll(/[^a-z0-9_.-]+/g, '-') || 'dev'
}

export async function withTempSshDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'difflab-ssh-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
