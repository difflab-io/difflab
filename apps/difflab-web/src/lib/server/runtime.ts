import { statSync } from 'node:fs'
import { loadDifflabConfig, type DifflabConfig } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { remoteStore, type RemoteStore } from 'difflab-storage/remote'
import { configureAppLogger, createAppLogger, parseLogFormat, parseLogLevel } from 'utils/logx'
import { createAuthProvider, type AuthProvider } from './auth/index.js'

// Constants -------------------------------------------------------------------
export const API_VERSION = '0.18.0'
/** @deprecated Legacy date-based API version from v0.17.0 (removed in DIFF-333). */
export const LEGACY_API_VERSION = '2026-11-01'
export const SUPPORTED_API_VERSIONS = [API_VERSION, LEGACY_API_VERSION] as const
export const DEFAULT_MIN_CLIENT_VERSION = '0.1.0'
export const DEFAULT_LATEST_CLIENT_VERSION = '0.1.0'

/** Retiring API versions mapped to RFC 8594 `Deprecation` / `Sunset` header values. */
export const RETIRING_API_VERSIONS: Readonly<
  Record<string, { deprecation: string; sunset: string }>
> = {
  [LEGACY_API_VERSION]: {
    deprecation: 'true',
    sunset: 'Wed, 01 Apr 2027 00:00:00 GMT',
  },
}

export const webLogger = createAppLogger(['difflab', 'web', 'http'])

// Types -----------------------------------------------------------------------
/** Singleton runtime services shared across SvelteKit request handlers. */
export type WebRuntime = {
  readonly config: DifflabConfig
  readonly authProvider: AuthProvider
  readonly minClientVersion: string
  readonly latestClientVersion: string
  getDb(): Promise<DifflabDb>
  getStorage(): Promise<RemoteStore | null>
  isShuttingDown(): boolean
  beginShutdown(): void
  close(): Promise<void>
}

// API -------------------------------------------------------------------------
let loggerConfigured = false

/** Return whether `difflab-web` has entered graceful shutdown draining mode. */
export function isWebShuttingDown(): boolean {
  return globalThis.__difflabWebShuttingDown === true
}

/** Mark the shared process runtime as draining so `/api/readyz` immediately reports `503`. */
export function beginWebShutdown(): void {
  globalThis.__difflabWebShuttingDown = true
}

/** Configure container-first application logging defaults (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`). */
export function configureWebLogger(env: NodeJS.ProcessEnv = process.env): void {
  if (loggerConfigured) return
  configureAppLogger({
    category: ['difflab'],
    level: parseLogLevel(env.DIFFLAB_LOG, 'info'),
    format: parseLogFormat(env.DIFFLAB_LOG_FORMAT, 'jsonl'),
  })
  loggerConfigured = true
}

/** Lazily initialize and return the `WebRuntime` for the current process environment. */
export function getWebRuntime(env: NodeJS.ProcessEnv = process.env): WebRuntime {
  configureWebLogger(env)
  let cachedRuntime = globalThis.__difflabWebRuntime ?? null
  if (!cachedRuntime) {
    const config = loadDifflabConfig({ env })
    const authProvider = createAuthProvider(config)
    const minClientVersion = config.minClientVersion ?? DEFAULT_MIN_CLIENT_VERSION
    const latestClientVersion = config.latestClientVersion ?? DEFAULT_LATEST_CLIENT_VERSION
    let dbPromise: Promise<DifflabDb> | null = null
    let dbInode: number | null = null
    let storagePromise: Promise<RemoteStore | null> | null = null

    const readLocalDbInode = (): number | null => {
      if (config.mode !== 'local') return null
      try {
        return statSync(config.paths.database).ino
      } catch {
        return null
      }
    }

    cachedRuntime = {
      config,
      authProvider,
      minClientVersion,
      latestClientVersion,
      getDb(): Promise<DifflabDb> {
        if (dbPromise && config.mode === 'local') {
          const currentInode = readLocalDbInode()
          if (currentInode !== null && dbInode !== null && currentInode !== dbInode) {
            const stale = dbPromise
            dbPromise = null
            dbInode = null
            void stale.then((db) => db.close()).catch(() => undefined)
          }
        }
        if (!dbPromise) {
          dbPromise = DifflabDb.open({
            mode: config.mode,
            stateDir: config.paths.root,
            env,
          })
            .then((db) => {
              dbInode = readLocalDbInode()
              return db
            })
            .catch((error) => {
              dbPromise = null
              dbInode = null
              throw error
            })
        }
        return dbPromise
      },
      getStorage(): Promise<RemoteStore | null> {
        if (!storagePromise) {
          storagePromise = remoteStore.open(config.storage).catch((error) => {
            storagePromise = null
            throw error
          })
        }
        return storagePromise
      },
      isShuttingDown(): boolean {
        return isWebShuttingDown()
      },
      beginShutdown(): void {
        beginWebShutdown()
      },
      async close(): Promise<void> {
        storagePromise = null
        if (!dbPromise) return
        const db = await dbPromise.catch(() => null)
        dbPromise = null
        await db?.close()
      },
    }
    globalThis.__difflabWebRuntime = cachedRuntime
  }
  return cachedRuntime
}

/** Validate container-first startup prerequisites (config, auth, database schema, and storage) before serving traffic. */
export async function ensureWebStartupReady(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const runtime = getWebRuntime(env)
  if (runtime.config.mode === 'cloud') {
    if (!runtime.config.databaseUrl) {
      throw new Error('DATABASE_URL must be configured when running difflab-web in cloud mode')
    }
    if (runtime.config.authProvider === 'local') {
      throw new Error(
        'DIFFLAB_AUTH_PROVIDER=local is not permitted when running difflab-web in cloud mode',
      )
    }
    if (runtime.config.authProvider === 'token' && !runtime.config.apiToken) {
      throw new Error('DIFFLAB_API_TOKEN must be configured when running difflab-web in cloud mode')
    }
  }
  const db = await runtime.getDb()
  await db.checkSchemaReady()
  await runtime.getStorage()
}

/** Reset cached runtime state (intended for tests). */
export async function resetWebRuntime(): Promise<void> {
  const current = globalThis.__difflabWebRuntime ?? null
  globalThis.__difflabWebRuntime = null
  globalThis.__difflabWebShuttingDown = false
  await current?.close()
}
