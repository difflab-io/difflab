import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  AttributionModel,
  deterministicOrgFlowRunId,
  DifflabDb,
  type DatabaseConfig,
  type FlowRunInput,
} from '../index.js'

// Setup -----------------------------------------------------------------------
let pgDb: DifflabDb
let sqliteDb: DifflabDb
let pglite: PGlite
let server: PGLiteSocketServer
let tempDir = ''

let orgId = ''
let workspaceId = ''
let gitRemoteId = ''
let aliceId = ''
let bobId = ''
let adminId = ''

beforeAll(async () => {
  pglite = new PGlite()
  await pglite.waitReady
  server = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1', maxConnections: 15 })
  await server.start()

  const pgConfig: DatabaseConfig = {
    dialect: 'postgres',
    connectionString: `postgres://postgres@${server.getServerConn()}/postgres`,
  }
  await DifflabDb.migrate(pgConfig)
  pgDb = await DifflabDb.fromConfig(pgConfig)

  const alice = await pgDb.users.createUser({
    id: 'usr-metrics-alice',
    email: 'alice@acme.test',
    displayName: 'Alice Chen',
  })
  const bob = await pgDb.users.createUser({
    id: 'usr-metrics-bob',
    email: 'bob@acme.test',
    displayName: 'Bob Patel',
  })
  const admin = await pgDb.users.createUser({
    id: 'usr-metrics-admin',
    email: 'admin@acme.test',
    displayName: 'Org Admin',
  })
  aliceId = alice.id
  bobId = bob.id
  adminId = admin.id

  const org = await pgDb.organizations.createOrganization({
    slug: 'acme-metrics',
    name: 'Acme Metrics',
    ownerUserId: adminId,
  })
  orgId = org.organization.id
  await pgDb.organizations.upsertMember({ organizationId: orgId, userId: aliceId, role: 'member' })
  await pgDb.organizations.upsertMember({ organizationId: orgId, userId: bobId, role: 'member' })

  const ws = await pgDb.workspaces.createWorkspace(
    'CORE',
    'Core Platform',
    ['https://github.com/acme/difflab-web'],
    { organizationId: orgId, userId: adminId },
  )
  workspaceId = ws.id
  gitRemoteId = ws.gitRemotes[0]!.id

  tempDir = await mkdtemp(join(tmpdir(), 'difflab-metrics-sqlite-'))
  const sqliteConfig: DatabaseConfig = {
    dialect: 'sqlite',
    path: join(tempDir, 'local.sqlite'),
  }
  await DifflabDb.migrate(sqliteConfig)
  sqliteDb = await DifflabDb.fromConfig(sqliteConfig)
})

