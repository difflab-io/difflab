import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'bun:test'
import pg from 'pg'
import { parseJsonLines } from 'utils/jsonx'
import {
  buildCleanEnv,
  createE2EContext,
  isTcpPortListening,
  REPO_ROOT,
  reserveFreePort,
  WEB_ENTRYPOINT,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'k8s-readiness-e2e-token'
let activeCtx: E2ETestContext | null = null

async function setupCase(name: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('web', 'k8s-readiness', name)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given container-first startup validation in cloud mode', () => {
  it('when starting against an unmigrated Postgres database, then it exits nonzero without binding a port and emits a JSONL startup failure', async () => {
    // Arrange
    const ctx = await setupCase('unmigrated-postgres-startup')
    const pgServer = await ctx.startPostgres()
    const port = await reserveFreePort()

    // Act
    const failure = await ctx.startApiExpectingFailure({
      mode: 'cloud',
      port,
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: TOKEN,
        DIFFLAB_LOG: undefined,
        DIFFLAB_LOG_FORMAT: undefined,
      },
    })

    // Assert
    expect(failure.exitCode).not.toBe(0)
    expect(await isTcpPortListening(port)).toBe(false)
    const records = parseJsonLines(failure.log)
    const startupFailure = records.find((r) => r.message === 'difflab-web.startup.failed')
    expect(startupFailure).toBeDefined()
    expect(startupFailure?.severity).toBe('ERROR')
    expect(String(startupFailure?.error ?? '')).toContain('Database schema is not initialized')
  })

  it('when starting in cloud mode with DIFFLAB_AUTH_PROVIDER=local, then it rejects loopback auth and binds no port', async () => {
    // Arrange
    const ctx = await setupCase('cloud-rejects-local-auth')
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const port = await reserveFreePort()

    // Act
    const failure = await ctx.startApiExpectingFailure({
      mode: 'cloud',
      port,
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_AUTH_PROVIDER: 'local',
        DIFFLAB_LOG: undefined,
      },
    })

    // Assert
    expect(failure.exitCode).not.toBe(0)
    expect(await isTcpPortListening(port)).toBe(false)
    expect(failure.log).toContain('DIFFLAB_AUTH_PROVIDER=local is not permitted')
  })
})

