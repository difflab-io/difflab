import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import {
  createSandboxClients,
  defineSandboxRuntime,
  InMemoryWakeBus,
  signConnectRunnerToken,
  signSandboxServiceToken,
  verifySandboxCallbackHeaders,
  type SandboxCallbackPayload,
} from 'sandbox'
import {
  ExecutionEnvironment,
  JobKind,
  JobStatus,
  SandboxRuntimeKind,
  TargetEnvironment,
} from 'sandbox/gen'
import { createSandboxApiServer, type SandboxApiServerHandle } from './server.js'

// Setup -----------------------------------------------------------------------
const SERVICE_SECRET = 'test-sandbox-service-jwt-secret-32chars'
const CALLBACK_SECRET = 'test-sandbox-callback-signing-secret'
let pgInstance: PGlite
let pgServer: PGLiteSocketServer
let connectionString: string
let apiServer: SandboxApiServerHandle
let callbackUrl: string
let callbackServer: ReturnType<typeof createServer>
const receivedCallbacks: Array<{
  readonly headers: Record<string, string | string[] | undefined>
  readonly rawBody: string
  readonly verified: boolean
  readonly payload: SandboxCallbackPayload
}> = []
let failNextCallback503 = 0

beforeAll(async () => {
  pgInstance = new PGlite()
  await pgInstance.waitReady
  pgServer = new PGLiteSocketServer({
    db: pgInstance,
    port: 0,
    host: '127.0.0.1',
    maxConnections: 15,
  })
  await pgServer.start()
  const [host, port] = pgServer.getServerConn().split(':')
  connectionString = `postgres://postgres:postgres@${host}:${port}/postgres`
  await DifflabDb.migrate({ dialect: 'postgres', connectionString })

  // Start local standardwebhooks callback receiver with injectable transient 503s.
  callbackServer = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      if (failNextCallback503 > 0) {
        failNextCallback503 -= 1
        res.statusCode = 503
        res.end('transient unavailable')
        return
      }
      const headerRec: Record<string, string | undefined> = {}
      for (const [k, v] of Object.entries(req.headers)) {
        headerRec[k] = Array.isArray(v) ? v[0] : v
      }
      const verified = verifySandboxCallbackHeaders(rawBody, headerRec, CALLBACK_SECRET)
      receivedCallbacks.push({
        headers: req.headers,
        rawBody,
        verified,
        payload: JSON.parse(rawBody) as SandboxCallbackPayload,
      })
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true }))
    })
  })
  await new Promise<void>((resolve) => callbackServer.listen(0, '127.0.0.1', resolve))
  const cbAddr = callbackServer.address()
  const cbPort = typeof cbAddr === 'object' && cbAddr ? cbAddr.port : 0
  callbackUrl = `http://127.0.0.1:${cbPort}/api/integrations/sandbox/callback`

  const fakeRuntime = defineSandboxRuntime({
    kind: () => 'docker',
    async acquire(req) {
      return {
        externalRef: `fake-ctr-${req.sandboxId}`,
        runtimeKind: 'docker',
        runtimeClass: 'default',
        status: 'ready',
        image: req.image ?? 'alpine:3.21',
      }
    },
    async status(externalRef) {
      return { externalRef, status: 'ready', exitCode: null }
    },
    async release() {},
  })

  apiServer = await createSandboxApiServer({
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_URL: connectionString,
      SANDBOX_RUNTIME: 'docker',
      SANDBOX_SERVICE_JWT_SECRET: SERVICE_SECRET,
      SANDBOX_CALLBACK_SIGNING_SECRET: CALLBACK_SECRET,
      SANDBOX_LOCAL_GRACE_MS: '500',
      SANDBOX_LEASE_SWEEP_MS: '60000',
    },
    runtime: fakeRuntime,
    wakeBus: new InMemoryWakeBus(),
    autoProvisionRemoteSandboxes: false,
    callbackRetryDelaysMs: [20, 40],
  })
}, 30_000)