// Tests -----------------------------------------------------------------------
describe('given PostgresMetricsStore with deterministic write-time buckets', () => {
  describe('when a flow_run is recorded twice with the same UUID', () => {
    const runId = '00000000-0000-4000-8000-000000000001'
    let firstResult: { acceptedIds: string[] }
    let secondResult: { acceptedIds: string[] }

    beforeAll(async () => {
      const payload = makeFlowRun({
        id: runId,
        flowName: 'autospec',
        startedAt: '2026-03-11T10:00:00.000Z',
        endedAt: '2026-03-11T10:04:00.000Z',
        durationMs: 240_000,
        tokensInput: 10_000,
        tokensOutput: 2_000,
        costUsdMicros: 500_000,
        metricsJson: { executed: true, findingsCount: 3, skipped: false, planRef: 'PLAN.md' },
      })
      firstResult = await pgDb.metrics.recordFlowRuns(orgId, [payload])
      secondResult = await pgDb.metrics.recordFlowRuns(orgId, [payload])
    })

    it('then both calls acknowledge the UUID idempotently', () => {
      expect(firstResult.acceptedIds).toEqual([runId])
      expect(secondResult.acceptedIds).toEqual([runId])
    })

    it('then the weekly bucket counter increments only once', async () => {
      const res = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'week',
        from: '2026-03-01',
        to: '2026-03-31',
      })
      expect(res.totals.runs).toBe(1)
      expect(res.totals.costUsdMicros).toBe(500_000)
    })

    it('then the monthly bucket counter increments only once', async () => {
      const res = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-03-01',
        to: '2026-03-31',
      })
      expect(res.buckets).toHaveLength(1)
      expect(res.buckets[0]?.bucketStart).toBe('2026-03-01')
      expect(res.buckets[0]?.counters.runs).toBe(1)
    })

    it('then number keys sum into counters_json.custom', async () => {
      const res = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-03-01',
        to: '2026-03-31',
        flowName: 'autospec',
      })
      expect(res.totals.custom.findingsCount).toBe(3)
    })

    it('then true boolean keys increment counters_json.custom by 1', async () => {
      const res = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-03-01',
        to: '2026-03-31',
        flowName: 'autospec',
      })
      expect(res.totals.custom.executed).toBe(1)
    })

    it('then false boolean keys and string keys stay out of counters_json.custom', async () => {
      const res = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-03-01',
        to: '2026-03-31',
        flowName: 'autospec',
      })
      expect(res.totals.custom.skipped).toBeUndefined()
      expect(res.totals.custom.planRef).toBeUndefined()
    })
  })

  describe('when a defect is attributed to an earlier week and month and then dismissed', () => {
    it('then defects_caused increments by 1 on the originating week and month buckets', async () => {
      await pgDb.metrics.applyDefectDelta(orgId, {
        workspaceId,
        gitRemoteId,
        userId: aliceId,
        executorType: 'bot',
        flowName: 'autospec',
        originatedAt: '2026-03-11T10:04:00.000Z',
        delta: 1,
      })

      const week = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'week',
        from: '2026-03-01',
        to: '2026-03-31',
        flowName: 'autospec',
      })
      const month = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-03-01',
        to: '2026-03-31',
        flowName: 'autospec',
      })
      expect(week.totals.defectsCaused).toBe(1)
      expect(month.totals.defectsCaused).toBe(1)
    })

    it('then dismissing applies a matching -1 decrement on those historical buckets', async () => {
      await pgDb.metrics.applyDefectDelta(orgId, {
        workspaceId,
        gitRemoteId,
        userId: aliceId,
        executorType: 'bot',
        flowName: 'autospec',
        originatedAt: '2026-03-11T10:04:00.000Z',
        delta: -1,
      })

      const month = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-03-01',
        to: '2026-03-31',
        flowName: 'autospec',
      })
      expect(month.totals.defectsCaused).toBe(0)
    })
  })

  describe('when an org admin overrides attributed_user_id from Alice to Bob', () => {
    const overrideRunId = '00000000-0000-4000-8000-000000000002'

    beforeAll(async () => {
      await pgDb.metrics.recordFlowRuns(orgId, [
        makeFlowRun({
          id: overrideRunId,
          flowName: 'autoreview',
          startedAt: '2026-04-05T12:00:00.000Z',
          endedAt: '2026-04-05T12:02:00.000Z',
          durationMs: 120_000,
          attributedUserId: aliceId,
          humanContribution: 'co_authored',
          attributionJson: {
            contributors: [{ type: 'human', userId: aliceId, roles: ['review'], share: 0.5 }],
            evidence: ['plan:PLAN.md'],
          },
        }),
      ])

      await pgDb.metrics.overrideAttribution(orgId, overrideRunId, {
        attributedUserId: bobId,
        humanContribution: 'human_led',
        reason: 'Bob wrote the plan and review notes',
        overriddenByUserId: adminId,
      })
    })

    it('then original attribution and override audit persist in attribution_json', async () => {
      const run = await pgDb.metrics.getFlowRunById(orgId, overrideRunId)
      const payload = AttributionModel.parseJson(run?.attributionJson)
      expect(run?.attributedUserId).toBe(bobId)
      expect(run?.humanContribution).toBe('human_led')
      expect(payload?.evidence).toEqual(['plan:PLAN.md'])
      expect(payload?.override?.previousAttributedUserId).toBe(aliceId)
      expect(payload?.override?.overriddenByUserId).toBe(adminId)
    })

    it('then Alice bucket decrements by 1 and Bob bucket increments by 1', async () => {
      const aliceRes = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        userId: aliceId,
        granularity: 'month',
        from: '2026-04-01',
        to: '2026-04-30',
      })
      const bobRes = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        userId: bobId,
        granularity: 'month',
        from: '2026-04-01',
        to: '2026-04-30',
      })
      expect(aliceRes.totals.runs).toBe(0)
      expect(bobRes.totals.runs).toBe(1)
    })
  })

  describe('when querying year granularity across multiple months', () => {
    it('then it sums the monthly rows into one yearly bucket', async () => {
      const res = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'year',
        from: '2026-01-01',
        to: '2026-12-31',
      })
      expect(res.buckets).toHaveLength(1)
      expect(res.buckets[0]?.bucketStart).toBe('2026-01-01')
      expect(res.totals.runs).toBe(2)
    })
  })

  describe('given attribution queries on cloud PostgreSQL', () => {
    it('then ensureDefaultBot returns the difflab-io bot principal for the org', async () => {
      const bot = await pgDb.attribution.ensureDefaultBot(orgId)
      expect(bot.slug).toBe('difflab-io')
      expect(bot.organizationId).toBe(orgId)
    })

    it('then resolveExternalAuthor matches verified org-member email and auto-links identity', async () => {
      const resolved = await pgDb.attribution.resolveExternalAuthor({
        organizationId: orgId,
        provider: 'github',
        externalUserId: 'gh-999',
        externalHandle: 'alice-gh',
        verifiedEmail: 'alice@acme.test',
      })
      expect(resolved.userId).toBe(aliceId)
      expect(resolved.externalAuthorRef).toBe('github:alice-gh')
    })

    it('then resolveExternalAuthor leaves userId null for unmapped external handle', async () => {
      const resolved = await pgDb.attribution.resolveExternalAuthor({
        organizationId: orgId,
        provider: 'github',
        externalUserId: 'gh-unknown',
        externalHandle: 'stranger',
      })
      expect(resolved.userId).toBeNull()
      expect(resolved.externalAuthorRef).toBe('github:stranger')
    })
  })

  describe('when two organizations sync flow runs with identical deterministic IDs', () => {
    const sharedRunId = '00000000-0000-5000-8000-000000000463'
    let secondOrgId = ''
    let secondWorkspaceId = ''
    let secondRemoteId = ''
    let orgAResult: { acceptedIds: string[] }
    let orgBResult: { acceptedIds: string[] }
    let orgBResyncResult: { acceptedIds: string[] }

    beforeAll(async () => {
      const secondOrg = await pgDb.organizations.createOrganization({
        slug: 'beta-metrics',
        name: 'Beta Metrics',
        ownerUserId: bobId,
      })
      secondOrgId = secondOrg.organization.id
      const wsB = await pgDb.workspaces.createWorkspace(
        'CORE',
        'Core Platform',
        ['https://github.com/acme/difflab-web'],
        { organizationId: secondOrgId, userId: bobId },
      )
      secondWorkspaceId = wsB.id
      secondRemoteId = wsB.gitRemotes[0]!.id

      orgAResult = await pgDb.metrics.recordFlowRuns(orgId, [
        makeFlowRun({
          id: sharedRunId,
          flowName: 'autospec',
          startedAt: '2026-07-10T10:00:00.000Z',
          endedAt: '2026-07-10T10:05:00.000Z',
          durationMs: 300_000,
          tokensInput: 12_000,
          tokensOutput: 3_000,
          costUsdMicros: 250_000,
          modelUsage: [
            {
              harness: 'pi',
              model: 'claude-sonnet-4.6',
              tokensInput: 12_000,
              tokensOutput: 3_000,
              tokensCached: 0,
              costUsdMicros: 250_000,
              calls: 2,
            },
          ],
        }),
      ])

      const orgBRun: FlowRunInput = {
        id: sharedRunId,
        workspaceId: secondWorkspaceId,
        workspaceKey: 'CORE',
        gitRemoteId: secondRemoteId,
        repoSlug: 'github.com--acme--difflab-web',
        executorType: 'human',
        executorId: bobId,
        ownerType: 'user',
        ownerUserId: bobId,
        attributedUserId: bobId,
        flowName: 'autospec',
        status: 'succeeded',
        startedAt: '2026-07-10T10:00:00.000Z',
        endedAt: '2026-07-10T10:05:00.000Z',
        durationMs: 300_000,
        tokensInput: 8_000,
        tokensOutput: 2_000,
        costUsdMicros: 150_000,
        modelUsage: [
          {
            harness: 'pi',
            model: 'claude-sonnet-4.6',
            tokensInput: 8_000,
            tokensOutput: 2_000,
            tokensCached: 0,
            costUsdMicros: 150_000,
            calls: 1,
          },
        ],
      }
      orgBResult = await pgDb.metrics.recordFlowRuns(secondOrgId, [orgBRun])
      orgBResyncResult = await pgDb.metrics.recordFlowRuns(secondOrgId, [
        { ...orgBRun, costUsdMicros: 175_000 },
      ])
    })

    it('then both organizations receive the caller run ID in acceptedIds', () => {
      expect(orgAResult.acceptedIds).toEqual([sharedRunId])
      expect(orgBResult.acceptedIds).toEqual([sharedRunId])
      expect(orgBResyncResult.acceptedIds).toEqual([sharedRunId])
    })

    it('then the first organization keeps its original metrics untouched', async () => {
      const resA = await pgDb.metrics.queryMetrics({
        organizationId: orgId,
        granularity: 'month',
        from: '2026-07-01',
        to: '2026-07-31',
      })
      expect(resA.totals.runs).toBe(1)
      expect(resA.totals.tokensInput).toBe(12_000)
      expect(resA.totals.costUsdMicros).toBe(250_000)
      expect(resA.modelUsage).toHaveLength(1)
    })

    it('then the second organization persists its own isolated run, model usage, and idempotent re-sync updates', async () => {
      const resB = await pgDb.metrics.queryMetrics({
        organizationId: secondOrgId,
        granularity: 'month',
        from: '2026-07-01',
        to: '2026-07-31',
      })
      expect(resB.totals.runs).toBe(1)
      expect(resB.totals.tokensInput).toBe(8_000)
      expect(resB.totals.costUsdMicros).toBe(175_000)
      expect(resB.modelUsage).toHaveLength(1)
      expect(resB.recentRuns[0]?.id).not.toBe(sharedRunId)
    })

    it('then getFlowRunById and listExistingFlowRunIds resolve the org-scoped run without leaking across orgs', async () => {
      const scopedIdB = deterministicOrgFlowRunId(secondOrgId, sharedRunId)
      const fetchedB = await pgDb.metrics.getFlowRunById(secondOrgId, sharedRunId)
      expect(fetchedB?.id).toBe(scopedIdB)
      expect(fetchedB?.organizationId).toBe(secondOrgId)

      const existingB = await pgDb.metrics.listExistingFlowRunIds(secondOrgId, [
        sharedRunId,
        scopedIdB,
        '00000000-0000-5000-8000-ffffffffffff',
      ])
      expect(existingB.has(scopedIdB)).toBe(true)
      expect(existingB.has(sharedRunId)).toBe(false)
      expect(existingB.size).toBe(1)

      const existingA = await pgDb.metrics.listExistingFlowRunIds(orgId, [sharedRunId, scopedIdB])
      expect(existingA.has(sharedRunId)).toBe(true)
      expect(existingA.has(scopedIdB)).toBe(false)
      expect(existingA.size).toBe(1)
    })
  })
})