describe('given a migrated Postgres difflab-web server with default container logging', () => {
  it('when probing /api/healthz and /api/readyz without auth or version headers, then both return 200 and emit Cloud Logging JSONL with x-request-id', async () => {
    // Arrange
    const ctx = await setupCase('probes-and-jsonl-correlation')
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: TOKEN,
        DIFFLAB_LOG: undefined,
        DIFFLAB_LOG_FORMAT: undefined,
      },
    })
    const healthzReqId = 'probe-healthz-diff-443'
    const readyzReqId = 'probe-readyz-diff-443'

    // Act
    const [healthzRes, readyzRes] = await Promise.all([
      fetch(`${server.serverUrl}/api/healthz`, {
        headers: { 'x-request-id': healthzReqId },
      }),
      fetch(`${server.serverUrl}/api/readyz`, {
        headers: { 'x-request-id': readyzReqId },
      }),
    ])
    const healthzBody = (await healthzRes.json()) as Record<string, unknown>
    const readyzBody = (await readyzRes.json()) as Record<string, unknown>
    await new Promise((r) => setTimeout(r, 50))
    const records = parseJsonLines(await ctx.readApiLog())

    // Assert
    expect(healthzRes.status).toBe(200)
    expect(healthzRes.headers.get('x-request-id')).toBe(healthzReqId)
    expect(healthzBody).toEqual({ ok: true, status: 'alive', mode: 'cloud' })

    expect(readyzRes.status).toBe(200)
    expect(readyzRes.headers.get('x-request-id')).toBe(readyzReqId)
    expect(readyzBody).toEqual({
      ok: true,
      status: 'ready',
      mode: 'cloud',
      checks: { database: 'ok', schema: 'ok' },
    })

    const healthzLog = records.find(
      (r) => r.message === 'difflab-web.request' && r.request_id === healthzReqId,
    )
    const readyzLog = records.find(
      (r) => r.message === 'difflab-web.request' && r.request_id === readyzReqId,
    )
    expect(healthzLog?.severity).toBe('INFO')
    expect(healthzLog?.path).toBe('/api/healthz')
    expect(healthzLog?.status).toBe(200)
    expect(readyzLog?.severity).toBe('INFO')
    expect(readyzLog?.path).toBe('/api/readyz')
    expect(readyzLog?.status).toBe(200)
  })

  it('when schema migration state becomes invalid at runtime, then /api/readyz returns 503 while /api/healthz stays 200', async () => {
    // Arrange
    const ctx = await setupCase('readyz-503-on-schema-drift')
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: TOKEN,
      },
    })

    const beforeReady = await fetch(`${server.serverUrl}/api/readyz`)
    expect(beforeReady.status).toBe(200)

    // Act: delete one applied migration row to simulate schema drift
    const pool = new pg.Pool({ connectionString: pgServer.connectionString })
    try {
      await pool.query("DELETE FROM kysely_migration WHERE name = '0019_dispatch_job_branch'")
    } finally {
      await pool.end()
    }

    const [healthzRes, readyzRes] = await Promise.all([
      fetch(`${server.serverUrl}/api/healthz`),
      fetch(`${server.serverUrl}/api/readyz`),
    ])
    const readyzBody = (await readyzRes.json()) as Record<string, unknown>

    // Assert
    expect(healthzRes.status).toBe(200)
    expect(readyzRes.status).toBe(503)
    expect(readyzBody.ok).toBe(false)
    expect(readyzBody.status).toBe('not_ready')
    expect(String(readyzBody.error ?? '')).toContain('0019_dispatch_job_branch')
  })

  it('when SIGTERM is delivered, then difflab-web drains cleanly, logs shutdown events, and exits 0', async () => {
    // Arrange
    const ctx = await setupCase('sigterm-graceful-drain')
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const port = await reserveFreePort()
    const serverUrl = `http://127.0.0.1:${port}`

    const child = spawn(process.execPath, [WEB_ENTRYPOINT], {
      cwd: REPO_ROOT,
      env: buildCleanEnv({
        HOST: '127.0.0.1',
        PORT: String(port),
        ORIGIN: serverUrl,
        DIFFLAB_HOME: ctx.difflabHome,
        DIFFLAB_MODE: 'cloud',
        DIFFLAB_AUTH_PROVIDER: 'token',
        DIFFLAB_API_TOKEN: TOKEN,
        DATABASE_URL: pgServer.connectionString,
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let combined = ''
    const onChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      combined += text
      void ctx.appendApiLog(text)
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)

    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolveExit) => {
        child.on('exit', (code, signal) => resolveExit({ code, signal }))
      },
    )

    const readyDeadline = Date.now() + 15_000
    let ready = false
    while (Date.now() < readyDeadline) {
      try {
        const res = await fetch(`${serverUrl}/api/readyz`)
        if (res.status === 200) {
          ready = true
          break
        }
      } catch {
        // Retry until ready.
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(ready).toBe(true)

    // Act
    child.kill('SIGTERM')
    const exitResult = await exitPromise
    await new Promise((r) => setTimeout(r, 50))
    const records = parseJsonLines(combined)

    // Assert
    expect(exitResult.code).toBe(0)
    expect(exitResult.signal).toBeNull()
    expect(
      records.some((r) => r.message === 'difflab-web.shutdown.started' && r.signal === 'SIGTERM'),
    ).toBe(true)
    expect(
      records.some(
        (r) =>
          r.message === 'difflab-web.shutdown.completed' &&
          r.signal === 'SIGTERM' &&
          r.timed_out === false,
      ),
    ).toBe(true)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (activeCtx) {
    const current = activeCtx
    activeCtx = null
    await current.cleanup()
  }
})
