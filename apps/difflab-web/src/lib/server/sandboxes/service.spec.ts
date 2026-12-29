import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  DifflabDb,
  WorkspaceNotFoundError,
  WorkspaceValidationError,
  type DatabaseConfig,
} from 'difflab-db'
import type { AuthenticatedSession } from '../auth/index.js'
import type {
  ConnectExecutionJobView,
  ConnectRunnerView,
  ConnectSandboxView,
  SandboxApiBackendClient,
} from '../sandbox/index.js'
import { SandboxForbiddenError, SandboxRunnerService } from './runner-service.js'

// Setup -----------------------------------------------------------------------
let db: DifflabDb
let pglite: PGlite
let server: PGLiteSocketServer
let ownerSession: AuthenticatedSession
let regularMemberSession: AuthenticatedSession
let outsiderSession: AuthenticatedSession
let orgId = ''

beforeAll(async () => {
  pglite = new PGlite()
  await pglite.waitReady
  server = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1', maxConnections: 15 })
  await server.start()
  const config: DatabaseConfig = {
    dialect: 'postgres',
    connectionString: `postgres://postgres@${server.getServerConn()}/postgres`,
  }
  await DifflabDb.migrate(config)
  db = await DifflabDb.fromConfig(config)

  const alice = await db.users.createUser({
    id: 'user-alice',
    email: 'alice@example.com',
    displayName: 'Alice',
  })
  const bob = await db.users.createUser({
    id: 'user-bob',
    email: 'bob@example.com',
    displayName: 'Bob',
  })
  const carol = await db.users.createUser({
    id: 'user-carol',
    email: 'carol@example.com',
    displayName: 'Carol',
  })
  const created = await db.organizations.createOrganization({
    slug: 'acme-sandboxes',
    name: 'Acme Sandboxes',
    ownerUserId: alice.id,
  })
  orgId = created.organization.id
  await db.organizations.upsertMember({
    organizationId: orgId,
    userId: carol.id,
    role: 'member',
  })
  await db.workspaces.createWorkspace('DIFFLAB', 'Difflab', [], {
    organizationId: orgId,
    userId: alice.id,
  })

  ownerSession = {
    userId: alice.id,
    email: alice.email,
    name: alice.displayName,
    organizationId: orgId,
    via: 'session',
  }
  regularMemberSession = {
    userId: carol.id,
    email: carol.email,
    name: carol.displayName,
    organizationId: orgId,
    via: 'session',
  }
  outsiderSession = {
    userId: bob.id,
    email: bob.email,
    name: bob.displayName,
    organizationId: 'other-org',
    via: 'session',
  }
})

// Tests -----------------------------------------------------------------------
describe('given organization workstation and sandbox policy configuration', () => {
  it('when a regular org member updates workstation tools, then it denies with SandboxForbiddenError', async () => {
    const service = new SandboxRunnerService({ db })
    await expect(
      service.upsertWorkstationConfig(regularMemberSession, 'acme-sandboxes', {
        miseToml: '[tools]\nnode = "22"\n',
      }),
    ).rejects.toThrow(SandboxForbiddenError)
  })

  it('when an admin submits non-[tools] sections, malformed syntax, or duplicate tools, then it rejects with WorkspaceValidationError', async () => {
    const service = new SandboxRunnerService({ db })
    for (const invalidToml of [
      '[env]\nFOO = "bar"\n',
      '[tools]\nnode = "22"\nnode = "20"\n',
      '[tools]\nnot valid toml\n',
    ]) {
      await expect(
        service.upsertWorkstationConfig(ownerSession, 'acme-sandboxes', { miseToml: invalidToml }),
      ).rejects.toThrow(WorkspaceValidationError)
    }
  })

  it('when an org admin saves valid mise.toml and sandbox policy, then both persist cleanly', async () => {
    const service = new SandboxRunnerService({ db })
    const savedPolicy = await service.upsertOrgSandboxPolicy(ownerSession, 'acme-sandboxes', {
      miseToml: '[tools]\nnode = "22"\nbun = "1.4.2"\n',
      presenceLeaseMs: 45_000,
      localJobLeaseMs: 240_000,
      remoteJobLeaseMs: 120_000,
      localInterruptionPolicy: 'failover-remote',
    })
    expect(savedPolicy.presenceLeaseMs).toBe(45_000)
    expect(savedPolicy.localInterruptionPolicy).toBe('failover-remote')

    const fetched = await service.getWorkstationConfig(regularMemberSession, 'acme-sandboxes')
    expect(fetched?.miseToml).toContain('node = "22"')
    expect(fetched?.miseToml).toContain('bun = "1.4.2"')
  })

  it('when an outsider reads workstation config, then it denies with SandboxForbiddenError', async () => {
    const service = new SandboxRunnerService({ db })
    await expect(service.getWorkstationConfig(outsiderSession, 'acme-sandboxes')).rejects.toThrow(
      SandboxForbiddenError,
    )
  })
})

