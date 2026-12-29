import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import pg from 'pg'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import {
  signInWithMockOidc,
  startMockOidcServer,
  type MockOidcServer,
} from '../common/mock-oidc.js'
import {
  buildCleanEnv,
  CLI_ENTRYPOINT,
  OUTPUTS_ROOT,
  REPO_ROOT,
  reserveFreePort,
  WEB_ENTRYPOINT,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const SANDBOX_API_ENTRYPOINT = join(REPO_ROOT, 'apps/difflab-sandbox-api/dist/server.js')
const RUNNER_OUTPUTS = join(OUTPUTS_ROOT, 'runner')
const SERVICE_JWT_SECRET = 'e2e-runner-web-service-jwt-secret-32'
const CALLBACK_SIGNING_SECRET = 'e2e-runner-web-callback-secret-32!'
const SESSION_SECRET = 'e2e-runner-web-session-secret-32!!'
const ENCRYPTION_KEY = 'e2e-runner-web-encryption-key-32!!'
const API_TOKEN = 'web-runner-e2e-token'
const PG_CONTAINER_NAME = `difflab-e2e-web-runner-pg-${randomUUID().slice(0, 8)}`

describe('given PostgreSQL + difflab-sandbox-api + OIDC Sandboxes UI (Playwright)', () => {
  const modeDir = join(RUNNER_OUTPUTS, 'mode-postgres')
  const screenshotsDir = join(modeDir, 'screenshots')

  let pgUrl = ''
  let idp: MockOidcServer
  let webUrl = ''
  let sandboxUrl = ''
  let webProc: ChildProcess | null = null
  let sandboxProc: ChildProcess | null = null
  let runnerProc: ChildProcess | null = null
  let browser: Browser
  let browserContext: BrowserContext
  let page: Page
  let orgId = ''
  let orgSlug = 'sid'
  let userId = ''
  let sessionCookie = ''
  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  beforeAll(async () => {
    await mkdir(screenshotsDir, { recursive: true })

    await execFileAsync('docker', [
      'run',
      '-d',
      '--rm',
      '--name',
      PG_CONTAINER_NAME,
      '-e',
      'POSTGRES_USER=difflab',
      '-e',
      'POSTGRES_PASSWORD=difflab-e2e-pass',
      '-e',
      'POSTGRES_DB=difflab',
      '-p',
      '127.0.0.1::5432',
      'postgres:16-alpine',
    ])
    const { stdout: portOut } = await execFileAsync('docker', [
      'port',
      PG_CONTAINER_NAME,
      '5432/tcp',
    ])
    const mappedPort = portOut.trim().split(':').pop()!
    pgUrl = `postgres://difflab:difflab-e2e-pass@127.0.0.1:${mappedPort}/difflab`
    await waitForPostgres(pgUrl)
    await execFileAsync('bun', ['run', '--cwd', join(REPO_ROOT, 'libs/difflab-db'), 'migrate'], {
      env: buildCleanEnv({ DATABASE_URL: pgUrl }),
    })

    idp = await startMockOidcServer()
    const webPort = await reserveFreePort()
    const sandboxPort = await reserveFreePort()
    webUrl = `http://127.0.0.1:${webPort}`
    sandboxUrl = `http://127.0.0.1:${sandboxPort}`

    sandboxProc = await startSandboxApi(sandboxPort, pgUrl, join(modeDir, 'sandbox-api.jsonl'))
    webProc = await startWebServer(
      webPort,
      pgUrl,
      sandboxUrl,
      idp.issuerUrl,
      join(modeDir, 'difflab-web.jsonl'),
    )

    sessionCookie = await signInWithMockOidc(webUrl, idp, {
      email: 'sid@example.com',
      emailVerified: true,
      name: 'Sid',
      sub: 'oidc-runner-sid',
    })
    const healthRes = await fetch(`${webUrl}/api/health`, { headers: { cookie: sessionCookie } })
    const healthJson = (await healthRes.json()) as { auth: { user: { id: string } } }
    userId = healthJson.auth.user.id

    const orgRes = await fetch(`${webUrl}/api/organizations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ slug: orgSlug, name: 'Sid Org' }),
    })
    expect(orgRes.status).toBe(201)
    const orgJson = (await orgRes.json()) as { organization: { id: string; slug: string } }
    orgId = orgJson.organization.id
    orgSlug = orgJson.organization.slug

    const wsRes = await fetch(`${webUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
        'x-difflab-org': orgSlug,
      },
      body: JSON.stringify({
        key: 'DIFFLAB',
        name: 'Difflab',
        repositoryUrls: ['https://github.com/difflab-io/difflab-e2e'],
      }),
    })
    expect(wsRes.status).toBe(201)

    browser = await chromium.launch({ headless: true })
    browserContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const cookies = sessionCookie
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((pair) => {
        const idx = pair.indexOf('=')
        return { name: pair.slice(0, idx), value: pair.slice(idx + 1), url: webUrl }
      })
    await browserContext.addCookies(cookies)
    page = await browserContext.newPage()
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))
  }, 90_000)

  afterAll(async () => {
    await stopChild(runnerProc)
    await browserContext?.close()
    await browser?.close()
    await stopChild(webProc)
    await stopChild(sandboxProc)
    await idp?.stop()
    await execFileAsync('docker', ['rm', '-f', PG_CONTAINER_NAME]).catch(() => undefined)
  })

  it('when ConnectRPC local runner connects and executes a flow, then Active tab renders online/completed state with zero SSH references', async () => {
    const tokenRes = await fetch(`${webUrl}/api/sandboxes/runners/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
        'x-difflab-org': orgSlug,
      },
      body: JSON.stringify({ orgSlug, sandboxId: 'local', environment: 'local' }),
    })
    expect(tokenRes.status).toBe(200)
    const tokenJson = (await tokenRes.json()) as { token: string }

    runnerProc = spawn(
      'bun',
      [
        CLI_ENTRYPOINT,
        'sandbox',
        'up',
        '--env',
        'local',
        '--sandbox',
        'host',
        '--sandbox-api-url',
        sandboxUrl,
        '--org',
        orgId,
        '--user-id',
        userId,
        '--name',
        'Sid Laptop (ConnectRPC)',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: join(modeDir, 'cli-home'),
          DIFFLAB_RUNNER_TOKEN: tokenJson.token,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const runnerLog = createWriteStream(join(modeDir, 'runner.jsonl'))
    runnerProc.stdout?.pipe(runnerLog)
    runnerProc.stderr?.pipe(runnerLog)

    // Wait for runner registration to appear in /api/sandboxes/runners.
    const runnerDeadline = Date.now() + 15_000
    let registeredRunnerId = ''
    while (Date.now() < runnerDeadline) {
      const res = await fetch(`${webUrl}/api/sandboxes/runners?orgSlug=${orgSlug}`, {
        headers: { cookie: sessionCookie },
      })
      const body = (await res.json()) as { runners: Array<{ id: string; status: string }> }
      const online = body.runners.find((r) => r.status === 'online')
      if (online) {
        registeredRunnerId = online.id
        break
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    expect(registeredRunnerId).toBeTruthy()

    await page.goto(`${webUrl}/${orgSlug}/sandboxes`, { waitUntil: 'networkidle' })
    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toContain('Sid Laptop (ConnectRPC)')
    expect(bodyText).not.toContain('difflab sandbox attach --org')
    await page.screenshot({ path: join(screenshotsDir, '01-sandboxes-active.png') })

    // Dispatch a flow and wait for ConnectRPC completion callback.
    const dispatchRes = await fetch(`${webUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
        'x-difflab-org': orgSlug,
      },
      body: JSON.stringify({
        orgSlug,
        workspaceKey: 'DIFFLAB',
        flowName: 'autoreview',
        command: 'echo CONNECTRPC_WEB_RUNNER_OK',
        executionTarget: 'local',
      }),
    })
    expect(dispatchRes.status).toBe(202)
    const dispatchJson = (await dispatchRes.json()) as { job: { id: string } }

    const jobDeadline = Date.now() + 20_000
    let finalStatus = ''
    while (Date.now() < jobDeadline) {
      const statusRes = await fetch(
        `${webUrl}/api/sandboxes/dispatch/${dispatchJson.job.id}?orgSlug=${orgSlug}`,
        { headers: { cookie: sessionCookie } },
      )
      const statusJson = (await statusRes.json()) as { job: { status: string } }
      finalStatus = statusJson.job.status
      if (finalStatus === 'completed' || finalStatus === 'failed') break
      await new Promise((r) => setTimeout(r, 250))
    }
    expect(finalStatus).toBe('completed')

    // Revoke runner cleanly via ConnectRPC DELETE endpoint.
    const delRes = await fetch(
      `${webUrl}/api/sandboxes/runners/${registeredRunnerId}?orgSlug=${orgSlug}`,
      { method: 'DELETE', headers: { cookie: sessionCookie } },
    )
    expect(delRes.status).toBe(200)
    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  }, 45_000)

  it('when saving Sandbox Config mise.toml, then configuration persists across page reload', async () => {
    await page.goto(`${webUrl}/${orgSlug}/sandboxes?tab=config`, { waitUntil: 'networkidle' })
    const editor = page.getByTestId('sandbox-mise-toml')
    await editor.fill('node = "22"\nbun = "1.4.2"')
    await page.getByTestId('sandbox-save-config').click()
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(screenshotsDir, '02-sandboxes-config.png') })

    await page.reload({ waitUntil: 'networkidle' })
    const reloaded = await page.getByTestId('sandbox-mise-toml').inputValue()
    expect(reloaded).toContain('node = "22"')
    expect(reloaded).toContain('bun = "1.4.2"')
  }, 30_000)
})

