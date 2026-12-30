import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { create } from '@bufbuild/protobuf'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { createSandboxClients, type SandboxServiceClients } from '../client.js'
import {
  boundLogTail,
  removeDockerContainerForce,
  runDockerJobContainer,
} from '../drivers/docker.js'
import { filterSandboxContainerEnv } from '../drivers/env-filter.js'
import {
  ExecutionEnvironment,
  JobStatus,
  JobUsageSchema,
  SandboxRuntimeKind,
  type ExecutionJob,
} from '../proto.js'

// Constants -------------------------------------------------------------------
const CONNECT_PID_FILE = 'connect-runner.json'
const CONNECT_CONTAINERS_FILE = 'connect-runner-containers.json'
const DEFAULT_CLAIM_TIMEOUT_MS = 30_000
const DEFAULT_DOCKER_IMAGE = 'debian:bookworm-slim'
const DEFAULT_RECONNECT_BASE_MS = 300
const DEFAULT_RECONNECT_MAX_MS = 5_000

// Types -----------------------------------------------------------------------
/** Local or remote isolation mode for `ConnectSandboxRunner`. */
export type ConnectRunnerSandboxMode = 'host' | 'docker'

/** Persisted PID metadata for `difflab sandbox up -d` / `down`. */
export type ConnectRunnerPidState = {
  readonly pid: number
  readonly runnerId: string
  readonly runnerKey: string
  readonly displayName: string
  readonly environment: 'local' | 'remote'
  readonly runtimeKind: ConnectRunnerSandboxMode
  readonly sandboxApiUrl: string
  readonly startedAt: string
}

/** Configuration options for `ConnectSandboxRunner`. */
export type ConnectSandboxRunnerOptions = {
  readonly sandboxApiUrl: string
  readonly organizationId: string
  readonly token: string
  readonly environment?: 'local' | 'remote'
  readonly sandboxMode?: ConnectRunnerSandboxMode
  readonly userId?: string | null
  readonly sandboxId?: string | null
  readonly runnerKey?: string
  readonly displayName?: string
  readonly muxBackend?: 'herdr' | 'tmux' | 'none'
  readonly maxConcurrency?: number
  readonly dockerImage?: string
  readonly workdir?: string
  readonly home?: string
  readonly once?: boolean
  readonly targetJobId?: string | null
  readonly claimTimeoutMs?: number
  readonly heartbeatIntervalMs?: number
  readonly exitOnJobFailure?: boolean
  readonly httpVersion?: '1.1' | '2'
  readonly logger?: ILogLayer
  readonly env?: NodeJS.ProcessEnv
  readonly onEvent?: (event: string, data?: Record<string, unknown>) => void
}

/** Summary returned when `ConnectSandboxRunner.run()` exits. */
export type ConnectSandboxRunnerResult = {
  readonly exitCode: number
  readonly runnerId: string
  readonly jobsProcessed: number
  readonly jobsFailed: number
  readonly jobsCanceled: number
  readonly jobsFenced: number
  readonly streamReconnects: number
  readonly reason: 'shutdown' | 'once_complete' | 'claim_timeout' | 'job_failed'
}

type ActiveExecution = {
  readonly job: ExecutionJob
  readonly leaseToken: string
  readonly abortController: AbortController
  containerName: string | null
  hostPid: number | null
  fenced: boolean
  canceled: boolean
  donePromise: Promise<void>
}

// API -------------------------------------------------------------------------
/**
 * Outbound ConnectRPC runner daemon (`difflab sandbox up [--sandbox=host|docker]`, `--once`)
 * connecting to `apps/difflab-sandbox-api` with zero inbound ports, automatic stream reconnect,
 * lease fencing cleanup, `CancelJob` termination, and zero-orphan local Docker container management.
 */
export class ConnectSandboxRunner {
  private readonly options: ConnectSandboxRunnerOptions
  private readonly clients: SandboxServiceClients
  private readonly logger: ILogLayer
  private readonly environment: 'local' | 'remote'
  private readonly sandboxMode: ConnectRunnerSandboxMode
  private readonly maxConcurrency: number
  private readonly active = new Map<string, ActiveExecution>()
  private readonly shutdownController = new AbortController()
  private runnerId = ''
  private heartbeatIntervalMs = 15_000
  private jobsProcessed = 0
  private jobsFailed = 0
  private jobsCanceled = 0
  private jobsFenced = 0
  private streamReconnects = 0
  private stopped = false

