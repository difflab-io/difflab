import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { createE2EContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'metrics-attribution-e2e-token'
const REPO_SLUG = 'github.com--difflab-io--difflab'
const AUTONOMOUS_RUN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PLANNED_RUN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

// Tests -----------------------------------------------------------------------
describe('given a cloud Difflab server with an organization workspace and two members (Alice owner, Bob member)', () => {
  let env: MetricsE2EEnv

  beforeAll(async () => {
    env = await bootMetricsEnv('remote-attribution-and-mine')
  })

  describe('when an autonomous remote sandbox workflow run completes without a human-authored plan and syncs', () => {
    let commitStatus: number
    let acceptedIds: string[]

    beforeAll(async () => {
      const res = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: REPO_SLUG,
          artifacts: [],
          flowRuns: [
            {
              id: AUTONOMOUS_RUN_ID,
              flowName: 'autospec',
              status: 'succeeded',
              executionEnvironment: 'remote_sandbox',
              triggerSource: 'webhook',
              humanContribution: 'autonomous',
              attributionJson: {
                contributors: [{ type: 'bot', roles: ['author', 'implementer'], share: 1.0 }],
                evidence: ['ticket:DIFF-301', 'plan:none'],
              },
              branchName: 'feature/autonomous-fix',
              externalIssueRef: 'DIFF-301',
              durationMs: 42_000,
              tokensInput: 12_000,
              tokensOutput: 3_000,
              costUsdMicros: 150_000,
              modelUsage: [
                {
                  harness: 'codex',
                  model: 'gpt-6.1-sol',
                  tokensInput: 12_000,
                  tokensOutput: 3_000,
                  tokensCached: 0,
                  costUsdMicros: 150_000,
                  calls: 4,
                },
              ],
              startedAt: '2026-06-10T10:00:00.000Z',
              endedAt: '2026-06-10T10:00:42.000Z',
            },
          ],
        }),
      })
      commitStatus = res.status
      const body = (await res.json()) as { acceptedFlowRunIds: string[] }
      acceptedIds = body.acceptedFlowRunIds
    })

    it('then sync/commit accepts the autonomous remote run', () => {
      expect(commitStatus).toBe(200)
      expect(acceptedIds).toEqual([AUTONOMOUS_RUN_ID])
    })

    it('then team metrics attribute the run to the default bot with attributedUserId=null', async () => {
      const res = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(res.status).toBe(200)
      const data = (await res.json()) as MetricsResponse

      expect(data.totals.runs).toBe(1)
      expect(data.totals.succeeded).toBe(1)
      expect(data.recentRuns).toHaveLength(1)
      expect(data.recentRuns[0]?.id).toBe(AUTONOMOUS_RUN_ID)
      expect(data.recentRuns[0]?.executorType).toBe('bot')
      expect(data.recentRuns[0]?.ownerType).toBe('team')
      expect(data.recentRuns[0]?.ownerUserId).toBeNull()
      expect(data.recentRuns[0]?.ownerTeamId).toBeTruthy()
      expect(data.recentRuns[0]?.attributedUserId).toBeNull()
      expect(data.recentRuns[0]?.humanContribution).toBe('autonomous')
    })

    it('then executorType=bot includes the autonomous run', async () => {
      const res = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&executorType=bot&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(res.status).toBe(200)
      const data = (await res.json()) as MetricsResponse

      expect(data.totals.runs).toBe(1)
      expect(data.recentRuns.map((r) => r.id)).toEqual([AUTONOMOUS_RUN_ID])
    })

    it('then mine=true for Alice excludes the bot-attributed autonomous run', async () => {
      const res = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(res.status).toBe(200)
      const data = (await res.json()) as MetricsResponse

      expect(data.scope.userId).toBe(env.alice.id)
      expect(data.totals.runs).toBe(0)
      expect(data.recentRuns).toEqual([])
    })
  })

  describe('when Alice authors a thorough plan and runs a remote sandbox workflow that syncs as co_authored', () => {
    beforeAll(async () => {
      const res = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: REPO_SLUG,
          artifacts: [],
          flowRuns: [
            {
              id: PLANNED_RUN_ID,
              flowName: 'autospec',
              status: 'succeeded',
              executionEnvironment: 'remote_sandbox',
              triggerSource: 'cli',
              humanContribution: 'co_authored',
              attributionJson: {
                contributors: [
                  { type: 'human', userId: env.alice.id, roles: ['planner'], share: 0.45 },
                  { type: 'bot', roles: ['implementer'], share: 0.55 },
                ],
                evidence: ['plan:261209-feature/PLAN.md', 'revisions:4'],
              },
              branchName: 'feature/alice-planned',
              externalIssueRef: 'DIFF-302',
              durationMs: 65_000,
              modelUsage: [
                {
                  harness: 'agy',
                  model: 'gemini-4-neon',
                  tokensInput: 14_000,
                  tokensOutput: 3_000,
                  tokensCached: 0,
                  costUsdMicros: 160_000,
                  calls: 6,
                },
                {
                  harness: 'openrouter',
                  model: 'anthropic/claude-opus-4.5',
                  tokensInput: 4_000,
                  tokensOutput: 1_500,
                  tokensCached: 0,
                  costUsdMicros: 80_000,
                  calls: 2,
                },
              ],
              startedAt: '2026-06-12T14:00:00.000Z',
              endedAt: '2026-06-12T14:01:05.000Z',
            },
          ],
        }),
      })
      expect(res.status).toBe(200)
    })

    it('then team metrics include both remote runs under executorType=bot', async () => {
      const res = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&executorType=bot&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(res.status).toBe(200)
      const data = (await res.json()) as MetricsResponse

      expect(data.totals.runs).toBe(2)
      expect(data.recentRuns.map((r) => r.id).sort()).toEqual(
        [AUTONOMOUS_RUN_ID, PLANNED_RUN_ID].sort(),
      )
      expect(data.modelUsage).toHaveLength(3)
      expect(data.availableHarnesses.sort()).toEqual(['agy', 'codex', 'openrouter'])
      expect(data.availableModels.sort()).toEqual([
        'claude-opus-4.5',
        'gemini-4-neon',
        'gpt-6.1-sol',
      ])
    })

    it('then ownerType=team vs ownerType=user separates autonomous from steered flows and supports model/harness filtering', async () => {
      const teamRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&ownerType=team&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(teamRes.status).toBe(200)
      const teamData = (await teamRes.json()) as MetricsResponse
      expect(teamData.totals.runs).toBe(1)
      expect(teamData.recentRuns.map((r) => r.id)).toEqual([AUTONOMOUS_RUN_ID])

      const userRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&ownerType=user&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(userRes.status).toBe(200)
      const userData = (await userRes.json()) as MetricsResponse
      expect(userData.totals.runs).toBe(1)
      expect(userData.recentRuns.map((r) => r.id)).toEqual([PLANNED_RUN_ID])

      const modelRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&ownerType=user&model=claude-opus-4.5&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(modelRes.status).toBe(200)
      const modelData = (await modelRes.json()) as MetricsResponse
      expect(modelData.totals.runs).toBe(1)
      expect(modelData.totals.costUsdMicros).toBe(80_000)
      expect(modelData.modelUsage).toHaveLength(1)
      expect(modelData.modelUsage[0]?.harness).toBe('openrouter')
    })

    it('then mine=true for Alice includes only the plan-backed run attributed to Alice', async () => {
      const res = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(res.status).toBe(200)
      const data = (await res.json()) as MetricsResponse

      await writeFile(
        join(env.ctx.rootDir, 'alice-mine-metrics.json'),
        JSON.stringify(data, null, 2),
      )

      expect(data.scope.userId).toBe(env.alice.id)
      expect(data.totals.runs).toBe(1)
      expect(data.recentRuns).toHaveLength(1)
      expect(data.recentRuns[0]?.id).toBe(PLANNED_RUN_ID)
      expect(data.recentRuns[0]?.executorType).toBe('bot')
      expect(data.recentRuns[0]?.attributedUserId).toBe(env.alice.id)
      expect(data.recentRuns[0]?.humanContribution).toBe('co_authored')
    })

    it('then mine=true for Bob excludes both runs', async () => {
      const res = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.bob.id) },
      )
      expect(res.status).toBe(200)
      const data = (await res.json()) as MetricsResponse

      expect(data.scope.userId).toBe(env.bob.id)
      expect(data.totals.runs).toBe(0)
      expect(data.recentRuns).toEqual([])
    })
  })

  describe('when an org admin overrides the autonomous run attribution to Alice via PATCH /api/metrics/:flowRunId', () => {
    it('then mine=true for Alice updates immediately to include both runs', async () => {
      const patchRes = await fetch(`${env.server.apiUrl}/api/metrics/${AUTONOMOUS_RUN_ID}`, {
        method: 'PATCH',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          attributedUserId: env.alice.id,
          humanContribution: 'co_authored',
          reason: 'Alice authored the design spec offline before launching the run',
        }),
      })
      expect(patchRes.status).toBe(200)

      const mineRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(mineRes.status).toBe(200)
      const data = (await mineRes.json()) as MetricsResponse

      expect(data.totals.runs).toBe(2)
      expect(data.recentRuns.map((r) => r.id).sort()).toEqual(
        [AUTONOMOUS_RUN_ID, PLANNED_RUN_ID].sort(),
      )
      expect(data.recentRuns.every((r) => r.ownerType === 'user')).toBe(true)

      const teamRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&ownerType=team&granularity=month&from=2026-06-01&to=2026-06-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(teamRes.status).toBe(200)
      const teamData = (await teamRes.json()) as MetricsResponse
      expect(teamData.totals.runs).toBe(0)
    })
  })

  // Cleanup -------------------------------------------------------------------
  afterAll(async () => {
    await env?.ctx.cleanup()
  })
})

