import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { SandboxRuntimeError } from '../errors.js'
import {
  defineSandboxRuntime,
  type AcquireSandboxRequest,
  type SandboxHandle,
  type SandboxRuntime,
  type SandboxStatusInfo,
} from '../types.js'
import { filterSandboxContainerEnv } from './env-filter.js'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const DEFAULT_DOCKER_IMAGE = 'debian:bookworm-slim'
const DEFAULT_LOG_TAIL_LINES = 100
const DEFAULT_LOG_TAIL_MAX_BYTES = 16_384

/** Docker label applied to every container managed by `DockerSandboxRuntime`. */
export const DIFFLAB_MANAGED_DOCKER_LABEL = 'difflab.managed=true'

// Types -----------------------------------------------------------------------
/** Configuration options for `createDockerSandboxRuntime`. */
export type DockerSandboxRuntimeOptions = {
  readonly defaultImage?: string
  readonly network?: string
  readonly dockerBin?: string
}

/** Options for running a disposable job container synchronously with cancellation/fencing support. */
export type RunDockerJobOptions = {
  readonly containerName: string
  readonly image?: string
  readonly command: readonly string[]
  readonly workdir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly bindMounts?: readonly { readonly hostPath: string; readonly containerPath: string }[]
  readonly labels?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
  readonly dockerBin?: string
  readonly maxTailLines?: number
  readonly onContainerStarted?: (containerIdOrName: string) => void
}

/** Result returned when a disposable local Docker job container exits or is killed. */
export type RunDockerJobResult = {
  readonly exitCode: number
  readonly logTail: string
  readonly aborted: boolean
}

// API -------------------------------------------------------------------------
/**
 * Create the shared zero-SSH Docker `SandboxRuntime` driver used both server-side
 * (`SANDBOX_RUNTIME=docker`) and client-side (`difflab sandbox up --sandbox=docker`).
 * Never exposes inbound ports (`-p`), never runs `sshd`, and strips control-plane secrets.
 */
export function createDockerSandboxRuntime(
  options: DockerSandboxRuntimeOptions = {},
): SandboxRuntime {
  const dockerBin = options.dockerBin ?? 'docker'
  const defaultImage = options.defaultImage ?? DEFAULT_DOCKER_IMAGE

  return defineSandboxRuntime({
    kind() {
      return 'docker'
    },

    async acquire(req: AcquireSandboxRequest): Promise<SandboxHandle> {
      const image = req.image?.trim() || defaultImage
      const containerName = sanitizeDockerName(`difflab-sb-${req.sandboxId}`)
      const safeEnv = filterSandboxContainerEnv(req.env)
      const args: string[] = [
        'run',
        '-d',
        '--name',
        containerName,
        '--security-opt',
        'no-new-privileges:true',
        '--label',
        DIFFLAB_MANAGED_DOCKER_LABEL,
        '--label',
        `difflab.sandbox_id=${req.sandboxId}`,
        '--label',
        `difflab.organization_id=${req.organizationId}`,
      ]

      if (req.jobId) {
        args.push('--label', `difflab.job_id=${req.jobId}`)
      }
      if (req.workspaceId) {
        args.push('--label', `difflab.workspace_id=${req.workspaceId}`)
      }
      if (options.network) {
        args.push('--network', options.network)
      }
      for (const [labelKey, labelValue] of Object.entries(req.labels ?? {})) {
        args.push('--label', `${labelKey}=${labelValue}`)
      }
      for (const mount of req.bindMounts ?? []) {
        args.push('-v', `${mount.hostPath}:${mount.containerPath}`)
      }
      if (req.workdir) {
        args.push('-w', req.workdir)
      }
      for (const [envKey, envValue] of Object.entries(safeEnv)) {
        args.push('-e', `${envKey}=${envValue}`)
      }

      args.push(image)
      if (req.command && req.command.length > 0) {
        args.push(...req.command)
      } else {
        args.push('sleep', 'infinity')
      }

      try {
        await execFileAsync(dockerBin, args)
      } catch (error) {
        await removeDockerContainerForce(containerName, dockerBin).catch(() => undefined)
        const msg = formatExecError(error)
        throw new SandboxRuntimeError(`Failed to acquire Docker sandbox ${containerName}: ${msg}`, {
          cause: error,
        })
      }

      return {
        externalRef: containerName,
        runtimeKind: 'docker',
        runtimeClass: 'default',
        status: 'ready',
        image,
      }
    },

    async status(externalRef: string): Promise<SandboxStatusInfo> {
      try {
        const { stdout } = await execFileAsync(dockerBin, [
          'inspect',
          '-f',
          '{{.State.Status}}|{{.State.ExitCode}}',
          externalRef,
        ])
        const [rawState = '', rawExit = ''] = stdout.trim().split('|')
        const exitCode = rawExit !== '' ? Number.parseInt(rawExit, 10) : null
        if (rawState === 'running') {
          return { externalRef, status: 'ready', exitCode: null }
        }
        if (rawState === 'created' || rawState === 'restarting') {
          return { externalRef, status: 'provisioning', exitCode: null }
        }
        if (rawState === 'paused') {
          return { externalRef, status: 'hibernated', exitCode: null }
        }
        return {
          externalRef,
          status: 'terminated',
          exitCode: Number.isFinite(exitCode) ? exitCode : null,
        }
      } catch {
        return { externalRef, status: 'terminated', exitCode: null }
      }
    },

    async release(externalRef: string): Promise<void> {
      await removeDockerContainerForce(externalRef, dockerBin)
    },
  })
}

