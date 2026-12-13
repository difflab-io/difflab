import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, type DatabaseConfig } from 'difflab-db'
import type { AuthenticatedSession } from '../../../auth/index.js'
import { matchDeterministicDefectLink, routeDefectEvent } from './defect-router.js'
import { MetricsForbiddenError, MetricsNotFoundError, MetricsService } from './service.js'

// Setup -----------------------------------------------------------------------
let db: DifflabDb
let pglite: PGlite
let server: PGLiteSocketServer
let service: MetricsService

let orgId = ''
let workspaceId = ''
let gitRemoteId = ''
let adminId = ''
let aliceId = ''
let bobId = ''

let adminSession: AuthenticatedSession
let aliceSession: AuthenticatedSession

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
  service = new MetricsService({ db })

  const admin = await db.users.createUser({
    id: 'usr-svc-admin',
    email: 'admin@svc.test',
    displayName: 'Admin',
  })
  const alice = await db.users.createUser({
    id: 'usr-svc-alice',
    email: 'alice@svc.test',
    displayName: 'Alice',
  })
  const bob = await db.users.createUser({
    id: 'usr-svc-bob',
    email: 'bob@svc.test',
    displayName: 'Bob',
  })
  adminId = admin.id
  aliceId = alice.id
  bobId = bob.id

  const org = await db.organizations.createOrganization({
    slug: 'svc-metrics',
    name: 'Svc Metrics',
    ownerUserId: adminId,
  })
  orgId = org.organization.id
  await db.organizations.upsertMember({ organizationId: orgId, userId: aliceId, role: 'member' })
  await db.organizations.upsertMember({ organizationId: orgId, userId: bobId, role: 'member' })

  const ws = await db.workspaces.createWorkspace(
    'CORE',
    'Core Platform',
    ['https://github.com/acme/web'],
    { organizationId: orgId, userId: adminId },
  )
  workspaceId = ws.id
  gitRemoteId = ws.gitRemotes[0]!.id

  adminSession = {
    via: 'session',
    userId: adminId,
    organizationId: orgId,
    email: admin.email,
    name: admin.displayName,
  }
  aliceSession = {
    via: 'session',
    userId: aliceId,
    organizationId: orgId,
    email: alice.email,
    name: alice.displayName,
  }

  await db.metrics.recordFlowRuns(orgId, [
    {
      id: '11111111-1111-4111-8111-111111111111',
      workspaceId,
      workspaceKey: 'CORE',
      gitRemoteId,
      repoSlug: 'github.com--acme--web',
      executorType: 'bot',
      executorId: `bot_${orgId}`,
      attributedUserId: aliceId,
      humanContribution: 'co_authored',
      flowName: 'autospec',
      status: 'succeeded',
      executionEnvironment: 'remote_sandbox',
      triggerSource: 'webhook',
      durationMs: 180_000,
      tokensInput: 20_000,
      tokensOutput: 4_000,
      costUsdMicros: 800_000,
      metricsJson: { executed: true },
      startedAt: '2026-06-10T10:00:00.000Z',
      endedAt: '2026-06-10T10:03:00.000Z',
    },
  ])

  await db.metrics.recordMergedPr(orgId, {
    workspaceId,
    gitRemoteId,
    authorUserId: aliceId,
    executorType: 'bot',
    linesAdded: 300,
    linesDeleted: 100,
    reviewCycles: 2,
    hadAutorun: true,
    autoMerged: true,
    mergedAt: '2026-06-10T12:00:00.000Z',
  })
})

