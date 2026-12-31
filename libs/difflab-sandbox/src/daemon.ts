import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  getHarnessAdapter,
  resolveHarnessEntryConfig,
  resolveHarnessKind,
  type ResolvedHarnessKind,
} from 'diffagent-agent-gateway'
import {
  DEFAULT_PROJECTS_DIR,
  DEFAULT_WORKTREES_DIR,
  defaultUserConfig,
  readUserConfig,
  resolveDifflabPaths,
  type CodingHarnessKind,
  type HarnessPostRunMode,
  type RunnerCleanupConfig,
  type RunnerEnvironment,
  type UserConfig,
} from 'difflab-config'
import type { MuxBackend } from 'difflab-db'
import { canonicalGitUrl, repositorySlug } from 'utils/gitx'
import { createLibLogger } from 'utils/logx'
import WebSocket from 'ws'
import { SandboxDaemonError } from './errors.js'
import {
  HarnessOrchestrator,
  type HarnessRunExit,
  type HarnessRunMeta,
} from './harness/orchestrator.js'
import {
  createMuxAdapter,
  shellQuote,
  type MuxAdapter,
  type MuxLaunchWindowResult,
} from './mux/adapter.js'
import { buildFlowPrompt } from './service.js'
import { DIFFLAB_FLOWS_SESSION, normalizeMuxWindow, sanitizeMuxSessionName } from './workstation.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'sandbox'])
const RUNNER_PID_FILE = 'runner.json'
const RUNNER_STATE_FILE = 'runner-state.json'
const DEFAULT_CLAIM_TIMEOUT_MS = 15_000
const EXIT_POLL_MS = 250
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000
const DEFAULT_JOB_LEASE_TTL_MS = 300_000
const DEFAULT_MAX_SOCKET_LIFETIME_MS = 300_000
const RECONNECT_PROACTIVE_MARGIN_MS = 15_000

// Types -----------------------------------------------------------------------
/** Minimal dispatch job payload consumed by `SandboxRunnerDaemon` from `/ws` or `/claim`. */
export type DaemonDispatchJob = {
  readonly id: string
  readonly flowRunId?: string | null
  readonly workspaceKey: string
  readonly flowName: string
  readonly prompt?: string | null
  readonly command?: string | null
  readonly repoUrl?: string | null
  readonly repoSlug?: string | null
  readonly branchName?: string | null
  readonly externalRef?: string | null
  readonly harnessKind?: string | null
}

/** Server registration acknowledgement payload. */
export type RunnerRegistrationInfo = {
  readonly runner: {
    readonly id: string
    readonly runnerKey: string
    readonly displayName: string
    readonly environment: 'local' | 'remote'
    readonly maxConcurrency: number
    readonly status: string
  }
  readonly heartbeatIntervalMs: number
  readonly presenceLeaseTtlMs: number
  readonly jobLeaseTtlMs: number
  readonly maxSocketLifetimeMs: number
}

/** Background PID state written to `$DIFFLAB_HOME/runner.json` for `up -d` / `down` / `status`. */
export type RunnerPidState = {
  readonly pid: number
  readonly runnerId?: string
  readonly runnerKey: string
  readonly displayName: string
  readonly environment: 'local' | 'remote'
  readonly apiUrl: string
  readonly muxBackend: MuxBackend
  readonly muxSession: string
  readonly maxConcurrency: number
  readonly startedAt: string
}

/** Persistent diagnostic state written to `$DIFFLAB_HOME/runner-state.json`. */
export type RunnerRuntimeState = {
  readonly runnerId: string | null
  readonly runnerKey: string
  readonly displayName: string
  readonly environment: 'local' | 'remote'
  readonly transport: 'ws' | 'http'
  readonly status: 'starting' | 'online' | 'draining' | 'stopped'
  readonly maxConcurrency: number
  readonly activeJobs: Array<{
    readonly jobId: string
    readonly flowName: string
    readonly muxWindow: string
    readonly targetId: string
    readonly conversationId: string | null
    readonly startedAt: string
  }>
  readonly completedJobs: Array<{
    readonly jobId: string
    readonly flowName: string
    readonly status: 'completed' | 'failed' | 'fenced'
    readonly muxWindow: string
    readonly targetId: string
    readonly worktreeCwd: string
    readonly conversationId: string | null
    readonly finishedAt: string
  }>
  readonly updatedAt: string
}

/** Configuration options for `SandboxRunnerDaemon`. */
export type SandboxRunnerDaemonOptions = {
  readonly apiUrl: string
  readonly wsUrl?: string
  readonly token?: string
  readonly orgSlug?: string
  readonly home?: string
  readonly cwd?: string
  readonly environment?: RunnerEnvironment
  readonly sandboxId?: string | null
  readonly runnerKey?: string
  readonly displayName?: string
  readonly muxBackend?: MuxBackend
  readonly muxSession?: string
  readonly projectsDir?: string
  readonly worktreesDir?: string
  readonly maxConcurrency?: number
  readonly harness?: CodingHarnessKind
  readonly postRun?: HarnessPostRunMode
  readonly once?: boolean
  readonly claimTimeoutMs?: number
  readonly exitOnJobFailure?: boolean
  readonly transport?: 'auto' | 'ws' | 'http'
  readonly userConfig?: UserConfig
  readonly muxAdapter?: MuxAdapter
  readonly cliBin?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
  readonly onEvent?: (event: string, data?: Record<string, unknown>) => void
}

/** Final outcome returned when `SandboxRunnerDaemon.run()` exits cleanly. */
export type SandboxRunnerDaemonResult = {
  readonly exitCode: number
  readonly jobsProcessed: number
  readonly jobsFailed: number
  readonly jobsFenced: number
  readonly transport: 'ws' | 'http'
  readonly reason: 'shutdown' | 'once_complete' | 'claim_timeout' | 'job_failed'
}

type ActiveJobTrack = {
  readonly job: DaemonDispatchJob
  leaseToken: string
  syncToken?: string
  readonly jobDir: string
  readonly resultFlowPath: string | null
  readonly branchLockKey: string | null
  readonly launch: MuxLaunchWindowResult
  readonly startedAt: string
  conversationId: string | null
  deadPidDetectedAt: number | null
  fenced: boolean
  polling: boolean
  finalized: boolean
  heartbeatTimer: ReturnType<typeof setInterval> | null
  watchTimer: ReturnType<typeof setInterval> | null
  donePromise: Promise<void>
  resolveDone: () => void
}

type QueuedBranchJob = {
  readonly job: DaemonDispatchJob
  readonly leaseToken: string
  readonly syncToken?: string
  readonly branchName: string
  readonly branchLockKey: string
  heartbeatTimer: ReturnType<typeof setInterval> | null
}

// API -------------------------------------------------------------------------
/** Outbound runner daemon shared by local developer machines and remote sandboxes across persistent and `--once` ephemeral modes. */
export class SandboxRunnerDaemon {
  private readonly options: SandboxRunnerDaemonOptions
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl: typeof fetch
  private readonly apiUrl: string
  private readonly wsUrl: string
  private readonly homeRoot: string
  private readonly jobsRoot: string
  private readonly environment: 'local' | 'remote'
  private readonly runnerKey: string
  private readonly displayName: string
  private readonly muxBackend: MuxBackend
  private readonly muxSession: string
  private readonly maxConcurrency: number
  private readonly once: boolean
  private readonly claimTimeoutMs: number
  private readonly exitOnJobFailure: boolean
  private readonly projectsDir: string
  private readonly worktreesDir: string
  private readonly userConfig: UserConfig
  private readonly mux: MuxAdapter
  private readonly cliBin: string

  private activeTransport: 'ws' | 'http' = 'ws'
  private runnerId: string | null = null
  private ws: WebSocket | null = null
  private stopping = false
  private stopReason: 'shutdown' | 'once_complete' | 'claim_timeout' | 'job_failed' = 'shutdown'
  private jobsProcessed = 0
  private jobsFailed = 0
  private jobsFenced = 0
  private heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS
  private jobLeaseTtlMs = DEFAULT_JOB_LEASE_TTL_MS
  private maxSocketLifetimeMs = DEFAULT_MAX_SOCKET_LIFETIME_MS

  private readonly activeJobs = new Map<string, ActiveJobTrack>()
  private readonly activeBranchJobs = new Map<string, string>()
  private readonly queuedBranchJobs = new Map<string, QueuedBranchJob[]>()
  private readonly checkoutLocks = new Map<string, Promise<void>>()
  private readonly completedHistory: RunnerRuntimeState['completedJobs'] = []
  private readonly recentOkWindows: Array<{ targetId: string; windowName: string }> = []
  private resolveRunLoop: (() => void) | null = null
  private proactiveReconnectTimer: ReturnType<typeof setTimeout> | null = null
  private onceTimeoutTimer: ReturnType<typeof setTimeout> | null = null
  private statusHeartbeatTimer: ReturnType<typeof setInterval> | null = null