// Tests -----------------------------------------------------------------------
describe('given an isolated difflab-sandbox-api ConnectRPC server', () => {
  it('when calling /healthz, /readyz, and ConnectRPC over h2c (HTTP/2 cleartext), then all succeed on the same port', async () => {
    const h = await fetch(`${apiServer.url}/healthz`)
    const r = await fetch(`${apiServer.url}/readyz`)
    expect(h.status).toBe(200)
    expect(r.status).toBe(200)
    expect((await r.json()).status).toBe('ready')

    const orgId = `org-h2c-${randomUUID().slice(0, 8)}`
    const h2Token = await signSandboxServiceToken({ organizationId: orgId }, SERVICE_SECRET)
    const h2Client = createSandboxClients({
      baseUrl: apiServer.url,
      httpVersion: '2',
      getToken: () => h2Token,
    })
    const listed = await h2Client.runner.listRunners({ organizationId: orgId })
    expect(listed.runners).toEqual([])
  })

  it('when dispatching with repeated idempotency_key or overlapping active dedupe_key, then duplicates are blocked', async () => {
    const orgId = `org-${randomUUID().slice(0, 8)}`
    const client = await makeServiceClient(orgId)

    const first = await client.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'idem-1',
      dedupeKey: 'DIFFLAB:pr-99:autoreview',
      jobKind: JobKind.SANDBOX_FLOW,
      flowName: 'autoreview',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    expect(first.deduplicated).toBe(false)

    // Exact retry with same idempotency_key
    const retry = await client.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'idem-1',
      dedupeKey: 'DIFFLAB:pr-99:autoreview',
      jobKind: JobKind.SANDBOX_FLOW,
      flowName: 'autoreview',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    expect(retry.deduplicated).toBe(true)
    expect(retry.dedupeReason).toBe('idempotency_key')
    expect(retry.job?.id).toBe(first.job?.id)

    // Different idempotency_key, same active dedupe_key
    const overlap = await client.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'idem-2',
      dedupeKey: 'DIFFLAB:pr-99:autoreview',
      jobKind: JobKind.SANDBOX_FLOW,
      flowName: 'autoreview',
      targetEnvironment: TargetEnvironment.REMOTE,
    })
    expect(overlap.deduplicated).toBe(true)
    expect(overlap.dedupeReason).toBe('dedupe_key')
    expect(overlap.job?.id).toBe(first.job?.id)
  })

  it('when local runners claim jobs, then strict user-owned isolation blocks other users and null target_user_id jobs', async () => {
    const orgId = `org-${randomUUID().slice(0, 8)}`
    const svcClient = await makeServiceClient(orgId)
    const aliceClient = await makeRunnerClient({
      orgId,
      environment: 'local',
      userId: 'user-alice',
    })
    const bobClient = await makeRunnerClient({ orgId, environment: 'local', userId: 'user-bob' })

    const aliceReg = await aliceClient.runner.registerRunner({
      organizationId: orgId,
      userId: 'user-alice',
      runnerKey: 'alice-laptop',
      displayName: 'Alice MacBook',
      environment: ExecutionEnvironment.LOCAL,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })
    const bobReg = await bobClient.runner.registerRunner({
      organizationId: orgId,
      userId: 'user-bob',
      runnerKey: 'bob-laptop',
      displayName: 'Bob MacBook',
      environment: ExecutionEnvironment.LOCAL,
      runtimeKind: SandboxRuntimeKind.HOST,
      maxConcurrency: 2,
    })

    // Org-wide webhook job with empty targetUserId MUST bypass local runners
    await svcClient.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'org-wide-1',
      flowName: 'autoreview',
      targetUserId: '',
      targetEnvironment: TargetEnvironment.AUTO,
    })
    // Job owned by Bob
    const bobJob = await svcClient.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'bob-job-1',
      flowName: 'autospec',
      targetUserId: 'user-bob',
      targetEnvironment: TargetEnvironment.AUTO,
    })

    const aliceClaim = await aliceClient.runner.claimJob({
      organizationId: orgId,
      runnerId: aliceReg.runner!.id,
    })
    expect(aliceClaim.claimed).toBe(false)

    const bobClaim = await bobClient.runner.claimJob({
      organizationId: orgId,
      runnerId: bobReg.runner!.id,
    })
    expect(bobClaim.claimed).toBe(true)
    expect(bobClaim.job?.id).toBe(bobJob.job?.id)
  })

  it('when two remote runners race ClaimJob concurrently, then FOR UPDATE SKIP LOCKED lets exactly one win', async () => {
    const orgId = `org-${randomUUID().slice(0, 8)}`
    const svcClient = await makeServiceClient(orgId)
    const r1Client = await makeRunnerClient({ orgId, environment: 'remote', sandboxId: 'sb-1' })
    const r2Client = await makeRunnerClient({ orgId, environment: 'remote', sandboxId: 'sb-2' })

    const r1 = await r1Client.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'sb-1',
      runnerKey: 'remote-1',
      displayName: 'Remote 1',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 1,
    })
    const r2 = await r2Client.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'sb-2',
      runnerKey: 'remote-2',
      displayName: 'Remote 2',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 1,
    })

    await svcClient.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'race-1',
      flowName: 'ci-check',
      jobKind: JobKind.CI_JOB,
      targetEnvironment: TargetEnvironment.REMOTE,
    })

    const [c1, c2] = await Promise.all([
      r1Client.runner.claimJob({ organizationId: orgId, runnerId: r1.runner!.id }),
      r2Client.runner.claimJob({ organizationId: orgId, runnerId: r2.runner!.id }),
    ])

    const winners = [c1, c2].filter((c) => c.claimed)
    expect(winners).toHaveLength(1)
  })

  it('when a lease expires and re-queues, then stale lease_token returns job.fenced and callbacks retry 503 with valid standardwebhooks signatures', async () => {
    const orgId = `org-${randomUUID().slice(0, 8)}`
    const svcClient = await makeServiceClient(orgId, 'req-trace-123')
    const rClient = await makeRunnerClient({ orgId, environment: 'remote', sandboxId: 'sb-fence' })

    const reg = await rClient.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'sb-fence',
      runnerKey: 'remote-fence',
      displayName: 'Fence Runner',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })

    const dispatched = await svcClient.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'fence-job-1',
      flowName: 'autospec',
      targetEnvironment: TargetEnvironment.REMOTE,
      callbackUrl,
    })

    const claimed = await rClient.runner.claimJob({
      organizationId: orgId,
      runnerId: reg.runner!.id,
    })
    expect(claimed.claimed).toBe(true)
    const staleLeaseToken = claimed.leaseToken

    // Sweep with future timestamp so the lease expires and re-queues.
    const futureIso = new Date(Date.now() + 600_000).toISOString()
    const swept = await apiServer.service.sweepBackgroundTick(futureIso)
    expect(swept.expiredCount).toBeGreaterThanOrEqual(1)

    // Stale runner sends heartbeat with expired lease_token -> fenced!
    const hb = await rClient.runner.heartbeatJob({
      organizationId: orgId,
      runnerId: reg.runner!.id,
      jobId: dispatched.job!.id,
      leaseToken: staleLeaseToken,
      markRunning: true,
    })
    expect(hb.ok).toBe(false)
    expect(hb.fenced).toBe(true)
    expect(hb.message).toContain('job.fenced')

    // A fresh remote runner registers after failover and takes over the re-queued job.
    const takeoverReg = await rClient.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'sb-fence-2',
      runnerKey: 'remote-fence-takeover',
      displayName: 'Takeover Runner',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })
    const claimed2 = await rClient.runner.claimJob({
      organizationId: orgId,
      runnerId: takeoverReg.runner!.id,
    })
    expect(claimed2.claimed).toBe(true)
    expect(claimed2.job?.id).toBe(dispatched.job!.id)
    expect(claimed2.leaseToken).not.toBe(staleLeaseToken)

    await apiServer.callbacks.drain()
    failNextCallback503 = 1

    const completed = await rClient.runner.completeJob({
      organizationId: orgId,
      runnerId: takeoverReg.runner!.id,
      jobId: dispatched.job!.id,
      leaseToken: claimed2.leaseToken,
      status: JobStatus.FAILED,
      exitCode: 2,
      hasExitCode: true,
      errorMessage: 'Command exited with code 2',
      logTail: 'line 1\nFAIL: assertion failed',
    })
    expect(completed.ok).toBe(true)
    await apiServer.callbacks.drain()

    const finalJob = await svcClient.execution.getJob({
      organizationId: orgId,
      jobId: dispatched.job!.id,
    })
    expect(finalJob.job?.callbackStatus).toBe(2) // DELIVERED
    expect(finalJob.job?.callbackAttempts).toBeGreaterThanOrEqual(2)
    expect(finalJob.job?.logTail).toContain('FAIL: assertion failed')

    const failedCb = receivedCallbacks.find(
      (entry) => entry.payload.jobId === dispatched.job!.id && entry.payload.event === 'job.failed',
    )
    expect(failedCb).toBeDefined()
    expect(failedCb!.verified).toBe(true)
    expect(failedCb!.headers['x-request-id']).toBe('req-trace-123')
    expect(failedCb!.payload.logTail).toContain('FAIL: assertion failed')
  })

  it('when CancelJob is called mid-run, then job transitions to CANCELED and heartbeat reports cancel_requested', async () => {
    const orgId = `org-${randomUUID().slice(0, 8)}`
    const svcClient = await makeServiceClient(orgId)
    const rClient = await makeRunnerClient({ orgId, environment: 'remote', sandboxId: 'sb-cancel' })

    const reg = await rClient.runner.registerRunner({
      organizationId: orgId,
      sandboxId: 'sb-cancel',
      runnerKey: 'remote-cancel',
      displayName: 'Cancel Runner',
      environment: ExecutionEnvironment.REMOTE,
      runtimeKind: SandboxRuntimeKind.DOCKER,
      maxConcurrency: 2,
    })

    const dispatched = await svcClient.execution.dispatchJob({
      organizationId: orgId,
      workspaceKey: 'DIFFLAB',
      idempotencyKey: 'cancel-job-1',
      flowName: 'autospec',
      targetEnvironment: TargetEnvironment.REMOTE,
    })

    const claimed = await rClient.runner.claimJob({
      organizationId: orgId,
      runnerId: reg.runner!.id,
    })
    expect(claimed.claimed).toBe(true)

    const canceled = await svcClient.execution.cancelJob({
      organizationId: orgId,
      jobId: dispatched.job!.id,
      reason: 'User aborted run',
    })
    expect(canceled.canceled).toBe(true)
    expect(canceled.job?.status).toBe(JobStatus.CANCELED)

    const hb = await rClient.runner.heartbeatJob({
      organizationId: orgId,
      runnerId: reg.runner!.id,
      jobId: dispatched.job!.id,
      leaseToken: claimed.leaseToken,
    })
    expect(hb.cancelRequested).toBe(true)
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await apiServer?.close()
  callbackServer?.close()
  await pgServer?.stop()
  await pgInstance?.close()
})

// Helpers ---------------------------------------------------------------------
async function makeServiceClient(orgId: string, requestId?: string) {
  const token = await signSandboxServiceToken({ organizationId: orgId }, SERVICE_SECRET)
  return createSandboxClients({
    baseUrl: apiServer.url,
    httpVersion: '1.1',
    getToken: () => token,
    getRequestId: () => requestId,
  })
}

async function makeRunnerClient(input: {
  orgId: string
  environment: 'local' | 'remote'
  userId?: string
  sandboxId?: string
}) {
  const token = await signConnectRunnerToken(
    {
      organizationId: input.orgId,
      environment: input.environment,
      userId: input.userId ?? null,
      sandboxId: input.sandboxId ?? null,
    },
    SERVICE_SECRET,
  )
  return createSandboxClients({
    baseUrl: apiServer.url,
    httpVersion: '1.1',
    getToken: () => token,
  })
}