// Tests -----------------------------------------------------------------------
describe('given MetricsService with seeded org, workspace, repo, and user rollups', () => {
  it('when querying at org scope, then totals, rates, and derived labor saved match', async () => {
    const res = await service.queryMetrics(adminSession, {
      granularity: 'month',
      from: '2026-06-01',
      to: '2026-06-30',
    })
    expect(res.totals.runs).toBe(1)
    expect(res.totals.prsMerged).toBe(1)
    expect(res.autorunRate).toBe(1)
    expect(res.avgReviewCycles).toBe(2)
    expect(res.laborSaved.hours).toBeGreaterThan(0)
    expect(res.laborSaved.usd).toBe(Math.round(res.laborSaved.hours * 100 * 100) / 100)
  })

  it('when overriding hourlyRateUsd, then derived USD updates without mutating flow_runs', async () => {
    const res = await service.queryMetrics(adminSession, {
      granularity: 'month',
      from: '2026-06-01',
      to: '2026-06-30',
      hourlyRateUsd: 200,
    })
    expect(res.laborSaved.usd).toBe(Math.round(res.laborSaved.hours * 200 * 100) / 100)
  })

  it('when exporting CSV, then CSV columns match the scoped JSON buckets', async () => {
    const res = await service.queryMetrics(adminSession, {
      granularity: 'month',
      from: '2026-06-01',
      to: '2026-06-30',
    })
    const csv = service.formatCsv(res)
    expect(csv).toContain('bucket_start,runs,succeeded,failed,prs_merged')
    expect(csv).toContain('2026-06-01,1,1,0,1,1,300,100')
  })

  it('when a non-admin attempts attribution override, then it throws MetricsForbiddenError', async () => {
    await expect(
      service.overrideAttribution(aliceSession, '11111111-1111-4111-8111-111111111111', {
        attributedUserId: bobId,
        reason: 'unauthorized attempt',
      }),
    ).rejects.toThrow(MetricsForbiddenError)
  })

  it('when an org admin overrides attribution to Bob, then buckets shift atomically', async () => {
    const updated = await service.overrideAttribution(
      adminSession,
      '11111111-1111-4111-8111-111111111111',
      {
        attributedUserId: bobId,
        humanContribution: 'human_led',
        reason: 'Bob led implementation',
      },
    )
    expect(updated.attributedUserId).toBe(bobId)

    const bobRes = await service.queryMetrics(adminSession, {
      userId: bobId,
      granularity: 'month',
      from: '2026-06-01',
      to: '2026-06-30',
    })
    expect(bobRes.totals.runs).toBe(1)
  })
})

describe('given hybrid defect routing (deterministic link check + autoblame fallback)', () => {
  it('when a revert commit trailer is present, then deterministic link check matches with zero LLM cost', () => {
    const match = matchDeterministicDefectLink({
      title: 'Revert "feat: add flow metrics"',
      commitMessage: 'This reverts commit 7564003efcc9303778a98a0b59592cf4a1fee7b1.',
    })
    expect(match).toEqual({
      matched: true,
      method: 'revert_trailer',
      reference: '7564003efcc9303778a98a0b59592cf4a1fee7b1',
    })
  })

  it('when no explicit link exists, then routeDefectEvent increments bugsTracked and dispatches autoblame', async () => {
    let dispatched = false
    const result = await routeDefectEvent(
      db.metrics,
      {
        organizationId: orgId,
        workspaceId,
        gitRemoteId,
        title: 'Checkout crashes on Safari 18',
        body: 'Repro steps attached.',
        reportedAt: '2026-06-15T08:00:00.000Z',
      },
      {
        dispatchAutoblame: async () => {
          dispatched = true
        },
      },
    )
    expect(result.routed).toBe('autoblame_fallback')
    expect(dispatched).toBe(true)

    const res = await service.queryMetrics(adminSession, {
      granularity: 'month',
      from: '2026-06-01',
      to: '2026-06-30',
    })
    expect(res.totals.bugsTracked).toBe(1)
  })

  it('when repoFilter does not match any remote on the workspace, then queryMetrics throws MetricsNotFoundError', async () => {
    await expect(
      service.queryMetrics(adminSession, {
        workspaceKey: 'CORE',
        repoFilter: 'nonexistent/repo',
        granularity: 'month',
        from: '2026-06-01',
        to: '2026-06-30',
      }),
    ).rejects.toBeInstanceOf(MetricsNotFoundError)
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close()
  await server?.stop()
  await pglite?.close()
})
