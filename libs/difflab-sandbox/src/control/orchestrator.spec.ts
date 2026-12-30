import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, type DatabaseConfig } from 'difflab-db'
import { defineSandboxRuntime, type AcquireSandboxRequest } from '../core/types.js'
import { InMemoryWakeBus } from '../wake-bus/wake-bus.js'
import { createSandboxOrchestrator, type SandboxWebEvent } from './orchestrator.js'

// Setup -----------------------------------------------------------------------
let pglite: PGlite
let pgServer: PGLiteSocketServer
let db: DifflabDb
let orgId = ''
let workspaceId = ''
let userAliceId = ''
let userBobId = ''

beforeAll(async () => {
  pglite = new PGlite()
  await pglite.waitReady
  pgServer = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1', maxConnections: 15 })
  await pgServer.start()

  const pgConfig: DatabaseConfig = {
    dialect: 'postgres',
    connectionString: `postgres://postgres@${pgServer.getServerConn()}/postgres`,
  }
  await DifflabDb.migrate(pgConfig)
  db = await DifflabDb.fromConfig(pgConfig)

  const alice = await db.users.createUser({
    id: 'user-orch-alice',
    email: 'alice-orch@example.com',
    displayName: 'Alice',
  })
  const bob = await db.users.createUser({
    id: 'user-orch-bob',
    email: 'bob-orch@example.com',
    displayName: 'Bob',
  })
  userAliceId = alice.id
  userBobId = bob.id

  const org = await db.organizations.createOrganization({
    slug: 'orch-test-org',
    name: 'Orch Test Org',
    ownerUserId: userAliceId,
  })
  orgId = org.organization.id

  const ws = await db.workspaces.createWorkspace('ORCH', 'Orchestrator Workspace', [], {
    organizationId: orgId,
    userId: userAliceId,
  })
  workspaceId = ws.id
})