  private constructor(options: SandboxRunnerDaemonOptions, loadedUserConfig: UserConfig) {
    this.options = options
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl ?? fetch
    this.userConfig = loadedUserConfig

    const paths = resolveDifflabPaths(options.home, this.env)
    this.homeRoot = paths.root
    this.jobsRoot = join(this.homeRoot, 'runners', 'jobs')

    this.apiUrl = options.apiUrl.replace(/\/+$/, '')
    this.wsUrl = options.wsUrl?.trim() || buildWsUrl(this.apiUrl)

    const requestedEnv = options.environment ?? loadedUserConfig.runner.environment
    this.environment = detectRunnerEnvironment(requestedEnv, this.env, options.sandboxId)

    this.once = options.once === true
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS
    this.exitOnJobFailure = options.exitOnJobFailure ?? this.once

    const configuredConcurrency = options.maxConcurrency ?? loadedUserConfig.runner.maxConcurrency
    this.maxConcurrency = this.once ? 1 : Math.max(1, configuredConcurrency)

    this.muxBackend = options.muxBackend ?? loadedUserConfig.runner.mux
    this.muxSession = sanitizeMuxSessionName(
      options.muxSession ?? loadedUserConfig.runner.session ?? DIFFLAB_FLOWS_SESSION,
    )
    this.projectsDir = resolveHomeScopedDir(
      options.projectsDir ?? loadedUserConfig.runner.projectsDir,
      DEFAULT_PROJECTS_DIR,
      this.homeRoot,
      'checkouts',
    )
    this.worktreesDir = resolveHomeScopedDir(
      options.worktreesDir ?? loadedUserConfig.runner.worktreesDir,
      DEFAULT_WORKTREES_DIR,
      this.homeRoot,
      'worktrees',
    )
    this.mux =
      options.muxAdapter ??
      createMuxAdapter(this.muxBackend, {
        worktreesDir: this.worktreesDir,
      })

    const hostLabel = hostname()
    this.displayName = options.displayName?.trim() || `${hostLabel} (${this.environment})`
    this.runnerKey =
      options.runnerKey?.trim() ||
      buildRunnerKey(this.environment, hostLabel, options.sandboxId ?? null, this.once)
    this.cliBin = options.cliBin?.trim() || ''
  }

  /** Construct a `SandboxRunnerDaemon` by loading `$DIFFLAB_HOME/config.yaml` and applying option/env overrides. */
  static async create(options: SandboxRunnerDaemonOptions): Promise<SandboxRunnerDaemon> {
    if (!options.apiUrl.trim()) {
      throw new SandboxDaemonError('SandboxRunnerDaemon requires a non-empty apiUrl')
    }
    const env = options.env ?? process.env
    const paths = resolveDifflabPaths(options.home, env)
    const loadedUserConfig =
      options.userConfig ??
      (await readUserConfig(paths.root, { env }).catch(() => defaultUserConfig()))
    return new SandboxRunnerDaemon(options, loadedUserConfig)
  }

  /** Start the runner daemon loop and resolve once cleanly stopped or `--once` completes. */
  async run(): Promise<SandboxRunnerDaemonResult> {
    await mkdir(this.jobsRoot, { recursive: true })
    await pruneExpiredJobLogs(this.jobsRoot, this.userConfig.runner.cleanup.jobLogRetentionDays)
    await this.persistRuntimeState('starting')
    await writeRunnerPidState(this.homeRoot, {
      pid: process.pid,
      runnerKey: this.runnerKey,
      displayName: this.displayName,
      environment: this.environment,
      apiUrl: this.apiUrl,
      muxBackend: this.muxBackend,
      muxSession: this.muxSession,
      maxConcurrency: this.maxConcurrency,
      startedAt: new Date().toISOString(),
    })

    const onSignal = () => {
      void this.stop('shutdown')
    }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)

    try {
      const preferredTransport = this.options.transport ?? 'auto'
      if (preferredTransport === 'http') {
        this.activeTransport = 'http'
        await this.runHttpLoop()
      } else {
        this.activeTransport = 'ws'
        const fallbackToHttp = await this.runWebSocketLoop(preferredTransport === 'auto')
        if (fallbackToHttp && !this.stopping) {
          this.activeTransport = 'http'
          this.emit('transport.fallback', { transport: 'http' })
          await this.runHttpLoop()
        }
      }
    } finally {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
      this.clearTimers()
      await this.waitForActiveJobsToFinish()
      await this.persistRuntimeState('stopped')
      await removeRunnerPidStateIfOwned(this.homeRoot, process.pid)
    }