describe('given SqliteMetricsStore in local-only mode', () => {
  let localRunId = ''

  beforeAll(async () => {
    const store = sqliteDb.sqliteMetrics!
    const started = await store.startFlowRun({
      workspaceKey: 'CORE',
      repoSlug: 'github.com--acme--difflab-web',
      flowName: 'autospec',
      branchName: 'feature/metrics',
      externalIssueRef: 'DIFF-400',
      startedAt: '2026-05-02T09:00:00.000Z',
    })
    localRunId = started.flowRunId
    await store.recordPhaseEvent({
      flowRunId: localRunId,
      phaseName: 'plan',
      phaseStatus: 'completed',
      currentStep: 1,
      totalSteps: 3,
    })
    await store.attachUsage({
      flowRunId: localRunId,
      tokensInput: 4_000,
      tokensOutput: 1_000,
      costUsdMicros: 120_000,
    })
    await store.finishFlowRun({
      flowRunId: localRunId,
      status: 'succeeded',
      metricsJson: { executed: true },
      endedAt: '2026-05-02T09:03:00.000Z',
    })
  })

  it('then local queries return user-scoped totals and custom metrics', async () => {
    const res = await sqliteDb.metrics.queryMetrics({
      organizationId: 'local',
      granularity: 'month',
      from: '2026-05-01',
      to: '2026-05-31',
    })
    expect(res.totals.runs).toBe(1)
    expect(res.totals.costUsdMicros).toBe(120_000)
    expect(res.totals.custom.executed).toBe(1)
    expect(res.totals.custom.currentStep).toBe(1)
  })

  it('then unsynced runs have synced_at null until stamped by difflab sync, and mutations clear synced_at for re-sync', async () => {
    const store = sqliteDb.sqliteMetrics!
    const before = await store.listUnsyncedFlowRuns({ workspaceKey: 'CORE' })
    expect(before.map((r) => r.id)).toEqual([localRunId])

    await store.markFlowRunsSynced([localRunId])
    const after = await store.listUnsyncedFlowRuns({ workspaceKey: 'CORE' })
    expect(after).toEqual([])

    // Local usage attachment clears synced_at so the next sync drains enriched spend.
    await store.attachUsage({
      flowRunId: localRunId,
      tokensInput: 6_000,
      tokensOutput: 1_500,
      costUsdMicros: 180_000,
    })
    const afterAttach = await store.listUnsyncedFlowRuns({ workspaceKey: 'CORE' })
    expect(afterAttach.map((r) => r.id)).toEqual([localRunId])

    await store.markFlowRunsSynced([localRunId])
    expect(await store.listUnsyncedFlowRuns({ workspaceKey: 'CORE' })).toEqual([])

    // Updating a finished run via finishFlowRun also clears synced_at for re-sync.
    await store.finishFlowRun({
      flowRunId: localRunId,
      status: 'succeeded',
      externalPrRef: '#99',
      metricsJson: { prsMerged: 1, linesAdded: 42 },
      endedAt: '2026-05-02T09:04:00.000Z',
    })
    const afterFinish = await store.listUnsyncedFlowRuns({ workspaceKey: 'CORE' })
    expect(afterFinish.map((r) => r.id)).toEqual([localRunId])
  })

  it('then seeded agent, harness, and model pricing catalogs are persisted and updatable on SQLite and PostgreSQL', async () => {
    const [pgSnap, sqliteSnap] = await Promise.all([
      pgDb.catalog.getSnapshot(),
      sqliteDb.catalog.getSnapshot(),
    ])
    expect(pgSnap.agents.some((a) => a.slug === 'difflab-io')).toBe(true)
    expect(pgSnap.harnesses.some((h) => h.slug === 'claude-code')).toBe(true)
    expect(pgSnap.modelPricing.some((p) => p.family === 'claude-sonnet')).toBe(true)
    expect(sqliteSnap.harnesses.length).toBeGreaterThan(10)

    await sqliteDb.catalog.upsertHarnesses([
      {
        slug: 'custom-harness',
        displayName: 'Custom Harness',
        aliases: ['custom-cli'],
        color: '#22c55e',
        iconUrl: 'https://example.com/custom.svg',
      },
    ])
    const updated = await sqliteDb.catalog.listHarnesses()
    expect(updated.find((h) => h.slug === 'custom-harness')).toEqual({
      slug: 'custom-harness',
      displayName: 'Custom Harness',
      aliases: ['custom-cli'],
      color: '#22c55e',
      iconUrl: 'https://example.com/custom.svg',
    })
  })
})

