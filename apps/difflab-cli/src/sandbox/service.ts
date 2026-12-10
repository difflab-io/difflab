import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { MuxBackend } from 'difflab-db'
import { createMuxAdapter, normalizeMuxSession } from '../mux/adapter.js'
import { ensureLocalDockerWorkstation } from './docker.js'
import {
  acquireRemoteSandbox,
  buildZeroTofuSshArgs,
  type AcquireRemoteSandboxOptions,
  type RemoteSandboxHandle,
} from './ssh.js'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

/** Dedicated Herdr session name used when running Difflab flows in a local user-machine sandbox. */
export const LOCAL_HERDR_SANDBOX_SESSION = 'difflab'

// Types -----------------------------------------------------------------------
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

/** Build the default `agy -p ...` command for a flow launch, single-quoting multi-line prompts for POSIX shells. */
export function buildFlowCommand(flowName: string, prompt?: string): string {
  const trimmed = prompt?.trim()
  const header = `/difflab-flow go ${flowName}`
  const fullPrompt = trimmed ? `${header}\n\n${trimmed}` : header
  return `agy -p '${fullPrompt.replace(/'/g, "'\\''")}'`
}

/** Read a multi-line prompt from stdin (interactive TTY or piped/heredoc). */
export async function readPromptFromStdin(
  stdin: NodeJS.ReadableStream = process.stdin,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  if ('isTTY' in stdin && (stdin as NodeJS.ReadStream).isTTY) {
    stderr.write('Enter prompt (press Ctrl-D when done):\n')
  }
  const chunks: Buffer[] = []
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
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
