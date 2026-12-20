import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type {
  FlowDispatchJob,
  MuxBackend,
  SandboxRunner,
  SandboxRunnerEnvironment,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { z } from 'zod'
import type { AuthenticatedSession, AuthProvider } from '../auth/index.js'
import {
  JobLeaseConflictError,
  registerGlobalRunnerWsNotifier,
  SandboxRunnerService,
  type RunnerWsNotifier,
} from './runner-service.js'

// Constants -------------------------------------------------------------------
/** WebSocket upgrade path served by `SandboxRunnerWsHub`. */
export const SANDBOX_RUNNER_WS_PATH = '/api/sandboxes/runners/ws'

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

type ConnectedRunnerEntry = {
  readonly socket: WebSocket
  readonly session: AuthenticatedSession
  runner: SandboxRunner | null
  activeJobs: number
  isAlive: boolean
  cleanDisconnect: boolean
  draining: boolean
  drainRequested: boolean
}

/** Injectable dependencies for `SandboxRunnerWsHub`. */
export type SandboxRunnerWsHubOptions = {
  readonly authProvider: AuthProvider
  readonly runnerService?: SandboxRunnerService
  readonly queuePollIntervalMs?: number
  readonly logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Stateful WebSocket hub managing `/api/sandboxes/runners/ws` connections and <50ms job push. */
export class SandboxRunnerWsHub implements RunnerWsNotifier {
  private readonly authProvider: AuthProvider
  private readonly runnerService: SandboxRunnerService
  private readonly logger: ILogLayer
  private readonly wss: WebSocketServer
  private readonly connections = new Set<ConnectedRunnerEntry>()
  private readonly byRunnerId = new Map<string, ConnectedRunnerEntry>()
  private readonly pingTimer: ReturnType<typeof setInterval>
  private readonly queuePollTimer: ReturnType<typeof setInterval>

  constructor(options: SandboxRunnerWsHubOptions) {
    this.authProvider = options.authProvider
    this.runnerService = options.runnerService ?? new SandboxRunnerService({ notifier: this })
    this.logger = options.logger ?? createAppLogger(['web', 'ws', 'sandboxes'])
    this.wss = new WebSocketServer({ noServer: true })

    registerGlobalRunnerWsNotifier(this)

    this.pingTimer = setInterval(() => {
      for (const entry of this.connections) {
        if (!entry.isAlive) {
          entry.socket.terminate()
          continue
        }
        entry.isAlive = false
        entry.socket.ping()
        if (entry.runner) {
          void this.runnerService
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
    let session: AuthenticatedSession | null = null
    try {
      session = await this.authProvider.resolveRequest(webRequest)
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
    registerGlobalRunnerWsNotifier(null)
    for (const entry of this.connections) {
      entry.socket.close(1001, 'Server shutting down')
    }
    this.connections.clear()
    this.byRunnerId.clear()
    this.wss.close()
  }

  // Helpers -------------------------------------------------------------------
  private attachSocket(socket: WebSocket, session: AuthenticatedSession): void {
    const entry: ConnectedRunnerEntry = {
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
        void this.runnerService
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
          void this.runnerService.disconnectRunner(entry.session, runner.id).catch(() => undefined)
        }
      }
    })

    socket.on('error', (error) => {
      this.logger
        .withMetadata({ error: error.message, runner_id: entry.runner?.id })
        .warn('Runner WebSocket error')
    })
  }

  private async handleMessage(entry: ConnectedRunnerEntry, raw: RawData): Promise<void> {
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
      if (frame.type === 'runner.register') {
        const reg = await this.runnerService.registerRunner(entry.session, {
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
        const updated = await this.runnerService.heartbeatRunner(entry.session, entry.runner.id, {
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
        const job = await this.runnerService.markJobStarted(entry.session, frame.jobId, {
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
        const renewed = await this.runnerService.renewJobLease(entry.session, frame.jobId, {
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
        const job = await this.runnerService.markJobCompleted(entry.session, frame.jobId, {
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
        const job = await this.runnerService.markJobFailed(entry.session, frame.jobId, {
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
        await this.runnerService.disconnectRunner(entry.session, entry.runner.id)
        entry.socket.close(1000, frame.reason ?? 'shutdown')
      }
    } catch (error) {
      if (error instanceof JobLeaseConflictError && 'jobId' in frame) {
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

  private async drainQueuedJobs(entry: ConnectedRunnerEntry): Promise<void> {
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
          const claimed = await this.runnerService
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
