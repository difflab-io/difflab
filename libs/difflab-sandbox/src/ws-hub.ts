import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type {
  FlowDispatchJob,
  MuxBackend,
  SandboxRunner,
  SandboxRunnerEnvironment,
} from 'difflab-db'
import { createLibLogger } from 'utils/logx'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** WebSocket upgrade path served by `SandboxRunnerWsHub`. */
export const SANDBOX_RUNNER_WS_PATH = '/api/sandboxes/runners/ws'

const logger = createLibLogger(['difflab', 'sandbox'])
const PING_INTERVAL_MS = 15_000
const DEFAULT_QUEUE_POLL_INTERVAL_MS = 2_000

const runnerRegisterFrameSchema = z.strictObject({
  type: z.literal('runner.register'),
  orgSlug: z.string().min(1).optional(),
  runnerKey: z.string().min(1),
  displayName: z.string().min(1),
  environment: z.enum(['local', 'remote']),
  sandboxId: z.string().min(1).nullable().optional(),
  muxBackend: z.enum(['herdr', 'tmux']),
  muxSession: z.string().min(1).optional(),
  defaultHarness: z.string().min(1).nullable().optional(),
  maxConcurrency: z.number().int().min(1),
  workstationConfigSha256: z.string().min(1).nullable().optional(),
  activeJobIds: z.array(z.string()).optional(),
})

const runnerStatusFrameSchema = z.strictObject({
  type: z.literal('runner.status'),
  activeJobs: z.number().int().min(0),
  activeJobIds: z.array(z.string()).optional(),
  status: z.enum(['online', 'draining']).optional(),
  workstationConfigSha256: z.string().min(1).nullable().optional(),
})

const jobStartFrameSchema = z.strictObject({
  type: z.literal('job.start'),
  jobId: z.string().min(1),
  leaseToken: z.string().min(1),
  muxBackend: z.enum(['herdr', 'tmux']).nullable().optional(),
  muxSession: z.string().min(1).nullable().optional(),
  muxWindow: z.string().min(1).nullable().optional(),
  harnessKind: z.string().min(1).nullable().optional(),
  conversationId: z.string().min(1).nullable().optional(),
})

const jobHeartbeatFrameSchema = z.strictObject({
  type: z.literal('job.heartbeat'),
  jobId: z.string().min(1),
  leaseToken: z.string().min(1),
  conversationId: z.string().min(1).nullable().optional(),
  muxWindow: z.string().min(1).nullable().optional(),
})

const jobModelUsageSchema = z.strictObject({
  harness: z.string().min(1),
  model: z.string().min(1),
  tokensInput: z.number().int().min(0),
  tokensOutput: z.number().int().min(0),
  tokensCached: z.number().int().min(0).optional(),
  costUsdMicros: z.number().int().min(0).optional(),
  turns: z.number().int().min(1).optional(),
})

const jobCompleteFrameSchema = z.object({
  type: z.literal('job.complete'),
  jobId: z.string().min(1),
  leaseToken: z.string().min(1),
  resultFlowPath: z.string().nullable().optional(),
  conversationId: z.string().min(1).nullable().optional(),
  tokensInput: z.number().int().min(0).optional(),
  tokensOutput: z.number().int().min(0).optional(),
  tokensCached: z.number().int().min(0).optional(),
  costUsdMicros: z.number().int().min(0).optional(),
  modelUsage: z.array(jobModelUsageSchema).optional(),
})

const jobFailFrameSchema = z.strictObject({
  type: z.literal('job.fail'),
  jobId: z.string().min(1),
  leaseToken: z.string().min(1),
  errorMessage: z.string().min(1),
})

const runnerDisconnectFrameSchema = z.strictObject({
  type: z.literal('runner.disconnect'),
  reason: z.enum(['shutdown', 'once_complete', 'claim_timeout']).optional(),
})

const clientFrameSchema = z.discriminatedUnion('type', [
  runnerRegisterFrameSchema,
  runnerStatusFrameSchema,
  jobStartFrameSchema,
  jobHeartbeatFrameSchema,
  jobCompleteFrameSchema,
  jobFailFrameSchema,
  runnerDisconnectFrameSchema,
])

// Types -----------------------------------------------------------------------
type ClientFrame = z.infer<typeof clientFrameSchema>