// Tests -----------------------------------------------------------------------
describe('given SandboxOrchestrator on PostgreSQL with K8s runtime and WakeBus', () => {
  it('deduplicates retries by idempotency_key and blocks overlapping runs by active dedupe_key', async () => {
    // Arrange
    const acquired: AcquireSandboxRequest[] = []
    const runtime = createFakeK8sRuntime(acquired)
    const wakeBus = new InMemoryWakeBus()
    const orchestrator = createSandboxOrchestrator({
      db,
      runtime,
      wakeBus,
      autoProvisionRemoteSandboxes: false,
    })

    // Act
    const first = await orchestrator.dispatchJob({
      organizationId: orgId,
      workspaceId,
      workspaceKey: 'ORCH',
      idempotencyKey: 'idem-1',
      dedupeKey: 'ORCH:pr-42:autoreview',
      flowName: 'autoreview',
      targetEnvironment: 'remote',
    })
    const retry = await orchestrator.dispatchJob({
      organizationId: orgId,
      workspaceId,
      workspaceKey: 'ORCH',
      idempotencyKey: 'idem-1',
      dedupeKey: 'ORCH:pr-42:autoreview',
      flowName: 'autoreview',
      targetEnvironment: 'remote',
    })
    const overlap = await orchestrator.dispatchJob({
      organizationId: orgId,
      workspaceId,
      workspaceKey: 'ORCH',
      idempotencyKey: 'idem-2',
      dedupeKey: 'ORCH:pr-42:autoreview',
      flowName: 'autoreview',
      targetEnvironment: 'remote',
    })

    // Assert
    expect(first.deduplicated).toBe(false)
    expect(retry.deduplicated).toBe(true)
    expect(retry.dedupeReason).toBe('idempotency_key')
    expect(retry.job.id).toBe(first.job.id)
    expect(overlap.deduplicated).toBe(true)
    expect(overlap.dedupeReason).toBe('dedupe_key')
    expect(overlap.job.id).toBe(first.job.id)

    await orchestrator.cancelJob(orgId, first.job.id, 'cleanup')
  })

  it('enforces strict user-only local runner isolation and SKIP LOCKED single winner on concurrent claims', async () => {
    // Arrange
    const wakeBus = new InMemoryWakeBus()
    const orchestrator = createSandboxOrchestrator({
      db,
      runtime: createFakeK8sRuntime([]),
      wakeBus,
      autoProvisionRemoteSandboxes: false,
    })
    const aliceRunner1 = await orchestrator.registerRunner({
      organizationId: orgId,
      userId: userAliceId,
      runnerKey: 'alice-laptop-1',
      displayName: 'Alice MacBook 1',
      environment: 'local',
      runtimeKind: 'host',
      muxBackend: 'herdr',
    })
    const aliceRunner2 = await orchestrator.registerRunner({
      organizationId: orgId,
      userId: userAliceId,
      runnerKey: 'alice-laptop-2',
      displayName: 'Alice MacBook 2',
      environment: 'local',
      runtimeKind: 'host',
      muxBackend: 'tmux',
    })
    const bobRunner = await orchestrator.registerRunner({
      organizationId: orgId,
      userId: userBobId,
      runnerKey: 'bob-laptop-1',
      displayName: 'Bob MacBook',
      environment: 'local',
      runtimeKind: 'host',
      muxBackend: 'herdr',
    })

    // Act
    const aliceJob = await orchestrator.dispatchJob({
      organizationId: orgId,
      workspaceId,
      workspaceKey: 'ORCH',
      targetUserId: userAliceId,
      requestedByUserId: userAliceId,
      idempotencyKey: 'idem-isolation-1',
      flowName: 'autospec',
      targetEnvironment: 'local',
    })
    const bobAttempt = await orchestrator.claimJob({
      organizationId: orgId,
      runnerId: bobRunner.id,
      targetJobId: aliceJob.job.id,
    })
    const [claim1, claim2] = await Promise.all([
      orchestrator.claimJob({
        organizationId: orgId,
        runnerId: aliceRunner1.id,
        targetJobId: aliceJob.job.id,
      }),
      orchestrator.claimJob({
        organizationId: orgId,
        runnerId: aliceRunner2.id,
        targetJobId: aliceJob.job.id,
      }),
    ])

    // Assert
    expect(bobAttempt).toBeNull()
    const winners = [claim1, claim2].filter((c) => c !== null)
    expect(winners).toHaveLength(1)
    const winner = winners[0]!

    // Stale lease_token must fence
    const fenced = await orchestrator.heartbeatJob({
      organizationId: orgId,
      jobId: winner.job.id,
      runnerId: winner.job.runnerId!,
      leaseToken: 'stale-token',
      currentPhase: 'Phase 1',
    })
    expect(fenced.fenced).toBe(true)

    // Valid heartbeat + completion updates flow_runs and emits SSE events
    const events: SandboxWebEvent[] = []
    const orchWithEvents = createSandboxOrchestrator({
      db,
      runtime: createFakeK8sRuntime([]),
      wakeBus,
      autoProvisionRemoteSandboxes: false,
      onWebEvent: (e) => {
        events.push(e)
      },
    })
    const hb = await orchWithEvents.heartbeatJob({
      organizationId: orgId,
      jobId: winner.job.id,
      runnerId: winner.job.runnerId!,
      leaseToken: winner.leaseToken,
      currentPhase: 'Implementing',
    })
    expect(hb.fenced).toBe(false)
    expect(hb.job?.currentPhase).toBe('Implementing')

    const completed = await orchWithEvents.completeJob({
      organizationId: orgId,
      jobId: winner.job.id,
      runnerId: winner.job.runnerId!,
      leaseToken: winner.leaseToken,
      status: 'completed',
      exitCode: 0,
      usage: { durationMs: 1200, tokensInput: 100, tokensOutput: 50, costUsdMicros: 500 },
    })
    expect(completed.fenced).toBe(false)
    expect(completed.job?.status).toBe('completed')
    expect(events.some((e) => e.event === 'flow.phase')).toBe(true)
    expect(events.some((e) => e.event === 'flow.completed')).toBe(true)

    const flowRun = await db.metrics.getFlowRunById(orgId, winner.job.flowRunId)
    expect(flowRun?.status).toBe('succeeded')
    expect(flowRun?.runtimeKind).toBe('host')
  })

  it('provisions a remote K8s sandbox when targetUserId is null and releases it on cancel', async () => {
    // Arrange
    const acquired: AcquireSandboxRequest[] = []
    const released: string[] = []
    const runtime = createFakeK8sRuntime(acquired, released)
    const wakeBus = new InMemoryWakeBus()
    const orchestrator = createSandboxOrchestrator({
      db,
      runtime,
      wakeBus,
      autoProvisionRemoteSandboxes: true,
    })

    // Act
    const dispatched = await orchestrator.dispatchJob({
      organizationId: orgId,
      workspaceId,
      workspaceKey: 'ORCH',
      targetUserId: null,
      idempotencyKey: 'idem-k8s-remote-1',
      flowName: 'autoreview',
      targetEnvironment: 'auto',
    })
    const canceled = await orchestrator.cancelJob(orgId, dispatched.job.id, 'user_requested')

    // Assert
    expect(acquired).toHaveLength(1)
    expect(dispatched.job.assignedEnvironment).toBe('remote')
    expect(dispatched.job.runtimeKind).toBe('k8s-job')
    expect(canceled.canceled).toBe(true)
    expect(released).toHaveLength(1)
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close().catch(() => undefined)
  await pgServer?.stop().catch(() => undefined)
  await pglite?.close().catch(() => undefined)
})

// Helpers ---------------------------------------------------------------------
function createFakeK8sRuntime(acquired: AcquireSandboxRequest[], released: string[] = []) {
  return defineSandboxRuntime({
    kind: () => 'k8s-job',
    async acquire(req) {
      acquired.push(req)
      return {
        externalRef: `difflab-sandboxes/job-${req.sandboxId.slice(0, 8)}`,
        runtimeKind: 'k8s-job',
        runtimeClass: 'default',
        status: 'provisioning',
        image: req.image ?? 'ghcr.io/difflab-io/difflab-sandbox-runner:latest',
      }
    },
    async status(externalRef) {
      return { externalRef, status: 'ready' }
    },
    async release(externalRef) {
      released.push(externalRef)
    },
  })
}