  constructor(options: ConnectSandboxRunnerOptions) {
    this.options = options
    this.environment = options.environment ?? 'local'
    this.sandboxMode = options.sandboxMode ?? 'host'
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 2)
    this.logger = options.logger ?? createAppLogger(['difflab', 'sandbox', 'connect-runner'])
    this.clients = createSandboxClients({
      baseUrl: options.sandboxApiUrl,
      httpVersion: options.httpVersion ?? '1.1',
      getToken: () => options.token,
    })
  }

  /** Request graceful shutdown, aborting any running jobs and cleaning local containers. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const exec of this.active.values()) {
      exec.canceled = true
      exec.abortController.abort()
    }
    this.shutdownController.abort()
  }

  /** Run the outbound ConnectRPC runner loop until stopped or `--once` completes. */
  async run(): Promise<ConnectSandboxRunnerResult> {
    const runnerKey =
      this.options.runnerKey?.trim() ||
      `${this.environment}-${this.sandboxMode}-${hostname().toLowerCase()}`
    const displayName =
      this.options.displayName?.trim() || `${hostname()} (${this.environment}/${this.sandboxMode})`

    const reg = await this.clients.runner.registerRunner({
      organizationId: this.options.organizationId,
      userId: this.environment === 'local' ? (this.options.userId?.trim() ?? '') : '',
      sandboxId: this.options.sandboxId?.trim() ?? '',
      runnerKey,
      displayName,
      environment:
        this.environment === 'local' ? ExecutionEnvironment.LOCAL : ExecutionEnvironment.REMOTE,
      runtimeKind:
        this.sandboxMode === 'docker' ? SandboxRuntimeKind.DOCKER : SandboxRuntimeKind.HOST,
      muxBackend: this.options.muxBackend ?? 'none',
      maxConcurrency: this.maxConcurrency,
    })

    if (!reg.runner?.id) {
      throw new Error('RegisterRunner did not return a runner ID')
    }
    this.runnerId = reg.runner.id
    this.heartbeatIntervalMs =
      this.options.heartbeatIntervalMs ?? Math.max(2_000, reg.heartbeatIntervalMs || 15_000)

    this.emit('runner.registered', {
      runner_id: this.runnerId,
      environment: this.environment,
      runtime_kind: this.sandboxMode,
    })

    if (this.options.home) {
      await writeConnectRunnerPidState(this.options.home, {
        pid: process.pid,
        runnerId: this.runnerId,
        runnerKey,
        displayName,
        environment: this.environment,
        runtimeKind: this.sandboxMode,
        sandboxApiUrl: this.options.sandboxApiUrl,
        startedAt: new Date().toISOString(),
      })
    }

    const onSignal = () => this.stop()
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)

    let reason: ConnectSandboxRunnerResult['reason']
    try {
      if (this.options.once) {
        reason = await this.runOnceLoop()
      } else {
        await this.runStreamLoop()
        reason = 'shutdown'
      }
      await Promise.allSettled([...this.active.values()].map((item) => item.donePromise))
    } finally {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
      await this.cleanupAllTrackedContainers()
      if (this.options.home) {
        await removeConnectRunnerPidState(this.options.home)
      }
    }

    const exitCode =
      reason === 'claim_timeout'
        ? 1
        : this.options.exitOnJobFailure && (this.jobsFailed > 0 || this.jobsFenced > 0)
          ? 1
          : 0

    return {
      exitCode,
      runnerId: this.runnerId,
      jobsProcessed: this.jobsProcessed,
      jobsFailed: this.jobsFailed,
      jobsCanceled: this.jobsCanceled,
      jobsFenced: this.jobsFenced,
      streamReconnects: this.streamReconnects,
      reason:
        this.options.exitOnJobFailure && this.jobsFailed > 0 && reason === 'once_complete'
          ? 'job_failed'
          : reason,
    }
  }

  // Helpers -------------------------------------------------------------------
  private async runOnceLoop(): Promise<ConnectSandboxRunnerResult['reason']> {
    const deadline = Date.now() + (this.options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS)
    while (!this.stopped && Date.now() < deadline) {
      const started = await this.tryClaimOne()
      if (started) {
        await started.donePromise
        return 'once_complete'
      }
      await sleepWithSignal(250, this.shutdownController.signal)
    }
    return this.stopped ? 'shutdown' : 'claim_timeout'
  }

  private async runStreamLoop(): Promise<void> {
    let reconnectDelay = DEFAULT_RECONNECT_BASE_MS
    let attempts = 0

    while (!this.stopped) {
      if (attempts > 0) {
        this.streamReconnects += 1
        this.emit('runner.stream_reconnect', {
          runner_id: this.runnerId,
          attempt: attempts,
          delay_ms: reconnectDelay,
        })
        await sleepWithSignal(reconnectDelay, this.shutdownController.signal)
        if (this.stopped) break
        reconnectDelay = Math.min(DEFAULT_RECONNECT_MAX_MS, reconnectDelay * 2)
      }
      attempts += 1

      try {
        const stream = this.clients.runner.watchAssignments(
          {
            organizationId: this.options.organizationId,
            runnerId: this.runnerId,
            activeJobIds: [...this.active.keys()],
          },
          { signal: this.shutdownController.signal },
        )

        let receivedFirst = false
        for await (const evt of stream) {
          if (!receivedFirst) {
            receivedFirst = true
            reconnectDelay = DEFAULT_RECONNECT_BASE_MS
          }
          if (this.stopped) break

          if (evt.eventKind === 'job_canceled' && evt.jobId) {
            const running = this.active.get(evt.jobId)
            if (running) {
              running.canceled = true
              running.abortController.abort()
              this.emit('runner.job_cancel_signal', { job_id: evt.jobId })
            }
          } else if (evt.eventKind === 'job_fenced' && evt.jobId) {
            const running = this.active.get(evt.jobId)
            if (running) {
              running.fenced = true
              running.abortController.abort()
              this.emit('runner.job_fence_signal', { job_id: evt.jobId })
            }
          } else if (evt.eventKind === 'job_available') {
            await this.drainClaimableJobs()
          }
        }
      } catch (error) {
        if (this.stopped || this.shutdownController.signal.aborted) break
        this.logger
          .withMetadata({
            runner_id: this.runnerId,
            error: error instanceof Error ? error.message : String(error),
          })
          .warn('connect-runner.stream.disconnected')
      }
    }
  }

  private async drainClaimableJobs(): Promise<void> {
    while (!this.stopped && this.active.size < this.maxConcurrency) {
      const started = await this.tryClaimOne()
      if (!started) break
    }
  }

  private async tryClaimOne(): Promise<ActiveExecution | null> {
    if (this.stopped || this.active.size >= this.maxConcurrency) return null
    const claimed = await this.clients.runner.claimJob({
      organizationId: this.options.organizationId,
      runnerId: this.runnerId,
      targetJobId: this.options.targetJobId?.trim() ?? '',
    })
    if (!claimed.claimed || !claimed.job) return null

    const job = claimed.job
    const leaseToken = claimed.leaseToken
    const syncToken = claimed.syncToken
    const abortController = new AbortController()
    let resolveDone!: () => void
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve
    })

    const exec: ActiveExecution = {
      job,
      leaseToken,
      abortController,
      containerName: null,
      hostPid: null,
      fenced: false,
      canceled: false,
      donePromise,
    }
    this.active.set(job.id, exec)

    this.emit('runner.job_claimed', {
      runner_id: this.runnerId,
      job_id: job.id,
      runtime_kind: this.sandboxMode,
    })

    void this.executeClaimedJob(exec, syncToken).finally(() => {
      this.active.delete(job.id)
      resolveDone()
    })
    return exec
  }

  private async executeClaimedJob(exec: ActiveExecution, syncToken: string): Promise<void> {
    const startedMs = Date.now()
    const job = exec.job

    // Transition job LEASED -> RUNNING immediately and start periodic lease heartbeats.
    const initialHb = await this.clients.runner
      .heartbeatJob({
        organizationId: this.options.organizationId,
        runnerId: this.runnerId,
        jobId: job.id,
        leaseToken: exec.leaseToken,
        currentPhase: 'running',
        markRunning: true,
      })
      .catch(() => null)

    if (initialHb?.fenced) {
      exec.fenced = true
      this.jobsFenced += 1
      this.emit('runner.job_fenced', { job_id: job.id })
      return
    }
    if (initialHb?.cancelRequested) {
      exec.canceled = true
      this.jobsCanceled += 1
      return
    }

    const hbTimer = setInterval(() => {
      if (exec.abortController.signal.aborted) return
      void this.clients.runner
        .heartbeatJob({
          organizationId: this.options.organizationId,
          runnerId: this.runnerId,
          jobId: job.id,
          leaseToken: exec.leaseToken,
        })
        .then((hb) => {
          if (hb.fenced) {
            exec.fenced = true
            exec.abortController.abort()
            this.emit('runner.job_fenced', { job_id: job.id })
          } else if (hb.cancelRequested) {
            exec.canceled = true
            exec.abortController.abort()
            this.emit('runner.job_canceled', { job_id: job.id })
          }
        })
        .catch(() => undefined)
    }, this.heartbeatIntervalMs)
    hbTimer.unref()

    const cmdText =
      job.command.trim() ||
      `echo "Difflab job ${job.id} (${job.flowName}) on ${this.environment}/${this.sandboxMode}"`
    const safeJobEnv = filterSandboxContainerEnv({
      ...this.options.env,
      DIFFLAB_JOB_ID: job.id,
      DIFFLAB_FLOW_RUN_ID: job.flowRunId,
      DIFFLAB_FLOW_NAME: job.flowName,
      DIFFLAB_WORKSPACE: job.workspaceKey,
      DIFFLAB_BRANCH: job.branchName || '',
      DIFFLAB_SYNC_TOKEN: syncToken || '',
      DIFFLAB_REQUEST_ID: job.requestId || '',
    })

    let exitCode: number
    let logTail: string

    try {
      if (this.sandboxMode === 'docker') {
        const containerName = `difflab-local-${job.id.slice(0, 12)}-${Date.now().toString(36)}`
        exec.containerName = containerName
        await this.recordTrackedContainer(containerName, 'add')
        try {
          const dockerRes = await runDockerJobContainer({
            containerName,
            image: this.options.dockerImage?.trim() || DEFAULT_DOCKER_IMAGE,
            command: ['sh', '-c', cmdText],
            env: safeJobEnv,
            labels: {
              'difflab.job_id': job.id,
              'difflab.runner_id': this.runnerId,
            },
            signal: exec.abortController.signal,
          })
          exitCode = dockerRes.exitCode
          logTail = dockerRes.logTail
        } finally {
          await removeDockerContainerForce(containerName).catch(() => undefined)
          await this.recordTrackedContainer(containerName, 'remove')
          exec.containerName = null
        }
      } else {
        const hostRes = await runHostJobProcess({
          command: cmdText,
          cwd: this.options.workdir ?? process.cwd(),
          env: safeJobEnv,
          signal: exec.abortController.signal,
          onPid: (pid) => {
            exec.hostPid = pid
          },
        })
        exitCode = hostRes.exitCode
        logTail = hostRes.logTail
      }
    } finally {
      clearInterval(hbTimer)
    }

    const durationMs = Math.max(0, Date.now() - startedMs)
    this.jobsProcessed += 1

    if (exec.fenced) {
      this.jobsFenced += 1
      this.emit('runner.job_fenced_cleanup', { job_id: job.id, duration_ms: durationMs })
      return
    }

    let terminalStatus: JobStatus
    let errorMessage = ''
    if (exec.canceled) {
      terminalStatus = JobStatus.CANCELED
      this.jobsCanceled += 1
      errorMessage = 'Canceled while running'
    } else if (exitCode === 0) {
      terminalStatus = JobStatus.COMPLETED
    } else {
      terminalStatus = JobStatus.FAILED
      this.jobsFailed += 1
      errorMessage = `Command exited with code ${exitCode}`
    }

    const completed = await this.clients.runner
      .completeJob({
        organizationId: this.options.organizationId,
        runnerId: this.runnerId,
        jobId: job.id,
        leaseToken: exec.leaseToken,
        status: terminalStatus,
        exitCode,
        hasExitCode: true,
        errorMessage,
        logTail,
        usage: create(JobUsageSchema, {
          durationMs: BigInt(durationMs),
        }),
      })
      .catch(() => null)

    if (completed?.fenced) {
      this.jobsFenced += 1
    }

    this.emit('runner.job_finished', {
      runner_id: this.runnerId,
      job_id: job.id,
      status: terminalStatus,
      exit_code: exitCode,
      duration_ms: durationMs,
    })
  }

  private async recordTrackedContainer(name: string, op: 'add' | 'remove'): Promise<void> {
    if (!this.options.home) return
    const file = join(this.options.home, CONNECT_CONTAINERS_FILE)
    await mkdir(this.options.home, { recursive: true })
    const current = await readTrackedContainers(this.options.home)
    const set = new Set(current)
    if (op === 'add') set.add(name)
    else set.delete(name)
    await writeFile(file, JSON.stringify([...set], null, 2), 'utf8').catch(() => undefined)
  }

  private async cleanupAllTrackedContainers(): Promise<void> {
    const names = new Set<string>()
    for (const exec of this.active.values()) {
      if (exec.containerName) names.add(exec.containerName)
    }
    if (this.options.home) {
      for (const name of await readTrackedContainers(this.options.home)) {
        names.add(name)
      }
    }
    for (const name of names) {
      await removeDockerContainerForce(name).catch(() => undefined)
    }
    if (this.options.home) {
      await rm(join(this.options.home, CONNECT_CONTAINERS_FILE), { force: true }).catch(
        () => undefined,
      )
    }
  }

  private emit(event: string, data?: Record<string, unknown>): void {
    this.options.onEvent?.(event, data)
    this.logger.withMetadata(data ?? {}).info(event)
  }
}