describe('given SqliteMetricsStore attachUsage with per-model usage', () => {
  let multiRunId = ''

  beforeAll(async () => {
    const started = await sqliteDb.sqliteMetrics!.startFlowRun({
      workspaceKey: 'CORE',
      repoSlug: 'github.com--acme--difflab-web',
      flowName: 'autospec',
      startedAt: '2026-05-03T10:00:00.000Z',
    })
    multiRunId = started.flowRunId
  })

  it('when attaching rows for one harness, then flow_run_model_usage and flow_runs totals persist and re-attaching replaces only that harness', async () => {
    // Arrange
    const store = sqliteDb.sqliteMetrics!

    // Act
    await store.attachUsage({
      flowRunId: multiRunId,
      modelUsage: [
        {
          harness: 'claude-code',
          model: 'claude-sonnet-4.6',
          tokensInput: 10_000,
          tokensOutput: 2_000,
          tokensCached: 4_000,
          costUsdMicros: 61_200,
          calls: 2,
        },
      ],
    })
    await store.attachUsage({
      flowRunId: multiRunId,
      modelUsage: [
        {
          harness: 'claude-code',
          model: 'claude-sonnet-4.6',
          tokensInput: 15_000,
          tokensOutput: 3_000,
          tokensCached: 6_000,
          costUsdMicros: 91_800,
          calls: 3,
        },
      ],
    })

    // Assert
    const run = await store.getFlowRunById('local', multiRunId)
    const rows = await store.listModelUsageForRuns([multiRunId])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      harness: 'claude-code',
      model: 'claude-sonnet-4.6',
      tokensInput: 15_000,
      tokensOutput: 3_000,
      tokensCached: 6_000,
      costUsdMicros: 91_800,
      calls: 3,
    })
    expect(run?.tokensInput).toBe(15_000)
    expect(run?.tokensOutput).toBe(3_000)
    expect(run?.tokensCached).toBe(6_000)
    expect(run?.costUsdMicros).toBe(91_800)
  })

  it('when a second harness attaches to the same run, then both harnesses remain and flow_runs totals sum across both', async () => {
    // Arrange
    const store = sqliteDb.sqliteMetrics!

    // Act
    await store.attachUsage({
      flowRunId: multiRunId,
      modelUsage: [
        {
          harness: 'codex',
          model: 'gpt-5-codex',
          tokensInput: 5_000,
          tokensOutput: 1_000,
          tokensCached: 2_000,
          costUsdMicros: 20_000,
          calls: 1,
        },
      ],
    })

    // Assert
    const run = await store.getFlowRunById('local', multiRunId)
    const rows = await store.listModelUsageForRuns([multiRunId])
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => `${r.harness}:${r.model}`).sort()).toEqual([
      'claude-code:claude-sonnet-4.6',
      'codex:gpt-5-codex',
    ])
    expect(run?.tokensInput).toBe(20_000)
    expect(run?.tokensOutput).toBe(4_000)
    expect(run?.tokensCached).toBe(8_000)
    expect(run?.costUsdMicros).toBe(111_800)
  })

  it('when checking existing flow run IDs in batch, then listExistingFlowRunIds returns only stored IDs', async () => {
    const store = sqliteDb.sqliteMetrics!
    const existing = await store.listExistingFlowRunIds('local', [
      multiRunId,
      '00000000-0000-5000-8000-000000000000',
    ])
    expect([...existing]).toEqual([multiRunId])
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await pgDb?.close()
  await sqliteDb?.close()
  await server?.stop()
  await pglite?.close()
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

// Helpers ---------------------------------------------------------------------
function makeFlowRun(
  overrides: Partial<FlowRunInput> & { id: string; flowName: string; startedAt: string },
): FlowRunInput {
  return {
    workspaceId,
    workspaceKey: 'CORE',
    gitRemoteId,
    repoSlug: 'github.com--acme--difflab-web',
    executorType: 'bot',
    executorId: `bot_${orgId}`,
    attributedUserId: aliceId,
    status: 'succeeded',
    ...overrides,
  }
}