describe('given ConnectRPC-only SandboxRunnerService with apps/difflab-sandbox-api backend', () => {
  it('when dispatching, inspecting, canceling, retrying, listing/revoking runners, and releasing sandboxes, then every operation delegates strictly to SandboxApiBackendClient', async () => {
    const stub = createStubConnectClient(orgId)
    const service = new SandboxRunnerService({
      db,
      connectClient: stub.client,
      apiUrl: 'https://difflab.example.com',
      jwtSecret: 'test-sync-jwt-secret',
    })

    const dispatched = await service.dispatch(ownerSession, {
      orgSlug: 'acme-sandboxes',
      workspaceKey: 'DIFFLAB',
      flowName: 'autoreview',
      prompt: 'Review PR #46',
      executionTarget: 'remote',
    })
    expect(dispatched.job.id).toBe('job-1')
    expect(dispatched.routing.target).toBe('remote')
    expect(dispatched.routing.reason).toBe('forced_remote')
    expect(stub.dispatchedPayloads[0]?.callbackUrl).toBe(
      'https://difflab.example.com/api/integrations/sandbox/callback',
    )
    expect(stub.dispatchedPayloads[0]?.syncToken).toBeTruthy()

    const fetched = await service.getJob(ownerSession, 'job-1', 'acme-sandboxes')
    expect(fetched.id).toBe('job-1')
    expect(fetched.status).toBe('failed')

    const retried = await service.retryJob(ownerSession, 'job-1', {
      orgSlug: 'acme-sandboxes',
      assignedTarget: 'remote',
    })
    expect(retried.id).toBe('job-2')
    expect(stub.dispatchedPayloads[1]?.idempotencyKey).toMatch(/^retry:job-1:/)

    const canceled = await service.cancelJob(
      ownerSession,
      'job-2',
      'User canceled',
      'acme-sandboxes',
    )
    expect(canceled.canceled).toBe(true)
    expect(canceled.job.status).toBe('canceled')

    const runners = await service.listRunners(ownerSession, 'acme-sandboxes')
    expect(runners).toHaveLength(1)
    expect(runners[0]?.id).toBe('runner-local-1')

    const overview = await service.getOverview(ownerSession, 'acme-sandboxes')
    expect(overview.connectedWorkstations).toHaveLength(1)
    expect(overview.activeSandboxes).toHaveLength(1)
    expect(overview.activeSandboxes[0]?.runtimeKind).toBe('agent-sandbox')

    const minted = await service.mintRunnerToken(ownerSession, {
      orgSlug: 'acme-sandboxes',
      sandboxId: 'sb-1',
    })
    expect(minted.token).toBe('connect-runner-jwt-sb-1')

    const released = await service.releaseSandbox(ownerSession, 'sb-1', {
      orgSlug: 'acme-sandboxes',
      hibernate: true,
    })
    expect(released.ok).toBe(true)
    expect(stub.releasedSandboxes).toEqual([{ sandboxId: 'sb-1', hibernate: true }])

    const revoked = await service.deleteRunner(ownerSession, 'runner-local-1', 'acme-sandboxes')
    expect(revoked).toEqual({ deleted: true, runnerId: 'runner-local-1' })

    await expect(service.getJob(ownerSession, 'missing-job', 'acme-sandboxes')).rejects.toThrow(
      WorkspaceNotFoundError,
    )
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close()
  await server?.stop()
  await pglite?.close()
})

// Helpers ---------------------------------------------------------------------
function createStubConnectClient(organizationId: string) {
  const nowIso = new Date().toISOString()
  const jobs = new Map<string, ConnectExecutionJobView>()
  const dispatchedPayloads: Array<Parameters<SandboxApiBackendClient['dispatchJob']>[0]> = []
  const releasedSandboxes: Array<{ sandboxId: string; hibernate: boolean }> = []
  let seq = 0

  const runners: ConnectRunnerView[] = [
    {
      id: 'runner-local-1',
      organizationId,
      userId: 'user-alice',
      sandboxId: null,
      runnerKey: 'local-host-macbook',
      displayName: 'Alice MacBook',
      environment: 'local',
      runtimeKind: 'docker',
      muxBackend: 'herdr',
      maxConcurrency: 2,
      activeJobs: 0,
      status: 'online',
      lastHeartbeatAt: nowIso,
      presenceExpiresAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ]

  const sandboxes: ConnectSandboxView[] = [
    {
      id: 'sb-1',
      organizationId,
      workspaceId: null,
      environment: 'remote',
      runtimeKind: 'agent-sandbox',
      externalRef: 'gvisor-sb-01',
      runtimeClass: 'gvisor',
      status: 'ready',
      image: 'ghcr.io/difflab-io/difflab-sandbox-runner:latest',
      createdAt: nowIso,
      updatedAt: nowIso,
      lastActiveAt: nowIso,
    },
  ]

  const client = {
    async dispatchJob(input: Parameters<SandboxApiBackendClient['dispatchJob']>[0]) {
      dispatchedPayloads.push(input)
      seq += 1
      const id = `job-${seq}`
      const job: ConnectExecutionJobView = {
        id,
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? null,
        workspaceKey: input.workspaceKey,
        flowRunId: input.flowRunId ?? `run-${seq}`,
        parentFlowRunId: input.parentFlowRunId ?? null,
        targetUserId: input.targetUserId ?? null,
        requestedByUserId: input.requestedByUserId ?? null,
        idempotencyKey: input.idempotencyKey,
        dedupeKey: input.dedupeKey ?? null,
        flowName: input.flowName,
        prompt: input.prompt ?? null,
        command: input.command ?? null,
        repoUrl: input.repoUrl ?? null,
        repoSlug: input.repoSlug ?? null,
        branchName: input.branchName ?? null,
        sourceKind: input.sourceKind ?? 'web',
        externalRef: input.externalRef ?? null,
        assignedEnvironment: input.targetEnvironment === 'local' ? 'local' : 'remote',
        runtimeKind: input.targetEnvironment === 'local' ? 'docker' : 'agent-sandbox',
        runnerId: null,
        sandboxId: 'sb-1',
        status: seq === 1 ? 'failed' : 'queued',
        currentPhase: null,
        exitCode: seq === 1 ? 1 : null,
        errorMessage: seq === 1 ? 'transient error' : null,
        logTail: null,
        createdAt: nowIso,
        startedAt: null,
        completedAt: null,
        updatedAt: nowIso,
      }
      jobs.set(id, job)
      return { job, deduplicated: false, dedupeReason: null }
    },
    async getJob(_orgId: string, jobId: string) {
      const found = jobs.get(jobId)
      if (!found) throw Object.assign(new Error(`Execution job not found: ${jobId}`), { code: 5 })
      return found
    },
    async cancelJob(_orgId: string, jobId: string) {
      const found = jobs.get(jobId)
      if (!found) throw Object.assign(new Error(`Execution job not found: ${jobId}`), { code: 5 })
      const updated: ConnectExecutionJobView = { ...found, status: 'canceled' }
      jobs.set(jobId, updated)
      return { job: updated, canceled: true }
    },
    async listRunners() {
      return [...runners]
    },
    async revokeRunner(_orgId: string, runnerId: string) {
      return runners.some((r) => r.id === runnerId)
    },
    async listSandboxes() {
      return [...sandboxes]
    },
    async releaseSandbox(_orgId: string, sandboxId: string, hibernate = false) {
      releasedSandboxes.push({ sandboxId, hibernate })
      return sandboxes.some((s) => s.id === sandboxId)
    },
    async mintConnectRunnerToken(input: { sandboxId?: string | null }) {
      return {
        token: `connect-runner-jwt-${input.sandboxId ?? 'runner'}`,
        expiresAt: nowIso,
      }
    },
  } as unknown as SandboxApiBackendClient

  return { client, dispatchedPayloads, releasedSandboxes }
}
