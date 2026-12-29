import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import pg from 'pg'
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
const RUNNER_OUTPUTS = join(OUTPUTS_ROOT, 'cli-runner')
const SERVICE_JWT_SECRET = 'e2e-cli-runner-service-jwt-secret-32'
const CALLBACK_SIGNING_SECRET = 'e2e-cli-runner-callback-secret-32!'
const ENCRYPTION_KEY = 'e2e-cli-runner-encryption-key-32!!'
const API_TOKEN = 'difflab-cli-runner-e2e-token'
const PG_CONTAINER_NAME = `difflab-e2e-cli-runner-pg-${randomUUID().slice(0, 8)}`
const TEST_REPO_URL = 'https://github.com/difflab-io/difflab-e2e'

describe('given PostgreSQL + difflab-sandbox-api + difflab-web (ConnectRPC CLI runner & webhooks)', () => {
  const sidUserId = '22222222-2222-4222-8222-222222222222'
  let pgUrl = ''
  let webUrl = ''
  let sandboxUrl = ''
  let webProc: ChildProcess | null = null
  let sandboxProc: ChildProcess | null = null
  let orgId = ''
  const orgSlug = 'cli-runner-e2e'
  let runnerToken = ''

  const authHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${API_TOKEN}`,
    'x-difflab-user': sidUserId,
    'x-difflab-org': orgId,
    ...extra,
  })

  beforeAll(async () => {
    await mkdir(RUNNER_OUTPUTS, { recursive: true })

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

    const db = await DifflabDb.fromConfig({ dialect: 'postgres', connectionString: pgUrl })
    await db.users.createUser({ id: sidUserId, email: 'sid@example.com', displayName: 'Sid' })
    const created = await db.organizations.createOrganization({
      slug: orgSlug,
      name: 'CLI Runner E2E',
      ownerUserId: sidUserId,
    })
    orgId = created.organization.id
    await db.workspaces.createWorkspace('DIFFLAB', 'Difflab', [TEST_REPO_URL], {
      organizationId: orgId,
      userId: sidUserId,
    })
    await db.close()

    const webPort = await reserveFreePort()
    const sandboxPort = await reserveFreePort()
    webUrl = `http://127.0.0.1:${webPort}`
    sandboxUrl = `http://127.0.0.1:${sandboxPort}`

    sandboxProc = await startSandboxApi(
      sandboxPort,
      pgUrl,
      join(RUNNER_OUTPUTS, 'sandbox-api.jsonl'),
    )
    webProc = await startWebServer(
      webPort,
      pgUrl,
      sandboxUrl,
      join(RUNNER_OUTPUTS, 'difflab-web.jsonl'),
    )

    const tokenRes = await fetch(`${webUrl}/api/sandboxes/runners/token`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ orgSlug, sandboxId: 'local', environment: 'local' }),
    })
    expect(tokenRes.status).toBe(200)
    runnerToken = ((await tokenRes.json()) as { token: string }).token
  }, 90_000)

  afterAll(async () => {
    await stopChild(webProc)
    await stopChild(sandboxProc)
    await execFileAsync('docker', ['rm', '-f', PG_CONTAINER_NAME]).catch(() => undefined)
  })

  it('when dispatching a flow via difflab flow go --dispatch and running difflab sandbox up --once, then the job completes over ConnectRPC', async () => {
    const cliHome = join(RUNNER_OUTPUTS, 'cli-once-home')
    const dispatchRes = await execFileAsync(
      'bun',
      [
        CLI_ENTRYPOINT,
        'flow',
        'go',
        'autoreview',
        '--dispatch',
        '--target',
        'local',
        '--workspace',
        'DIFFLAB',
        '--url',
        webUrl,
        '--org',
        orgId,
        '--command',
        'echo CLI_CONNECTRPC_ONCE_OK',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: cliHome,
          DIFFLAB_API_TOKEN: API_TOKEN,
          DIFFLAB_USER_ID: sidUserId,
          DIFFLAB_ORG: orgId,
        }),
      },
    )
    const jobMatch = /job=([a-zA-Z0-9-]+)/.exec(dispatchRes.stdout)
    expect(jobMatch?.[1]).toBeTruthy()
    const jobId = jobMatch![1]!

    const runRes = await execFileAsync(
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
        sidUserId,
        '--once',
        '--claim-timeout-ms',
        '15000',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: cliHome,
          DIFFLAB_RUNNER_TOKEN: runnerToken,
        }),
      },
    )
    expect(runRes.stdout).toContain('processed=1')

    const statusRes = await fetch(`${webUrl}/api/sandboxes/dispatch/${jobId}`, {
      headers: authHeaders(),
    })
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as { job: { status: string } }
    expect(statusJson.job.status).toBe('completed')
  }, 30_000)

  it('when running difflab sandbox up -d, status, and down, then detached ConnectRPC lifecycle starts and stops cleanly', async () => {
    const cliHome = join(RUNNER_OUTPUTS, 'cli-detach-home')
    const env = buildCleanEnv({
      DIFFLAB_HOME: cliHome,
      DIFFLAB_RUNNER_TOKEN: runnerToken,
      SANDBOX_API_URL: sandboxUrl,
      DIFFLAB_ORG: orgId,
      DIFFLAB_USER_ID: sidUserId,
    })

    const upRes = await execFileAsync(
      'bun',
      [CLI_ENTRYPOINT, 'sandbox', 'up', '-d', '--env', 'local', '--sandbox', 'host'],
      { cwd: REPO_ROOT, env },
    )
    expect(upRes.stdout).toContain('Started Difflab sandbox runner daemon')

    const statusRes = await execFileAsync('bun', [CLI_ENTRYPOINT, 'sandbox', 'status', '--json'], {
      cwd: REPO_ROOT,
      env,
    })
    const statusJson = JSON.parse(statusRes.stdout) as {
      running: boolean
      pidState: { runtimeKind: string } | null
    }
    expect(statusJson.running).toBe(true)
    expect(statusJson.pidState?.runtimeKind).toBe('host')

    const downRes = await execFileAsync('bun', [CLI_ENTRYPOINT, 'sandbox', 'down'], {
      cwd: REPO_ROOT,
      env,
    })
    expect(downRes.stdout).toContain('Stopped ConnectRPC sandbox runner')
  }, 30_000)

  it('when receiving a signed GitHub webhook, then bad signatures return 401 and valid events dispatch into difflab-sandbox-api', async () => {
    const createRes = await fetch(`${webUrl}/api/webhooks/integrations`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        orgSlug,
        provider: 'github',
      }),
    })
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as {
      integration: { id: string }
      webhookUrl: string
      signingSecret: string
    }

    const ruleRes = await fetch(
      `${webUrl}/api/webhooks/integrations/${created.integration.id}/rules`,
      {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          eventType: 'github.pull_request.opened',
          workspaceKey: 'DIFFLAB',
          flowName: 'autoreview',
          executionTarget: 'remote',
        }),
      },
    )
    expect(ruleRes.status).toBe(201)

    const payload = JSON.stringify({
      action: 'opened',
      sender: { id: 901, login: 'octocat', type: 'User' },
      repository: { full_name: 'difflab-io/difflab-e2e', clone_url: TEST_REPO_URL },
      pull_request: {
        number: 77,
        title: 'ConnectRPC webhook test',
        head: { ref: 'feature/connectrpc-webhook' },
        user: { id: 901, login: 'octocat', type: 'User' },
      },
    })

    const badRes = await fetch(created.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      body: payload,
    })
    expect(badRes.status).toBe(401)

    const sig = createHmac('sha256', created.signingSecret).update(payload).digest('hex')
    const okRes = await fetch(created.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': `sha256=${sig}`,
      },
      body: payload,
    })
    expect(okRes.status).toBe(202)
    const okJson = (await okRes.json()) as { outcome: string; dispatchJobIds: string[] }
    expect(okJson.outcome).toBe('dispatched')
    expect(okJson.dispatchJobIds).toHaveLength(1)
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
      DIFFLAB_AUTH_PROVIDER: 'token',
      DIFFLAB_API_TOKEN: API_TOKEN,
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