    const exitCode =
      this.stopReason === 'job_failed' || (this.exitOnJobFailure && this.jobsFailed > 0) ? 1 : 0
    return {
      exitCode,
      jobsProcessed: this.jobsProcessed,
      jobsFailed: this.jobsFailed,
      jobsFenced: this.jobsFenced,
      transport: this.activeTransport,
      reason: this.stopReason,
    }
  }

  /** Gracefully stop accepting new jobs, notify the server, and drain running jobs. */
  async stop(
    reason: 'shutdown' | 'once_complete' | 'claim_timeout' | 'job_failed' = 'shutdown',
  ): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    this.stopReason = reason
    this.clearTimers()
    await this.persistRuntimeState('draining')

    const disconnectReason =
      reason === 'once_complete'
        ? 'once_complete'
        : reason === 'claim_timeout'
          ? 'claim_timeout'
          : 'shutdown'

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWsFrame({ type: 'runner.disconnect', reason: disconnectReason })
      this.ws.close(1000, disconnectReason)
    } else if (this.runnerId && this.activeTransport === 'http') {
      await this.httpRequest(
        `/api/sandboxes/runners/${encodeURIComponent(this.runnerId)}/disconnect`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: disconnectReason }),
        },
      ).catch(() => undefined)
    }

    this.resolveRunLoop?.()
  }

  // Helpers -------------------------------------------------------------------
  private async runWebSocketLoop(allowHttpFallback: boolean): Promise<boolean> {
    let attempt = 0
    while (!this.stopping) {
      const outcome = await this.connectWebSocketOnce(allowHttpFallback)
      if (outcome === 'fallback_http') {
        return true
      }
      if (this.stopping) break
      if (outcome === 'proactive_reconnect') {
        attempt = 0
        continue
      }
      attempt += 1
      const delayMs = Math.min(10_000, 300 * 2 ** Math.min(attempt, 5))
      await sleep(delayMs)
    }
    return false
  }

  private connectWebSocketOnce(
    allowHttpFallback: boolean,
  ): Promise<'closed' | 'proactive_reconnect' | 'fallback_http'> {
    return new Promise((resolveOutcome) => {
      const headers = this.buildAuthHeaders()
      let settled = false
      let proactive = false
      const finish = (value: 'closed' | 'proactive_reconnect' | 'fallback_http') => {
        if (settled) return
        settled = true
        this.clearWsOnlyTimers()
        if (this.ws === socket) this.ws = null
        resolveOutcome(value)
      }

      const socket = new WebSocket(this.wsUrl, { headers })
      this.ws = socket

      socket.on('unexpected-response', (_req, res) => {
        const status = res.statusCode ?? 0
        logger.warn('Runner WebSocket upgrade rejected', { status, wsUrl: this.wsUrl })
        if (
          allowHttpFallback &&
          (status === 426 || status === 501 || status === 404 || status === 405 || status === 400)
        ) {
          finish('fallback_http')
          return
        }
        finish('closed')
      })

      socket.on('open', () => {
        this.emit('ws.open', { wsUrl: this.wsUrl })
        this.sendWsFrame({
          type: 'runner.register',
          ...(this.options.orgSlug ? { orgSlug: this.options.orgSlug } : {}),
          runnerKey: this.runnerKey,
          displayName: this.displayName,
          environment: this.environment,
          sandboxId: this.options.sandboxId ?? null,
          muxBackend: this.muxBackend,
          muxSession: this.muxSession,
          defaultHarness: this.resolveConfiguredHarness(),
          maxConcurrency: this.maxConcurrency,
          activeJobIds: [...this.activeJobs.keys()],
        })
      })

      socket.on('message', (data) => {
        void this.handleWsServerFrame(String(data), () => {
          proactive = true
          socket.close(1000, 'proactive_reconnect')
        })
      })

      socket.on('close', () => {
        finish(proactive ? 'proactive_reconnect' : 'closed')
      })

      socket.on('error', (error) => {
        logger.debug('Runner WebSocket error', { error: error.message })
        finish('closed')
      })
    })
  }

  private async handleWsServerFrame(raw: string, onProactiveReconnect: () => void): Promise<void> {
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    const type = typeof frame.type === 'string' ? frame.type : ''

    if (type === 'runner.registered') {
      const reg = frame as unknown as RunnerRegistrationInfo
      this.runnerId = reg.runner.id
      this.heartbeatIntervalMs = reg.heartbeatIntervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS
      this.jobLeaseTtlMs = reg.jobLeaseTtlMs || DEFAULT_JOB_LEASE_TTL_MS
      this.maxSocketLifetimeMs = reg.maxSocketLifetimeMs || DEFAULT_MAX_SOCKET_LIFETIME_MS
      await this.persistRuntimeState('online')
      await writeRunnerPidState(this.homeRoot, {
        pid: process.pid,
        runnerId: this.runnerId,
        runnerKey: this.runnerKey,
        displayName: this.displayName,
        environment: this.environment,
        apiUrl: this.apiUrl,
        muxBackend: this.muxBackend,
        muxSession: this.muxSession,
        maxConcurrency: this.maxConcurrency,
        startedAt: new Date().toISOString(),
      })
      this.emit('runner.registered', { runnerId: this.runnerId, transport: 'ws' })

      this.startWsPresenceTimers(onProactiveReconnect)
      this.armOnceClaimTimer()
      return
    }

    if (type === 'job.assign') {
      const job = frame.job as DaemonDispatchJob | undefined
      const leaseToken = typeof frame.leaseToken === 'string' ? frame.leaseToken : ''
      const syncToken = typeof frame.syncToken === 'string' ? frame.syncToken : undefined
      if (!job || !leaseToken) return
      this.disarmOnceClaimTimer()
      await this.startAssignedJob(job, leaseToken, syncToken)
      return
    }

    if (type === 'job.lease_renewed') {
      const jobId = typeof frame.jobId === 'string' ? frame.jobId : ''
      const syncToken = typeof frame.syncToken === 'string' ? frame.syncToken : undefined
      const track = this.activeJobs.get(jobId)
      if (track && syncToken) {
        track.syncToken = syncToken
      }
      return
    }

    if (type === 'job.fenced') {
      const jobId = typeof frame.jobId === 'string' ? frame.jobId : ''
      await this.fenceActiveJob(jobId)
      return
    }

    if (type === 'error') {
      logger.warn('Runner received server error frame', {
        code: frame.code,
        message: frame.message,
      })
      if (!this.runnerId && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.close(1011, 'registration_error_retry')
      }
    }
  }

  private async runHttpLoop(): Promise<void> {
    const regRes = await this.httpRequest('/api/sandboxes/runners/register', {
      method: 'POST',
      body: JSON.stringify({
        ...(this.options.orgSlug ? { orgSlug: this.options.orgSlug } : {}),
        runnerKey: this.runnerKey,
        displayName: this.displayName,
        environment: this.environment,
        sandboxId: this.options.sandboxId ?? null,
        muxBackend: this.muxBackend,
        muxSession: this.muxSession,
        defaultHarness: this.resolveConfiguredHarness(),
        maxConcurrency: this.maxConcurrency,
      }),
    })
    if (!regRes.ok) {
      throw new SandboxDaemonError(`Runner HTTP registration failed (HTTP ${regRes.status})`)
    }
    const reg = (await regRes.json()) as RunnerRegistrationInfo
    this.runnerId = reg.runner.id
    this.heartbeatIntervalMs = reg.heartbeatIntervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS
    this.jobLeaseTtlMs = reg.jobLeaseTtlMs || DEFAULT_JOB_LEASE_TTL_MS
    await this.persistRuntimeState('online')
    this.emit('runner.registered', { runnerId: this.runnerId, transport: 'http' })

    const onceDeadline = this.once ? Date.now() + this.claimTimeoutMs : Number.POSITIVE_INFINITY
    let lastHeartbeat = Date.now()

    while (!this.stopping) {
      if (Date.now() - lastHeartbeat >= this.heartbeatIntervalMs) {
        lastHeartbeat = Date.now()
        await this.httpRequest(
          `/api/sandboxes/runners/${encodeURIComponent(this.runnerId)}/heartbeat`,
          {
            method: 'POST',
            body: JSON.stringify({ activeJobs: this.countHeldJobs() }),
          },
        ).catch(() => undefined)
      }

      if (this.countHeldJobs() < this.maxConcurrency) {
        const claimRes = await this.httpRequest(
          `/api/sandboxes/runners/${encodeURIComponent(this.runnerId)}/claim`,
          { method: 'POST', body: '{}' },
        ).catch(() => null)
        if (claimRes && claimRes.ok) {
          const payload = (await claimRes.json()) as {
            job: DaemonDispatchJob | null
            leaseToken: string | null
            syncToken?: string
            nextPollMs?: number
          }
          if (payload.job && payload.leaseToken) {
            await this.startAssignedJob(payload.job, payload.leaseToken, payload.syncToken)
            if (this.once) {
              await this.waitForActiveJobsToFinish()
              break
            }
            continue
          }
          if (this.once && Date.now() >= onceDeadline) {
            await this.stop('claim_timeout')
            break
          }
          await sleep(Math.min(payload.nextPollMs ?? 1_500, 1_500))
          continue
        }
      }

      await sleep(500)
    }
  }

  private async startAssignedJob(
    job: DaemonDispatchJob,
    leaseToken: string,
    syncToken?: string,
  ): Promise<void> {
    if (this.activeJobs.has(job.id) || this.isJobQueuedOnBranch(job.id)) return

    let repoInfo: {
      readonly cwd: string
      readonly repoRoot?: string
      readonly repoName?: string
      readonly repoSlug?: string
    }
    try {
      repoInfo = await this.resolveJobRepository(job)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      await this.reportJobFailed(job.id, leaseToken, `Repository checkout failed: ${msg}`)
      this.jobsProcessed += 1
      this.jobsFailed += 1
      if (this.once) await this.stop('job_failed')
      return
    }
    const branchName = repoInfo.repoRoot ? resolveJobBranchName(job) : undefined
    const branchLockKey =
      repoInfo.repoRoot && branchName ? `${repoInfo.repoRoot}::${branchName}` : null

    logger.debug(
      'Resolved job branch and lock key: job={jobId} flow={flowName} branch={branchName} repo={repoRoot}',
      {
        jobId: job.id,
        flowName: job.flowName,
        branchName: branchName ?? 'none',
        branchLockKey,
        repoRoot: repoInfo.repoRoot ?? 'none',
      },
    )

    if (branchLockKey && this.activeBranchJobs.has(branchLockKey)) {
      this.enqueueBranchJob({ job, leaseToken, syncToken, branchName: branchName!, branchLockKey })
      return
    }
    if (branchLockKey) {
      this.activeBranchJobs.set(branchLockKey, job.id)
    }

    const jobDir = join(this.jobsRoot, job.id)
    await mkdir(jobDir, { recursive: true })

    const promptFile = join(jobDir, 'prompt.md')
    const runScript = join(jobDir, 'run.sh')
    const promptText = buildFlowPrompt(job.flowName, job.prompt ?? undefined)
    await writeFile(promptFile, promptText, 'utf8')

    const shortId = job.id.replaceAll(/[^a-zA-Z0-9]/g, '').slice(0, 8)
    const windowLabel = normalizeMuxWindow(`${job.flowName}-${shortId}`)
    const workspaceKey = job.workspaceKey.trim().toUpperCase()
    const repoStoreDir = repoInfo.repoSlug
      ? join(this.homeRoot, 'workspaces', workspaceKey, repoInfo.repoSlug)
      : undefined
    const flowSlug = buildFlowArtifactSlug(job.flowName, shortId)
    const flowArtifactDir = repoStoreDir ? join(repoStoreDir, 'flows', flowSlug) : undefined
    const resultFlowPath = flowArtifactDir ? join('flows', flowSlug, 'FLOW.md') : null
    const harnessKind = this.resolveEffectiveHarnessForJob(
      (job.harnessKind as CodingHarnessKind | null) ?? null,
    )
    const harnessEntry = resolveHarnessEntryConfig(harnessKind, this.userConfig.harnesses)
    const effectivePostRun: HarnessPostRunMode =
      this.once || this.environment === 'remote'
        ? 'exit'
        : (this.options.postRun ?? harnessEntry.postRun ?? 'exit')

    const jobEnv = this.buildJobEnvironment(job, workspaceKey, syncToken)
    const envFile = join(jobDir, 'env.sh')
    await writeFile(envFile, renderJobEnvScript(jobEnv), { encoding: 'utf8', mode: 0o600 })
    await chmod(envFile, 0o600)

    const commandLine = this.buildRunScriptContent({
      job,
      jobDir,
      envFile,
      promptFile,
      harnessKind,
      postRun: effectivePostRun,
      cwd: repoInfo.cwd,
      workspaceKey,
      branchName,
      repoStoreDir,
      flowArtifactDir,
      hasRemoteSync: Boolean(jobEnv.DIFFLAB_API_TOKEN && jobEnv.DIFFLAB_ORG),
    })
    await writeFile(runScript, commandLine, { encoding: 'utf8', mode: 0o700 })
    await chmod(runScript, 0o700)

    let launch: MuxLaunchWindowResult
    try {
      launch = await this.mux.launchWindow({
        session: this.muxSession,
        windowName: windowLabel,
        command: `bash ${shellQuote(runScript)}`,
        cwd: repoInfo.cwd,
        repoRoot: repoInfo.repoRoot,
        repoName: repoInfo.repoName,
        branchName,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      await this.reportJobFailed(job.id, leaseToken, `Mux launch failed: ${msg}`)
      this.jobsProcessed += 1
      this.jobsFailed += 1
      this.releaseBranchAndDrain(branchLockKey, job.id)
      if (this.once) await this.stop('job_failed')
      return
    }

    let resolveDone = () => {}
    const donePromise = new Promise<void>((res) => {
      resolveDone = res
    })

    const track: ActiveJobTrack = {
      job,
      leaseToken,
      syncToken,
      jobDir,
      resultFlowPath,
      branchLockKey,
      launch,
      startedAt: new Date().toISOString(),
      conversationId: null,
      deadPidDetectedAt: null,
      fenced: false,
      polling: false,
      finalized: false,
      heartbeatTimer: null,
      watchTimer: null,
      donePromise,
      resolveDone,
    }
    this.activeJobs.set(job.id, track)
    logger.debug(
      'Launched flow in isolated mux target: job={jobId} flow={flowName} branch={branchName} session={session} target={targetId} cwd={worktreeCwd}',
      {
        jobId: job.id,
        flowName: job.flowName,
        branchName: branchName ?? 'none',
        session: launch.session,
        targetId: launch.targetId,
        windowName: launch.windowName,
        worktreeCwd: launch.worktreeCwd,
      },
    )
    await this.persistRuntimeState('online')

    await this.reportJobStarted(track, harnessKind)

    // Periodic per-job lease heartbeat
    const leaseBeatMs = Math.max(2_000, Math.floor(this.jobLeaseTtlMs / 3))
    track.heartbeatTimer = setInterval(() => {
      void this.sendJobHeartbeat(track)
    }, leaseBeatMs)
    if (typeof track.heartbeatTimer.unref === 'function') track.heartbeatTimer.unref()

    // Watch exit.json + meta.json
    track.watchTimer = setInterval(() => {
      void this.pollJobCompletion(track)
    }, EXIT_POLL_MS)
    if (typeof track.watchTimer.unref === 'function') track.watchTimer.unref()
  }

  private buildJobEnvironment(
    job: DaemonDispatchJob,
    workspaceKey: string,
    syncToken?: string,
  ): Record<string, string> {
    const jobEnv: Record<string, string> = {
      DIFFLAB_JOB_ID: job.id,
      ...(job.flowRunId?.trim() ? { DIFFLAB_FLOW_RUN_ID: job.flowRunId.trim() } : {}),
      DIFFLAB_FLOW_NAME: job.flowName,
      DIFFLAB_WORKSPACE_KEY: workspaceKey,
      DIFFLAB_HOME: this.homeRoot,
      DIFFLAB_API_URL: this.apiUrl,
    }
    const resolvedToken =
      syncToken ||
      this.options.token?.trim() ||
      this.env.DIFFLAB_API_TOKEN?.trim() ||
      this.env.DIFFLAB_RUNNER_TOKEN?.trim()
    if (resolvedToken) {
      jobEnv.DIFFLAB_API_TOKEN = resolvedToken
    }
    const resolvedOrg = this.options.orgSlug?.trim() || this.env.DIFFLAB_ORG?.trim()
    if (resolvedOrg) {
      jobEnv.DIFFLAB_ORG = resolvedOrg
    }
    if (this.env.DIFFLAB_MODE?.trim()) {
      jobEnv.DIFFLAB_MODE = this.env.DIFFLAB_MODE.trim()
    } else if (resolvedToken) {
      jobEnv.DIFFLAB_MODE = 'cloud'
    }
    if (this.env.DIFFLAB_USER_ID?.trim()) {
      jobEnv.DIFFLAB_USER_ID = this.env.DIFFLAB_USER_ID.trim()
    }
    if (this.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() && this.env.DIFFLAB_E2E_BYPASS_VALUE?.trim()) {
      jobEnv.DIFFLAB_E2E_BYPASS_HEADER = this.env.DIFFLAB_E2E_BYPASS_HEADER.trim()
      jobEnv.DIFFLAB_E2E_BYPASS_VALUE = this.env.DIFFLAB_E2E_BYPASS_VALUE.trim()
    }
    return jobEnv
  }

  private resolveCliCommand(): string {
    if (this.cliBin) return shellQuote(this.cliBin)
    if (process.argv[1]?.endsWith('.ts') || process.argv[1]?.endsWith('.js')) {
      return `${shellQuote(process.execPath)} ${shellQuote(process.argv[1])}`
    }
    return 'difflab'
  }

  private buildRunScriptContent(input: {
    readonly job: DaemonDispatchJob
    readonly jobDir: string
    readonly envFile: string
    readonly promptFile: string
    readonly harnessKind: CodingHarnessKind
    readonly postRun: HarnessPostRunMode
    readonly cwd: string
    readonly workspaceKey: string
    readonly branchName?: string
    readonly repoStoreDir?: string
    readonly flowArtifactDir?: string
    readonly hasRemoteSync: boolean
  }): string {
    const cliCommand = this.resolveCliCommand()
    const envSetupLines = ['set +x', `source ${shellQuote(input.envFile)}`]
    const storeSetupLines = buildWorktreeStoreSetupLines(input.repoStoreDir)

    // If the job supplies an explicit command (common in scripted flows and E2E tests),
    // execute it directly and record meta.json / output.log / FLOW.md / logs.jsonl / exit.json.
    if (input.job.command?.trim()) {
      const metaPath = join(input.jobDir, 'meta.json')
      const outputPath = join(input.jobDir, 'output.log')
      const exitPath = join(input.jobDir, 'exit.json')
      const startedAt = new Date().toISOString()
      const flowContext: CommandFlowScriptContext | null = input.flowArtifactDir
        ? {
            flowArtifactDir: input.flowArtifactDir,
            flowName: input.job.flowName,
            workspaceKey: input.workspaceKey,
            branchName: input.branchName,
            jobId: input.job.id,
            command: input.job.command.trim(),
            runnerLabel: `${this.displayName} (${this.environment}, ${this.muxBackend}:${this.muxSession})`,
            startedAt,
          }
        : null
      const flowStartLines = flowContext ? buildCommandFlowStartLines(flowContext) : []
      const flowFinishLines = flowContext
        ? buildCommandFlowFinishLines(flowContext, {
            jobDir: input.jobDir,
            outputPath,
            cliCommand,
            hasRemoteSync: input.hasRemoteSync,
          })
        : []
      return [
        '#!/usr/bin/env bash',
        'set -uo pipefail',
        ...envSetupLines,
        ...storeSetupLines,
        ...flowStartLines,
        `printf '{"jobId":%s,"harnessKind":%s,"conversationId":null,"pid":%d,"cwd":%s,"startedAt":%s}\\n' ${shellQuote(JSON.stringify(input.job.id))} ${shellQuote(JSON.stringify(input.harnessKind))} "$$" ${shellQuote(JSON.stringify(input.cwd))} ${shellQuote(JSON.stringify(startedAt))} > ${shellQuote(metaPath)}`,
        `(${input.job.command}) 2>&1 | tee ${shellQuote(outputPath)}`,
        'RC=$?',
        ...flowFinishLines,
        `printf '{"exitCode":%d,"harnessKind":%s,"conversationId":null,"synced":true,"completedAt":%s}\\n' "$RC" ${shellQuote(JSON.stringify(input.harnessKind))} "$(date -u +"\\"%Y-%m-%dT%H:%M:%SZ\\"")" > ${shellQuote(exitPath)}`,
        'exit "$RC"',
        '',
      ].join('\n')
    }

    const ephemeralFlag = this.once || this.environment === 'remote' ? '--ephemeral' : ''
    return [
      '#!/usr/bin/env bash',
      'set -uo pipefail',
      ...envSetupLines,
      ...storeSetupLines,
      `${cliCommand} sandbox run-harness --job-id ${shellQuote(input.job.id)} --harness ${shellQuote(input.harnessKind)} --prompt-file ${shellQuote(input.promptFile)} --job-dir ${shellQuote(input.jobDir)} --post-run ${shellQuote(input.postRun)} ${ephemeralFlag}`.trim(),
      '',
    ].join('\n')
  }

  private async pollJobCompletion(track: ActiveJobTrack): Promise<void> {
    if (track.fenced || track.finalized || track.polling) return
    track.polling = true
    try {
      const metaPath = join(track.jobDir, 'meta.json')
      const exitPath = join(track.jobDir, 'exit.json')

      // Read meta.json for live conversationId discovery and liveness check
      let trackedPid: number | null = null
      try {
        const rawMeta = await readFile(metaPath, 'utf8')
        const meta = JSON.parse(rawMeta) as Partial<HarnessRunMeta>
        if (meta.conversationId && meta.conversationId !== track.conversationId) {
          track.conversationId = meta.conversationId
          await this.persistRuntimeState('online')
        }
        const candidatePid = meta.orchestratorPid ?? meta.pid ?? null
        if (typeof candidatePid === 'number' && candidatePid > 0) {
          trackedPid = candidatePid
        }
      } catch {
        // Meta file not written yet.
      }

      // Check exit.json
      let exitInfo: HarnessRunExit | null = null
      try {
        const rawExit = await readFile(exitPath, 'utf8')
        exitInfo = JSON.parse(rawExit) as HarnessRunExit
      } catch {
        exitInfo = null
      }

      if (!exitInfo) {
        if (trackedPid !== null && !isProcessAlive(trackedPid)) {
          const now = Date.now()
          if (track.deadPidDetectedAt === null) {
            track.deadPidDetectedAt = now
            return
          }
          if (now - track.deadPidDetectedAt < 2_000) return
          if (track.fenced || track.finalized) return
          track.finalized = true
          this.stopJobTimers(track)
          this.activeJobs.delete(track.job.id)
          this.jobsProcessed += 1
          this.jobsFailed += 1
          await this.reportJobFailed(
            track.job.id,
            track.leaseToken,
            'Flow process terminated externally before completion',
          )
          await this.applyCleanupOnFinish(track, false)
          this.completedHistory.push({
            jobId: track.job.id,
            flowName: track.job.flowName,
            status: 'failed',
            muxWindow: track.launch.windowName,
            targetId: track.launch.targetId,
            worktreeCwd: track.launch.worktreeCwd,
            conversationId: track.conversationId,
            finishedAt: new Date().toISOString(),
          })
          await this.persistRuntimeState(this.stopping ? 'draining' : 'online')
          this.sendRunnerStatus()
          track.resolveDone()
          this.releaseBranchAndDrain(track.branchLockKey, track.job.id)
          if (this.once) await this.stop('job_failed')
          return
        }
        track.deadPidDetectedAt = null
        return
      }

      if (track.fenced || track.finalized) return
      track.finalized = true
      this.stopJobTimers(track)
      this.activeJobs.delete(track.job.id)
      this.jobsProcessed += 1

      const succeeded = exitInfo.exitCode === 0
      const conversationId = exitInfo.conversationId ?? track.conversationId

      if (succeeded) {
        await this.reportJobCompleted(track, conversationId, exitInfo)
        await this.applyCleanupOnFinish(track, true)
      } else {
        this.jobsFailed += 1
        await this.reportJobFailed(
          track.job.id,
          track.leaseToken,
          `Flow exited with status ${exitInfo.exitCode}`,
        )
        await this.applyCleanupOnFinish(track, false)
      }

      this.completedHistory.push({
        jobId: track.job.id,
        flowName: track.job.flowName,
        status: succeeded ? 'completed' : 'failed',
        muxWindow: track.launch.windowName,
        targetId: track.launch.targetId,
        worktreeCwd: track.launch.worktreeCwd,
        conversationId,
        finishedAt: new Date().toISOString(),
      })

      await this.persistRuntimeState(this.stopping ? 'draining' : 'online')
      this.sendRunnerStatus()
      track.resolveDone()
      this.releaseBranchAndDrain(track.branchLockKey, track.job.id)

      if (this.once) {
        await this.stop(succeeded ? 'once_complete' : 'job_failed')
      }
    } finally {
      track.polling = false
    }
  }

  private async applyCleanupOnFinish(track: ActiveJobTrack, succeeded: boolean): Promise<void> {
    const cleanup: RunnerCleanupConfig = this.userConfig.runner.cleanup
    const action = succeeded ? cleanup.onSuccess : cleanup.onFailure
    const prefix = succeeded ? 'ok:' : 'fail:'
    const labeled = normalizeMuxWindow(`${prefix}${track.launch.windowName}`)

    try {
      if (action === 'close') {
        await this.mux.closeWindow(track.launch.session, track.launch.targetId)
        return
      }
      await this.mux.renameWindow(track.launch.session, track.launch.targetId, labeled)
      if (succeeded && action === 'keep-recent') {
        this.recentOkWindows.push({ targetId: track.launch.targetId, windowName: labeled })
        while (this.recentOkWindows.length > cleanup.maxRetainedWindows) {
          const oldest = this.recentOkWindows.shift()
          if (oldest) {
            await this.mux.closeWindow(track.launch.session, oldest.targetId).catch(() => undefined)
          }
        }
      }
    } catch {
      // Mux tab may already have been closed by the user.
    }
  }

  private async fenceActiveJob(jobId: string): Promise<void> {
    const track = this.activeJobs.get(jobId)
    if (!track || track.fenced || track.finalized) return
    track.fenced = true
    track.finalized = true
    this.stopJobTimers(track)
    this.activeJobs.delete(jobId)
    this.jobsFenced += 1

    logger.warn('Fencing local job after lease expiry (skipping final sync)', { jobId })
    this.emit('job.fenced', { jobId })

    // Kill process group recorded in meta.json
    try {
      const rawMeta = await readFile(join(track.jobDir, 'meta.json'), 'utf8')
      const meta = JSON.parse(rawMeta) as Partial<HarnessRunMeta>
      if (typeof meta.pid === 'number' && meta.pid > 0) {
        try {
          process.kill(-meta.pid, 'SIGTERM')
        } catch {
          try {
            process.kill(meta.pid, 'SIGTERM')
          } catch {
            // Process already terminated.
          }
        }
      }
    } catch {
      // No meta.json pid yet.
    }

    this.completedHistory.push({
      jobId: track.job.id,
      flowName: track.job.flowName,
      status: 'fenced',
      muxWindow: track.launch.windowName,
      targetId: track.launch.targetId,
      worktreeCwd: track.launch.worktreeCwd,
      conversationId: track.conversationId,
      finishedAt: new Date().toISOString(),
    })

    await this.persistRuntimeState(this.stopping ? 'draining' : 'online')
    track.resolveDone()
    this.releaseBranchAndDrain(track.branchLockKey, track.job.id)
  }

  private async reportJobStarted(track: ActiveJobTrack, harnessKind: string): Promise<void> {
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.sendWsFrame({
        type: 'job.start',
        jobId: track.job.id,
        leaseToken: track.leaseToken,
        muxBackend: track.launch.backend,
        muxSession: track.launch.session,
        muxWindow: track.launch.windowName,
        harnessKind,
      })
      return
    }
    const res = await this.httpRequest(
      `/api/sandboxes/runners/jobs/${encodeURIComponent(track.job.id)}/start`,
      {
        method: 'POST',
        body: JSON.stringify({
          leaseToken: track.leaseToken,
          muxBackend: track.launch.backend,
          muxSession: track.launch.session,
          muxWindow: track.launch.windowName,
          harnessKind,
        }),
      },
    ).catch(() => null)
    if (res?.status === 409) {
      await this.fenceActiveJob(track.job.id)
    }
  }

  private async sendJobHeartbeat(track: ActiveJobTrack): Promise<void> {
    if (track.fenced) return
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.sendWsFrame({
        type: 'job.heartbeat',
        jobId: track.job.id,
        leaseToken: track.leaseToken,
        ...(track.conversationId ? { conversationId: track.conversationId } : {}),
        muxWindow: track.launch.windowName,
      })
      return
    }
    const res = await this.httpRequest(
      `/api/sandboxes/runners/jobs/${encodeURIComponent(track.job.id)}/heartbeat`,
      {
        method: 'POST',
        body: JSON.stringify({
          leaseToken: track.leaseToken,
          ...(track.conversationId ? { conversationId: track.conversationId } : {}),
          muxWindow: track.launch.windowName,
        }),
      },
    ).catch(() => null)
    if (res?.status === 409) {
      await this.fenceActiveJob(track.job.id)
    }
  }

  private async reportJobCompleted(
    track: ActiveJobTrack,
    conversationId: string | null,
    exitInfo?: HarnessRunExit,
  ): Promise<void> {
    const usageFields = {
      ...(exitInfo?.tokensInput !== undefined ? { tokensInput: exitInfo.tokensInput } : {}),
      ...(exitInfo?.tokensOutput !== undefined ? { tokensOutput: exitInfo.tokensOutput } : {}),
      ...(exitInfo?.tokensCached !== undefined ? { tokensCached: exitInfo.tokensCached } : {}),
      ...(exitInfo?.costUsdMicros !== undefined ? { costUsdMicros: exitInfo.costUsdMicros } : {}),
      ...(exitInfo?.modelUsage && exitInfo.modelUsage.length > 0
        ? { modelUsage: exitInfo.modelUsage }
        : {}),
    }
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.sendWsFrame({
        type: 'job.complete',
        jobId: track.job.id,
        leaseToken: track.leaseToken,
        ...(track.resultFlowPath ? { resultFlowPath: track.resultFlowPath } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...usageFields,
      })
      return
    }
    const res = await this.httpRequest(
      `/api/sandboxes/runners/jobs/${encodeURIComponent(track.job.id)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({
          leaseToken: track.leaseToken,
          ...(track.resultFlowPath ? { resultFlowPath: track.resultFlowPath } : {}),
          ...(conversationId ? { conversationId } : {}),
          ...usageFields,
        }),
      },
    ).catch(() => null)
    if (res?.status === 409) {
      await this.fenceActiveJob(track.job.id)
    }
  }

  private async reportJobFailed(
    jobId: string,
    leaseToken: string,
    errorMessage: string,
  ): Promise<void> {
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.sendWsFrame({
        type: 'job.fail',
        jobId,
        leaseToken,
        errorMessage,
      })
      return
    }
    await this.httpRequest(`/api/sandboxes/runners/jobs/${encodeURIComponent(jobId)}/fail`, {
      method: 'POST',
      body: JSON.stringify({ leaseToken, errorMessage }),
    }).catch(() => undefined)
  }

  private sendRunnerStatus(): void {
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.sendWsFrame({
        type: 'runner.status',
        activeJobs: this.countHeldJobs(),
        activeJobIds: this.listHeldJobIds(),
        status: this.stopping ? 'draining' : 'online',
      })
    }
  }

  private startWsPresenceTimers(onProactiveReconnect: () => void): void {
    this.clearWsOnlyTimers()
    this.statusHeartbeatTimer = setInterval(() => {
      this.sendRunnerStatus()
    }, this.heartbeatIntervalMs)
    if (typeof this.statusHeartbeatTimer.unref === 'function') this.statusHeartbeatTimer.unref()

    const reconnectMs = Math.max(10_000, this.maxSocketLifetimeMs - RECONNECT_PROACTIVE_MARGIN_MS)
    this.proactiveReconnectTimer = setTimeout(() => {
      if (!this.stopping) onProactiveReconnect()
    }, reconnectMs)
    if (typeof this.proactiveReconnectTimer.unref === 'function') {
      this.proactiveReconnectTimer.unref()
    }
  }

  private armOnceClaimTimer(): void {
    if (!this.once || this.activeJobs.size > 0 || this.jobsProcessed > 0) return
    this.disarmOnceClaimTimer()
    this.onceTimeoutTimer = setTimeout(() => {
      if (this.activeJobs.size === 0 && this.jobsProcessed === 0) {
        void this.stop('claim_timeout')
      }
    }, this.claimTimeoutMs)
    if (typeof this.onceTimeoutTimer.unref === 'function') this.onceTimeoutTimer.unref()
  }

  private disarmOnceClaimTimer(): void {
    if (this.onceTimeoutTimer) {
      clearTimeout(this.onceTimeoutTimer)
      this.onceTimeoutTimer = null
    }
  }

  private clearWsOnlyTimers(): void {
    if (this.statusHeartbeatTimer) {
      clearInterval(this.statusHeartbeatTimer)
      this.statusHeartbeatTimer = null
    }
    if (this.proactiveReconnectTimer) {
      clearTimeout(this.proactiveReconnectTimer)
      this.proactiveReconnectTimer = null
    }
  }

  private clearTimers(): void {
    this.clearWsOnlyTimers()
    this.disarmOnceClaimTimer()
    for (const queue of this.queuedBranchJobs.values()) {
      for (const entry of queue) {
        if (entry.heartbeatTimer) {
          clearInterval(entry.heartbeatTimer)
          entry.heartbeatTimer = null
        }
      }
    }
    this.queuedBranchJobs.clear()
  }

  private countHeldJobs(): number {
    let queued = 0
    for (const queue of this.queuedBranchJobs.values()) {
      queued += queue.length
    }
    return this.activeJobs.size + queued
  }

  private listHeldJobIds(): string[] {
    const ids = [...this.activeJobs.keys()]
    for (const queue of this.queuedBranchJobs.values()) {
      for (const entry of queue) {
        ids.push(entry.job.id)
      }
    }
    return ids
  }

  private isJobQueuedOnBranch(jobId: string): boolean {
    for (const queue of this.queuedBranchJobs.values()) {
      if (queue.some((entry) => entry.job.id === jobId)) return true
    }
    return false
  }

  private enqueueBranchJob(input: {
    readonly job: DaemonDispatchJob
    readonly leaseToken: string
    readonly syncToken?: string
    readonly branchName: string
    readonly branchLockKey: string
  }): void {
    const entry: QueuedBranchJob = {
      ...input,
      heartbeatTimer: null,
    }
    const leaseBeatMs = Math.max(2_000, Math.floor(this.jobLeaseTtlMs / 3))
    entry.heartbeatTimer = setInterval(() => {
      void this.sendQueuedJobHeartbeat(entry)
    }, leaseBeatMs)
    if (typeof entry.heartbeatTimer.unref === 'function') entry.heartbeatTimer.unref()

    const queue = this.queuedBranchJobs.get(input.branchLockKey) ?? []
    queue.push(entry)
    this.queuedBranchJobs.set(input.branchLockKey, queue)

    const activeJobId = this.activeBranchJobs.get(input.branchLockKey) ?? null
    logger.info(
      'Queued flow on busy branch until active run finishes: job={jobId} flow={flowName} branch={branchName} activeJob={activeJobId} queueDepth={queueDepth}',
      {
        jobId: input.job.id,
        flowName: input.job.flowName,
        branchName: input.branchName,
        activeJobId,
        queueDepth: queue.length,
      },
    )
    this.emit('job.queued_branch', {
      jobId: input.job.id,
      branchName: input.branchName,
      activeJobId,
      queueDepth: queue.length,
    })
    this.sendRunnerStatus()
  }

  private async sendQueuedJobHeartbeat(entry: QueuedBranchJob): Promise<void> {
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.sendWsFrame({
        type: 'job.heartbeat',
        jobId: entry.job.id,
        leaseToken: entry.leaseToken,
      })
      return
    }
    await this.httpRequest(
      `/api/sandboxes/runners/jobs/${encodeURIComponent(entry.job.id)}/heartbeat`,
      {
        method: 'POST',
        body: JSON.stringify({ leaseToken: entry.leaseToken }),
      },
    ).catch(() => undefined)
  }

  private releaseBranchAndDrain(branchLockKey: string | null, finishedJobId: string): void {
    if (!branchLockKey) return
    if (this.activeBranchJobs.get(branchLockKey) === finishedJobId) {
      this.activeBranchJobs.delete(branchLockKey)
    }
    if (this.stopping) return
    const queue = this.queuedBranchJobs.get(branchLockKey)
    if (!queue || queue.length === 0) return
    const next = queue.shift()
    if (queue.length === 0) {
      this.queuedBranchJobs.delete(branchLockKey)
    }
    if (!next) return
    if (next.heartbeatTimer) {
      clearInterval(next.heartbeatTimer)
      next.heartbeatTimer = null
    }
    logger.info(
      'Dequeued flow for branch after active run finished: job={jobId} finishedJob={finishedJobId} flow={flowName} branch={branchName} remaining={remainingQueueDepth}',
      {
        jobId: next.job.id,
        finishedJobId,
        flowName: next.job.flowName,
        branchName: next.branchName,
        remainingQueueDepth: queue.length,
      },
    )
    this.emit('job.dequeued_branch', {
      jobId: next.job.id,
      finishedJobId,
      branchName: next.branchName,
      remainingQueueDepth: queue.length,
    })
    void this.startAssignedJob(next.job, next.leaseToken, next.syncToken)
  }

  private stopJobTimers(track: ActiveJobTrack): void {
    if (track.heartbeatTimer) {
      clearInterval(track.heartbeatTimer)
      track.heartbeatTimer = null
    }
    if (track.watchTimer) {
      clearInterval(track.watchTimer)
      track.watchTimer = null
    }
  }

  private async waitForActiveJobsToFinish(): Promise<void> {
    const pending = [...this.activeJobs.values()].map((track) => track.donePromise)
    if (pending.length > 0) {
      await Promise.allSettled(pending)
    }
  }

  private async resolveJobRepository(job: DaemonDispatchJob): Promise<{
    readonly cwd: string
    readonly repoRoot?: string
    readonly repoName?: string
    readonly repoSlug?: string
  }> {
    const liveConfig = this.options.userConfig
      ? this.userConfig
      : await readUserConfig(this.homeRoot, { env: this.env }).catch(() => this.userConfig)
    const projectsDir = this.options.projectsDir
      ? this.projectsDir
      : resolveHomeScopedDir(
          liveConfig.runner.projectsDir,
          DEFAULT_PROJECTS_DIR,
          this.homeRoot,
          'checkouts',
        )
    const mapped =
      liveConfig.runner.repos[job.workspaceKey] ??
      liveConfig.runner.repos[job.workspaceKey.toUpperCase()]
    if (mapped) {
      const resolved = expandTilde(mapped)
      if (existsSync(resolved)) {
        const repoRoot = resolvePrimaryRepoRoot(resolved)
        const isolatedCheckout = resolved.startsWith(projectsDir)
        if (repoRoot && isolatedCheckout) {
          await tryGitFetch(repoRoot)
        }
        logger.debug('Resolved configured runner repo mapping', {
          jobId: job.id,
          workspaceKey: job.workspaceKey,
          repoRoot: repoRoot ?? resolved,
          isolatedCheckout,
        })
        return {
          cwd: resolved,
          repoRoot,
          repoName: basename(repoRoot ?? resolved),
          repoSlug: resolveJobRepoSlug(job, repoRoot ?? resolved),
        }
      }
    }

    if (job.repoUrl?.trim()) {
      const repoUrl = job.repoUrl.trim()
      const repoName = deriveRepoNameFromUrl(repoUrl)
      const targetDir = join(projectsDir, repoName)
      return await this.withCheckoutLock(targetDir, async () => {
        if (existsSync(join(targetDir, '.git'))) {
          const repoRoot = resolvePrimaryRepoRoot(targetDir) ?? targetDir
          const fetched = await tryGitFetch(repoRoot)
          logger.debug(
            'Resolved isolated Difflab checkout: job={jobId} action={action} checkout={checkoutDir} repoUrl={repoUrl}',
            {
              jobId: job.id,
              repoUrl,
              checkoutDir: repoRoot,
              projectsDir,
              action: fetched ? 'fetched' : 'reused',
            },
          )
          return {
            cwd: targetDir,
            repoRoot,
            repoName: basename(repoRoot),
            repoSlug: resolveJobRepoSlug(job, repoRoot),
          }
        }
        if (existsSync(targetDir)) {
          await rm(targetDir, { recursive: true, force: true })
        }
        await mkdir(projectsDir, { recursive: true })
        const cloned = await tryGitClone(repoUrl, targetDir)
        if (!cloned) {
          throw new Error(
            `Failed to clone ${repoUrl} into isolated checkout ${targetDir} (refusing to fall back to user cwd)`,
          )
        }
        logger.debug(
          'Resolved isolated Difflab checkout: job={jobId} action={action} checkout={checkoutDir} repoUrl={repoUrl}',
          {
            jobId: job.id,
            repoUrl,
            checkoutDir: targetDir,
            projectsDir,
            action: 'cloned',
          },
        )
        return {
          cwd: targetDir,
          repoRoot: targetDir,
          repoName,
          repoSlug: resolveJobRepoSlug(job, targetDir),
        }
      })
    }

    const fallbackCwd = resolve(this.options.cwd ?? process.cwd())
    const repoRoot = resolvePrimaryRepoRoot(fallbackCwd)
    return {
      cwd: fallbackCwd,
      repoRoot,
      repoName: basename(repoRoot ?? fallbackCwd),
      repoSlug: resolveJobRepoSlug(job, repoRoot ?? fallbackCwd),
    }
  }

  private async withCheckoutLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.checkoutLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((res) => {
      release = res
    })
    const chained = previous.then(() => current)
    this.checkoutLocks.set(key, chained)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.checkoutLocks.get(key) === chained) {
        this.checkoutLocks.delete(key)
      }
    }
  }

  private resolveConfiguredHarness(): ResolvedHarnessKind {
    return resolveHarnessKind(
      this.options.harness ?? this.userConfig.runner.agent,
      this.userConfig.harnesses,
    )
  }

  private isHarnessInstalled(kind: ResolvedHarnessKind): boolean {
    const entry = resolveHarnessEntryConfig(kind, this.userConfig.harnesses)
    const bin = getHarnessAdapter(kind).resolveBinary(entry)
    try {
      execFileSync('which', [bin], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }

  private resolveEffectiveHarnessForJob(requested: CodingHarnessKind | null): ResolvedHarnessKind {
    const preferred = resolveHarnessKind(
      requested ?? this.options.harness ?? this.userConfig.runner.agent,
      this.userConfig.harnesses,
    )
    if (this.isHarnessInstalled(preferred)) {
      return preferred
    }
    const configured = this.resolveConfiguredHarness()
    if (configured !== preferred && this.isHarnessInstalled(configured)) {
      logger.info(
        'Requested harness {requested} is unavailable on this runner; falling back to {fallback}',
        { requested: preferred, fallback: configured, environment: this.environment },
      )
      return configured
    }
    const probed = resolveHarnessKind('auto', this.userConfig.harnesses)
    if (probed !== preferred && this.isHarnessInstalled(probed)) {
      logger.info(
        'Requested harness {requested} is unavailable on this runner; falling back to {fallback}',
        { requested: preferred, fallback: probed, environment: this.environment },
      )
      return probed
    }
    return preferred
  }

  private sendWsFrame(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload))
    }
  }

  private buildAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {}
    const token =
      this.options.token?.trim() ||
      this.env.DIFFLAB_RUNNER_TOKEN?.trim() ||
      this.env.DIFFLAB_API_TOKEN?.trim()
    if (token) {
      headers.authorization = `Bearer ${token}`
    }
    if (this.env.DIFFLAB_USER_ID?.trim()) {
      headers['x-difflab-user'] = this.env.DIFFLAB_USER_ID.trim()
    }
    const orgHeader = this.options.orgSlug?.trim() || this.env.DIFFLAB_ORG?.trim()
    if (orgHeader) {
      headers['x-difflab-org'] = orgHeader
    }
    const bypassHeader = this.env.DIFFLAB_E2E_BYPASS_HEADER?.trim()
    const bypassValue = this.env.DIFFLAB_E2E_BYPASS_VALUE?.trim()
    if (bypassHeader && bypassValue) {
      headers[bypassHeader] = bypassValue
    }
    return headers
  }

  private async httpRequest(path: string, init: RequestInit): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...this.buildAuthHeaders(),
    }
    return await this.fetchImpl(`${this.apiUrl}${path}`, {
      ...init,
      headers,
    })
  }

  private async persistRuntimeState(status: RunnerRuntimeState['status']): Promise<void> {
    const state: RunnerRuntimeState = {
      runnerId: this.runnerId,
      runnerKey: this.runnerKey,
      displayName: this.displayName,
      environment: this.environment,
      transport: this.activeTransport,
      status,
      maxConcurrency: this.maxConcurrency,
      activeJobs: [...this.activeJobs.values()].map((t) => ({
        jobId: t.job.id,
        flowName: t.job.flowName,
        muxWindow: t.launch.windowName,
        targetId: t.launch.targetId,
        conversationId: t.conversationId,
        startedAt: t.startedAt,
      })),
      completedJobs: [...this.completedHistory],
      updatedAt: new Date().toISOString(),
    }
    await mkdir(this.homeRoot, { recursive: true })
    await writeFile(
      join(this.homeRoot, RUNNER_STATE_FILE),
      `${JSON.stringify(state, null, 2)}\n`,
      'utf8',
    )
  }

  private emit(event: string, data?: Record<string, unknown>): void {
    this.options.onEvent?.(event, data)
  }
}

/** Read the local daemon PID state recorded in `$DIFFLAB_HOME/runner.json`, or `null` if absent. */
export async function readRunnerPidState(homeRoot: string): Promise<RunnerPidState | null> {
  try {
    const raw = await readFile(join(homeRoot, RUNNER_PID_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<RunnerPidState>
    if (typeof parsed.pid !== 'number' || !parsed.runnerKey) return null
    return parsed as RunnerPidState
  } catch {
    return null
  }
}

/** Read the daemon runtime state recorded in `$DIFFLAB_HOME/runner-state.json`, or `null` if absent. */
export async function readRunnerRuntimeState(homeRoot: string): Promise<RunnerRuntimeState | null> {
  try {
    const raw = await readFile(join(homeRoot, RUNNER_STATE_FILE), 'utf8')
    return JSON.parse(raw) as RunnerRuntimeState
  } catch {
    return null
  }
}

/** Persist the daemon PID state file at `$DIFFLAB_HOME/runner.json`. */
export async function writeRunnerPidState(homeRoot: string, state: RunnerPidState): Promise<void> {
  await mkdir(homeRoot, { recursive: true })
  await writeFile(join(homeRoot, RUNNER_PID_FILE), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

/** Stop a running background `difflab sandbox up -d` process cleanly via `SIGTERM`. */
export async function stopDetachedRunner(homeRoot: string): Promise<{
  readonly stopped: boolean
  readonly pid?: number
}> {
  const state = await readRunnerPidState(homeRoot)
  if (!state || !isProcessAlive(state.pid)) {
    await rm(join(homeRoot, RUNNER_PID_FILE), { force: true })
    return { stopped: false }
  }
  try {
    process.kill(state.pid, 'SIGTERM')
  } catch {
    await rm(join(homeRoot, RUNNER_PID_FILE), { force: true })
    return { stopped: false }
  }
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline && isProcessAlive(state.pid)) {
    await sleep(50)
  }
  if (isProcessAlive(state.pid)) {
    try {
      process.kill(state.pid, 'SIGKILL')
    } catch {
      // Already exited.
    }
  }
  await rm(join(homeRoot, RUNNER_PID_FILE), { force: true })
  return { stopped: true, pid: state.pid }
}

/** Close finished `ok:` / `fail:` mux tabs in `session` (and optionally remove their Git worktrees). */
export async function cleanFinishedRunnerWindows(options: {
  readonly muxBackend: MuxBackend
  readonly session: string
  readonly homeRoot: string
  readonly removeWorktrees?: boolean
}): Promise<{ readonly closedWindows: string[] }> {
  const mux = createMuxAdapter(options.muxBackend)
  const windows = await mux.listWindows(options.session)
  const runtime = await readRunnerRuntimeState(options.homeRoot)
  const closedWindows: string[] = []

  for (const win of windows) {
    if (!win.name.startsWith('ok:') && !win.name.startsWith('fail:')) continue
    const match = runtime?.completedJobs.find((item) => item.targetId === win.id)
    if (options.removeWorktrees && mux.removeWorktree) {
      await mux.removeWorktree(options.session, win.id, match?.worktreeCwd).catch(() => undefined)
    } else {
      await mux.closeWindow(options.session, win.id).catch(() => undefined)
    }
    closedWindows.push(win.name)
  }

  return { closedWindows }
}

/** Check whether a local PID is alive (`process.kill(pid, 0)`). */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Helpers ---------------------------------------------------------------------
function detectRunnerEnvironment(
  requested: RunnerEnvironment,
  env: NodeJS.ProcessEnv,
  sandboxId?: string | null,
): 'local' | 'remote' {
  if (requested === 'local' || requested === 'remote') return requested
  if (env.DIFFLAB_WORKSTATION === '1' || env.DIFFLAB_RUNNER_TOKEN?.trim() || sandboxId?.trim()) {
    return 'remote'
  }
  return 'local'
}

function buildWsUrl(apiUrl: string): string {
  const parsed = new URL(apiUrl)
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  parsed.pathname = '/api/sandboxes/runners/ws'
  parsed.search = ''
  return parsed.toString()
}

function buildRunnerKey(
  environment: 'local' | 'remote',
  host: string,
  sandboxId: string | null,
  once: boolean,
): string {
  if (sandboxId) return `remote-${sanitizeMuxSessionName(sandboxId)}`
  const base = `${environment}-${sanitizeMuxSessionName(host)}`
  if (once) {
    const suffix = createHash('sha256')
      .update(`${Date.now()}-${process.pid}-${Math.random()}`)
      .digest('hex')
      .slice(0, 8)
    return `${base}-once-${suffix}`
  }
  return base
}

function expandTilde(pathStr: string): string {
  if (pathStr === '~') return homedir()
  if (pathStr.startsWith('~/')) return join(homedir(), pathStr.slice(2))
  return resolve(pathStr)
}

function resolvePrimaryRepoRoot(dir: string): string | undefined {
  const dotGit = join(dir, '.git')
  if (!existsSync(dotGit)) return undefined
  try {
    const info = statSync(dotGit)
    if (info.isDirectory()) return dir
    if (info.isFile()) {
      const content = readFileSync(dotGit, 'utf8')
      const match = /^gitdir:\s*(.+)$/m.exec(content)
      if (match?.[1]) {
        const gitDir = resolve(dir, match[1].trim())
        const worktreesIdx = gitDir.lastIndexOf('/.git/worktrees/')
        if (worktreesIdx > 0) {
          return gitDir.slice(0, worktreesIdx)
        }
        if (basename(gitDir) === '.git') {
          return dirname(gitDir)
        }
      }
    }
  } catch {
    // Fall back to dir if .git inspection fails.
  }
  return dir
}

function deriveRepoNameFromUrl(repoUrl: string): string {
  const cleaned = repoUrl.replace(/\/+$/, '').replace(/\.git$/i, '')
  const parts = cleaned.split(/[/:]/)
  return parts[parts.length - 1] || 'repo'
}

function resolveJobRepoSlug(job: DaemonDispatchJob, repoDir: string): string | undefined {
  if (job.repoSlug?.trim()) return job.repoSlug.trim()
  const candidateUrl = job.repoUrl?.trim() || readGitOriginUrl(repoDir)
  if (!candidateUrl) return undefined
  try {
    return repositorySlug(canonicalGitUrl(candidateUrl))
  } catch {
    return undefined
  }
}

function readGitOriginUrl(dir: string): string | undefined {
  try {
    const url = execFileSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return url || undefined
  } catch {
    return undefined
  }
}

function buildFlowArtifactSlug(flowName: string, shortId: string): string {
  const now = new Date()
  const yy = String(now.getUTCFullYear()).slice(-2)
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(now.getUTCDate()).padStart(2, '0')
  const safeFlow =
    flowName
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'flow'
  const safeId = shortId.toLowerCase() || 'run'
  return `${yy}${mm}${dd}-${safeFlow}-${safeId}`
}

function buildWorktreeStoreSetupLines(repoStoreDir?: string): string[] {
  if (!repoStoreDir) return []
  const quoted = shellQuote(repoStoreDir)
  return [
    `mkdir -p ${shellQuote(join(repoStoreDir, 'flows'))} ${shellQuote(join(repoStoreDir, 'plans'))} ${shellQuote(join(repoStoreDir, 'reviews'))}`,
    `if [ ! -e .difflab ] && [ ! -L .difflab ]; then ln -s ${quoted} .difflab; fi`,
  ]
}

type CommandFlowScriptContext = {
  readonly flowArtifactDir: string
  readonly flowName: string
  readonly workspaceKey: string
  readonly branchName?: string
  readonly jobId: string
  readonly command: string
  readonly runnerLabel: string
  readonly startedAt: string
}

function buildCommandFlowStartLines(input: CommandFlowScriptContext): string[] {
  const flowFile = join(input.flowArtifactDir, 'FLOW.md')
  const logsFile = join(input.flowArtifactDir, 'logs.jsonl')
  const content = [
    `# Flow run: ${input.flowName}`,
    '',
    '- **Status:** in_progress',
    `- **Workspace:** ${input.workspaceKey}`,
    ...(input.branchName ? [`- **Branch:** ${input.branchName}`] : []),
    `- **Job ID:** ${input.jobId}`,
    `- **Runner:** ${input.runnerLabel}`,
    `- **Started:** ${input.startedAt}`,
    '',
    '## Steps',
    '',
    `- [ ] 1. Execute \`${input.command}\``,
    '',
    '## Output',
    '',
    'See `logs.jsonl`.',
    '',
  ].join('\n')
  const startMsgJson = JSON.stringify(
    `Started dispatched flow ${input.flowName} (job ${input.jobId})`,
  )
  return [
    `mkdir -p ${shellQuote(input.flowArtifactDir)}`,
    `printf '%s' ${shellQuote(content)} > ${shellQuote(flowFile)}`,
    `printf '{"ts":"%s","msg":%s,"level":"info","event":"flow.started"}\\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" ${shellQuote(startMsgJson)} >> ${shellQuote(logsFile)}`,
  ]
}

