import pg from 'pg'
import { createLibLogger } from 'utils/logx'
import type { WakeBus } from './types.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'sandbox', 'wake-bus'])
const CHANNEL_PATTERN = /^[a-z][a-z0-9_]{0,62}$/
const TEXT_DECODER = new TextDecoder()
const TEXT_ENCODER = new TextEncoder()

// Types -----------------------------------------------------------------------
/** Configuration for creating a Postgres `LISTEN/NOTIFY` `WakeBus`. */
export type PostgresWakeBusOptions = {
  readonly connectionString: string
  readonly reconnectDelayMs?: number
}

/** Configuration seam reserved for swapping `WakeBus` to NATS JetStream without caller changes. */
export type NatsWakeBusSeamConfig = {
  readonly kind: 'nats'
  readonly servers: readonly string[]
  readonly subjectPrefix?: string
}

// API -------------------------------------------------------------------------
/**
 * Minimal `WakeBus` implementation backed by PostgreSQL `LISTEN/NOTIFY` over a dedicated `pg.Client`
 * for subscriptions and pooled `pg_notify` calls for publishing.
 */
export class PostgresWakeBus implements WakeBus {
  private readonly connectionString: string
  private readonly reconnectDelayMs: number
  private readonly publishPool: pg.Pool
  private listenClient: pg.Client | null = null
  private connectPromise: Promise<void> | null = null
  private readonly handlersByChannel = new Map<string, Set<(payload: Uint8Array) => void>>()
  private closed = false

  private constructor(options: PostgresWakeBusOptions) {
    this.connectionString = options.connectionString
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1_000
    this.publishPool = new pg.Pool({ connectionString: options.connectionString, max: 4 })
  }

  /** Open a new `PostgresWakeBus` connected to `options.connectionString`. */
  static async open(options: PostgresWakeBusOptions): Promise<PostgresWakeBus> {
    const bus = new PostgresWakeBus(options)
    await bus.ensureListenClient()
    return bus
  }

  async publish(channel: string, payload: Uint8Array): Promise<void> {
    assertSafeChannel(channel)
    const text = TEXT_DECODER.decode(payload)
    await this.publishPool.query('SELECT pg_notify($1, $2)', [channel, text])
  }

  async subscribe(
    channel: string,
    handler: (payload: Uint8Array) => void,
  ): Promise<() => Promise<void>> {
    assertSafeChannel(channel)
    await this.ensureListenClient()

    let set = this.handlersByChannel.get(channel)
    const isFirstForChannel = !set
    if (!set) {
      set = new Set()
      this.handlersByChannel.set(channel, set)
    }
    set.add(handler)

    if (isFirstForChannel && this.listenClient) {
      await this.listenClient.query(`LISTEN "${channel}"`)
    }

    return async () => {
      const current = this.handlersByChannel.get(channel)
      if (!current) return
      current.delete(handler)
      if (current.size === 0) {
        this.handlersByChannel.delete(channel)
        if (this.listenClient && !this.closed) {
          await this.listenClient.query(`UNLISTEN "${channel}"`).catch(() => undefined)
        }
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.handlersByChannel.clear()
    const client = this.listenClient
    this.listenClient = null
    if (client) {
      await client.end().catch(() => undefined)
    }
    await this.publishPool.end().catch(() => undefined)
  }

  // Helpers -------------------------------------------------------------------
  private async ensureListenClient(): Promise<void> {
    if (this.closed) return
    if (this.listenClient) return
    if (this.connectPromise) {
      await this.connectPromise
      return
    }
    this.connectPromise = this.connectListenClient()
    try {
      await this.connectPromise
    } finally {
      this.connectPromise = null
    }
  }

  private async connectListenClient(): Promise<void> {
    const client = new pg.Client({ connectionString: this.connectionString })
    client.on('notification', (msg) => {
      if (!msg.channel) return
      const handlers = this.handlersByChannel.get(msg.channel)
      if (!handlers || handlers.size === 0) return
      const bytes = TEXT_ENCODER.encode(msg.payload ?? '')
      for (const handler of handlers) {
        try {
          handler(bytes)
        } catch (error) {
          logger.warn('WakeBus handler failed on channel {channel}: {error}', {
            channel: msg.channel,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    })
    client.on('error', (error) => {
      if (this.closed) return
      logger.warn('PostgresWakeBus listen client error; scheduling reconnect: {error}', {
        error: error.message,
      })
      if (this.listenClient === client) {
        this.listenClient = null
      }
      client.end().catch(() => undefined)
      this.scheduleReconnect()
    })
    client.on('end', () => {
      if (this.closed) return
      if (this.listenClient === client) {
        this.listenClient = null
        this.scheduleReconnect()
      }
    })

    await client.connect()
    this.listenClient = client

    for (const channel of this.handlersByChannel.keys()) {
      await client.query(`LISTEN "${channel}"`)
    }
  }

  private scheduleReconnect(): void {
    if (this.closed) return
    const timer = setTimeout(() => {
      void this.ensureListenClient().catch(() => this.scheduleReconnect())
    }, this.reconnectDelayMs)
    timer.unref()
  }
}

/** In-memory `WakeBus` for isolated unit tests without Postgres. */
export class InMemoryWakeBus implements WakeBus {
  private readonly handlers = new Map<string, Set<(payload: Uint8Array) => void>>()

  async publish(channel: string, payload: Uint8Array): Promise<void> {
    assertSafeChannel(channel)
    const set = this.handlers.get(channel)
    if (!set) return
    for (const fn of set) {
      fn(payload)
    }
  }

  async subscribe(
    channel: string,
    handler: (payload: Uint8Array) => void,
  ): Promise<() => Promise<void>> {
    assertSafeChannel(channel)
    let set = this.handlers.get(channel)
    if (!set) {
      set = new Set()
      this.handlers.set(channel, set)
    }
    set.add(handler)
    return async () => {
      this.handlers.get(channel)?.delete(handler)
    }
  }

  async close(): Promise<void> {
    this.handlers.clear()
  }
}

/** Encode a JSON wakeup payload into UTF-8 bytes for `WakeBus.publish`. */
export function encodeWakePayload(data: Record<string, unknown>): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(data))
}

/** Decode a UTF-8 `WakeBus` payload into a plain object, returning `null` if malformed. */
export function decodeWakePayload(payload: Uint8Array): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(TEXT_DECODER.decode(payload))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// Helpers ---------------------------------------------------------------------
function assertSafeChannel(channel: string): void {
  if (!CHANNEL_PATTERN.test(channel)) {
    throw new Error(`Invalid WakeBus channel name: ${channel}`)
  }
}
