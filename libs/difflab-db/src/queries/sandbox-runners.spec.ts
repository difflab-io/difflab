import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, type DatabaseConfig } from '../index.js'

// Setup -----------------------------------------------------------------------
let tempDir: string
let sqliteDb: DifflabDb
let pgDb: DifflabDb
let pglite: PGlite
let pgServer: PGLiteSocketServer
let orgAId = ''
let orgBId = ''
let userAId = ''

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'difflab-db-runners-'))
  const sqliteConfig: DatabaseConfig = {
    dialect: 'sqlite',
    path: join(tempDir, 'local.sqlite'),
  }
  await DifflabDb.migrate(sqliteConfig)
  sqliteDb = await DifflabDb.fromConfig(sqliteConfig)

  pglite = new PGlite()
  await pglite.waitReady
  pgServer = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1', maxConnections: 15 })
  await pgServer.start()
  const pgConfig: DatabaseConfig = {
    dialect: 'postgres',
    connectionString: `postgres://postgres@${pgServer.getServerConn()}/postgres`,
  }
  await DifflabDb.migrate(pgConfig)
  pgDb = await DifflabDb.fromConfig(pgConfig)

  const user = await pgDb.users.createUser({
    id: 'user-rls-a',
    email: 'rls-a@example.com',
    displayName: 'RLS Alice',
  })
  userAId = user.id

  const orgA = await pgDb.organizations.createOrganization({
    slug: 'org-runner-a',
    name: 'Org Runner A',
    ownerUserId: userAId,
  })
  orgAId = orgA.organization.id

  const orgB = await pgDb.organizations.createOrganization({
    slug: 'org-runner-b',
    name: 'Org Runner B',
    ownerUserId: userAId,
  })
  orgBId = orgB.organization.id
})