function buildCommandFlowFinishLines(
  input: CommandFlowScriptContext,
  syncOptions: {
    readonly jobDir: string
    readonly outputPath: string
    readonly cliCommand: string
    readonly hasRemoteSync: boolean
  },
): string[] {
  const flowFile = join(input.flowArtifactDir, 'FLOW.md')
  const logsFile = join(input.flowArtifactDir, 'logs.jsonl')
  const syncLogFile = join(syncOptions.jobDir, 'sync.log')
  const headerPrefix = `# Flow run: ${input.flowName}\n\n- **Status:** `
  const middle = [
    '',
    `- **Workspace:** ${input.workspaceKey}`,
    ...(input.branchName ? [`- **Branch:** ${input.branchName}`] : []),
    `- **Job ID:** ${input.jobId}`,
    `- **Runner:** ${input.runnerLabel}`,
    `- **Started:** ${input.startedAt}`,
    '- **Ended:** ',
  ].join('\n')
  const stepPrefix = '\n\n## Steps\n\n- ['
  const stepSuffix = `] 1. Execute \`${input.command}\`\n\n## Output\n\nSee \`logs.jsonl\`.\n`
  const finishMsgPrefix = JSON.stringify(`Finished dispatched flow ${input.flowName}`).slice(0, -1)
  const lines = [
    'FLOW_ENDED_AT="$(date -u +\'%Y-%m-%dT%H:%M:%SZ\')"',
    'if [ "$RC" -eq 0 ]; then FLOW_STATUS="completed"; FLOW_CHECK="x"; FLOW_LEVEL="info"; FLOW_EVENT="flow.completed"; else FLOW_STATUS="failed"; FLOW_CHECK=" "; FLOW_LEVEL="error"; FLOW_EVENT="flow.failed"; fi',
    `if [ -s ${shellQuote(syncOptions.outputPath)} ]; then while IFS= read -r _dl_line || [ -n "$_dl_line" ]; do _dl_esc=$(printf '%s' "$_dl_line" | tr -d '\\r' | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g; s/\t/\\\\t/g'); printf '{"ts":"%s","msg":"%s","level":"info","event":"flow.output"}\\n' "$FLOW_ENDED_AT" "$_dl_esc" >> ${shellQuote(logsFile)}; done < ${shellQuote(syncOptions.outputPath)}; fi`,
    `printf '{"ts":"%s","msg":%s (exit %d)","level":"%s","event":"%s"}\\n' "$FLOW_ENDED_AT" ${shellQuote(finishMsgPrefix)} "$RC" "$FLOW_LEVEL" "$FLOW_EVENT" >> ${shellQuote(logsFile)}`,
    `printf '%s%s%s%s%s%s%s' ${shellQuote(headerPrefix)} "$FLOW_STATUS" ${shellQuote(middle)} "$FLOW_ENDED_AT" ${shellQuote(stepPrefix)} "$FLOW_CHECK" ${shellQuote(stepSuffix)} > ${shellQuote(flowFile)}`,
  ]
  if (syncOptions.hasRemoteSync) {
    lines.push(
      `${syncOptions.cliCommand} sync --workspace ${shellQuote(input.workspaceKey)} > ${shellQuote(syncLogFile)} 2>&1 || true`,
    )
  }
  return lines
}

