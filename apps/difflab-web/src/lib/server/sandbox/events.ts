import { decodeWakePayload, encodeWakePayload, PostgresWakeBus, type WakeBus } from 'sandbox'
import { createLibLogger } from 'utils/logx'

// Constants -------------------------------------------------------------------
const BROKER_SYMBOL = Symbol.for('difflab.webEventsBroker')
const PG_EVENTS_CHANNEL = 'difflab_web_events'
const SSE_KEEPALIVE_MS = 20_000
const logger = createLibLogger(['difflab', 'web', 'sse'])

// Types -----------------------------------------------------------------------
/** SSE event envelope broadcast across `difflab-web` replicas via Postgres `LISTEN/NOTIFY`. */
export type WebSseEvent = {
  readonly topic: 'flows' | 'sandboxes'
  readonly organizationId: string
  readonly event: string
  readonly data: Record<string, unknown>
  readonly timestamp: string
}

type Subscriber = {
  readonly topic: 'flows' | 'sandboxes'
  readonly organizationId: string
  readonly onEvent: (evt: WebSseEvent) => void
}

// API -------------------------------------------------------------------------
/**
 * Multi-replica SSE event broker backed by PostgreSQL `LISTEN/NOTIFY` (`PostgresWakeBus`)
 * with an automatic local fan-out path when a Postgres connection is unavailable.
 */
export class SandboxEventsBroker {
  private readonly subscribers = new Set<Subscriber>()
  private wakeBus: WakeBus | null = null
  private wakeBusPromise: Promise<WakeBus | null> | null = null
  private unsubscribeBus: (() => Promise<void>) | null = null

  /** Publish a flow or sandbox status/phase event via Postgres `NOTIFY` (falling back to local fan-out). */
  async publish(event: Omit<WebSseEvent, 'timestamp'>): Promise<void> {
    const full: WebSseEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    }
    const bus = await this.ensureWakeBus()
    if (bus) {
      try {
        await bus.publish(
          PG_EVENTS_CHANNEL,
          encodeWakePayload(full as unknown as Record<string, unknown>),
        )
        return
      } catch (error) {
        logger.warn('Postgres NOTIFY publish failed; delivering locally: {error}', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    this.dispatchLocal(full)
  }

  /** Subscribe to live SSE events for an `(organizationId, topic)` pair. */
  async subscribe(
    topic: 'flows' | 'sandboxes',
    organizationId: string,
    onEvent: (evt: WebSseEvent) => void,
  ): Promise<() => void> {
    await this.ensureWakeBus()
    const sub: Subscriber = { topic, organizationId, onEvent }
    this.subscribers.add(sub)
    return () => {
      this.subscribers.delete(sub)
    }
  }

  /** Build a `text/event-stream` HTTP `Response` with initial snapshot, live events, and keepalive comments. */
  async createSseResponse(options: {
    readonly topic: 'flows' | 'sandboxes'
    readonly organizationId: string
    readonly initialSnapshot?: Record<string, unknown>
    readonly signal?: AbortSignal
  }): Promise<Response> {
    const encoder = new TextEncoder()
    let unsubscribe: (() => void) | null = null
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

        send('connected', {
          topic: options.topic,
          organizationId: options.organizationId,
          timestamp: new Date().toISOString(),
          ...(options.initialSnapshot ? { snapshot: options.initialSnapshot } : {}),
        })

        unsubscribe = await this.subscribe(options.topic, options.organizationId, (evt) => {
          send(evt.event, evt.data)
        })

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
          unsubscribe?.()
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
        unsubscribe?.()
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

  /** Close the underlying Postgres `LISTEN` client cleanly during `SIGTERM` shutdown. */
  async close(): Promise<void> {
    this.subscribers.clear()
    await this.unsubscribeBus?.().catch(() => undefined)
    this.unsubscribeBus = null
    await this.wakeBus?.close().catch(() => undefined)
    this.wakeBus = null
    this.wakeBusPromise = null
  }

  // Helpers -------------------------------------------------------------------
  private async ensureWakeBus(): Promise<WakeBus | null> {
    if (this.wakeBus) return this.wakeBus
    const connectionString = process.env.DATABASE_URL?.trim()
    if (!connectionString || process.env.DIFFLAB_PG_POOL_MAX === '1') {
      return null
    }
    if (!this.wakeBusPromise) {
      this.wakeBusPromise = PostgresWakeBus.open({ connectionString })
        .then(async (bus) => {
          this.wakeBus = bus
          this.unsubscribeBus = await bus.subscribe(PG_EVENTS_CHANNEL, (bytes) => {
            const parsed = decodeWakePayload(bytes)
            if (!parsed) return
            const topic =
              parsed.topic === 'flows' || parsed.topic === 'sandboxes' ? parsed.topic : null
            const organizationId =
              typeof parsed.organizationId === 'string' ? parsed.organizationId : ''
            const event = typeof parsed.event === 'string' ? parsed.event : 'update'
            const data =
              parsed.data && typeof parsed.data === 'object'
                ? (parsed.data as Record<string, unknown>)
                : {}
            if (!topic || !organizationId) return
            this.dispatchLocal({
              topic,
              organizationId,
              event,
              data,
              timestamp:
                typeof parsed.timestamp === 'string' ? parsed.timestamp : new Date().toISOString(),
            })
          })
          return bus
        })
        .catch(() => {
          this.wakeBusPromise = null
          return null
        })
    }
    return await this.wakeBusPromise
  }

  private dispatchLocal(event: WebSseEvent): void {
    for (const sub of this.subscribers) {
      if (sub.topic !== event.topic || sub.organizationId !== event.organizationId) continue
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
