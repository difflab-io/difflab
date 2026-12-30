import {
  decodeWakePayload,
  encodeWakePayload,
  InMemoryWakeBus,
  PostgresWakeBus,
  SANDBOX_WAKE_CHANNEL,
  WEB_EVENTS_CHANNEL,
  type RunnerWakeEvent,
  type SandboxWebEvent,
  type WakeBus,
} from 'difflab-sandbox'
import { createLibLogger } from 'utils/logx'

// Constants -------------------------------------------------------------------
const BROKER_SYMBOL = Symbol.for('difflab.webEventsBroker')
const SSE_KEEPALIVE_MS = 25_000
const logger = createLibLogger(['difflab', 'web', 'sse'])

// Types -----------------------------------------------------------------------
type WebSubscriber = {
  readonly topic: 'flows' | 'sandboxes'
  readonly organizationId: string
  readonly onEvent: (evt: SandboxWebEvent) => void
}

type RunnerSubscriber = {
  readonly organizationId: string
  readonly environment: 'local' | 'remote'
  readonly userId: string | null
  readonly onEvent: (evt: RunnerWakeEvent) => void
}

// API -------------------------------------------------------------------------
/**
 * Multi-replica SSE event broker backed by `PostgresWakeBus` (`LISTEN/NOTIFY` resolving
 * `DATABASE_DIRECT_URL ?? DIRECT_URL ?? DATABASE_URL` and lazy `LISTEN` connect/disconnect at 0
 * subscribers for Neon scale-to-zero) and falling back to `InMemoryWakeBus` in zero-Docker local
 * SQLite mode.
 */
export class SandboxEventsBroker {
  private readonly webSubscribers = new Set<WebSubscriber>()
  private readonly runnerSubscribers = new Set<RunnerSubscriber>()
  private wakeBus: WakeBus | null = null
  private wakeBusPromise: Promise<WakeBus> | null = null
  private unsubWebBus: (() => Promise<void>) | null = null
  private unsubRunnerBus: (() => Promise<void>) | null = null

  /** Return the underlying `WakeBus` shared with `SandboxOrchestrator`. */
  async getWakeBus(): Promise<WakeBus> {
    return await this.ensureWakeBus()
  }