function renderJobEnvScript(env: Readonly<Record<string, string>>): string {
  const lines = Object.entries(env)
    .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`)
  return `${lines.join('\n')}\n`
}

function buildGitAuthEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const token = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim()
  if (!token) {
    return { ...env, GIT_TERMINAL_PROMPT: '0' }
  }
  const existingCount = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10)
  const idx = Number.isFinite(existingCount) && existingCount > 0 ? existingCount : 0
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(idx + 1),
    [`GIT_CONFIG_KEY_${idx}`]: `url.https://x-access-token:${token}@github.com/.insteadOf`,
    [`GIT_CONFIG_VALUE_${idx}`]: 'https://github.com/',
  }
}

async function tryGitClone(repoUrl: string, targetDir: string): Promise<boolean> {
  return await new Promise<boolean>((resolveClone) => {
    const child = spawn('git', ['clone', repoUrl, targetDir], {
      stdio: 'ignore',
      env: buildGitAuthEnv(),
    })
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      resolveClone(false)
    }, 30_000)
    if (typeof timer.unref === 'function') timer.unref()
    child.on('error', () => {
      clearTimeout(timer)
      resolveClone(false)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolveClone(code === 0)
    })
  })
}

async function tryGitFetch(repoRoot: string): Promise<boolean> {
  return await new Promise<boolean>((resolveFetch) => {
    const child = spawn('git', ['-C', repoRoot, 'fetch', '--prune', 'origin'], {
      stdio: 'ignore',
      env: buildGitAuthEnv(),
    })
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      resolveFetch(false)
    }, 15_000)
    if (typeof timer.unref === 'function') timer.unref()
    child.on('error', () => {
      clearTimeout(timer)
      resolveFetch(false)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolveFetch(code === 0)
    })
  })
}

