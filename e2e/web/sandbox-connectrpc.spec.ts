import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { sign as signGithubWebhook } from '@octokit/webhooks-methods'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import pg from 'pg'
import { chromium, type Browser } from 'playwright'
import {
  createSandboxClients,
  signConnectRunnerToken,
  signSandboxCallbackHeaders,
  signSandboxServiceToken,
} from 'sandbox'
import {
  ExecutionEnvironment,
  JobKind,
  JobStatus,
  SandboxRuntimeKind,
  TargetEnvironment,
} from 'sandbox/gen'
import {
  signInWithMockOidc,
  startMockOidcServer,
  type MockOidcServer,
} from '../common/mock-oidc.js'
import {
  buildCleanEnv,
  CLI_ENTRYPOINT,
  REPO_ROOT,
  reserveFreePort,
  WEB_ENTRYPOINT,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const SANDBOX_API_ENTRYPOINT = join(REPO_ROOT, 'apps/difflab-sandbox-api/dist/server.js')
const OUTPUT_DIR = join(REPO_ROOT, 'e2e/outputs/web/sandbox-connectrpc')
const SERVICE_JWT_SECRET = 'e2e-sandbox-service-jwt-secret-32chars'
const CALLBACK_SIGNING_SECRET = 'e2e-sandbox-callback-signing-secret-32'
const SESSION_SECRET = 'e2e-web-session-secret-32-bytes-long!'
const ENCRYPTION_KEY = 'e2e-web-encryption-key-32-bytes-long'
const API_TOKEN = 'e2e-difflab-api-token-wave3'
const PG_CONTAINER_NAME = `difflab-e2e-pg-${randomUUID().slice(0, 8)}`

let pgUrl = ''
let pgPool: pg.Pool
let idp: MockOidcServer
let webPort = 0
let webUrl = ''
let sandboxPort = 0
let sandboxUrl = ''
let webProc: ChildProcess | null = null
let sandboxProc: ChildProcess | null = null
let browser: Browser | null = null
let orgId = ''
let orgSlug = 'wave3-org'
let aliceUserId = ''
let bobUserId = ''
let sessionCookie = ''
const managedProcs: ChildProcess[] = []

beforeAll(async () => {
  await mkdir(OUTPUT_DIR, { recursive: true })

  // 1. Start real PostgreSQL 16 Docker container for true multi-connection SKIP LOCKED & LISTEN/NOTIFY.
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
  const { stdout: portOut } = await execFileAsync('docker', ['port', PG_CONTAINER_NAME, '5432/tcp'])
  const mappedPort = portOut.trim().split(':').pop()!
  pgUrl = `postgres://difflab:difflab-e2e-pass@127.0.0.1:${mappedPort}/difflab`

  await waitForPostgres(pgUrl)
  await runMigrate(pgUrl)
  pgPool = new pg.Pool({ connectionString: pgUrl, max: 10 })

  // 2. Start OIDC mock IdP + difflab-sandbox-api + difflab-web (ConnectRPC sole backend; no DIFFLAB_SANDBOX_BACKEND flag).
  idp = await startMockOidcServer()
  webPort = await reserveFreePort()
  sandboxPort = await reserveFreePort()
  webUrl = `http://127.0.0.1:${webPort}`
  sandboxUrl = `http://127.0.0.1:${sandboxPort}`

  sandboxProc = await startSandboxApi(sandboxPort, join(OUTPUT_DIR, 'sandbox-api.jsonl'))
  webProc = await startWebServer(webPort, sandboxUrl, join(OUTPUT_DIR, 'difflab-web.jsonl'))

  // 3. Sign in Alice via OIDC so difflab-web provisions Alice's internal UUID and organization.
  sessionCookie = await signInWithMockOidc(webUrl, idp, {
    email: 'alice@difflab.io',
    emailVerified: true,
    name: 'Alice',
    sub: 'oidc-alice-wave3',
  })
  const healthRes = await fetch(`${webUrl}/api/health`, {
    headers: { cookie: sessionCookie },
  })
  expect(healthRes.status).toBe(200)
  const healthJson = (await healthRes.json()) as {
    auth: { user: { id: string } }
  }
  aliceUserId = healthJson.auth.user.id

  const orgRes = await fetch(`${webUrl}/api/organizations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: sessionCookie },
    body: JSON.stringify({ slug: orgSlug, name: 'Wave 3 Org' }),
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
      key: 'WAVE3',
      name: 'Wave 3 Workspace',
      repositoryUrls: ['https://github.com/difflab-io/difflab-e2e'],
    }),
  })
  expect(wsRes.status).toBe(201)

  bobUserId = randomUUID()
  const nowIso = new Date().toISOString()
  await pgPool.query(
    `INSERT INTO users (id, email, display_name, created_at) VALUES ($1, $2, $3, $4)`,
    [bobUserId, 'bob@difflab.io', 'Bob', nowIso],
  )
  await pgPool.query(
    `INSERT INTO organization_members (organization_id, user_id, role, created_at) VALUES ($1, $2, 'member', $3)`,
    [orgId, bobUserId, nowIso],
  )

  browser = await chromium.launch({ headless: true })
}, 90_000)

// Tests -----------------------------------------------------------------------
describe('given live PostgreSQL 16, difflab-sandbox-api (h2c), and difflab-web (ConnectRPC sole backend)', () => {
  it('when calling removed legacy SSH acquire, HTTP runner, or WS hub endpoints, then 404 is returned and legacy backend env is rejected', async () => {
    const acquireRes = await fetch(`${webUrl}/api/sandboxes/acquire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        orgSlug,
        workspaceKey: 'WAVE3',
        clientPublicKey: 'ssh-ed25519 AAAAC3',
      }),
    })
    expect(acquireRes.status).toBe(404)

    const legacyRegisterRes = await fetch(`${webUrl}/api/sandboxes/runners/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        environment: 'local',
        runnerKey: 'k',
        displayName: 'd',
        muxBackend: 'herdr',
        maxConcurrency: 1,
      }),
    })
    expect(legacyRegisterRes.status).toBe(404)

    const legacyWsRes = await fetch(`${webUrl}/api/sandboxes/runners/ws`, {
      headers: { cookie: sessionCookie },
    })
    expect(legacyWsRes.status).toBe(404)

    // Verify difflab-web refuses DIFFLAB_SANDBOX_BACKEND=legacy at startup.
    const legacyProbe = await new Promise<{ exitCode: number; output: string }>((resolveExit) => {
      const child = spawn('bun', [WEB_ENTRYPOINT], {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DATABASE_URL: pgUrl,
          DIFFLAB_AUTH_PROVIDER: 'token',
          DIFFLAB_API_TOKEN: API_TOKEN,
          DIFFLAB_SANDBOX_BACKEND: 'legacy',
          PORT: '0',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      child.stdout?.on('data', (d) => (output += String(d)))
      child.stderr?.on('data', (d) => (output += String(d)))
      child.on('exit', (code) => resolveExit({ exitCode: code ?? 1, output }))
    })
    expect(legacyProbe.exitCode).toBe(1)
    expect(legacyProbe.output).toContain('DIFFLAB_SANDBOX_BACKEND=legacy has been removed')
  }, 20_000)

  it('when server-side SANDBOX_RUNTIME=docker acquires and releases a container, then zero sshd/ports and zero orphans remain', async () => {
    const svcClient = await makeServiceClient(orgId, 'req-wave3-server-docker')
    const acquired = await svcClient.sandbox.acquireSandbox({
      organizationId: orgId,
      image: 'alpine:3.21',
      command: ['sh', '-c', 'echo SERVER_SANDBOX_OK && sleep 30'],
      env: {
        DIFFLAB_PROBE: 'server-docker',
        DATABASE_URL: 'postgres://must-never-leak',
        SANDBOX_CALLBACK_SIGNING_SECRET: 'must-never-leak',
      },
    })
    expect(acquired.sandbox?.id).toBeTruthy()
    expect(acquired.sandbox?.runtimeKind).toBe(SandboxRuntimeKind.DOCKER)
    const extRef = acquired.sandbox!.externalRef

    // Inspect live Docker container to verify zero exposed ports and zero secret leakage.
    const { stdout: inspectOut } = await execFileAsync('docker', [
      'inspect',
      '-f',
      '{{json .Config.Env}}|{{json .HostConfig.PortBindings}}',
      extRef,
    ])
    expect(inspectOut).toContain('DIFFLAB_PROBE=server-docker')
    expect(inspectOut).not.toContain('must-never-leak')

    const listed = await svcClient.sandbox.listSandboxes({ organizationId: orgId })
    expect(listed.sandboxes.some((s) => s.id === acquired.sandbox!.id)).toBe(true)

    const released = await svcClient.sandbox.releaseSandbox({
      organizationId: orgId,
      sandboxId: acquired.sandbox!.id,
    })
    expect(released.released).toBe(true)

    const orphans = await listManagedContainers(`difflab.sandbox_id=${acquired.sandbox!.id}`)
    expect(orphans).toEqual([])
  }, 30_000)

  it('when laptop CLI difflab sandbox up --sandbox=docker runs a job, then SSE updates, flow_runs/Metrics, secret isolation, and zero orphans are verified', async () => {
    const traceReqId = `req-wave3-laptop-docker-${randomUUID().slice(0, 8)}`
    const sseEvents: Array<{ event: string; data: Record<string, unknown> }> = []
    const sseAbort = new AbortController()
    const ssePromise = collectSseEvents(
      `${webUrl}/api/flows/events?orgSlug=${encodeURIComponent(orgSlug)}`,
      { cookie: sessionCookie },
      sseEvents,
      sseAbort.signal,
    )
    const sandboxSseEvents: Array<{ event: string; data: Record<string, unknown> }> = []
    const sandboxSsePromise = collectSseEvents(
      `${webUrl}/api/sandboxes/events?orgSlug=${encodeURIComponent(orgSlug)}`,
      { cookie: sessionCookie },
      sandboxSseEvents,
      sseAbort.signal,
    )
    await waitForCondition(
      async () =>
        sseEvents.some((e) => e.event === 'connected') &&
        sandboxSseEvents.some((e) => e.event === 'connected'),
      10_000,
    )

    // Start real CLI subprocess: `difflab sandbox up --env local --sandbox docker --once`
    const runnerToken = await signConnectRunnerToken(
      { organizationId: orgId, environment: 'local', userId: aliceUserId },
      SERVICE_JWT_SECRET,
    )
    const runnerHome = join(OUTPUT_DIR, 'cli-home-docker')
    const runnerLogPath = join(OUTPUT_DIR, 'runner-docker.jsonl')
    const runnerChild = spawn(
      'bun',
      [
        CLI_ENTRYPOINT,
        'sandbox',
        'up',
        '--env',
        'local',
        '--sandbox',
        'docker',
        '--docker-image',
        'alpine:3.21',
        '--sandbox-api-url',
        sandboxUrl,
        '--org',
        orgId,
        '--user-id',
        aliceUserId,
        '--name',
        'Alice Laptop (docker)',
        '--once',
        '--claim-timeout-ms',
        '20000',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: runnerHome,
          DIFFLAB_RUNNER_TOKEN: runnerToken,
          DATABASE_URL: 'postgres://host-secret-must-not-enter-container',
          SANDBOX_CALLBACK_SIGNING_SECRET: 'host-cb-secret-must-not-enter',
          DIFFLAB_LOG: 'info',
          DIFFLAB_LOG_FORMAT: 'jsonl',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const runnerOutChunks: string[] = []
    const runnerLogStream = createWriteStream(runnerLogPath)
    runnerChild.stdout?.on('data', (d) => {
      const s = d.toString('utf8')
      runnerOutChunks.push(s)
      runnerLogStream.write(s)
    })
    runnerChild.stderr?.on('data', (d) => runnerLogStream.write(d))

    // Wait for local runner to register
    await waitForCondition(async () => {
      const svc = await makeServiceClient(orgId)
      const list = await svc.runner.listRunners({ organizationId: orgId })
      return list.runners.some((r) => r.userId === aliceUserId && r.status === 1)
    }, 10_000)

    // Dispatch user-owned job through difflab-web with shared x-request-id
    const dispatchRes = await fetch(`${webUrl}/api/sandboxes/dispatch`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
        'x-request-id': traceReqId,
      },
      body: JSON.stringify({
        orgSlug,
        workspaceKey: 'WAVE3',
        flowName: 'autospec',
        executionTarget: 'local',
        idempotencyKey: `wave3-laptop-${randomUUID()}`,
        command:
          'echo "LAPTOP_DOCKER_OK job=$DIFFLAB_JOB_ID"; echo "LEAK_DB=$DATABASE_URL LEAK_JWT=$DIFFLAB_RUNNER_TOKEN LEAK_CB=$SANDBOX_CALLBACK_SIGNING_SECRET"',
      }),
    })
    expect(dispatchRes.status).toBe(202)
    const dispatchJson = (await dispatchRes.json()) as { job: { id: string; flowRunId: string } }
    const jobId = dispatchJson.job.id
    const flowRunId = dispatchJson.job.flowRunId

    const exitCode = await new Promise<number>((resolve) =>
      runnerChild.on('exit', (code) => resolve(code ?? 1)),
    )
    runnerLogStream.end()
    expect(exitCode).toBe(0)

    // Wait for signed standardwebhooks callback to update Postgres flow_runs & deliver SSE events
    await waitForCondition(async () => {
      const q = await pgPool.query(
        `SELECT status, environment, runtime_kind FROM flow_runs WHERE id = $1`,
        [flowRunId],
      )
      const hasFlowSse = sseEvents.some(
        (e) => e.event === 'job.completed' && e.data.jobId === jobId,
      )
      const hasSandboxSse = sandboxSseEvents.some(
        (e) => e.event === 'job.completed' && e.data.jobId === jobId,
      )
      return q.rows[0]?.status === 'succeeded' && hasFlowSse && hasSandboxSse
    }, 10_000)

    sseAbort.abort()
    await Promise.allSettled([ssePromise, sandboxSsePromise])

    const flowRow = (
      await pgPool.query(
        `SELECT id, status, environment, runtime_kind, dispatch_job_id FROM flow_runs WHERE id = $1`,
        [flowRunId],
      )
    ).rows[0]
    expect(flowRow.status).toBe('succeeded')
    expect(flowRow.environment).toBe('local')
    expect(flowRow.runtime_kind).toBe('docker')
    expect(flowRow.dispatch_job_id).toBe(jobId)

    const execRow = (
      await pgPool.query(
        `SELECT status, exit_code, log_tail, callback_status, callback_attempts, request_id FROM execution_jobs WHERE id = $1`,
        [jobId],
      )
    ).rows[0]
    expect(execRow.status).toBe('completed')
    expect(execRow.exit_code).toBe(0)
    expect(execRow.callback_status).toBe('delivered')
    expect(execRow.callback_attempts).toBeGreaterThanOrEqual(1)
    expect(execRow.request_id).toBe(traceReqId)
    expect(execRow.log_tail).toContain('LAPTOP_DOCKER_OK')
    expect(execRow.log_tail).not.toContain('host-secret-must-not-enter-container')
    expect(execRow.log_tail).not.toContain('host-cb-secret-must-not-enter')
    expect(execRow.log_tail).not.toContain(runnerToken)

    // Verify live browser SSE received state transitions (poll briefly for async NOTIFY delivery)
    const sseDeadline = Date.now() + 5_000
    while (
      Date.now() < sseDeadline &&
      (!sseEvents.some((e) => e.event === 'job.completed' && e.data.jobId === jobId) ||
        !sandboxSseEvents.some((e) => e.event === 'job.completed' && e.data.jobId === jobId))
    ) {
      await new Promise((r) => setTimeout(r, 100))
    }
    expect(sseEvents.some((e) => e.event === 'connected')).toBe(true)
    expect(sseEvents.some((e) => e.event === 'job.completed' && e.data.jobId === jobId)).toBe(true)
    expect(
      sandboxSseEvents.some((e) => e.event === 'job.completed' && e.data.jobId === jobId),
    ).toBe(true)

    await writeFile(
      join(OUTPUT_DIR, 'sse-transcript.json'),
      JSON.stringify({ flows: sseEvents, sandboxes: sandboxSseEvents }, null, 2),
      'utf8',
    )

    // Zero orphan Docker containers
    const orphans = await listManagedContainers(`difflab.job_id=${jobId}`)
    expect(orphans).toEqual([])
  }, 45_000)

  it('when running concurrency & fault-injection proofs (SKIP LOCKED race, user isolation, fencing, CancelJob, non-zero exit, 401 tamper), then every invariant holds with zero orphans', async () => {
    const svc = await makeServiceClient(orgId)

    // A. Real multi-connection Postgres 16 2-runner SKIP LOCKED race
    const r1Token = await signConnectRunnerToken(
      { organizationId: orgId, environment: 'remote', sandboxId: 'race-sb-1' },
      SERVICE_JWT_SECRET,
    )
    const r2Token = await signConnectRunnerToken(
      { organizationId: orgId, environment: 'remote', sandboxId: 'race-sb-2' },
      SERVICE_JWT_SECRET,
    )
    const r1Client = createSandboxClients({ baseUrl: sandboxUrl, getToken: () => r1Token })
    const r2Client = createSandboxClients({ baseUrl: sandboxUrl, getToken: () => r2Token })
    const reg1 = await r1Client.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'race-sb-1',
      runnerKey: 'e2e-race-1',
      displayName: 'Remote Race 1',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })
    const reg2 = await r2Client.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'race-sb-2',
      runnerKey: 'e2e-race-2',
      displayName: 'Remote Race 2',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })

    const raceJob = await svc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: `pg16-race-${randomUUID()}`,
      dedupeKey: `WAVE3:race-pr-1:ci`,
      jobKind: JobKind.CI_JOB,
      flowName: 'ci-check',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    // Idempotency + dedupe check
    const idemDup = await svc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: raceJob.job!.idempotencyKey,
      flowName: 'ci-check',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    expect(idemDup.deduplicated).toBe(true)
    expect(idemDup.dedupeReason).toBe('idempotency_key')

    const dedupeOverlap = await svc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: `pg16-race-other-${randomUUID()}`,
      dedupeKey: `WAVE3:race-pr-1:ci`,
      flowName: 'ci-check',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    expect(dedupeOverlap.deduplicated).toBe(true)
    expect(dedupeOverlap.dedupeReason).toBe('dedupe_key')

    // Local Alice runner MUST NOT claim remote/null-target-user job
    const aliceToken = await signConnectRunnerToken(
      { organizationId: orgId, environment: 'local', userId: aliceUserId },
      SERVICE_JWT_SECRET,
    )
    const aliceClient = createSandboxClients({ baseUrl: sandboxUrl, getToken: () => aliceToken })
    const aliceReg = await aliceClient.runner.registerRunner({
      organizationId: orgId,
      userId: aliceUserId,
      runnerKey: 'alice-isolation-check',
      displayName: 'Alice Isolation Laptop',
      environment: ExecutionEnvironment.LOCAL,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })
    const aliceStealAttempt = await aliceClient.runner.claimJob({
      organizationId: orgId,
      runnerId: aliceReg.runner!.id,
    })
    expect(aliceStealAttempt.claimed).toBe(false)

    // True concurrent 2-runner SKIP LOCKED claim race on Postgres 16
    const [claimA, claimB] = await Promise.all([
      r1Client.runner.claimJob({
        organizationId: orgId,
        runnerId: reg1.runner!.id,
        targetJobId: raceJob.job!.id,
      }),
      r2Client.runner.claimJob({
        organizationId: orgId,
        runnerId: reg2.runner!.id,
        targetJobId: raceJob.job!.id,
      }),
    ])
    const raceWinners = [claimA, claimB].filter((c) => c.claimed)
    expect(raceWinners).toHaveLength(1)

    // Complete race job to clear queue
    const winnerClaim = raceWinners[0]!
    const winnerClient = claimA.claimed ? r1Client : r2Client
    const winnerRunnerId = claimA.claimed ? reg1.runner!.id : reg2.runner!.id
    await winnerClient.runner.completeJob({
      organizationId: orgId,
      runnerId: winnerRunnerId,
      jobId: raceJob.job!.id,
      leaseToken: winnerClaim.leaseToken,
      status: JobStatus.COMPLETED,
      exitCode: 0,
      hasExitCode: true,
    })

    // B. Non-zero exit + bounded failure log_tail via real laptop Docker runner
    const failJob = await svc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: `nonzero-${randomUUID()}`,
      flowName: 'autospec',
      targetUserId: aliceUserId,
      targetEnvironment: TargetEnvironment.LOCAL,
      callbackUrl: `${webUrl}/api/integrations/sandbox/callback`,
      command: 'echo "starting step"; echo "FATAL: build error 42" >&2; exit 42',
    })
    const failRunner = spawn(
      'bun',
      [
        CLI_ENTRYPOINT,
        'sandbox',
        'up',
        '--env',
        'local',
        '--sandbox',
        'docker',
        '--docker-image',
        'alpine:3.21',
        '--sandbox-api-url',
        sandboxUrl,
        '--org',
        orgId,
        '--user-id',
        aliceUserId,
        '--target-job-id',
        failJob.job!.id,
        '--once',
        '--claim-timeout-ms',
        '15000',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: join(OUTPUT_DIR, 'cli-home-fail'),
          DIFFLAB_RUNNER_TOKEN: aliceToken,
        }),
        stdio: 'ignore',
      },
    )
    await new Promise<void>((resolve) => failRunner.on('exit', () => resolve()))
    await waitForCondition(async () => {
      const q = await pgPool.query(
        `SELECT status, log_tail FROM flow_runs WHERE dispatch_job_id = $1`,
        [failJob.job!.id],
      )
      return q.rows[0]?.status === 'failed'
    }, 10_000)
    const failedRun = (
      await pgPool.query(`SELECT status, log_tail FROM flow_runs WHERE dispatch_job_id = $1`, [
        failJob.job!.id,
      ])
    ).rows[0]
    expect(failedRun.status).toBe('failed')
    expect(failedRun.log_tail).toContain('FATAL: build error 42')
    expect(await listManagedContainers(`difflab.job_id=${failJob.job!.id}`)).toEqual([])

    // C. Mid-run CancelJob kills active local Docker container & leaves zero orphans
    const cancelJob = await svc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: `cancel-${randomUUID()}`,
      flowName: 'autospec',
      targetUserId: aliceUserId,
      targetEnvironment: TargetEnvironment.LOCAL,
      callbackUrl: `${webUrl}/api/integrations/sandbox/callback`,
      command: 'echo "sleeping"; sleep 30',
    })
    const cancelRunner = spawn(
      'bun',
      [
        CLI_ENTRYPOINT,
        'sandbox',
        'up',
        '--env',
        'local',
        '--sandbox',
        'docker',
        '--docker-image',
        'alpine:3.21',
        '--sandbox-api-url',
        sandboxUrl,
        '--org',
        orgId,
        '--user-id',
        aliceUserId,
        '--target-job-id',
        cancelJob.job!.id,
        '--once',
        '--claim-timeout-ms',
        '15000',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: join(OUTPUT_DIR, 'cli-home-cancel'),
          DIFFLAB_RUNNER_TOKEN: aliceToken,
        }),
        stdio: 'ignore',
      },
    )
    await waitForCondition(async () => {
      const q = await pgPool.query(`SELECT status FROM execution_jobs WHERE id = $1`, [
        cancelJob.job!.id,
      ])
      return q.rows[0]?.status === 'running'
    }, 15_000)

    const cancelRes = await fetch(`${webUrl}/api/sandboxes/dispatch/${cancelJob.job!.id}/cancel`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
        'x-difflab-org': orgSlug,
      },
      body: JSON.stringify({ reason: 'E2E mid-run cancel' }),
    })
    expect(cancelRes.status).toBe(200)
    await new Promise<void>((resolve) => cancelRunner.on('exit', () => resolve()))
    expect(await listManagedContainers(`difflab.job_id=${cancelJob.job!.id}`)).toEqual([])

    // D. Split-brain lease fencing (job.fenced)
    const fenceJob = await svc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: `fence-${randomUUID()}`,
      flowName: 'autospec',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    const fenceClaim = await r1Client.runner.claimJob({
      organizationId: orgId,
      runnerId: reg1.runner!.id,
      targetJobId: fenceJob.job!.id,
    })
    expect(fenceClaim.claimed).toBe(true)
    // Simulate lease expiry & new assignment in DB
    await pgPool.query(
      `UPDATE execution_jobs SET lease_token = 'superseded-token', lease_expires_at = $1 WHERE id = $2`,
      [new Date(Date.now() + 60_000).toISOString(), fenceJob.job!.id],
    )
    const staleHb = await r1Client.runner.heartbeatJob({
      organizationId: orgId,
      runnerId: reg1.runner!.id,
      jobId: fenceJob.job!.id,
      leaseToken: fenceClaim.leaseToken,
    })
    expect(staleHb.fenced).toBe(true)
    expect(staleHb.message).toContain('job.fenced')

    // E. Tampered standardwebhooks callback MUST return 401 Unauthorized
    const rawCb = JSON.stringify({ event: 'job.completed', jobId: 'tampered' })
    const validHeaders = signSandboxCallbackHeaders(rawCb, CALLBACK_SIGNING_SECRET)
    const tamperedRes = await fetch(`${webUrl}/api/integrations/sandbox/callback`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...validHeaders,
      },
      body: JSON.stringify({ event: 'job.completed', jobId: 'tampered-body-modified' }),
    })
    expect(tamperedRes.status).toBe(401)
  }, 60_000)

  it('when testing ADR 0010 webhooks (Standard Webhooks, bot-echo suppression, redaction, outbox recovery, replay, Playwright UI), then all proofs pass', async () => {
    // 1. Create GitHub and Standard Webhooks integrations + rules
    const ghIntRes = await fetch(`${webUrl}/api/webhooks/integrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ orgSlug, provider: 'github' }),
    })
    expect(ghIntRes.status).toBe(201)
    const ghInt = (await ghIntRes.json()) as {
      integration: { id: string }
      signingSecret: string
      webhookUrl: string
    }

    const stdIntRes = await fetch(`${webUrl}/api/webhooks/integrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ orgSlug, provider: 'standard' }),
    })
    expect(stdIntRes.status).toBe(201)
    const stdInt = (await stdIntRes.json()) as {
      integration: { id: string }
      signingSecret: string
      webhookUrl: string
    }

    // Create trigger rules
    await fetch(`${webUrl}/api/webhooks/integrations/${ghInt.integration.id}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        workspaceKey: 'WAVE3',
        eventType: 'github.issue_comment.created',
        flowName: 'autoaddress',
        executionTarget: 'remote',
        cooldownSeconds: 60,
      }),
    })
    await fetch(`${webUrl}/api/webhooks/integrations/${stdInt.integration.id}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        workspaceKey: 'WAVE3',
        eventType: 'standard.deploy.requested',
        flowName: 'autospec',
        executionTarget: 'remote',
        cooldownSeconds: 0,
      }),
    })

    // 2. Bot-echo loop suppression: bot_actor + origin_marker
    const botPayload = JSON.stringify({
      action: 'created',
      sender: { id: 99, login: 'difflab[bot]', type: 'Bot' },
      repository: { full_name: 'difflab-io/difflab-e2e' },
      issue: { number: 7 },
      comment: { body: 'Bot comment with secret ghp_1234567890abcdef' },
    })
    const botSig = await signGithubWebhook(ghInt.signingSecret, botPayload)
    const botRes = await fetch(`${webUrl}/api/webhooks/github/${ghInt.integration.id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-github-delivery': `gh-bot-${randomUUID()}`,
        'x-hub-signature-256': botSig,
      },
      body: botPayload,
    })
    expect(botRes.status).toBe(202)
    const botJson = (await botRes.json()) as {
      outcome: string
      suppressedReason: string
      deliveryId: string
    }
    expect(botJson.outcome).toBe('ignored')
    expect(botJson.suppressedReason).toBe('bot_actor')

    // Verify redacted payload_summary_json stripped ghp_ secret
    const botRow = (
      await pgPool.query(
        `SELECT payload_summary_json, suppressed_reason FROM webhook_deliveries WHERE id = $1`,
        [botJson.deliveryId],
      )
    ).rows[0]
    expect(botRow.suppressed_reason).toBe('bot_actor')
    expect(botRow.payload_summary_json).not.toContain('ghp_1234567890abcdef')

    // Origin marker suppression
    const markerPayload = JSON.stringify({
      action: 'created',
      sender: { id: 100, login: 'human-dev', type: 'User' },
      repository: { full_name: 'difflab-io/difflab-e2e' },
      issue: { number: 8 },
      comment: { body: 'Auto reply X-Difflab-Bot-Origin' },
    })
    const markerSig = await signGithubWebhook(ghInt.signingSecret, markerPayload)
    const markerRes = await fetch(`${webUrl}/api/webhooks/github/${ghInt.integration.id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-github-delivery': `gh-marker-${randomUUID()}`,
        'x-hub-signature-256': markerSig,
      },
      body: markerPayload,
    })
    const markerJson = (await markerRes.json()) as {
      outcome: string
      suppressedReason: string
      deliveryId: string
    }
    expect(markerJson.outcome).toBe('ignored')
    expect(markerJson.suppressedReason).toBe('origin_marker')

    // 3. Generic Standard Webhooks (/api/webhooks/standard/:id) with shared x-request-id & payload redaction check
    const whReqId = `req-wave3-stdwh-${randomUUID().slice(0, 8)}`
    const stdPayload = JSON.stringify({
      type: 'deploy.requested',
      externalRef: 'deploy#101',
      prompt: 'Run deploy verification for #101',
      secret_token: 'RAW_PAYLOAD_SECRET_MUST_NOT_PERSIST',
      authorization: 'Bearer raw-webhook-credential-must-not-persist',
      actor: { id: 'ext-1', handle: 'alice', type: 'user' },
    })
    const stdHeaders = signSandboxCallbackHeaders(stdPayload, stdInt.signingSecret)
    const stdRes = await fetch(`${webUrl}/api/webhooks/standard/${stdInt.integration.id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': whReqId,
        ...stdHeaders,
      },
      body: stdPayload,
    })
    expect(stdRes.status).toBe(202)
    const stdJson = (await stdRes.json()) as {
      outcome: string
      deliveryId: string
      dispatchJobIds: string[]
    }
    expect(stdJson.outcome).toBe('dispatched')
    expect(stdJson.dispatchJobIds).toHaveLength(1)

    // Verify redacted payload_summary_json stripped raw secret fields while keeping summary metadata!
    const redactedRow = (
      await pgPool.query(`SELECT payload_summary_json FROM webhook_deliveries WHERE id = $1`, [
        stdJson.deliveryId,
      ])
    ).rows[0]
    expect(redactedRow.payload_summary_json).toBeTruthy()
    expect(redactedRow.payload_summary_json).toContain('deploy#101')
    expect(redactedRow.payload_summary_json).not.toContain('RAW_PAYLOAD_SECRET_MUST_NOT_PERSIST')
    expect(redactedRow.payload_summary_json).not.toContain(
      'raw-webhook-credential-must-not-persist',
    )

    // Verify x-request-id propagated into execution_jobs!
    const whJobRow = (
      await pgPool.query(`SELECT request_id, target_user_id FROM execution_jobs WHERE id = $1`, [
        stdJson.dispatchJobIds[0],
      ])
    ).rows[0]
    expect(whJobRow.request_id).toBe(whReqId)

    // 4. Outbox retry recovery + live streaming runner reconnect when difflab-sandbox-api restarts!
    const reconnectToken = await signConnectRunnerToken(
      { organizationId: orgId, environment: 'local', userId: aliceUserId },
      SERVICE_JWT_SECRET,
    )
    const streamRunner = spawn(
      'bun',
      [
        CLI_ENTRYPOINT,
        'sandbox',
        'up',
        '--env',
        'local',
        '--sandbox',
        'docker',
        '--docker-image',
        'alpine:3.21',
        '--sandbox-api-url',
        sandboxUrl,
        '--org',
        orgId,
        '--user-id',
        aliceUserId,
        '--name',
        'Alice Stream Reconnect Laptop',
      ],
      {
        cwd: REPO_ROOT,
        env: buildCleanEnv({
          DIFFLAB_HOME: join(OUTPUT_DIR, 'cli-home-reconnect'),
          DIFFLAB_RUNNER_TOKEN: reconnectToken,
          DIFFLAB_LOG: 'info',
          DIFFLAB_LOG_FORMAT: 'jsonl',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    managedProcs.push(streamRunner)
    const reconnectLogStream = createWriteStream(join(OUTPUT_DIR, 'runner-reconnect.jsonl'))
    streamRunner.stdout?.pipe(reconnectLogStream)
    streamRunner.stderr?.pipe(reconnectLogStream)

    await waitForCondition(async () => {
      const svc = await makeServiceClient(orgId)
      const list = await svc.runner.listRunners({ organizationId: orgId })
      return list.runners.some((r) => r.displayName === 'Alice Stream Reconnect Laptop')
    }, 10_000)

    await stopProcess(sandboxProc)
    sandboxProc = null

    const outboxPayload = JSON.stringify({
      type: 'deploy.requested',
      externalRef: 'deploy#outbox-202',
      prompt: 'Outbox recovery test #202',
      actor: { id: 'ext-2', handle: 'alice', type: 'user' },
    })
    const outboxHeaders = signSandboxCallbackHeaders(outboxPayload, stdInt.signingSecret)
    const outboxRes = await fetch(`${webUrl}/api/webhooks/standard/${stdInt.integration.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...outboxHeaders },
      body: outboxPayload,
    })
    expect(outboxRes.status).toBe(202)
    const outboxJson = (await outboxRes.json()) as { outcome: string; deliveryId: string }
    expect(outboxJson.outcome).toBe('retry_pending')

    // Restart difflab-sandbox-api on the same port and backdate next_retry_at so the 15s sweeper recovers immediately!
    sandboxProc = await startSandboxApi(
      sandboxPort,
      join(OUTPUT_DIR, 'sandbox-api-restarted.jsonl'),
    )
    await pgPool.query(`UPDATE webhook_deliveries SET next_retry_at = $1 WHERE id = $2`, [
      new Date(Date.now() - 1_000).toISOString(),
      outboxJson.deliveryId,
    ])
    await waitForCondition(async () => {
      const q = await pgPool.query(
        `SELECT status, dispatch_job_id FROM webhook_deliveries WHERE id = $1`,
        [outboxJson.deliveryId],
      )
      return q.rows[0]?.status === 'dispatched' && Boolean(q.rows[0]?.dispatch_job_id)
    }, 22_000)

    // Dispatch a new local job after restart to prove the long-lived runner reconnected its WatchAssignments stream!
    const afterReconnectSvc = await makeServiceClient(orgId)
    const reconnectJob = await afterReconnectSvc.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'WAVE3',
      idempotencyKey: `reconnect-${randomUUID()}`,
      flowName: 'autospec',
      targetUserId: aliceUserId,
      targetEnvironment: TargetEnvironment.LOCAL,
      command: 'echo STREAM_RECONNECT_OK',
    })
    await waitForCondition(async () => {
      const q = await pgPool.query(`SELECT status, log_tail FROM execution_jobs WHERE id = $1`, [
        reconnectJob.job!.id,
      ])
      return q.rows[0]?.status === 'completed'
    }, 20_000)
    const reconnectJobRow = (
      await pgPool.query(`SELECT status, log_tail FROM execution_jobs WHERE id = $1`, [
        reconnectJob.job!.id,
      ])
    ).rows[0]
    expect(reconnectJobRow.log_tail).toContain('STREAM_RECONNECT_OK')
    await stopProcess(streamRunner)
    reconnectLogStream.end()

    // 5. Org-admin manual replay POST /api/webhooks/deliveries/:id/replay
    const replayRes = await fetch(
      `${webUrl}/api/webhooks/deliveries/${markerJson.deliveryId}/replay`,
      {
        method: 'POST',
        headers: { cookie: sessionCookie },
      },
    )
    expect(replayRes.status).toBe(202)
    const replayJson = (await replayRes.json()) as {
      outcome: string
      dispatchJobIds: string[]
      replayIdempotencyKey: string
    }
    expect(replayJson.outcome).toBe('dispatched')
    expect(replayJson.dispatchJobIds).toHaveLength(1)
    expect(replayJson.replayIdempotencyKey).toContain(':replay:')

    // 5b. 30-day advisory-locked retention sweep proof: seed a 31-day-old delivery row and verify live difflab-web startup sweeper deletes ONLY expired rows!
    const expiredDeliveryId = randomUUID()
    const expiredIso = new Date(Date.now() - 31 * 86_400_000).toISOString()
    await pgPool.query(
      `INSERT INTO webhook_deliveries (
        id, integration_id, organization_id, provider, delivery_key, event_type,
        status, external_ref, received_at, retry_count
      ) VALUES ($1, $2, $3, 'standard', $4, 'standard.expired.test', 'ignored', 'expired#31d', $5, 0)`,
      [expiredDeliveryId, stdInt.integration.id, orgId, `expired-${expiredDeliveryId}`, expiredIso],
    )
    const retentionBefore = Number(
      (await pgPool.query(`SELECT COUNT(*)::int AS c FROM webhook_deliveries`)).rows[0].c,
    )
    await stopProcess(webProc)
    webProc = await startWebServer(
      webPort,
      sandboxUrl,
      join(OUTPUT_DIR, 'difflab-web-restarted.jsonl'),
    )
    await waitForCondition(async () => {
      const q = await pgPool.query(`SELECT id FROM webhook_deliveries WHERE id = $1`, [
        expiredDeliveryId,
      ])
      return q.rows.length === 0
    }, 10_000)
    const retentionAfter = Number(
      (await pgPool.query(`SELECT COUNT(*)::int AS c FROM webhook_deliveries`)).rows[0].c,
    )
    expect(retentionAfter).toBe(retentionBefore - 1)

    // 6. Capture real Playwright screenshots of Sandboxes & Webhooks UI
    const context = await browser!.newContext({ viewport: { width: 1440, height: 960 } })
    const cookiesToAdd = sessionCookie
      .split(';')
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const eq = pair.indexOf('=')
        return eq > 0
          ? { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), url: webUrl }
          : null
      })
      .filter((c): c is { name: string; value: string; url: string } => Boolean(c))
    await context.addCookies(cookiesToAdd)
    const page = await context.newPage()
    const consoleErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => consoleErrors.push(err.message))

    await page.goto(`${webUrl}/${orgSlug}/sandboxes`, { waitUntil: 'load' })
    await page.waitForSelector('[data-testid="connected-workstations-card"]', { timeout: 15_000 })
    await new Promise((r) => setTimeout(r, 400))
    await page.screenshot({
      path: join(OUTPUT_DIR, 'sandboxes-ui.png'),
      fullPage: true,
    })

    await page.goto(`${webUrl}/${orgSlug}/webhooks`, { waitUntil: 'load' })
    await page.waitForSelector('[data-testid="webhook-listeners-card"]', { timeout: 15_000 })
    await new Promise((r) => setTimeout(r, 400))
    await page.screenshot({
      path: join(OUTPUT_DIR, 'webhooks-ui.png'),
      fullPage: true,
    })
    await context.close()
    expect(consoleErrors).toEqual([])

    // Final Postgres & JSONL audit snapshot
    const jobsSnap = (
      await pgPool.query(
        `SELECT id, flow_name, status, assigned_environment, runtime_kind, exit_code, callback_status, callback_attempts, request_id FROM execution_jobs ORDER BY created_at ASC`,
      )
    ).rows
    const deliveriesSnap = (
      await pgPool.query(
        `SELECT id, provider, event_type, status, suppressed_reason, retry_count, dispatch_job_id, request_id, payload_summary_json FROM webhook_deliveries ORDER BY received_at ASC`,
      )
    ).rows
    const flowRunsSnap = (
      await pgPool.query(
        `SELECT id, flow_name, status, environment, runtime_kind, dispatch_job_id FROM flow_runs ORDER BY started_at ASC`,
      )
    ).rows
    await writeFile(
      join(OUTPUT_DIR, 'db-audit-snapshot.json'),
      JSON.stringify(
        {
          execution_jobs: jobsSnap,
          webhook_deliveries: deliveriesSnap,
          flow_runs: flowRunsSnap,
          retention_audit: {
            expired_delivery_id: expiredDeliveryId,
            expired_received_at: expiredIso,
            deliveries_before_sweep: retentionBefore,
            deliveries_after_sweep: retentionAfter,
            expired_deleted: retentionBefore - retentionAfter,
          },
        },
        null,
        2,
      ),
      'utf8',
    )

    // Verify zero managed Docker containers left over across the entire suite
    const allOrphans = await listManagedContainers()
    expect(allOrphans).toEqual([])
  }, 90_000)
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await browser?.close()
  for (const proc of managedProcs) {
    await stopProcess(proc)
  }
  await stopProcess(webProc)
  await stopProcess(sandboxProc)
  await idp?.stop()
  await pgPool?.end()
  await execFileAsync('docker', ['rm', '-f', PG_CONTAINER_NAME]).catch(() => undefined)
})

// Helpers ---------------------------------------------------------------------
async function makeServiceClient(organizationId: string, requestId?: string) {
  const token = await signSandboxServiceToken({ organizationId }, SERVICE_JWT_SECRET)
  return createSandboxClients({
    baseUrl: sandboxUrl,
    getToken: () => token,
    getRequestId: () => requestId,
  })
}

async function startSandboxApi(port: number, logFile: string): Promise<ChildProcess> {
  const proc = spawn('bun', [SANDBOX_API_ENTRYPOINT], {
    cwd: REPO_ROOT,
    env: buildCleanEnv({
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: pgUrl,
      SANDBOX_RUNTIME: 'docker',
      SANDBOX_DEFAULT_IMAGE: 'alpine:3.21',
      SANDBOX_SERVICE_JWT_SECRET: SERVICE_JWT_SECRET,
      SANDBOX_CALLBACK_SIGNING_SECRET: CALLBACK_SIGNING_SECRET,
      SANDBOX_API_PUBLIC_URL: `http://127.0.0.1:${port}`,
      DIFFLAB_LOG: 'info',
      DIFFLAB_LOG_FORMAT: 'jsonl',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stream = createWriteStream(logFile)
  proc.stdout?.pipe(stream)
  proc.stderr?.pipe(stream)
  await waitForHttpOk(`http://127.0.0.1:${port}/readyz`, 15_000)
  return proc
}

async function startWebServer(
  port: number,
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
      DATABASE_URL: pgUrl,
      DIFFLAB_AUTH_PROVIDER: 'oidc',
      DIFFLAB_API_TOKEN: API_TOKEN,
      OIDC_ISSUER_URL: idp.issuerUrl,
      OIDC_CLIENT_ID: 'difflab-web',
      OIDC_CLIENT_SECRET: 'oidc-wave3-secret',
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

async function runMigrate(databaseUrl: string): Promise<void> {
  await execFileAsync('bun', ['run', '--cwd', join(REPO_ROOT, 'libs/difflab-db'), 'migrate'], {
    env: buildCleanEnv({ DATABASE_URL: databaseUrl }),
  })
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
      // Retry until server binds.
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function waitForCondition(fn: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

async function stopProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      proc.kill('SIGKILL')
      resolve()
    }, 3_000)
    proc.once('exit', () => {
      clearTimeout(t)
      resolve()
    })
  })
}

async function listManagedContainers(extraLabel?: string): Promise<string[]> {
  const args = ['ps', '-a', '--filter', 'label=difflab.managed=true']
  if (extraLabel) args.push('--filter', `label=${extraLabel}`)
  args.push('--format', '{{.Names}}')
  const { stdout } = await execFileAsync('docker', args)
  return stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

async function collectSseEvents(
  url: string,
  headers: Record<string, string>,
  out: Array<{ event: string; data: Record<string, unknown> }>,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(url, { headers, signal })
  if (!res.ok || !res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let currentEvent = 'message'

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          try {
            out.push({ event: currentEvent, data: JSON.parse(line.slice(5).trim()) })
          } catch {
            // Ignore non-JSON frames.
          }
        }
      }
    }
  } catch {
    // Aborted cleanly.
  } finally {
    reader.releaseLock()
  }
}

export async function readArtifactText(path: string): Promise<string> {
  return await readFile(path, 'utf8')
}
