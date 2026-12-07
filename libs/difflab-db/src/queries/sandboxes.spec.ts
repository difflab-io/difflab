import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, type DatabaseConfig } from '../index.js'

// Setup -----------------------------------------------------------------------
let db: DifflabDb
let pglite: PGlite
let server: PGLiteSocketServer
let orgAId = ''
let orgBId = ''
let userAId = ''
let workspaceAId = ''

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

  const user = await db.users.createUser({
    id: 'user-sandbox-a',
    email: 'alice@example.com',
    displayName: 'Alice',
  })
  userAId = user.id

  const orgA = await db.organizations.createOrganization({
    slug: 'org-sandbox-a',
    name: 'Org Sandbox A',
    ownerUserId: userAId,
  })
  orgAId = orgA.organization.id

  const orgB = await db.organizations.createOrganization({
    slug: 'org-sandbox-b',
    name: 'Org Sandbox B',
    ownerUserId: userAId,
  })
  orgBId = orgB.organization.id

  const wsA = await db.workspaces.createWorkspace('SNDBX', 'Sandbox Workspace', [], {
    organizationId: orgAId,
    userId: userAId,
  })
  workspaceAId = wsA.id
})

// Tests -----------------------------------------------------------------------
describe('given workstation_configs, sandboxes, and sandbox_sessions on PostgreSQL', () => {
  it('when saving org mise.toml and fnox.toml, then sha256 updates and org B sees no org A config', async () => {
    // Arrange
    const miseV1 = '[tools]\nagy = "latest"\n'
    const miseV2 = '[tools]\nagy = "latest"\nnode = "22"\n'
    const fnox = '[secrets]\nOPENROUTER_API_KEY = { provider = "gcp-sm" }\n'

    // Act
    const first = await db.sandboxes.upsertWorkstationConfig({
      organizationId: orgAId,
      miseToml: miseV1,
      fnoxToml: fnox,
      updatedByUserId: userAId,
    })
    const second = await db.sandboxes.upsertWorkstationConfig({
      organizationId: orgAId,
      miseToml: miseV2,
      fnoxToml: fnox,
      updatedByUserId: userAId,
    })
    const otherOrgConfig = await db.sandboxes.getWorkstationConfig(orgBId)

    // Assert
    expect(second.id).toBe(first.id)
    expect(second.sha256).not.toBe(first.sha256)
    expect(second.fnoxToml).toBe(fnox)
    expect(otherOrgConfig).toBeNull()
  })

  it('when acquiring a persistent user sandbox, then one sandbox maps to multiple mux sessions and user mux preference persists', async () => {
    // Arrange & Act
    const sandbox = await db.sandboxes.upsertSandbox({
      organizationId: orgAId,
      userId: userAId,
      providerKind: 'webhook',
      externalId: 'gce-vm-001',
      instanceName: 'difflab-alice-org-sandbox-a',
      status: 'ready',
      sshHost: '34.120.0.10',
      sshPort: 22,
      sshUser: 'openbase',
      hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
    })
    const reused = await db.sandboxes.upsertSandbox({
      organizationId: orgAId,
      userId: userAId,
      providerKind: 'webhook',
      externalId: 'gce-vm-001',
      instanceName: 'difflab-alice-org-sandbox-a',
      status: 'ready',
      sshHost: '34.120.0.10',
      hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
    })
    const s1 = await db.sandboxes.createSandboxSession({
      sandboxId: sandbox.id,
      organizationId: orgAId,
      workspaceId: workspaceAId,
      userId: userAId,
      muxBackend: 'herdr',
      muxSessionName: 'flow-261207-tic-tac-toe',
      flowRunId: '261207-tic-tac-toe',
    })
    const s2 = await db.sandboxes.createSandboxSession({
      sandboxId: sandbox.id,
      organizationId: orgAId,
      workspaceId: workspaceAId,
      userId: userAId,
      muxBackend: 'tmux',
      muxSessionName: 'flow-261207-review',
    })
    await db.sandboxes.endSandboxSession(s1.id)
    await db.sandboxes.setUserPreferredMuxBackend(userAId, 'tmux')
    const sessions = await db.sandboxes.listSandboxSessions(sandbox.id)
    const user = await db.users.getUserById(userAId)

    // Assert
    expect(reused.id).toBe(sandbox.id)
    expect(sessions).toHaveLength(2)
    expect(sessions.find((s) => s.id === s1.id)?.status).toBe('ended')
    expect(sessions.find((s) => s.id === s2.id)?.status).toBe('active')
    expect(user?.preferredMuxBackend).toBe('tmux')
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close()
  await server?.stop()
  await pglite?.close()
})