type ConnectedRunnerEntry<TSession> = {
  readonly socket: WebSocket
  readonly session: TSession
  runner: SandboxRunner | null
  activeJobs: number
  isAlive: boolean
  cleanDisconnect: boolean
  draining: boolean
  drainRequested: boolean
}

/** Callback contract notified when a new dispatch job is enqueued for immediate WS push. */
export interface SandboxRunnerWsNotifier {
  notifyNewJob(job: FlowDispatchJob): void
}

/** Backend service contract consumed by `SandboxRunnerWsHub` for runner registration and job lifecycle. */
export interface SandboxRunnerWsBackend<TSession> {
  registerRunner(
    session: TSession,
    input: {
      readonly orgSlug?: string
      readonly runnerKey: string
      readonly displayName: string
      readonly environment: SandboxRunnerEnvironment
      readonly sandboxId?: string | null
      readonly muxBackend: MuxBackend
      readonly muxSession?: string
      readonly defaultHarness?: string | null
      readonly maxConcurrency: number
      readonly workstationConfigSha256?: string | null
    },
  ): Promise<{
    readonly runner: SandboxRunner
    readonly heartbeatIntervalMs: number
    readonly presenceLeaseTtlMs: number
    readonly jobLeaseTtlMs: number
    readonly maxSocketLifetimeMs: number
  }>
  heartbeatRunner(
    session: TSession,
    runnerId: string,
    input: {
      readonly activeJobs: number
      readonly status?: 'online' | 'draining'
      readonly workstationConfigSha256?: string | null
    },
  ): Promise<SandboxRunner>
  disconnectRunner(session: TSession, runnerId: string): Promise<unknown>
  claimNextJob(
    session: TSession,
    runnerId: string,
  ): Promise<{
    readonly job: FlowDispatchJob
    readonly leaseToken: string
    readonly leaseExpiresAt: string
    readonly syncToken?: string
  } | null>
  markJobStarted(
    session: TSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly muxBackend?: MuxBackend | null
      readonly muxSession?: string | null
      readonly muxWindow?: string | null
      readonly harnessKind?: string | null
      readonly conversationId?: string | null
    },
  ): Promise<{ readonly id: string; readonly status: string }>
  renewJobLease(
    session: TSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly conversationId?: string | null
      readonly muxWindow?: string | null
    },
  ): Promise<{ readonly leaseExpiresAt: string; readonly syncToken?: string }>
  markJobCompleted(
    session: TSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly resultFlowPath?: string | null
      readonly conversationId?: string | null
      readonly tokensInput?: number
      readonly tokensOutput?: number
      readonly tokensCached?: number
      readonly costUsdMicros?: number
      readonly modelUsage?: Array<{
        readonly harness: string
        readonly model: string
        readonly tokensInput: number
        readonly tokensOutput: number
        readonly tokensCached?: number
        readonly costUsdMicros?: number
        readonly turns?: number
      }>
    },
  ): Promise<{ readonly id: string; readonly status: string }>
  markJobFailed(
    session: TSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly errorMessage: string
    },
  ): Promise<{ readonly id: string; readonly status: string }>
}

/** Injectable dependencies for `SandboxRunnerWsHub`. */
export type SandboxRunnerWsHubOptions<TSession> = {
  readonly authenticateRequest: (request: Request) => Promise<TSession | null>
  readonly backend: SandboxRunnerWsBackend<TSession>
  readonly isLeaseConflictError?: (error: unknown) => boolean
  readonly onRegisterNotifier?: (notifier: SandboxRunnerWsNotifier | null) => void
  readonly queuePollIntervalMs?: number
}

// API -------------------------------------------------------------------------
/** Stateful WebSocket hub managing `/api/sandboxes/runners/ws` connections and <50ms job push. */
export class SandboxRunnerWsHub<TSession> implements SandboxRunnerWsNotifier {
  private readonly authenticateRequest: (request: Request) => Promise<TSession | null>
  private readonly backend: SandboxRunnerWsBackend<TSession>
  private readonly isLeaseConflictError: (error: unknown) => boolean
  private readonly onRegisterNotifier?: (notifier: SandboxRunnerWsNotifier | null) => void
  private readonly wss: WebSocketServer
  private readonly connections = new Set<ConnectedRunnerEntry<TSession>>()
  private readonly byRunnerId = new Map<string, ConnectedRunnerEntry<TSession>>()
  private readonly pingTimer: ReturnType<typeof setInterval>
  private readonly queuePollTimer: ReturnType<typeof setInterval>

