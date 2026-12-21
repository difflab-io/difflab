import { createHmac } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, WorkspaceValidationError, type DatabaseConfig } from 'difflab-db'
import { generateEd25519Keypair } from 'utils/sshx'
import type { AuthenticatedSession } from '../auth/index.js'
import {
  SandboxProviderUnavailableError,
  sshPoolSandboxProvider,
  webhookSandboxProvider,
  type SandboxProvider,
} from 'difflab-sandbox/provider'
import { SandboxRunnerService } from './runner-service.js'
import { SandboxForbiddenError, SandboxService, type SandboxHandle } from './service.js'

// Setup -----------------------------------------------------------------------
let db: DifflabDb
let pglite: PGlite
let server: PGLiteSocketServer
let ownerSession: AuthenticatedSession
let regularMemberSession: AuthenticatedSession
let outsiderSession: AuthenticatedSession
let caPrivateKeyPem = ''
let clientPubKey = ''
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
    via: 'bearer',
  }
  regularMemberSession = {
    userId: carol.id,
    email: carol.email,
    name: carol.displayName,
    organizationId: orgId,
    via: 'bearer',
  }
  outsiderSession = {
    userId: bob.id,
    email: bob.email,
    name: bob.displayName,
    organizationId: 'other-org',
    via: 'bearer',
  }

  const ca = await generateEd25519Keypair('test-ca')
  const client = await generateEd25519Keypair('test-client')
  caPrivateKeyPem = ca.privateKey
  clientPubKey = client.publicKey
})

// Tests -----------------------------------------------------------------------
describe('When a user updates organization workstation tools', () => {
  it('denies the update for a regular org member', async () => {
    const service = new SandboxService({ db })
    await expect(
      service.upsertWorkstationConfig(regularMemberSession, 'acme-sandboxes', {
        miseToml: '[tools]\nnode = "22"\n',
      }),
    ).rejects.toThrow(SandboxForbiddenError)
  })

  it('rejects non-[tools] sections, malformed syntax, or duplicate tools', async () => {
    const service = new SandboxService({ db })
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

  it('saves normalized [tools] TOML and updates sha256 for an org admin', async () => {
    const service = new SandboxService({ db })
    const saved = await service.upsertWorkstationConfig(ownerSession, 'acme-sandboxes', {
      miseToml: '[tools]\nagy = "latest"\n',
    })
    expect(saved.miseToml).toBe('[tools]\nagy = "latest"\n')
    expect(saved.sha256.length).toBeGreaterThan(10)
  })
})

describe('When a user attempts to acquire a sandbox with invalid preconditions', () => {
  it('denies a non-member without calling the compute provider', async () => {
    let providerCalled = false
    const provider: SandboxProvider = {
      kind: 'ssh-pool',
      async acquire() {
        providerCalled = true
        throw new Error('should not be called')
      },
      async status() {
        return 'ready'
      },
      async release() {},
    }
    const service = new SandboxService({ db, provider, sshCaPrivateKeyPem: caPrivateKeyPem })

    await expect(
      service.acquire(outsiderSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: clientPubKey,
      }),
    ).rejects.toThrow(SandboxForbiddenError)
    expect(providerCalled).toBe(false)
  })

  it('rejects a malformed SSH public key without signing a certificate', async () => {
    const service = new SandboxService({ db, sshCaPrivateKeyPem: caPrivateKeyPem })
    await expect(
      service.acquire(ownerSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: 'not-a-valid-key',
      }),
    ).rejects.toThrow(WorkspaceValidationError)
  })

  it('fails without recording an active session when the compute provider is unavailable', async () => {
    const failingProvider: SandboxProvider = {
      kind: 'webhook',
      async acquire() {
        throw new SandboxProviderUnavailableError('Webhook runner returned HTTP 503')
      },
      async status() {
        return 'stopped'
      },
      async release() {},
    }
    const service = new SandboxService({
      db,
      provider: failingProvider,
      sshCaPrivateKeyPem: caPrivateKeyPem,
    })

    await expect(
      service.acquire(ownerSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: clientPubKey,
      }),
    ).rejects.toThrow(SandboxProviderUnavailableError)
    expect(await db.sandboxes.findUserSandbox(orgId, ownerSession.userId!)).toBeNull()
  })
})