/**
 * Execute a job command inside a disposable zero-SSH Docker container (`--rm` + forced cleanup on abort/fence),
 * returning exit code and a bounded failure/output `logTail`.
 */
export async function runDockerJobContainer(
  options: RunDockerJobOptions,
): Promise<RunDockerJobResult> {
  const dockerBin = options.dockerBin ?? 'docker'
  const image = options.image?.trim() || DEFAULT_DOCKER_IMAGE
  const containerName = sanitizeDockerName(options.containerName)
  const safeEnv = filterSandboxContainerEnv(options.env)

  const args: string[] = [
    'run',
    '--rm',
    '--name',
    containerName,
    '--security-opt',
    'no-new-privileges:true',
    '--label',
    DIFFLAB_MANAGED_DOCKER_LABEL,
  ]
  for (const [k, v] of Object.entries(options.labels ?? {})) {
    args.push('--label', `${k}=${v}`)
  }
  for (const mount of options.bindMounts ?? []) {
    args.push('-v', `${mount.hostPath}:${mount.containerPath}`)
  }
  if (options.workdir) {
    args.push('-w', options.workdir)
  }
  for (const [k, v] of Object.entries(safeEnv)) {
    args.push('-e', `${k}=${v}`)
  }
  args.push(image, ...options.command)

  let aborted = false
  const lines: string[] = []
  const maxLines = options.maxTailLines ?? DEFAULT_LOG_TAIL_LINES

  const pushChunk = (chunk: Buffer) => {
    const text = chunk.toString('utf8')
    for (const line of text.split(/\r?\n/)) {
      if (line.length === 0) continue
      lines.push(line)
      if (lines.length > maxLines * 2) {
        lines.splice(0, lines.length - maxLines)
      }
    }
  }

  const exitCode = await new Promise<number>((resolveExit) => {
    const child = spawn(dockerBin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    options.onContainerStarted?.(containerName)

    child.stdout?.on('data', pushChunk)
    child.stderr?.on('data', pushChunk)

    const onAbort = () => {
      aborted = true
      void removeDockerContainerForce(containerName, dockerBin).finally(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          // Process already exited.
        }
      })
    }

    if (options.signal?.aborted) {
      onAbort()
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }

    child.on('error', (error) => {
      pushChunk(Buffer.from(`docker spawn error: ${error.message}\n`))
      options.signal?.removeEventListener('abort', onAbort)
      resolveExit(1)
    })

    child.on('exit', (code) => {
      options.signal?.removeEventListener('abort', onAbort)
      resolveExit(code ?? (aborted ? 137 : 1))
    })
  })

  // Guarantee zero orphan containers even if `docker run --rm` was interrupted mid-flight.
  await removeDockerContainerForce(containerName, dockerBin)

  return {
    exitCode,
    logTail: boundLogTail(lines, maxLines, DEFAULT_LOG_TAIL_MAX_BYTES),
    aborted,
  }
}

/** Force-remove a Docker container by name or ID, ignoring "No such container" errors. */
export async function removeDockerContainerForce(
  containerNameOrId: string,
  dockerBin = 'docker',
): Promise<void> {
  try {
    await execFileAsync(dockerBin, ['rm', '-f', containerNameOrId])
  } catch (error) {
    const msg = formatExecError(error)
    if (/no such container|already in progress|is not running/i.test(msg)) {
      return
    }
    throw new SandboxRuntimeError(
      `Failed to remove Docker container ${containerNameOrId}: ${msg}`,
      {
        cause: error,
      },
    )
  }
}

/** List Docker containers carrying `difflab.managed=true` (and optional extra label filter). */
export async function listManagedDockerContainers(
  extraLabelFilter?: string,
  dockerBin = 'docker',
): Promise<string[]> {
  const args = ['ps', '-a', '--filter', `label=${DIFFLAB_MANAGED_DOCKER_LABEL}`]
  if (extraLabelFilter) {
    args.push('--filter', `label=${extraLabelFilter}`)
  }
  args.push('--format', '{{.Names}}')
  const { stdout } = await execFileAsync(dockerBin, args)
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** Bound collected output lines to at most `maxLines` lines and `maxBytes` bytes. */
export function boundLogTail(
  lines: readonly string[],
  maxLines = DEFAULT_LOG_TAIL_LINES,
  maxBytes = DEFAULT_LOG_TAIL_MAX_BYTES,
): string {
  const slice = lines.slice(-maxLines).join('\n')
  if (Buffer.byteLength(slice, 'utf8') <= maxBytes) return slice
  return slice.slice(-maxBytes)
}

// Helpers ---------------------------------------------------------------------
function sanitizeDockerName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
  return cleaned || 'difflab-sandbox'
}

function formatExecError(error: unknown): string {
  if (error && typeof error === 'object' && 'stderr' in error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    if (stderr) return stderr
  }
  return error instanceof Error ? error.message : String(error)
}