  constructor(options: SandboxRunnerWsHubOptions<TSession>) {
    this.authenticateRequest = options.authenticateRequest
    this.backend = options.backend
    this.isLeaseConflictError =
      options.isLeaseConflictError ??
      ((error) => error instanceof Error && error.name === 'JobLeaseConflictError')
    this.onRegisterNotifier = options.onRegisterNotifier
    this.wss = new WebSocketServer({ noServer: true })

    this.onRegisterNotifier?.(this)

    this.pingTimer = setInterval(() => {
      for (const entry of this.connections) {
        if (!entry.isAlive) {
          entry.socket.terminate()
          continue
        }
        entry.isAlive = false
        entry.socket.ping()
        if (entry.runner) {
          void this.backend
            .heartbeatRunner(entry.session, entry.runner.id, { activeJobs: entry.activeJobs })
            .catch(() => undefined)
        }
      }
    }, PING_INTERVAL_MS)
    if (typeof this.pingTimer.unref === 'function') {
      this.pingTimer.unref()
    }

    const queuePollIntervalMs = options.queuePollIntervalMs ?? DEFAULT_QUEUE_POLL_INTERVAL_MS
    this.queuePollTimer = setInterval(() => {
      for (const entry of this.byRunnerId.values()) {
        if (
          entry.runner &&
          entry.runner.status === 'online' &&
          entry.activeJobs < entry.runner.maxConcurrency
        ) {
          void this.drainQueuedJobs(entry)
        }
      }
    }, queuePollIntervalMs)
    if (typeof this.queuePollTimer.unref === 'function') {
      this.queuePollTimer.unref()
    }
  }