/** Read detached ConnectRPC runner PID state from `$DIFFLAB_HOME/connect-runner.json`. */
export async function readConnectRunnerPidState(
  home: string,
): Promise<ConnectRunnerPidState | null> {
  try {
    const raw = await readFile(join(home, CONNECT_PID_FILE), 'utf8')
    return JSON.parse(raw) as ConnectRunnerPidState
  } catch {
    return null
  }
}

/** Stop any detached ConnectRPC runner daemon and force-remove tracked local Docker job containers. */
export async function stopConnectSandboxRunner(home: string): Promise<{
  readonly stopped: boolean
  readonly pid: number | null
  readonly removedContainers: string[]
}> {
  const pidState = await readConnectRunnerPidState(home)
  let stopped = false
  if (pidState?.pid) {
    try {
      process.kill(pidState.pid, 'SIGTERM')
      stopped = true
    } catch {
      // Already exited.
    }
    await removeConnectRunnerPidState(home)
  }

  const tracked = await readTrackedContainers(home)
  for (const name of tracked) {
    await removeDockerContainerForce(name).catch(() => undefined)
  }
  await rm(join(home, CONNECT_CONTAINERS_FILE), { force: true }).catch(() => undefined)

  return { stopped, pid: pidState?.pid ?? null, removedContainers: tracked }
}

