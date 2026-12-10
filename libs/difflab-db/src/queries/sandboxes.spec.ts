import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  DifflabDb,
  type DatabaseConfig,
  type Sandbox,
  type SandboxSession,
  type User,
  type WorkstationConfig,
} from '../index.js'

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
  describe('when saving org mise.toml and fnox.toml', () => {
    const fnox = '[secrets]\nOPENROUTER_API_KEY = { provider = "gcp-sm" }\n'
    let first: WorkstationConfig
    let second: WorkstationConfig
    let otherOrgConfig: WorkstationConfig | null

    beforeAll(async () => {
      first = await db.sandboxes.upsertWorkstationConfig({
        organizationId: orgAId,
        miseToml: '[tools]\nagy = "latest"\n',
        fnoxToml: fnox,
        updatedByUserId: userAId,
      })
      second = await db.sandboxes.upsertWorkstationConfig({
        organizationId: orgAId,
        miseToml: '[tools]\nagy = "latest"\nnode = "22"\n',
        fnoxToml: fnox,
        updatedByUserId: userAId,
      })
      otherOrgConfig = await db.sandboxes.getWorkstationConfig(orgBId)
    })

    it('then it updates the existing workstation config in place with a new sha256', () => {
      expect(second.id).toBe(first.id)
      expect(second.sha256).not.toBe(first.sha256)
      expect(second.fnoxToml).toBe(fnox)
    })

    it('then another organization sees no config from org A', () => {
      expect(otherOrgConfig).toBeNull()
    })
  })

  describe('when acquiring a persistent user sandbox with multiple mux sessions', () => {
    let sandbox: Sandbox
    let reused: Sandbox
    let s1: SandboxSession
    let s2: SandboxSession
    let sessions: SandboxSession[]
    let user: User | null

    beforeAll(async () => {
      sandbox = await db.sandboxes.upsertSandbox({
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
      reused = await db.sandboxes.upsertSandbox({
        organizationId: orgAId,
        userId: userAId,
        providerKind: 'webhook',
        externalId: 'gce-vm-001',
        instanceName: 'difflab-alice-org-sandbox-a',
        status: 'ready',
        sshHost: '34.120.0.10',
        hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
      })
      s1 = await db.sandboxes.createSandboxSession({
        sandboxId: sandbox.id,
        organizationId: orgAId,
        workspaceId: workspaceAId,
        userId: userAId,
        muxBackend: 'herdr',
        muxSessionName: 'flow-261207-tic-tac-toe',
        flowRunId: '261207-tic-tac-toe',
      })
      s2 = await db.sandboxes.createSandboxSession({
        sandboxId: sandbox.id,
        organizationId: orgAId,
        workspaceId: workspaceAId,
        userId: userAId,
        muxBackend: 'tmux',
        muxSessionName: 'flow-261207-review',
      })
      await db.sandboxes.endSandboxSession(s1.id)
      await db.sandboxes.setUserPreferredMuxBackend(userAId, 'tmux')
      sessions = await db.sandboxes.listSandboxSessions(sandbox.id)
      user = await db.users.getUserById(userAId)
    })

    it('then re-acquiring reuses the same persistent sandbox record', () => {
      expect(reused.id).toBe(sandbox.id)
    })

    it('then one sandbox tracks both ended and active mux sessions', () => {
      expect(sessions).toHaveLength(2)
      expect(sessions.find((s) => s.id === s1.id)?.status).toBe('ended')
      expect(sessions.find((s) => s.id === s2.id)?.status).toBe('active')
    })

    it('then the user preferred mux backend persists', () => {
      expect(user?.preferredMuxBackend).toBe('tmux')
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close()
  await server?.stop()
  await pglite?.close()
})