  /** Authenticate and upgrade an incoming HTTP `Upgrade` request for `/api/sandboxes/runners/ws`. */
  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<boolean> {
    const pathname = parsePathname(req.url)
    if (pathname !== SANDBOX_RUNNER_WS_PATH) return false

    const webRequest = toWebRequest(req)
    let session: TSession | null = null
    try {
      session = await this.authenticateRequest(webRequest)
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
          ? error.status
          : 403
      writeHttpRejection(socket, status, status === 403 ? 'Forbidden' : 'Unauthorized')
      return true
    }

    if (!session) {
      writeHttpRejection(socket, 401, 'Unauthorized')
      return true
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attachSocket(ws, session)
    })
    return true
  }

  /** Push queued jobs immediately to matching online runners over their open WebSocket. */
  notifyNewJob(job: FlowDispatchJob): void {
    for (const entry of this.byRunnerId.values()) {
      const runner = entry.runner
      if (!runner) continue
      if (runner.organizationId !== job.organizationId) continue
      if (runner.environment !== job.assignedTarget) continue
      if (runner.environment === 'local' && runner.userId !== job.targetUserId) continue
      if (
        runner.environment === 'remote' &&
        job.targetSandboxId &&
        runner.sandboxId &&
        runner.sandboxId !== job.targetSandboxId
      ) {
        continue
      }
      if (entry.activeJobs >= runner.maxConcurrency) continue
      void this.drainQueuedJobs(entry)
    }
  }

  /** Stop the ping timer and close all active WebSocket connections cleanly. */
  close(): void {
    clearInterval(this.pingTimer)
    clearInterval(this.queuePollTimer)
    this.onRegisterNotifier?.(null)
    for (const entry of this.connections) {
      entry.socket.close(1001, 'Server shutting down')
    }
    this.connections.clear()
    this.byRunnerId.clear()
    this.wss.close()
  }

  // Helpers -------------------------------------------------------------------
  private attachSocket(socket: WebSocket, session: TSession): void {
    const entry: ConnectedRunnerEntry<TSession> = {
      socket,
      session,
      runner: null,
      activeJobs: 0,
      isAlive: true,
      cleanDisconnect: false,
      draining: false,
      drainRequested: false,
    }
    this.connections.add(entry)

    socket.on('pong', () => {
      entry.isAlive = true
      if (entry.runner) {
        void this.backend
          .heartbeatRunner(entry.session, entry.runner.id, { activeJobs: entry.activeJobs })
          .catch(() => undefined)
      }
    })

    socket.on('message', (data: RawData) => {
      entry.isAlive = true
      void this.handleMessage(entry, data)
    })

    socket.on('close', (code) => {
      this.connections.delete(entry)
      const runner = entry.runner
      if (runner && this.byRunnerId.get(runner.id) === entry) {
        this.byRunnerId.delete(runner.id)
        if (entry.cleanDisconnect || code === 1000 || code === 1001) {
          void this.backend.disconnectRunner(entry.session, runner.id).catch(() => undefined)
        }
      }
    })

    socket.on('error', (error) => {
      logger.warn('Runner WebSocket error: runner={runnerId} error={error}', {
        runnerId: entry.runner?.id,
        error: error.message,
      })
    })
  }

  private async handleMessage(entry: ConnectedRunnerEntry<TSession>, raw: RawData): Promise<void> {
    let parsedJson: unknown
    try {
      const text = typeof raw === 'string' ? raw : Buffer.from(raw as Buffer).toString('utf8')
      parsedJson = JSON.parse(text)
    } catch {
      this.sendFrame(entry.socket, {
        type: 'error',
        code: 'invalid_json',
        message: 'Invalid JSON frame',
      })
      return
    }

    const parsed = clientFrameSchema.safeParse(parsedJson)
    if (!parsed.success) {
      this.sendFrame(entry.socket, {
        type: 'error',
        code: 'invalid_frame',
        message: parsed.error.issues.map((issue) => issue.message).join('; '),
      })
      return
    }

    const frame: ClientFrame = parsed.data
    try {
      await this.dispatchFrame(entry, frame)
    } catch (error) {
      if (this.isLeaseConflictError(error) && 'jobId' in frame) {
        this.sendFrame(entry.socket, {
          type: 'job.fenced',
          jobId: frame.jobId,
          reason: 'lease_expired',
        })
        return
      }
      this.sendFrame(entry.socket, {
        type: 'error',
        code: 'server_error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private async dispatchFrame(
    entry: ConnectedRunnerEntry<TSession>,
    frame: ClientFrame,
  ): Promise<void> {
    if (frame.type === 'runner.register') {
      const reg = await this.backend.registerRunner(entry.session, {
        orgSlug: frame.orgSlug,
        runnerKey: frame.runnerKey,
        displayName: frame.displayName,
        environment: frame.environment as SandboxRunnerEnvironment,
        sandboxId: frame.sandboxId ?? null,
        muxBackend: frame.muxBackend as MuxBackend,
        muxSession: frame.muxSession,
        defaultHarness: frame.defaultHarness ?? null,
        maxConcurrency: frame.maxConcurrency,
        workstationConfigSha256: frame.workstationConfigSha256 ?? null,
      })
      entry.runner = reg.runner
      entry.activeJobs = frame.activeJobIds?.length ?? reg.runner.activeJobs
      this.byRunnerId.set(reg.runner.id, entry)
      this.sendFrame(entry.socket, {
        type: 'runner.registered',
        runner: reg.runner,
        heartbeatIntervalMs: reg.heartbeatIntervalMs,
        presenceLeaseTtlMs: reg.presenceLeaseTtlMs,
        jobLeaseTtlMs: reg.jobLeaseTtlMs,
        maxSocketLifetimeMs: reg.maxSocketLifetimeMs,
      })
      await this.drainQueuedJobs(entry)
      return
    }

    if (!entry.runner) {
      this.sendFrame(entry.socket, {
        type: 'error',
        code: 'not_registered',
        message: 'Send runner.register before other frames',
      })
      return
    }

    if (frame.type === 'runner.status') {
      entry.activeJobs = frame.activeJobs
      const updated = await this.backend.heartbeatRunner(entry.session, entry.runner.id, {
        activeJobs: frame.activeJobs,
        status: frame.status,
        workstationConfigSha256: frame.workstationConfigSha256,
      })
      entry.runner = updated
      if (updated.status === 'online' && entry.activeJobs < updated.maxConcurrency) {
        await this.drainQueuedJobs(entry)
      }
      return
    }

    if (frame.type === 'job.start') {
      const job = await this.backend.markJobStarted(entry.session, frame.jobId, {
        leaseToken: frame.leaseToken,
        muxBackend: frame.muxBackend,
        muxSession: frame.muxSession,
        muxWindow: frame.muxWindow,
        harnessKind: frame.harnessKind,
        conversationId: frame.conversationId,
      })
      this.sendFrame(entry.socket, { type: 'job.ack', jobId: job.id, status: job.status })
      return
    }

    if (frame.type === 'job.heartbeat') {
      const renewed = await this.backend.renewJobLease(entry.session, frame.jobId, {
        leaseToken: frame.leaseToken,
        conversationId: frame.conversationId,
        muxWindow: frame.muxWindow,
      })
      this.sendFrame(entry.socket, {
        type: 'job.lease_renewed',
        jobId: frame.jobId,
        leaseExpiresAt: renewed.leaseExpiresAt,
        ...(renewed.syncToken ? { syncToken: renewed.syncToken } : {}),
      })
      return
    }

    if (frame.type === 'job.complete') {
      const job = await this.backend.markJobCompleted(entry.session, frame.jobId, {
        leaseToken: frame.leaseToken,
        resultFlowPath: frame.resultFlowPath,
        conversationId: frame.conversationId,
        tokensInput: frame.tokensInput,
        tokensOutput: frame.tokensOutput,
        tokensCached: frame.tokensCached,
        costUsdMicros: frame.costUsdMicros,
        modelUsage: frame.modelUsage,
      })
      entry.activeJobs = Math.max(0, entry.activeJobs - 1)
      this.sendFrame(entry.socket, { type: 'job.ack', jobId: job.id, status: job.status })
      await this.drainQueuedJobs(entry)
      return
    }

    if (frame.type === 'job.fail') {
      const job = await this.backend.markJobFailed(entry.session, frame.jobId, {
        leaseToken: frame.leaseToken,
        errorMessage: frame.errorMessage,
      })
      entry.activeJobs = Math.max(0, entry.activeJobs - 1)
      this.sendFrame(entry.socket, { type: 'job.ack', jobId: job.id, status: job.status })
      await this.drainQueuedJobs(entry)
      return
    }

    if (frame.type === 'runner.disconnect') {
      entry.cleanDisconnect = true
      await this.backend.disconnectRunner(entry.session, entry.runner.id)
      entry.socket.close(1000, frame.reason ?? 'shutdown')
    }
  }

  private async drainQueuedJobs(entry: ConnectedRunnerEntry<TSession>): Promise<void> {
    if (entry.draining) {
      entry.drainRequested = true
      return
    }
    entry.draining = true
    try {
      do {
        entry.drainRequested = false
        if (!entry.runner || entry.socket.readyState !== entry.socket.OPEN) break
        while (entry.runner && entry.activeJobs < entry.runner.maxConcurrency) {
          const claimed = await this.backend
            .claimNextJob(entry.session, entry.runner.id)
            .catch(() => null)
          if (!claimed) break
          entry.activeJobs += 1
          this.sendFrame(entry.socket, {
            type: 'job.assign',
            job: claimed.job,
            leaseToken: claimed.leaseToken,
            leaseExpiresAt: claimed.leaseExpiresAt,
            ...(claimed.syncToken ? { syncToken: claimed.syncToken } : {}),
          })
        }
      } while (entry.drainRequested)
    } finally {
      entry.draining = false
    }
  }

  private sendFrame(socket: WebSocket, payload: Record<string, unknown>): void {
    if (socket.readyState !== socket.OPEN) return
    socket.send(JSON.stringify(payload))
  }
}

// Helpers ---------------------------------------------------------------------
function parsePathname(rawUrl?: string): string {
  if (!rawUrl) return ''
  try {
    return new URL(rawUrl, 'http://localhost').pathname
  } catch {
    return ''
  }
}

function toWebRequest(req: IncomingMessage): Request {
  const host = req.headers.host || '127.0.0.1'
  const url = `http://${host}${req.url || '/'}`
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(key, entry)
    } else if (typeof value === 'string') {
      headers.set(key, value)
    }
  }
  return new Request(url, { method: req.method ?? 'GET', headers })
}

function writeHttpRejection(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}
