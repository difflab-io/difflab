import pg from 'pg'
import { createLibLogger } from 'utils/logx'
import type { WakeBus } from '../core/types.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'sandbox', 'wake-bus'])
const CHANNEL_PATTERN = /^[a-z][a-z0-9_]{0,62}$/
const TEXT_DECODER = new TextDecoder()
const TEXT_ENCODER = new TextEncoder()

// Types -----------------------------------------------------------------------
/** Configuration for creating a Postgres `LISTEN/NOTIFY` `WakeBus`. */
export type PostgresWakeBusOptions = {
  /** Connection string used for pooled `pg_notify(...)` publishes (and fallback for `LISTEN`). */
  readonly connectionString: string
  /** Optional direct (non-pooler) connection string required for Neon/PgBouncer `LISTEN` sessions. */
  readonly directConnectionString?: string
  /** Delay in milliseconds before reconnecting a dropped `LISTEN` client (default `1000`). */
  readonly reconnectDelayMs?: number
  /**
   * When `true` (default), connect the dedicated `LISTEN` client lazily on the first active
   * subscriber and close it when active subscribers drop to `0` so idle Neon computes auto-suspend.
   */
  readonly lazyListen?: boolean
}

/** Configuration seam reserved for swapping `WakeBus` to NATS JetStream without caller changes. */
export type NatsWakeBusSeamConfig = {
  readonly kind: 'nats'
  readonly servers: readonly string[]
  readonly subjectPrefix?: string
}

// API -------------------------------------------------------------------------
/**
 * Minimal `WakeBus` implementation backed by PostgreSQL `LISTEN/NOTIFY` on the app's existing
 * Postgres database. Supports optional `directConnectionString` (`DATABASE_DIRECT_URL ?? DIRECT_URL ?? DATABASE_URL`)
 * for Neon/PgBouncer transaction-mode poolers (including OpenBase `neon.Database.Link()`), lazy
 * `LISTEN` connect/disconnect at 0 subscribers for scale-to-zero, and automatic reconnect +
 * re-`LISTEN` on compute suspend or resize.
 */
export class PostgresWakeBus implements WakeBus {
  private readonly listenConnectionString: string
  private readonly reconnectDelayMs: number
  private readonly lazyListen: boolean
  private readonly publishPool: pg.Pool
  private listenClient: pg.Client | null = null
  private connectPromise: Promise<void> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private readonly handlersByChannel = new Map<string, Set<(payload: Uint8Array) => void>>()
  private closed = false

  private constructor(options: PostgresWakeBusOptions) {
    this.listenConnectionString = options.directConnectionString?.trim() || options.connectionString
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1_000
    this.lazyListen = options.lazyListen ?? true
    this.publishPool = new pg.Pool({ connectionString: options.connectionString, max: 4 })
  }

  /** Open a new `PostgresWakeBus` connected to `options.connectionString` (and optional `directConnectionString`). */
  static async open(options: PostgresWakeBusOptions): Promise<PostgresWakeBus> {
    const bus = new PostgresWakeBus(options)
    if (!bus.lazyListen) {
      await bus.ensureListenClient()
    }
    return bus
  }

  /**
   * Open a `PostgresWakeBus` from standard environment variables, resolving the direct `LISTEN`
   * connection string via `DATABASE_DIRECT_URL ?? DIRECT_URL ?? DATABASE_URL` so OpenBase
   * `neon.Database.Link()` works zero-config while still honoring `DATABASE_DIRECT_URL`.
   */
  static async fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    options: Omit<PostgresWakeBusOptions, 'connectionString' | 'directConnectionString'> = {},
  ): Promise<PostgresWakeBus | null> {
    const connectionString = env.DATABASE_URL?.trim()
    if (!connectionString) return null
    const directConnectionString =
      env.DATABASE_DIRECT_URL?.trim() || env.DIRECT_URL?.trim() || connectionString
    return await PostgresWakeBus.open({
      ...options,
      connectionString,
      directConnectionString,
    })
  }

  /** Return `true` when a dedicated `LISTEN` client is currently connected. */
  isListening(): boolean {
    return this.listenClient !== null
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
      if (this.lazyListen && this.handlersByChannel.size === 0 && !this.closed) {
        await this.disconnectListenClient()
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.handlersByChannel.clear()
    await this.disconnectListenClient()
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

  private async disconnectListenClient(): Promise<void> {
    const client = this.listenClient
    this.listenClient = null
    if (client) {
      await client.end().catch(() => undefined)
    }
  }

  private async connectListenClient(): Promise<void> {
    const client = new pg.Client({ connectionString: this.listenConnectionString })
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
      this.scheduleReconnect()
    })
    client.on('end', () => {
      if (this.closed) return
      if (this.listenClient === client) {
        this.listenClient = null
      }
      if (this.handlersByChannel.size > 0) {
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
    if (this.closed || this.reconnectTimer || this.handlersByChannel.size === 0) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closed || this.handlersByChannel.size === 0) return
      void this.ensureListenClient().catch((error) => {
        logger.warn('PostgresWakeBus reconnect failed: {error}', {
          error: error instanceof Error ? error.message : String(error),
        })
        this.scheduleReconnect()
      })
    }, this.reconnectDelayMs)
    this.reconnectTimer.unref()
  }
}

/** In-memory `WakeBus` implementation for zero-Docker local SQLite mode and unit tests. */
export class InMemoryWakeBus implements WakeBus {
  private readonly handlersByChannel = new Map<string, Set<(payload: Uint8Array) => void>>()

  async publish(channel: string, payload: Uint8Array): Promise<void> {
    assertSafeChannel(channel)
    const handlers = this.handlersByChannel.get(channel)
    if (!handlers) return
    for (const handler of handlers) {
      handler(payload)
    }
  }

  async subscribe(
    channel: string,
    handler: (payload: Uint8Array) => void,
  ): Promise<() => Promise<void>> {
    assertSafeChannel(channel)
    let set = this.handlersByChannel.get(channel)
    if (!set) {
      set = new Set()
      this.handlersByChannel.set(channel, set)
    }
    set.add(handler)
    return async () => {
      const current = this.handlersByChannel.get(channel)
      if (!current) return
      current.delete(handler)
      if (current.size === 0) {
        this.handlersByChannel.delete(channel)
      }
    }
  }

  async close(): Promise<void> {
    this.handlersByChannel.clear()
  }
}

/** Encode a JSON object into a UTF-8 `WakeBus` payload. */
export function encodeWakePayload(data: Record<string, unknown>): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(data))
}

/** Decode a UTF-8 JSON `WakeBus` payload, returning `null` on invalid JSON. */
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