// Helpers ---------------------------------------------------------------------
type MetricsE2EEnv = Awaited<ReturnType<typeof bootMetricsEnv>>

type MetricsResponse = {
  scope: {
    organizationId: string
    workspaceKey: string | null
    userId: string | null
    ownerType: 'user' | 'team' | null
    executorType: 'human' | 'bot' | null
    harness: string | null
    model: string | null
  }
  availableHarnesses: string[]
  availableModels: string[]
  totals: {
    runs: number
    succeeded: number
    costUsdMicros: number
  }
  recentRuns: Array<{
    id: string
    executorType: 'human' | 'bot'
    ownerType: 'user' | 'team'
    ownerUserId: string | null
    ownerTeamId: string | null
    attributedUserId: string | null
    humanContribution: string | null
  }>
  modelUsage: Array<{
    id: string
    flowRunId: string
    harness: string | null
    model: string
    costUsdMicros: number
  }>
}

async function bootMetricsEnv(label: string) {
  const ctx = await createE2EContext('web', 'metrics-attribution', label)
  const pgServer = await ctx.startPostgres()
  const s3 = await ctx.startS3Emulator()
  await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })

  const db = await DifflabDb.fromConfig({
    dialect: 'postgres',
    connectionString: pgServer.connectionString,
  })
  const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
  const bob = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
  const teamOrg = await db.organizations.createOrganization({
    slug: 'difflab-metrics-e2e',
    name: 'Difflab Metrics E2E',
    ownerUserId: alice.id,
  })
  await db.organizations.upsertMember({
    organizationId: teamOrg.organization.id,
    userId: bob.id,
    role: 'member',
  })
  await db.workspaces.createWorkspace(
    'DIFF',
    'Difflab Workspace',
    ['https://github.com/difflab-io/difflab'],
    { organizationId: teamOrg.organization.id, userId: alice.id },
  )
  await db.close()

  const server = await ctx.startApiServer({
    mode: 'cloud',
    env: {
      DATABASE_URL: pgServer.connectionString,
      DIFFLAB_API_TOKEN: TOKEN,
      DIFFLAB_STORAGE_PROVIDER: 's3',
      DIFFLAB_STORAGE_BUCKET: s3.bucket,
      DIFFLAB_STORAGE_REGION: s3.region,
      DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
      DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
      DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
      DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
    },
  })

  return {
    ctx,
    server,
    alice,
    bob,
    org: teamOrg.organization,
  }
}

function authHeaders(orgId: string, userId: string): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    'x-difflab-org': orgId,
    'x-difflab-user': userId,
    'content-type': 'application/json',
  }
}