function resolveHomeScopedDir(
  configured: string,
  defaultValue: string,
  homeRoot: string,
  subdir: string,
): string {
  const trimmed = configured.trim()
  if (!trimmed || trimmed === defaultValue) {
    return join(homeRoot, subdir)
  }
  return expandTilde(trimmed)
}

async function pruneExpiredJobLogs(jobsRoot: string, retentionDays: number): Promise<void> {
  if (retentionDays <= 0) return
  const cutoff = Date.now() - retentionDays * 86_400_000
  try {
    const entries = await readdir(jobsRoot, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const fullPath = join(jobsRoot, entry.name)
      const info = await stat(fullPath).catch(() => null)
      if (info && info.mtimeMs < cutoff) {
        await rm(fullPath, { recursive: true, force: true })
      }
    }
  } catch {
    // Ignore pruning errors on fresh directories.
  }
}

async function removeRunnerPidStateIfOwned(homeRoot: string, pid: number): Promise<void> {
  const current = await readRunnerPidState(homeRoot)
  if (current?.pid === pid) {
    await rm(join(homeRoot, RUNNER_PID_FILE), { force: true })
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

const NON_TICKET_PREFIXES = new Set([
  'UTF',
  'SHA',
  'HTTP',
  'HTTPS',
  'ISO',
  'RFC',
  'AES',
  'RSA',
  'JWT',
  'TLS',
  'SSL',
  'SSH',
  'PR',
  'MR',
  'ID',
  'V',
])

/**
 * Resolve the Git branch name for a dispatched flow job:
 * 1. Explicit `job.branchName` (e.g. PR `head.ref`, Linear `branchName`, or `--branch`).
 * 2. Ticket identifier from `job.externalRef` or `job.prompt` -> `fix/<ticket>` or `feature/<ticket>`.
 * 3. Unique fallback `feature/<flowName>-<shortId>` when no branch or ticket is present.
 */
export function resolveJobBranchName(
  job: Pick<DaemonDispatchJob, 'id' | 'flowName' | 'branchName' | 'externalRef' | 'prompt'>,
): string {
  const explicit = job.branchName?.trim().replace(/^refs\/heads\//, '')
  if (explicit) return explicit

  const ticket = extractTicketKey(job.externalRef, true) ?? extractTicketKey(job.prompt, false)
  if (ticket) {
    const isFix = isFixFlowOrPrompt(job.flowName, job.prompt)
    return `${isFix ? 'fix' : 'feature'}/${ticket.toLowerCase()}`
  }

  const shortId = job.id.replaceAll(/[^a-zA-Z0-9]/g, '').slice(0, 8)
  const safeFlow = normalizeMuxWindow(job.flowName).replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
  return `feature/${safeFlow}-${shortId}`
}

function extractTicketKey(text: string | null | undefined, exactOnly: boolean): string | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  if (exactOnly) {
    const exact = /^([A-Z]{2,10}-\d+)$/i.exec(trimmed)
    return exact?.[1] ?? null
  }
  const matches = trimmed.matchAll(/\b([A-Z]{2,10})-(\d+)\b/g)
  for (const match of matches) {
    const prefix = match[1]?.toUpperCase() ?? ''
    if (!NON_TICKET_PREFIXES.has(prefix)) {
      return `${prefix}-${match[2]}`
    }
  }
  return null
}

function isFixFlowOrPrompt(flowName: string, prompt: string | null | undefined): boolean {
  if (/^(?:autofix|fix|hotfix|autoblame)\b/i.test(flowName.trim())) return true
  if (prompt && /\b(?:fix\/[a-z0-9-]+|bug|hotfix|regression)\b/i.test(prompt)) return true
  return false
}

export { HarnessOrchestrator }