// Helpers ---------------------------------------------------------------------
async function writeConnectRunnerPidState(
  home: string,
  state: ConnectRunnerPidState,
): Promise<void> {
  await mkdir(home, { recursive: true })
  await writeFile(join(home, CONNECT_PID_FILE), JSON.stringify(state, null, 2), 'utf8')
}

async function removeConnectRunnerPidState(home: string): Promise<void> {
  await rm(join(home, CONNECT_PID_FILE), { force: true }).catch(() => undefined)
}

async function readTrackedContainers(home: string): Promise<string[]> {
  try {
    const raw = await readFile(join(home, CONNECT_CONTAINERS_FILE), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

async function runHostJobProcess(options: {
  readonly command: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly signal: AbortSignal
  readonly onPid?: (pid: number) => void
}): Promise<{ readonly exitCode: number; readonly logTail: string }> {
  const lines: string[] = []
  const pushChunk = (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (!line) continue
      lines.push(line)
      if (lines.length > 200) lines.splice(0, lines.length - 100)
    }
  }

  const exitCode = await new Promise<number>((resolveExit) => {
    const child = spawn('sh', ['-c', options.command], {
      cwd: options.cwd,
      env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', ...options.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (child.pid) options.onPid?.(child.pid)

    child.stdout?.on('data', pushChunk)
    child.stderr?.on('data', pushChunk)

    const killGroup = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {
          try {
            child.kill('SIGTERM')
          } catch {
            // Already exited.
          }
        }
        const killer = setTimeout(() => {
          if (child.pid) {
            try {
              process.kill(-child.pid, 'SIGKILL')
            } catch {
              // Already exited.
            }
          }
        }, 1_500)
        killer.unref()
      }
    }

    if (options.signal.aborted) {
      killGroup()
    } else {
      options.signal.addEventListener('abort', killGroup, { once: true })
    }

    child.on('error', (error) => {
      pushChunk(Buffer.from(`host exec error: ${error.message}\n`))
      options.signal.removeEventListener('abort', killGroup)
      resolveExit(1)
    })

    child.on('exit', (code) => {
      options.signal.removeEventListener('abort', killGroup)
      resolveExit(code ?? (options.signal.aborted ? 137 : 1))
    })
  })

  return { exitCode, logTail: boundLogTail(lines) }
}

async function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref()
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