// Helpers ---------------------------------------------------------------------
async function startSandboxApi(
  port: number,
  databaseUrl: string,
  logFile: string,
): Promise<ChildProcess> {
  const proc = spawn('bun', [SANDBOX_API_ENTRYPOINT], {
    cwd: REPO_ROOT,
    env: buildCleanEnv({
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      SANDBOX_RUNTIME: 'docker',
      SANDBOX_AUTO_PROVISION: 'false',
      SANDBOX_SERVICE_JWT_SECRET: SERVICE_JWT_SECRET,
      SANDBOX_CALLBACK_SIGNING_SECRET: CALLBACK_SIGNING_SECRET,
      DIFFLAB_LOG: 'info',
      DIFFLAB_LOG_FORMAT: 'jsonl',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stream = createWriteStream(logFile)
  proc.stdout?.pipe(stream)
  proc.stderr?.pipe(stream)
  await waitForHttpOk(`http://127.0.0.1:${port}/readyz`, 20_000)
  return proc
}

async function startWebServer(
  port: number,
  databaseUrl: string,
  sandboxApiUrl: string,
  oidcIssuerUrl: string,
  logFile: string,
): Promise<ChildProcess> {
  const origin = `http://127.0.0.1:${port}`
  const proc = spawn('bun', [WEB_ENTRYPOINT], {
    cwd: REPO_ROOT,
    env: buildCleanEnv({
      HOST: '127.0.0.1',
      PORT: String(port),
      ORIGIN: origin,
      DIFFLAB_PUBLIC_URL: origin,
      DATABASE_URL: databaseUrl,
      DIFFLAB_AUTH_PROVIDER: 'oidc',
      DIFFLAB_API_TOKEN: API_TOKEN,
      OIDC_ISSUER_URL: oidcIssuerUrl,
      OIDC_CLIENT_ID: 'difflab-web',
      OIDC_CLIENT_SECRET: 'oidc-runner-secret',
      SESSION_SECRET,
      DIFFLAB_ENCRYPTION_KEY: ENCRYPTION_KEY,
      SANDBOX_API_URL: sandboxApiUrl,
      SANDBOX_SERVICE_JWT_SECRET: SERVICE_JWT_SECRET,
      SANDBOX_CALLBACK_SIGNING_SECRET: CALLBACK_SIGNING_SECRET,
      DIFFLAB_LOG: 'info',
      DIFFLAB_LOG_FORMAT: 'jsonl',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stream = createWriteStream(logFile)
  proc.stdout?.pipe(stream)
  proc.stderr?.pipe(stream)
  await waitForHttpOk(`${origin}/api/readyz`, 20_000)
  return proc
}

async function waitForPostgres(databaseUrl: string): Promise<void> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: databaseUrl })
    try {
      await client.connect()
      await client.query('SELECT 1')
      await client.end()
      return
    } catch {
      await client.end().catch(() => undefined)
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  throw new Error('Timed out waiting for Docker Postgres 16')
}

async function waitForHttpOk(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // Retry until bound.
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function stopChild(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // Already exited.
      }
      resolve()
    }, 5_000)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