  /** Publish a browser flow or sandbox status/phase event via `WakeBus`. */
  async publish(event: Omit<SandboxWebEvent, 'timestamp'>): Promise<void> {
    const full: SandboxWebEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    }
    const bus = await this.ensureWakeBus()
    try {
      await bus.publish(
        WEB_EVENTS_CHANNEL,
        encodeWakePayload(full as unknown as Record<string, unknown>),
      )
    } catch (error) {
      logger.warn('WakeBus publish failed; delivering locally: {error}', {
        error: error instanceof Error ? error.message : String(error),
      })
      this.dispatchWebLocal(full)
    }
  }

  /** Publish a runner wakeup (`job.assigned` or `job.cancel`) via `WakeBus`. */
  async publishRunnerWake(event: Omit<RunnerWakeEvent, 'timestamp'>): Promise<void> {
    const full: RunnerWakeEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    }
    const bus = await this.ensureWakeBus()
    try {
      await bus.publish(
        SANDBOX_WAKE_CHANNEL,
        encodeWakePayload(full as unknown as Record<string, unknown>),
      )
    } catch (error) {
      logger.warn('Runner WakeBus publish failed; delivering locally: {error}', {
        error: error instanceof Error ? error.message : String(error),
      })
      this.dispatchRunnerLocal(full)
    }
  }

  /** Subscribe to live browser SSE events for `(organizationId, topic)`. */
  async subscribe(
    topic: 'flows' | 'sandboxes',
    organizationId: string,
    onEvent: (evt: SandboxWebEvent) => void,
  ): Promise<() => Promise<void>> {
    const sub: WebSubscriber = { topic, organizationId, onEvent }
    const wasEmpty = this.webSubscribers.size === 0
    this.webSubscribers.add(sub)
    if (wasEmpty) {
      await this.attachWebChannel()
    }
    return async () => {
      this.webSubscribers.delete(sub)
      if (this.webSubscribers.size === 0 && this.unsubWebBus) {
        const unsub = this.unsubWebBus
        this.unsubWebBus = null
        await unsub().catch(() => undefined)
      }
    }
  }

  /** Subscribe to live runner wakeup SSE events scoped to `(organizationId, environment, userId)`. */
  async subscribeRunner(
    filter: {
      readonly organizationId: string
      readonly environment: 'local' | 'remote'
      readonly userId: string | null
    },
    onEvent: (evt: RunnerWakeEvent) => void,
  ): Promise<() => Promise<void>> {
    const sub: RunnerSubscriber = { ...filter, onEvent }
    const wasEmpty = this.runnerSubscribers.size === 0
    this.runnerSubscribers.add(sub)
    if (wasEmpty) {
      await this.attachRunnerChannel()
    }
    return async () => {
      this.runnerSubscribers.delete(sub)
      if (this.runnerSubscribers.size === 0 && this.unsubRunnerBus) {
        const unsub = this.unsubRunnerBus
        this.unsubRunnerBus = null
        await unsub().catch(() => undefined)
      }
    }
  }

  /** Build a `text/event-stream` HTTP `Response` for browser `/api/flows/events` or `/api/sandboxes/events`. */
  async createSseResponse(options: {
    readonly topic: 'flows' | 'sandboxes'
    readonly organizationId: string
    readonly initialSnapshot?: Record<string, unknown>
    readonly signal?: AbortSignal
  }): Promise<Response> {
    return buildSseStreamResponse({
      connectedPayload: {
        topic: options.topic,
        organizationId: options.organizationId,
        timestamp: new Date().toISOString(),
        ...(options.initialSnapshot ? { snapshot: options.initialSnapshot } : {}),
      },
      signal: options.signal,
      subscribe: (send) =>
        this.subscribe(options.topic, options.organizationId, (evt) => {
          send(evt.event, evt.data)
        }),
    })
  }

  /** Build a `text/event-stream` HTTP `Response` for outbound runner `/api/sandboxes/runners/stream`. */
  async createRunnerSseResponse(options: {
    readonly organizationId: string
    readonly environment: 'local' | 'remote'
    readonly userId: string | null
    readonly runnerId?: string | null
    readonly signal?: AbortSignal
  }): Promise<Response> {
    return buildSseStreamResponse({
      connectedPayload: {
        topic: 'runners',
        organizationId: options.organizationId,
        environment: options.environment,
        runnerId: options.runnerId ?? null,
        timestamp: new Date().toISOString(),
      },
      signal: options.signal,
      subscribe: (send) =>
        this.subscribeRunner(
          {
            organizationId: options.organizationId,
            environment: options.environment,
            userId: options.userId,
          },
          (evt) => {
            send(evt.eventKind, {
              jobId: evt.jobId,
              reason: evt.reason,
              timestamp: evt.timestamp,
            })
          },
        ),
    })
  }

  /** Close the underlying `WakeBus` cleanly during `SIGTERM` shutdown. */
  async close(): Promise<void> {
    this.webSubscribers.clear()
    this.runnerSubscribers.clear()
    await this.unsubWebBus?.().catch(() => undefined)
    await this.unsubRunnerBus?.().catch(() => undefined)
    this.unsubWebBus = null
    this.unsubRunnerBus = null
    await this.wakeBus?.close().catch(() => undefined)
    this.wakeBus = null
    this.wakeBusPromise = null
  }

  // Helpers -------------------------------------------------------------------
  private async ensureWakeBus(): Promise<WakeBus> {
    if (this.wakeBus) return this.wakeBus
    if (!this.wakeBusPromise) {
      this.wakeBusPromise = this.openWakeBus()
    }
    return await this.wakeBusPromise
  }

  private async openWakeBus(): Promise<WakeBus> {
    const connectionString = process.env.DATABASE_URL?.trim()
    const directConnectionString =
      process.env.DATABASE_DIRECT_URL?.trim() || process.env.DIRECT_URL?.trim() || undefined
    if (
      !connectionString ||
      process.env.DIFFLAB_MODE === 'local' ||
      process.env.DIFFLAB_PG_POOL_MAX === '1'
    ) {
      const mem = new InMemoryWakeBus()
      this.wakeBus = mem
      return mem
    }
    try {
      const pgBus = await PostgresWakeBus.open({
        connectionString,
        directConnectionString,
        lazyListen: true,
      })
      this.wakeBus = pgBus
      return pgBus
    } catch {
      const mem = new InMemoryWakeBus()
      this.wakeBus = mem
      return mem
    }
  }

  private async attachWebChannel(): Promise<void> {
    if (this.unsubWebBus) return
    const bus = await this.ensureWakeBus()
    this.unsubWebBus = await bus.subscribe(WEB_EVENTS_CHANNEL, (bytes) => {
      const parsed = decodeWakePayload(bytes)
      if (!parsed) return
      const topic = parsed.topic === 'flows' || parsed.topic === 'sandboxes' ? parsed.topic : null
      const organizationId = typeof parsed.organizationId === 'string' ? parsed.organizationId : ''
      const event = typeof parsed.event === 'string' ? parsed.event : 'update'
      const data =
        parsed.data && typeof parsed.data === 'object'
          ? (parsed.data as Record<string, unknown>)
          : {}
      if (!topic || !organizationId) return
      this.dispatchWebLocal({
        topic,
        organizationId,
        event,
        data,
        timestamp:
          typeof parsed.timestamp === 'string' ? parsed.timestamp : new Date().toISOString(),
      })
    })
  }

  private async attachRunnerChannel(): Promise<void> {
    if (this.unsubRunnerBus) return
    const bus = await this.ensureWakeBus()
    this.unsubRunnerBus = await bus.subscribe(SANDBOX_WAKE_CHANNEL, (bytes) => {
      const parsed = decodeWakePayload(bytes)
      if (!parsed) return
      const eventKind =
        parsed.eventKind === 'job.assigned' || parsed.eventKind === 'job.cancel'
          ? parsed.eventKind
          : null
      const organizationId = typeof parsed.organizationId === 'string' ? parsed.organizationId : ''
      const targetEnvironment =
        parsed.targetEnvironment === 'local' || parsed.targetEnvironment === 'remote'
          ? parsed.targetEnvironment
          : null
      const jobId = typeof parsed.jobId === 'string' ? parsed.jobId : ''
      if (!eventKind || !organizationId || !targetEnvironment || !jobId) return
      this.dispatchRunnerLocal({
        eventKind,
        organizationId,
        targetEnvironment,
        targetUserId: typeof parsed.targetUserId === 'string' ? parsed.targetUserId : null,
        jobId,
        reason: typeof parsed.reason === 'string' ? parsed.reason : '',
        timestamp:
          typeof parsed.timestamp === 'string' ? parsed.timestamp : new Date().toISOString(),
      })
    })
  }

  private dispatchWebLocal(event: SandboxWebEvent): void {
    for (const sub of this.webSubscribers) {
      if (sub.topic !== event.topic || sub.organizationId !== event.organizationId) continue
      try {
        sub.onEvent(event)
      } catch {
        // Ignore broken subscriber streams.
      }
    }
  }

  private dispatchRunnerLocal(event: RunnerWakeEvent): void {
    for (const sub of this.runnerSubscribers) {
      if (sub.organizationId !== event.organizationId) continue
      if (sub.environment !== event.targetEnvironment) continue
      if (sub.environment === 'local' && sub.userId !== event.targetUserId) continue
      try {
        sub.onEvent(event)
      } catch {
        // Ignore broken subscriber streams.
      }
    }
  }
}