describe('Given an active user sandbox (converged state)', () => {
  let service: SandboxService
  let herdrHandle: SandboxHandle
  let tmuxHandle: SandboxHandle

  beforeAll(async () => {
    const provider = sshPoolSandboxProvider({
      hosts: ['10.20.30.40'],
      user: 'openbase',
      hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPinnedHostKey',
    })
    service = new SandboxService({ db, provider, sshCaPrivateKeyPem: caPrivateKeyPem })

    herdrHandle = await service.acquire(ownerSession, {
      orgSlug: 'acme-sandboxes',
      workspaceKey: 'DIFFLAB',
      clientPublicKey: clientPubKey,
      muxBackend: 'herdr',
      flowRunId: '261207-tic-tac-toe',
    })
    tmuxHandle = await service.acquire(ownerSession, {
      orgSlug: 'acme-sandboxes',
      workspaceKey: 'DIFFLAB',
      clientPublicKey: clientPubKey,
      muxBackend: 'tmux',
      flowRunId: '261207-review',
    })
  })

  it('signs a short-lived OpenSSH Ed25519 certificate and pins the host key', () => {
    expect(herdrHandle.transport.signedUserCert).toMatch(/^ssh-ed25519-cert-v01@openssh\.com /)
    expect(herdrHandle.transport.hostPublicKey).toContain('AAAAC3NzaC1lZDI1NTE5AAAAIPinnedHostKey')
    expect(herdrHandle.mux.attachCommand).toContain('herdr session attach')
  })

  it('reuses the same sandbox when re-acquired with another mux backend', () => {
    expect(tmuxHandle.sandboxId).toBe(herdrHandle.sandboxId)
    expect(tmuxHandle.mux.attachCommand).toContain('tmux new-session -A -s')
  })

  it('flags bootstrap needed when organization tools change before re-acquire', async () => {
    const updatedConfig = await service.upsertWorkstationConfig(ownerSession, 'acme-sandboxes', {
      miseToml: '[tools]\nagy = "latest"\nbun = "1.4.2"\n',
    })
    const reacquired = await service.acquire(ownerSession, {
      orgSlug: 'acme-sandboxes',
      workspaceKey: 'DIFFLAB',
      clientPublicKey: clientPubKey,
      muxBackend: 'herdr',
      flowRunId: '261209-drift-check',
    })
    const stored = await db.sandboxes.getSandboxById(reacquired.sandboxId)

    expect(reacquired.needsBootstrap).toBe(true)
    expect(stored?.miseConfigSha256).toBe(updatedConfig.sha256)
  })

  it('denies another non-admin member trying to clean up the sandbox', async () => {
    await expect(service.release(regularMemberSession, herdrHandle.sandboxId)).rejects.toThrow(
      SandboxForbiddenError,
    )
  })

  it('lets the owner list active sessions and end a running session', async () => {
    const sessions = await service.listSessions(ownerSession, herdrHandle.sandboxId)
    expect(sessions.length).toBeGreaterThanOrEqual(2)

    const ended = await service.endSession(ownerSession, herdrHandle.sandboxId, sessions[0]!.id)
    expect(ended.status).toBe('ended')
    expect(ended.endedAt).not.toBeNull()
  })
})