// Tests -----------------------------------------------------------------------
describe('given SQLite and PostgreSQL databases with runner, dispatch, and webhook tables', () => {
  it('when two runners race to claim one queued job simultaneously on SQLite, then only one runner receives a leaseToken', async () => {
    // Arrange
    const runner1 = await sqliteDb.sandboxRunners.registerRunner({
      organizationId: 'local',
      userId: 'local',
      environment: 'local',
      runnerKey: 'laptop-1',
      displayName: 'Laptop 1',
      muxBackend: 'herdr',
      maxConcurrency: 2,
    })
    const runner2 = await sqliteDb.sandboxRunners.registerRunner({
      organizationId: 'local',
      userId: 'local',
      environment: 'local',
      runnerKey: 'laptop-2',
      displayName: 'Laptop 2',
      muxBackend: 'tmux',
      maxConcurrency: 2,
    })
    await sqliteDb.sandboxRunners.enqueueJob({
      organizationId: 'local',
      workspaceKey: 'DIFFLAB',
      targetUserId: 'local',
      requestedByUserId: 'local',
      flowName: 'autoreview',
      sourceKind: 'cli',
      executionTarget: 'local',
      assignedTarget: 'local',
    })

    // Act
    const [claim1, claim2] = await Promise.all([
      sqliteDb.sandboxRunners.claimNextJob({ runnerId: runner1.id }),
      sqliteDb.sandboxRunners.claimNextJob({ runnerId: runner2.id }),
    ])

    // Assert
    const winners = [claim1, claim2].filter((entry) => entry !== null)
    expect(winners).toHaveLength(1)
    expect(winners[0]!.leaseToken.length).toBeGreaterThan(10)
    expect(winners[0]!.job.status).toBe('claimed')
  })

  it('when two runners race to claim one queued job simultaneously on PostgreSQL, then only one runner receives a leaseToken', async () => {
    // Arrange
    const runner1 = await pgDb.sandboxRunners.registerRunner({
      organizationId: orgAId,
      environment: 'remote',
      runnerKey: 'remote-race-1',
      displayName: 'Remote 1',
      muxBackend: 'herdr',
      maxConcurrency: 2,
    })
    const runner2 = await pgDb.sandboxRunners.registerRunner({
      organizationId: orgAId,
      environment: 'remote',
      runnerKey: 'remote-race-2',
      displayName: 'Remote 2',
      muxBackend: 'herdr',
      maxConcurrency: 2,
    })
    await pgDb.sandboxRunners.enqueueJob({
      organizationId: orgAId,
      workspaceKey: 'DIFFLAB',
      targetUserId: userAId,
      requestedByUserId: userAId,
      flowName: 'autoaddress',
      sourceKind: 'webhook',
      executionTarget: 'remote',
      assignedTarget: 'remote',
    })

    // Act
    const [claim1, claim2] = await Promise.all([
      pgDb.sandboxRunners.claimNextJob({ runnerId: runner1.id }),
      pgDb.sandboxRunners.claimNextJob({ runnerId: runner2.id }),
    ])

    // Assert
    const winners = [claim1, claim2].filter((entry) => entry !== null)
    expect(winners).toHaveLength(1)
    expect(winners[0]!.leaseToken.length).toBeGreaterThan(10)
    expect(winners[0]!.job.status).toBe('claimed')
  })

  it('when running on PostgreSQL, then RLS blocks cross-organization reads and claims across runner, job, policy, and webhook tables', async () => {
    // Arrange
    await pgDb.sandboxRunners.upsertPolicy({
      organizationId: orgAId,
      miseToml: '[tools]\nnode = "22"\n',
      localInterruptionPolicy: 'mark-interrupted',
    })
    await pgDb.sandboxRunners.upsertPolicy({
      organizationId: orgBId,
      miseToml: '[tools]\nbun = "1.4.2"\n',
      localInterruptionPolicy: 'failover-remote',
    })
    await pgDb.sandboxRunners.registerRunner({
      organizationId: orgBId,
      userId: userAId,
      environment: 'local',
      runnerKey: 'org-b-laptop',
      displayName: 'Org B Laptop',
      muxBackend: 'herdr',
      maxConcurrency: 2,
    })
    await pgDb.sandboxRunners.enqueueJob({
      organizationId: orgBId,
      workspaceKey: 'DIFFLAB',
      targetUserId: userAId,
      requestedByUserId: userAId,
      flowName: 'autospec',
      sourceKind: 'cli',
      executionTarget: 'local',
      assignedTarget: 'local',
    })
    const integA = await pgDb.webhooks.createIntegration({
      organizationId: orgAId,
      provider: 'github',
    })
    const integB = await pgDb.webhooks.createIntegration({
      organizationId: orgBId,
      provider: 'linear',
    })
    await pgDb.webhooks.createTriggerRule({
      integrationId: integB.id,
      organizationId: orgBId,
      workspaceKey: 'DIFFLAB',
      eventType: 'linear.issue.create',
      flowName: 'autospec',
    })
    await pgDb.webhooks.insertDeliveryIfNew({
      organizationId: orgBId,
      integrationId: integB.id,
      provider: 'linear',
      deliveryKey: 'del-org-b-1',
      eventType: 'linear.issue.create',
    })
    await pgDb.webhooks.insertDeliveryIfNew({
      organizationId: orgAId,
      integrationId: integA.id,
      provider: 'github',
      deliveryKey: 'del-org-a-1',
      eventType: 'github.ping',
    })

    // Act: query as a non-superuser role scoped strictly to orgAId
    await pglite.exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'difflab_rls_user') THEN
          CREATE ROLE difflab_rls_user NOSUPERUSER NOBYPASSRLS;
        END IF;
      END $$;
      GRANT SELECT, INSERT, UPDATE, DELETE ON
        sandbox_runners, flow_dispatch_jobs, sandbox_policies,
        webhook_integrations, webhook_trigger_rules, webhook_deliveries
      TO difflab_rls_user;
    `)

    const results = await pglite.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE difflab_rls_user`)
      await tx.query(`SELECT set_config('difflab.organization_id', $1, true)`, [orgAId])
      const runners = await tx.query<{ organization_id: string }>(
        `SELECT organization_id FROM sandbox_runners`,
      )
      const jobs = await tx.query<{ organization_id: string }>(
        `SELECT organization_id FROM flow_dispatch_jobs`,
      )
      const policies = await tx.query<{ organization_id: string }>(
        `SELECT organization_id FROM sandbox_policies`,
      )
      const integrations = await tx.query<{ organization_id: string }>(
        `SELECT organization_id FROM webhook_integrations`,
      )
      const rules = await tx.query<{ organization_id: string }>(
        `SELECT organization_id FROM webhook_trigger_rules`,
      )
      const deliveries = await tx.query<{ organization_id: string }>(
        `SELECT organization_id FROM webhook_deliveries`,
      )
      return { runners, jobs, policies, integrations, rules, deliveries }
    })

    // Assert
    for (const table of Object.values(results)) {
      for (const row of table.rows) {
        expect(row.organization_id).toBe(orgAId)
      }
    }
    expect(results.runners.rows.length).toBeGreaterThan(0)
    expect(results.jobs.rows.length).toBeGreaterThan(0)
    expect(results.policies.rows).toHaveLength(1)
    expect(results.integrations.rows).toHaveLength(1)
    expect(results.rules.rows).toHaveLength(0)
    expect(results.deliveries.rows).toHaveLength(1)
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await sqliteDb?.close()
  await pgDb?.close()
  await pgServer?.stop()
  await pglite?.close()
  await rm(tempDir, { recursive: true, force: true })
})