/** Return the process-wide singleton `SandboxEventsBroker`. */
export function getSandboxEventsBroker(): SandboxEventsBroker {
  const host = globalThis as Record<PropertyKey, unknown>
  let broker = host[BROKER_SYMBOL] as SandboxEventsBroker | undefined
  if (!broker) {
    broker = new SandboxEventsBroker()
    host[BROKER_SYMBOL] = broker
  }
  return broker
}

// Helpers ---------------------------------------------------------------------
function buildSseStreamResponse(options: {
  readonly connectedPayload: Record<string, unknown>
  readonly signal?: AbortSignal
  readonly subscribe: (
    send: (eventName: string, payload: unknown) => void,
  ) => Promise<() => Promise<void>>
}): Response {
  const encoder = new TextEncoder()
  let unsubscribe: (() => Promise<void>) | null = null
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null
  let closed = false

  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const send = (eventName: string, payload: unknown) => {
        if (closed) return
        try {
          controller.enqueue(
            encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`),
          )
        } catch {
          closed = true
        }
      }

      unsubscribe = await options.subscribe(send)
      send('connected', options.connectedPayload)

      keepaliveTimer = setInterval(() => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(': keepalive\n\n'))
        } catch {
          closed = true
        }
      }, SSE_KEEPALIVE_MS)
      keepaliveTimer.unref()

      const onAbort = () => {
        if (closed) return
        closed = true
        if (keepaliveTimer) clearInterval(keepaliveTimer)
        void unsubscribe?.().catch(() => undefined)
        try {
          controller.close()
        } catch {
          // Stream already closed.
        }
      }

      if (options.signal?.aborted) {
        onAbort()
      } else {
        options.signal?.addEventListener('abort', onAbort, { once: true })
      }
    },
    cancel: () => {
      closed = true
      if (keepaliveTimer) clearInterval(keepaliveTimer)
      void unsubscribe?.().catch(() => undefined)
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}