describe('When delegating compute to a signed outbound sandbox webhook', () => {
  it('signs outbound acquire requests with HMAC-SHA256 and returns the runner handle', async () => {
    const secret = 'test-webhook-signing-secret'
    let receivedSignature = ''
    let receivedBody = ''

    const provider = webhookSandboxProvider({
      baseUrl: 'https://runner.example.test',
      signingSecret: secret,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        receivedBody = String(init?.body ?? '')
        const headers = new Headers(init?.headers)
        receivedSignature = headers.get('x-difflab-signature') ?? ''
        return new Response(
          JSON.stringify({
            externalId: 'vm-001',
            sshHost: '35.192.0.10',
            sshPort: 22,
            sshUser: 'difflab',
            hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIRunnerHostKey',
            status: 'ready',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as typeof fetch,
    })

    const host = await provider.acquire({
      orgId,
      orgSlug: 'acme-sandboxes',
      workspaceKey: 'DIFFLAB',
      userId: ownerSession.userId!,
      instanceName: 'difflab-alice-acme',
      mergedMiseToml: '[tools]\nnode = "22"\n',
      fnoxToml: null,
      muxBackend: 'herdr',
      muxSession: 'difflab',
    })

    const expectedSig = `sha256=${createHmac('sha256', secret).update(receivedBody).digest('hex')}`
    expect(receivedSignature).toBe(expectedSig)
    expect(host.externalId).toBe('vm-001')
    expect(host.sshHost).toBe('35.192.0.10')
  })
})

describe('When viewing and managing active runners and sandboxes in Sandboxes overview', () => {
  it('omits stopped sandboxes, stale offline local runners, and offline orphan remote runners while keeping active machines', async () => {
    // Arrange
    const runnerService = new SandboxRunnerService({
      db,
      staleOfflineRunnerTtlMs: 15 * 60 * 1000,
    })
    const now = Date.now()
    const staleIso = new Date(now - 60 * 60 * 1000).toISOString()
    const recentIso = new Date(now - 2 * 60 * 1000).toISOString()
    const liveIso = new Date(now).toISOString()

    const onlineLocal = await db.sandboxRunners.registerRunner({
      organizationId: orgId,
      userId: ownerSession.userId,
      environment: 'local',
      runnerKey: 'local-online-macbook',
      displayName: 'Online MacBook',
      muxBackend: 'herdr',
      maxConcurrency: 2,
      presenceLeaseMs: 60_000,
      nowIso: liveIso,
    })
    const recentOfflineLocal = await db.sandboxRunners.registerRunner({
      organizationId: orgId,
      userId: ownerSession.userId,
      environment: 'local',
      runnerKey: 'local-recent-offline',
      displayName: 'Recently Offline Laptop',
      muxBackend: 'herdr',
      maxConcurrency: 2,
      presenceLeaseMs: 60_000,
      nowIso: recentIso,
    })
    await db.sandboxRunners.disconnectRunner(recentOfflineLocal.id, recentIso)

    const staleOfflineLocal = await db.sandboxRunners.registerRunner({
      organizationId: orgId,
      userId: ownerSession.userId,
      environment: 'local',
      runnerKey: 'local-stale-renamed-old',
      displayName: 'Stale Renamed Laptop',
      muxBackend: 'herdr',
      maxConcurrency: 2,
      presenceLeaseMs: 60_000,
      nowIso: staleIso,
    })
    await db.sandboxRunners.disconnectRunner(staleOfflineLocal.id, staleIso)

    const offlineOrphanRemote = await db.sandboxRunners.registerRunner({
      organizationId: orgId,
      userId: ownerSession.userId,
      sandboxId: 'deleted-remote-sandbox-1',
      environment: 'remote',
      runnerKey: 'remote-deleted-vm',
      displayName: 'Deleted Remote VM',
      muxBackend: 'tmux',
      maxConcurrency: 2,
      presenceLeaseMs: 60_000,
      nowIso: recentIso,
    })
    await db.sandboxRunners.disconnectRunner(offlineOrphanRemote.id, recentIso)

    const existingOrgSandbox = await db.sandboxes.findOrgSandbox(orgId)
    const readySandbox = await db.sandboxes.upsertSandbox({
      ...(existingOrgSandbox ? { id: existingOrgSandbox.id } : {}),
      organizationId: orgId,
      userId: ownerSession.userId,
      providerKind: 'gce',
      externalId: 'gce:proj:zone:vm-ready-1',
      instanceName: 'vm-ready-1',
      status: 'ready',
      sshHost: '10.0.0.10',
      hostPublicKey: null,
    })

    // Act
    const overview = await runnerService.getOverview(ownerSession, 'acme-sandboxes')

    // Assert
    const workstationIds = overview.connectedWorkstations.map((w) => w.id)
    expect(workstationIds).toContain(onlineLocal.id)
    expect(workstationIds).toContain(recentOfflineLocal.id)
    expect(workstationIds).not.toContain(staleOfflineLocal.id)

    const sandboxIds = overview.activeSandboxes.map((s) => s.id)
    expect(sandboxIds).toContain(readySandbox.id)
    expect(sandboxIds).not.toContain('deleted-remote-sandbox-1')

    // Marking the sandbox stopped excludes it from activeSandboxes
    await db.sandboxes.upsertSandbox({
      id: readySandbox.id,
      organizationId: orgId,
      userId: ownerSession.userId,
      providerKind: 'gce',
      externalId: 'gce:proj:zone:vm-ready-1',
      instanceName: 'vm-ready-1',
      status: 'stopped',
      sshHost: null,
      hostPublicKey: null,
    })
    const afterStop = await runnerService.getOverview(ownerSession, 'acme-sandboxes')
    expect(afterStop.activeSandboxes.map((s) => s.id)).not.toContain(readySandbox.id)

    // Dismissing the recently offline workstation removes it immediately
    const dismissed = await runnerService.deleteRunner(ownerSession, recentOfflineLocal.id)
    expect(dismissed).toEqual({ deleted: true, runnerId: recentOfflineLocal.id })
    const afterDismiss = await runnerService.getOverview(ownerSession, 'acme-sandboxes')
    expect(afterDismiss.connectedWorkstations.map((w) => w.id)).not.toContain(recentOfflineLocal.id)
  })

  it('rejects dismissing an online runner that has active flows running', async () => {
    // Arrange
    const runnerService = new SandboxRunnerService({ db })
    const busyRunner = await db.sandboxRunners.registerRunner({
      organizationId: orgId,
      userId: ownerSession.userId,
      environment: 'local',
      runnerKey: 'local-busy-runner',
      displayName: 'Busy Laptop',
      muxBackend: 'herdr',
      maxConcurrency: 2,
      presenceLeaseMs: 60_000,
    })
    await db.sandboxRunners.heartbeatRunner({
      runnerId: busyRunner.id,
      activeJobs: 1,
      status: 'online',
      presenceLeaseMs: 60_000,
    })

    // Act & Assert
    await expect(runnerService.deleteRunner(ownerSession, busyRunner.id)).rejects.toThrow(
      WorkspaceValidationError,
    )
  })
})

describe('given live provider reconciliation inside SandboxRunnerService.getOverview', () => {
  it('when a bootstrapping sandbox has idle-stopped in the provider, then getOverview persists status=stopped and omits it from activeSandboxes', async () => {
    // Arrange
    const existingOrgSandbox = await db.sandboxes.findOrgSandbox(orgId)
    const sandbox = await db.sandboxes.upsertSandbox({
      ...(existingOrgSandbox ? { id: existingOrgSandbox.id } : {}),
      organizationId: orgId,
      userId: ownerSession.userId,
      providerKind: 'gce',
      externalId: 'gce:proj:us-central1-a:difflab-sid-idle-stopped',
      instanceName: 'difflab-sid-idle-stopped',
      status: 'bootstrapping',
      sshHost: null,
      hostPublicKey: null,
    })
    const statusCalls: string[] = []
    const provider: SandboxProvider = {
      kind: 'webhook',
      async acquire() {
        throw new Error('acquire not expected')
      },
      async status(externalId: string) {
        statusCalls.push(externalId)
        return 'stopped'
      },
      async release() {},
    }
    const runnerService = new SandboxRunnerService({ db, provider })

    // Act
    const overview = await runnerService.getOverview(ownerSession, 'acme-sandboxes')

    // Assert
    expect(statusCalls).toEqual(['gce:proj:us-central1-a:difflab-sid-idle-stopped'])
    expect(overview.activeSandboxes.map((s) => s.id)).not.toContain(sandbox.id)
    const persisted = await db.sandboxes.findOrgSandbox(orgId)
    expect(persisted?.id).toBe(sandbox.id)
    expect(persisted?.status).toBe('stopped')
  })

  it('when a ready sandbox is missing from the provider, then getOverview persists status=terminated and omits it from activeSandboxes', async () => {
    // Arrange
    const existingOrgSandbox = await db.sandboxes.findOrgSandbox(orgId)
    const sandbox = await db.sandboxes.upsertSandbox({
      ...(existingOrgSandbox ? { id: existingOrgSandbox.id } : {}),
      organizationId: orgId,
      userId: ownerSession.userId,
      providerKind: 'gce',
      externalId: 'gce:proj:us-central1-a:difflab-sid-deleted',
      instanceName: 'difflab-sid-deleted',
      status: 'ready',
      sshHost: '10.0.0.22',
      hostPublicKey: null,
    })
    const provider: SandboxProvider = {
      kind: 'webhook',
      async acquire() {
        throw new Error('acquire not expected')
      },
      async status() {
        return 'missing'
      },
      async release() {},
    }
    const runnerService = new SandboxRunnerService({ db, provider })

    // Act
    const overview = await runnerService.getOverview(ownerSession, 'acme-sandboxes')

    // Assert
    expect(overview.activeSandboxes.map((s) => s.id)).not.toContain(sandbox.id)
    const persisted = await db.sandboxes.findOrgSandbox(orgId)
    expect(persisted).toBeNull()
  })

  it('when provider status fails or times out, then getOverview succeeds without crashing and preserves cached status', async () => {
    // Arrange
    const existingOrgSandbox = await db.sandboxes.findOrgSandbox(orgId)
    const sandbox = await db.sandboxes.upsertSandbox({
      ...(existingOrgSandbox ? { id: existingOrgSandbox.id } : {}),
      organizationId: orgId,
      userId: ownerSession.userId,
      providerKind: 'gce',
      externalId: 'gce:proj:us-central1-a:difflab-sid-transient-err',
      instanceName: 'difflab-sid-transient-err',
      status: 'bootstrapping',
      sshHost: null,
      hostPublicKey: null,
    })
    const provider: SandboxProvider = {
      kind: 'webhook',
      async acquire() {
        throw new Error('acquire not expected')
      },
      async status() {
        throw new Error('GCE API 503 Service Unavailable')
      },
      async release() {},
    }
    const runnerService = new SandboxRunnerService({
      db,
      provider,
      providerStatusTimeoutMs: 500,
    })

    // Act
    const overview = await runnerService.getOverview(ownerSession, 'acme-sandboxes')

    // Assert
    const card = overview.activeSandboxes.find((s) => s.id === sandbox.id)
    expect(card).toBeDefined()
    expect(card?.status).toBe('bootstrapping')
  })

  it('when remote dispatch wakes a fresh sandbox, then JWT sandboxId matches persisted sandboxes.id, overview shows one ready card, and the remote runner claims the job', async () => {
    // Arrange — terminate any prior org sandbox so prepareRemoteCompute allocates a fresh UUID
    const prior = await db.sandboxes.findOrgSandbox(orgId)
    if (prior) {
      await db.sandboxes.updateSandboxStatus(prior.id, 'terminated')
    }
    let capturedToken = ''
    const provider: SandboxProvider = {
      kind: 'webhook',
      async acquire(input) {
        capturedToken = input.runnerToken ?? ''
        return {
          externalId: `gce:proj:us-central1-a:${input.instanceName}`,
          instanceName: input.instanceName,
          sshHost: null,
          status: 'bootstrapping',
        }
      },
      async status() {
        return 'ready'
      },
      async release() {},
    }
    const jwtSecret = 'sandbox-runner-e2e-test-secret-32-bytes!'
    const runnerService = new SandboxRunnerService({ db, provider, jwtSecret })

    // Act 1 — dispatch a remote flow which wakes a fresh sandbox
    const dispatched = await runnerService.dispatch(ownerSession, {
      orgSlug: 'acme-sandboxes',
      workspaceKey: 'DIFFLAB',
      flowName: 'autospec',
      executionTarget: 'remote',
    })
    const persistedSandbox = await db.sandboxes.findOrgSandbox(orgId)
    expect(persistedSandbox).not.toBeNull()
    expect(dispatched.job.targetSandboxId).toBeNull()
    expect(capturedToken.length).toBeGreaterThan(20)

    // Act 2 — remote runner registers using the minted JWT sandboxId and claims the queued job
    const [, payloadB64] = capturedToken.split('.')
    const claims = JSON.parse(Buffer.from(payloadB64!, 'base64url').toString('utf8')) as {
      sandboxId: string
    }
    expect(claims.sandboxId).toBe(persistedSandbox!.id)

    const remoteSession: AuthenticatedSession = {
      userId: null,
      organizationId: orgId,
      via: 'bearer',
      runnerScope: {
        scope: 'sandbox_runner',
        organizationId: orgId,
        sandboxId: claims.sandboxId,
        userId: null,
      },
    }
    const registered = await runnerService.registerRunner(remoteSession, {
      environment: 'remote',
      runnerKey: `remote:${claims.sandboxId}:${persistedSandbox!.instanceName}`,
      displayName: `${persistedSandbox!.instanceName} (remote)`,
      sandboxId: claims.sandboxId,
      muxBackend: 'tmux',
      maxConcurrency: 4,
    })
    const claimed = await runnerService.claimNextJob(remoteSession, registered.runner.id)
    const overview = await runnerService.getOverview(ownerSession, 'acme-sandboxes')

    // Assert — single merged ready sandbox card and claimed job
    expect(claimed?.job.id).toBe(dispatched.job.id)
    const matchingCards = overview.activeSandboxes.filter((s) =>
      s.displayName.startsWith(persistedSandbox!.instanceName),
    )
    expect(matchingCards).toHaveLength(1)
    expect(matchingCards[0]?.status).toBe('ready')
    expect(matchingCards[0]?.runnerId).toBe(registered.runner.id)

    // Clean up remote runner so subsequent tests stay isolated
    await runnerService.disconnectRunner(remoteSession, registered.runner.id)
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close()
  await server?.stop()
  await pglite?.close()
})
