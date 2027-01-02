import { lstat, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { signInWithMockOidc, startMockOidcServer } from '../common/mock-oidc.js'
import { createE2EContext, reserveFreePort } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const TOKEN = 'metrics-attribution-e2e-token'
const REPO_SLUG = 'github.com--difflab-io--difflab'
const AUTONOMOUS_RUN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PLANNED_RUN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const LOCAL_SENTINEL_RUN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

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
              executorType: 'bot',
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
              executorType: 'bot',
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
                  harness: 'agy',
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
      expect(data.availableHarnesses.sort()).toEqual(['agy', 'codex'])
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
      expect(modelData.modelUsage[0]?.harness).toBe('agy')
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

  describe('when syncing local-backfilled runs carrying sentinel local user IDs to cloud Postgres', () => {
    it('then POST /api/workspaces/:key/sync/commit normalizes sentinel local IDs to the authenticated user without FK violations', async () => {
      const res = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: REPO_SLUG,
          artifacts: [],
          flowRuns: [
            {
              id: LOCAL_SENTINEL_RUN_ID,
              flowName: 'autospec',
              status: 'succeeded',
              executorType: 'human',
              executorId: 'local',
              ownerType: 'user',
              ownerUserId: 'local',
              attributedUserId: 'local',
              branchName: 'feature/local-sentinel',
              durationMs: 18_000,
              startedAt: '2026-07-05T10:00:00.000Z',
              endedAt: '2026-07-05T10:00:18.000Z',
            },
          ],
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { acceptedFlowRunIds: string[] }
      expect(body.acceptedFlowRunIds).toEqual([LOCAL_SENTINEL_RUN_ID])

      const metricsRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-07-01&to=2026-07-31`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(metricsRes.status).toBe(200)
      const metricsData = (await metricsRes.json()) as MetricsResponse
      const synced = metricsData.recentRuns.find((r) => r.id === LOCAL_SENTINEL_RUN_ID)
      expect(synced).toBeDefined()
      expect(synced?.ownerUserId).toBe(env.alice.id)
      expect(synced?.attributedUserId).toBe(env.alice.id)
    })

    it('then running the real difflab sync CLI on a legacy projects/ + workspaces->projects store discovers, migrates, backfills, and syncs flow_runs end-to-end', async () => {
      const cliHome = await mkdtemp(join(tmpdir(), 'difflab-e2e-symlink-sync-'))
      try {
        // Create legacy layout: real projects/ directory + inverted workspaces -> projects symlink
        const projectsDir = join(cliHome, 'projects')
        const workspacesLink = join(cliHome, 'workspaces')
        const flowDir = join(projectsDir, 'DIFF', REPO_SLUG, 'flows', '260810-cli-symlink-backfill')
        await mkdir(flowDir, { recursive: true })
        await symlink('projects', workspacesLink)
        await writeFile(
          join(flowDir, 'FLOW.md'),
          [
            '# Flow: autospec',
            '',
            '- **Status:** Completed',
            '- **Branch:** feature/cli-symlink-backfill',
            '- **Started:** 2026-08-10T10:00:00.000Z',
            '- **Ended:** 2026-08-10T10:05:00.000Z',
            '',
            '- [x] Implement fix',
            '',
          ].join('\n'),
          'utf8',
        )

        // Seed local.sqlite so CLI backfillLocalFlowRuns writes sentinel 'local' user IDs
        const localDb = await DifflabDb.open({ mode: 'local', stateDir: cliHome })
        await localDb.workspaces.createWorkspace(
          'DIFF',
          'Difflab Workspace',
          ['https://github.com/difflab-io/difflab'],
          { organizationId: 'local', userId: null },
        )
        await localDb.close()

        const cliEntry = resolve(import.meta.dir, '../../apps/difflab-cli/src/index.ts')
        const proc = Bun.spawn(['bun', 'run', cliEntry, 'sync', '--org', env.org.id, '--json'], {
          stdout: 'pipe',
          stderr: 'pipe',
          env: {
            ...process.env,
            DIFFLAB_HOME: cliHome,
            DIFFLAB_MODE: 'cloud',
            DIFFLAB_API_URL: env.server.apiUrl,
            DIFFLAB_API_TOKEN: TOKEN,
            DIFFLAB_ORG: env.org.id,
            DIFFLAB_USER_ID: env.alice.id,
          },
        })
        const [exitCode, stdout, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ])
        if (exitCode !== 0) {
          throw new Error(
            `difflab sync CLI failed (status=${exitCode}):\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
          )
        }
        expect(exitCode).toBe(0)
        expect(stdout).not.toContain('No workspaces or repositories found to sync')

        // Store migrated to canonical workspaces/ directory + projects -> workspaces symlink
        expect((await lstat(workspacesLink)).isDirectory()).toBe(true)
        expect((await lstat(projectsDir)).isSymbolicLink()).toBe(true)
        expect(await readlink(projectsDir)).toBe('workspaces')

        // Backfilled flow_run synced to cloud Postgres with Alice's real userId
        const metricsRes = await fetch(
          `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-08-01&to=2026-08-31`,
          { headers: authHeaders(env.org.id, env.alice.id) },
        )
        expect(metricsRes.status).toBe(200)
        const metricsData = (await metricsRes.json()) as MetricsResponse
        expect(metricsData.totals.runs).toBe(1)
        expect(metricsData.recentRuns[0]?.ownerUserId).toBe(env.alice.id)
        expect(metricsData.recentRuns[0]?.attributedUserId).toBe(env.alice.id)
      } finally {
        await rm(cliHome, { recursive: true, force: true })
      }
    }, 30_000)
  })

  describe('when re-syncing a previously synced flow_run with enriched status, PR/LOC, spend, and model usage', () => {
    const RESYNC_RUN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

    it('then transitioning running -> bare succeeded -> enriched updates flow_runs, rollups, and model usage without double-counting, stays idempotent on duplicate retry, and preserves admin overrides', async () => {
      // 1. Initial sync while still running (not counted in rollups yet)
      const runningRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: REPO_SLUG,
          artifacts: [],
          flowRuns: [
            {
              id: RESYNC_RUN_ID,
              flowName: 'autospec',
              status: 'running',
              executorType: 'human',
              ownerType: 'user',
              ownerUserId: env.alice.id,
              attributedUserId: env.alice.id,
              branchName: 'feature/resync-enrichment',
              startedAt: '2026-09-10T10:00:00.000Z',
            },
          ],
        }),
      })
      expect(runningRes.status).toBe(200)

      const whileRunningMetrics = (await (
        await fetch(
          `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-09-01&to=2026-09-30`,
          { headers: authHeaders(env.org.id, env.alice.id) },
        )
      ).json()) as MetricsResponse
      expect(whileRunningMetrics.totals.runs).toBe(0)

      // 2. Bare completion sync (status=succeeded, zero spend/PRs, no modelUsage)
      const bareRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: REPO_SLUG,
          artifacts: [],
          flowRuns: [
            {
              id: RESYNC_RUN_ID,
              flowName: 'autospec',
              status: 'succeeded',
              executorType: 'human',
              ownerType: 'user',
              ownerUserId: env.alice.id,
              attributedUserId: env.alice.id,
              branchName: 'feature/resync-enrichment',
              durationMs: 40_000,
              startedAt: '2026-09-10T10:00:00.000Z',
              endedAt: '2026-09-10T10:00:40.000Z',
            },
          ],
        }),
      })
      expect(bareRes.status).toBe(200)

      const bareMetrics = (await (
        await fetch(
          `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-09-01&to=2026-09-30`,
          { headers: authHeaders(env.org.id, env.alice.id) },
        )
      ).json()) as MetricsResponse
      expect(bareMetrics.totals.runs).toBe(1)
      expect(bareMetrics.totals.succeeded).toBe(1)
      expect(bareMetrics.totals.prsMerged).toBe(0)
      expect(bareMetrics.totals.linesAdded).toBe(0)
      expect(bareMetrics.totals.costUsdMicros).toBe(0)
      expect(bareMetrics.modelUsage).toHaveLength(0)

      // 3. Re-sync SAME id with enriched PR/LOC metricsJson, spend, and modelUsage
      const enrichedPayload = {
        repoSlug: REPO_SLUG,
        artifacts: [],
        flowRuns: [
          {
            id: RESYNC_RUN_ID,
            flowName: 'autospec',
            status: 'succeeded',
            executorType: 'human',
            ownerType: 'user',
            ownerUserId: env.alice.id,
            attributedUserId: env.alice.id,
            branchName: 'feature/resync-enrichment',
            externalPrRef: '#412',
            durationMs: 45_000,
            tokensInput: 18_000,
            tokensOutput: 4_500,
            tokensCached: 2_000,
            costUsdMicros: 320_000,
            metricsJson: {
              prsMerged: 1,
              linesAdded: 250,
              linesDeleted: 40,
            },
            modelUsage: [
              {
                harness: 'claude-code',
                model: 'anthropic/claude-opus-4.5',
                tokensInput: 12_000,
                tokensOutput: 3_000,
                tokensCached: 2_000,
                costUsdMicros: 220_000,
                calls: 4,
              },
              {
                harness: 'codex',
                model: 'gpt-6.1-sol',
                tokensInput: 6_000,
                tokensOutput: 1_500,
                tokensCached: 0,
                costUsdMicros: 100_000,
                calls: 2,
              },
            ],
            startedAt: '2026-09-10T10:00:00.000Z',
            endedAt: '2026-09-10T10:00:45.000Z',
          },
        ],
      }

      const enrichedRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify(enrichedPayload),
      })
      expect(enrichedRes.status).toBe(200)

      const enrichedMetrics = (await (
        await fetch(
          `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-09-01&to=2026-09-30`,
          { headers: authHeaders(env.org.id, env.alice.id) },
        )
      ).json()) as MetricsResponse
      expect(enrichedMetrics.totals.runs).toBe(1)
      expect(enrichedMetrics.totals.succeeded).toBe(1)
      expect(enrichedMetrics.totals.prsMerged).toBe(1)
      expect(enrichedMetrics.totals.linesAdded).toBe(250)
      expect(enrichedMetrics.totals.linesDeleted).toBe(40)
      expect(enrichedMetrics.totals.costUsdMicros).toBe(320_000)
      expect(enrichedMetrics.modelUsage).toHaveLength(2)

      // 4. Duplicate retry with exact same enriched payload stays idempotent (zero double-counting)
      const duplicateRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify(enrichedPayload),
      })
      expect(duplicateRes.status).toBe(200)

      const afterDupMetrics = (await (
        await fetch(
          `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-09-01&to=2026-09-30`,
          { headers: authHeaders(env.org.id, env.alice.id) },
        )
      ).json()) as MetricsResponse
      expect(afterDupMetrics.totals.runs).toBe(1)
      expect(afterDupMetrics.totals.prsMerged).toBe(1)
      expect(afterDupMetrics.totals.linesAdded).toBe(250)
      expect(afterDupMetrics.totals.linesDeleted).toBe(40)
      expect(afterDupMetrics.totals.costUsdMicros).toBe(320_000)
      expect(afterDupMetrics.modelUsage).toHaveLength(2)

      // 5. Admin overrides attribution to Bob; a later enrichment re-sync preserves the admin override
      const overrideRes = await fetch(`${env.server.apiUrl}/api/metrics/${RESYNC_RUN_ID}`, {
        method: 'PATCH',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          attributedUserId: env.bob.id,
          ownerUserId: env.bob.id,
          humanContribution: 'human_led',
          reason: 'Bob drove the PR enrichment',
        }),
      })
      expect(overrideRes.status).toBe(200)

      const postOverrideSyncRes = await fetch(
        `${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`,
        {
          method: 'POST',
          headers: authHeaders(env.org.id, env.alice.id),
          body: JSON.stringify({
            ...enrichedPayload,
            flowRuns: [
              {
                ...enrichedPayload.flowRuns[0],
                metricsJson: { prsMerged: 1, linesAdded: 300, linesDeleted: 45 },
              },
            ],
          }),
        },
      )
      expect(postOverrideSyncRes.status).toBe(200)

      const bobMetrics = (await (
        await fetch(
          `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&mine=true&granularity=month&from=2026-09-01&to=2026-09-30`,
          { headers: authHeaders(env.org.id, env.bob.id) },
        )
      ).json()) as MetricsResponse
      expect(bobMetrics.totals.runs).toBe(1)
      expect(bobMetrics.totals.linesAdded).toBe(300)
      expect(bobMetrics.totals.linesDeleted).toBe(45)
      expect(bobMetrics.recentRuns[0]?.attributedUserId).toBe(env.bob.id)
      expect(bobMetrics.recentRuns[0]?.humanContribution).toBe('human_led')
    })
  })

  describe('when syncing BIGINT (> INT4_MAX) metrics values and multi-run batches to PostgreSQL', () => {
    const BIGINT_RUN_ID = 'ffffffff-ffff-4fff-8fff-fffffffffff0'

    it('then values exceeding INT4_MAX persist without overflow and return as exact JS numbers', async () => {
      const durationMs = 10_023_983_458
      const tokensInput = 2_400_000_000
      const tokensOutput = 2_200_000_000
      const tokensCached = 3_000_000_000
      const costUsdMicros = 3_500_000_000

      const syncRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({
          repoSlug: REPO_SLUG,
          artifacts: [],
          flowRuns: [
            {
              id: BIGINT_RUN_ID,
              flowName: 'autospec',
              status: 'succeeded',
              executorType: 'human',
              ownerType: 'user',
              ownerUserId: env.alice.id,
              attributedUserId: env.alice.id,
              branchName: 'feature/bigint-metrics',
              durationMs,
              tokensInput,
              tokensOutput,
              tokensCached,
              costUsdMicros,
              modelUsage: [
                {
                  harness: 'claude-code',
                  model: 'anthropic/claude-opus-4.5',
                  tokensInput,
                  tokensOutput,
                  tokensCached,
                  costUsdMicros,
                  calls: 12,
                },
              ],
              startedAt: '2026-10-05T10:00:00.000Z',
              endedAt: '2026-10-05T12:00:00.000Z',
            },
          ],
        }),
      })
      expect(syncRes.status).toBe(200)

      const metricsRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-10-01&to=2026-10-31`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(metricsRes.status).toBe(200)
      const data = (await metricsRes.json()) as MetricsResponse

      expect(data.totals.runs).toBe(1)
      expect(typeof data.totals.durationMs).toBe('number')
      expect(typeof data.totals.tokensCached).toBe('number')
      expect(typeof data.totals.costUsdMicros).toBe('number')
      expect(data.totals.durationMs).toBe(durationMs)
      expect(data.totals.tokensCached).toBe(tokensCached)
      expect(data.totals.costUsdMicros).toBe(costUsdMicros)

      const run = data.recentRuns.find((r) => r.id === BIGINT_RUN_ID)
      expect(run).toBeDefined()
      expect(typeof run?.durationMs).toBe('number')
      expect(typeof run?.tokensCached).toBe('number')
      expect(typeof run?.costUsdMicros).toBe('number')
      expect(run?.durationMs).toBe(durationMs)
      expect(run?.tokensCached).toBe(tokensCached)
      expect(run?.costUsdMicros).toBe(costUsdMicros)

      const usage = data.modelUsage.find((u) => u.flowRunId === BIGINT_RUN_ID)
      expect(usage).toBeDefined()
      expect(typeof usage?.tokensCached).toBe('number')
      expect(typeof usage?.costUsdMicros).toBe('number')
      expect(usage?.tokensCached).toBe(tokensCached)
      expect(usage?.costUsdMicros).toBe(costUsdMicros)
    })

    it('then a multi-run batch sync and mixed enrichment re-sync coalesce rollups accurately without double-counting', async () => {
      const batchRuns = Array.from({ length: 10 }, (_, idx) => {
        const day = idx < 5 ? '04' : '18'
        return {
          id: `ffffffff-ffff-4fff-8fff-fffffffff10${idx}`,
          flowName: idx % 2 === 0 ? 'autospec' : 'autocode',
          status: 'succeeded' as const,
          executorType: 'human' as const,
          ownerType: 'user' as const,
          ownerUserId: env.alice.id,
          attributedUserId: env.alice.id,
          branchName: `feature/batch-${idx}`,
          durationMs: 10_000,
          tokensInput: 1_000,
          tokensOutput: 500,
          costUsdMicros: 20_000,
          metricsJson: { prsMerged: 1, linesAdded: 50, linesDeleted: 10 },
          modelUsage: [
            {
              harness: 'agy',
              model: 'gemini-4-neon',
              tokensInput: 1_000,
              tokensOutput: 500,
              tokensCached: 0,
              costUsdMicros: 20_000,
              calls: 1,
            },
          ],
          startedAt: `2026-11-${day}T10:0${idx}:00.000Z`,
          endedAt: `2026-11-${day}T10:0${idx}:10.000Z`,
        }
      })

      const firstRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({ repoSlug: REPO_SLUG, artifacts: [], flowRuns: batchRuns }),
      })
      expect(firstRes.status).toBe(200)

      // Mixed batch: 5 exact duplicates + 5 enriched runs (+30 linesAdded, +10_000 costUsdMicros each) + 2 brand-new runs
      const mixedRuns = [
        ...batchRuns.slice(0, 5),
        ...batchRuns.slice(5).map((r) => ({
          ...r,
          costUsdMicros: 30_000,
          metricsJson: { prsMerged: 1, linesAdded: 80, linesDeleted: 10 },
          modelUsage: [{ ...r.modelUsage[0], costUsdMicros: 30_000 }],
        })),
        ...Array.from({ length: 2 }, (_, idx) => ({
          id: `ffffffff-ffff-4fff-8fff-fffffffff20${idx}`,
          flowName: 'autospec',
          status: 'succeeded' as const,
          executorType: 'human' as const,
          ownerType: 'user' as const,
          ownerUserId: env.alice.id,
          attributedUserId: env.alice.id,
          branchName: `feature/batch-extra-${idx}`,
          durationMs: 10_000,
          tokensInput: 1_000,
          tokensOutput: 500,
          costUsdMicros: 25_000,
          metricsJson: { prsMerged: 1, linesAdded: 100, linesDeleted: 5 },
          modelUsage: [
            {
              harness: 'agy',
              model: 'gemini-4-neon',
              tokensInput: 1_000,
              tokensOutput: 500,
              tokensCached: 0,
              costUsdMicros: 25_000,
              calls: 1,
            },
          ],
          startedAt: `2026-11-20T12:0${idx}:00.000Z`,
          endedAt: `2026-11-20T12:0${idx}:10.000Z`,
        })),
      ]

      const secondRes = await fetch(`${env.server.apiUrl}/api/workspaces/DIFF/sync/commit`, {
        method: 'POST',
        headers: authHeaders(env.org.id, env.alice.id),
        body: JSON.stringify({ repoSlug: REPO_SLUG, artifacts: [], flowRuns: mixedRuns }),
      })
      expect(secondRes.status).toBe(200)

      const novRes = await fetch(
        `${env.server.apiUrl}/api/metrics?workspaceKey=DIFF&granularity=month&from=2026-11-01&to=2026-11-30`,
        { headers: authHeaders(env.org.id, env.alice.id) },
      )
      expect(novRes.status).toBe(200)
      const novData = (await novRes.json()) as MetricsResponse

      // 5 * 20k + 5 * 30k + 2 * 25k = 300k; linesAdded = 5*50 + 5*80 + 2*100 = 850
      expect(novData.totals.runs).toBe(12)
      expect(novData.totals.prsMerged).toBe(12)
      expect(novData.totals.linesAdded).toBe(850)
      expect(novData.totals.costUsdMicros).toBe(300_000)
      expect(novData.modelUsage).toHaveLength(12)
    })
  })

  // Cleanup -------------------------------------------------------------------
  afterAll(async () => {
    await env?.ctx.cleanup()
  })
})

describe('given a cloud OIDC Difflab server navigated with only a browser session cookie', () => {
  let ctx: Awaited<ReturnType<typeof createE2EContext>>
  let idp: Awaited<ReturnType<typeof startMockOidcServer>>
  let apiUrl = ''
  let sessionCookie = ''
  let orgId = ''
  let currentMonthBucket = ''
  let earliestRunDate = ''
  let midMonthFrom = ''
  let midMonthTo = ''
  const handle = 'sid'

  beforeAll(async () => {
    ctx = await createE2EContext('web', 'metrics-attribution', 'cloud-oidc-browser-metrics')
    const pgServer = await ctx.startPostgres()
    const s3 = await ctx.startS3Emulator()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    idp = await startMockOidcServer()
    const port = await reserveFreePort()
    const origin = `http://127.0.0.1:${port}`
    const server = await ctx.startApiServer({
      mode: 'cloud',
      port,
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        OIDC_ISSUER_URL: idp.issuerUrl,
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'oidc-metrics-e2e-secret',
        SESSION_SECRET: 'e2e-metrics-session-secret-at-least-32-bytes',
        DIFFLAB_SITE_URL: origin,
        ORIGIN: origin,
        DIFFLAB_STORAGE_PROVIDER: 's3',
        DIFFLAB_STORAGE_BUCKET: s3.bucket,
        DIFFLAB_STORAGE_REGION: s3.region,
        DIFFLAB_STORAGE_ENDPOINT: s3.endpoint,
        DIFFLAB_STORAGE_ACCESS_KEY_ID: s3.accessKeyId,
        DIFFLAB_STORAGE_SECRET_ACCESS_KEY: s3.secretAccessKey,
        DIFFLAB_STORAGE_FORCE_PATH_STYLE: 'true',
      },
    })
    apiUrl = server.apiUrl

    // Sign in via real OIDC PKCE flow to obtain a browser cookie (organizationId === 'default').
    sessionCookie = await signInWithMockOidc(apiUrl, idp, {
      email: 'sid@example.com',
      name: 'Sid',
      sub: 'oidc-sid-metrics-sub',
    })
    expect(sessionCookie).toContain('better-auth.session_data=')

    // Claim personal handle using only the browser session cookie.
    const claimRes = await fetch(`${apiUrl}/api/users/me/personal-account`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ handle }),
    })
    expect(claimRes.status).toBe(201)
    const claimBody = (await claimRes.json()) as { organization: { id: string; slug: string } }
    orgId = claimBody.organization.id

    // Mint a real CLI JWT via /cli/login so we can create a workspace and sync historical runs.
    const cliLoginRes = await fetch(
      `${apiUrl}/cli/login?callback=${encodeURIComponent('http://127.0.0.1:45679/callback')}&state=oidc-metrics-state`,
      { redirect: 'manual', headers: { cookie: sessionCookie } },
    )
    expect(cliLoginRes.status).toBe(302)
    const cliToken = new URL(cliLoginRes.headers.get('location') ?? '').searchParams.get('token')
    expect(cliToken).toBeTruthy()
    const cliHeaders = {
      authorization: `Bearer ${cliToken}`,
      'x-difflab-org': orgId,
      'content-type': 'application/json',
    }

    const wsRes = await fetch(`${apiUrl}/api/workspaces`, {
      method: 'POST',
      headers: cliHeaders,
      body: JSON.stringify({
        key: 'DIFF',
        name: 'Difflab Workspace',
        repositoryUrls: ['https://github.com/difflab-io/difflab'],
      }),
    })
    expect(wsRes.status).toBe(201)

    // Sync historical runs spanning two prior UTC months + current UTC month (handles Jan/Feb rollover).
    const now = new Date()
    const year = now.getUTCFullYear()
    const month = now.getUTCMonth()
    const curMonthStr = String(month + 1).padStart(2, '0')
    const prev1Start = new Date(Date.UTC(year, month - 2, 5, 10, 0, 0))
    const prev1End = new Date(Date.UTC(year, month - 2, 5, 10, 0, 30))
    const prev2Start = new Date(Date.UTC(year, month - 1, 12, 10, 0, 0))
    const prev2End = new Date(Date.UTC(year, month - 1, 12, 10, 0, 45))
    currentMonthBucket = `${year}-${curMonthStr}-01`
    earliestRunDate = prev1Start.toISOString()
    const secondRunDate = prev2Start.toISOString()
    const currentMonthRunDate = `${year}-${curMonthStr}-01T12:00:00.000Z`
    midMonthFrom = `${year}-${curMonthStr}-15`
    midMonthTo = `${year}-${curMonthStr}-28`

    const syncRes = await fetch(`${apiUrl}/api/workspaces/DIFF/sync/commit`, {
      method: 'POST',
      headers: cliHeaders,
      body: JSON.stringify({
        repoSlug: REPO_SLUG,
        artifacts: [],
        flowRuns: [
          {
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01',
            flowName: 'autospec',
            status: 'succeeded',
            executorType: 'human',
            ownerType: 'user',
            branchName: 'feature/oidc-historical-1',
            durationMs: 30_000,
            tokensInput: 5_000,
            tokensOutput: 1_500,
            costUsdMicros: 50_000,
            startedAt: earliestRunDate,
            endedAt: prev1End.toISOString(),
          },
          {
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd02',
            flowName: 'autocode',
            status: 'succeeded',
            executorType: 'human',
            ownerType: 'user',
            branchName: 'feature/oidc-historical-2',
            durationMs: 45_000,
            tokensInput: 8_000,
            tokensOutput: 2_000,
            costUsdMicros: 90_000,
            startedAt: secondRunDate,
            endedAt: prev2End.toISOString(),
          },
          {
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd03',
            flowName: 'autospec',
            status: 'succeeded',
            executorType: 'human',
            ownerType: 'user',
            branchName: 'feature/oidc-current-month',
            durationMs: 25_000,
            tokensInput: 4_000,
            tokensOutput: 1_000,
            costUsdMicros: 40_000,
            startedAt: currentMonthRunDate,
            endedAt: `${year}-${curMonthStr}-01T12:00:25.000Z`,
          },
        ],
      }),
    })
    expect(syncRes.status).toBe(200)
  }, 60_000)

  it('then /<handle>/metrics/analytics renders real metrics and its CSV export href succeeds using only the browser cookie', async () => {
    const pageRes = await fetch(`${apiUrl}/${handle}/metrics/analytics`, {
      headers: { cookie: sessionCookie },
    })
    expect(pageRes.status).toBe(200)
    const html = await pageRes.text()
    expect(html).not.toContain('No metrics available for this scope.')

    const csvHrefMatch = html.match(/href="(\/api\/metrics\?[^"]*format=csv[^"]*)"/)
    expect(csvHrefMatch).toBeTruthy()
    const csvHref = csvHrefMatch![1]!.replaceAll('&amp;', '&')
    expect(csvHref).toContain(`owner=${handle}`)

    const csvRes = await fetch(`${apiUrl}${csvHref}`, {
      headers: { cookie: sessionCookie },
    })
    expect(csvRes.status).toBe(200)
    expect(csvRes.headers.get('content-type')).toContain('text/csv')
    const csvText = await csvRes.text()
    const lines = csvText.trim().split('\n')
    expect(lines[0]).toContain('bucket_start,runs,')
    expect(lines.length).toBeGreaterThanOrEqual(2)
    expect(csvText).toContain(currentMonthBucket)
  })

  it('then /<handle>/metrics/data renders synced flow runs using only the browser cookie', async () => {
    const pageRes = await fetch(`${apiUrl}/${handle}/metrics/data`, {
      headers: { cookie: sessionCookie },
    })
    expect(pageRes.status).toBe(200)
    const html = await pageRes.text()
    expect(html).not.toContain('No metrics available for this scope.')
    expect(html).toContain('feature/oidc-current-month')
  })

  it('then /<handle>/<ws>/metrics/analytics renders workspace metrics and CSV export using only the browser cookie', async () => {
    const pageRes = await fetch(`${apiUrl}/${handle}/DIFF/metrics/analytics`, {
      headers: { cookie: sessionCookie },
    })
    expect(pageRes.status).toBe(200)
    const html = await pageRes.text()
    expect(html).not.toContain('No metrics available for this scope.')

    const csvHrefMatch = html.match(/href="(\/api\/metrics\?[^"]*format=csv[^"]*)"/)
    expect(csvHrefMatch).toBeTruthy()
    const csvHref = csvHrefMatch![1]!.replaceAll('&amp;', '&')
    expect(csvHref).toContain(`owner=${handle}`)
    expect(csvHref).toContain('workspaceKey=DIFF')

    const csvRes = await fetch(`${apiUrl}${csvHref}`, {
      headers: { cookie: sessionCookie },
    })
    expect(csvRes.status).toBe(200)
    const csvText = await csvRes.text()
    expect(csvText).toContain('bucket_start,runs,')
    expect(csvText).toContain(currentMonthBucket)
  })

  it('then GET /api/metrics?granularity=month without from/to and mid-month from both include historical and current-month buckets', async () => {
    // Default range (no from/to, no x-difflab-org, cookie only): clamps orgCreatedAt to earliest synced run.
    const defaultRes = await fetch(`${apiUrl}/api/metrics?granularity=month`, {
      headers: { cookie: sessionCookie },
    })
    expect(defaultRes.status).toBe(200)
    const defaultData = (await defaultRes.json()) as MetricsResponse
    expect(defaultData.scope.organizationId).toBe(orgId)
    expect(defaultData.orgCreatedAt <= earliestRunDate).toBe(true)
    expect(defaultData.totals.runs).toBe(3)
    expect(defaultData.buckets.map((b) => b.bucketStart)).toContain(currentMonthBucket)

    // Explicit mid-month from (day 15): aligns bucketStart lower bound to month start so current month is included.
    const midMonthRes = await fetch(
      `${apiUrl}/api/metrics?granularity=month&owner=${handle}&from=${midMonthFrom}&to=${midMonthTo}`,
      { headers: { cookie: sessionCookie } },
    )
    expect(midMonthRes.status).toBe(200)
    const midMonthData = (await midMonthRes.json()) as MetricsResponse
    expect(midMonthData.totals.runs).toBe(1)
    expect(midMonthData.buckets.map((b) => b.bucketStart)).toEqual([currentMonthBucket])

    // Non-member / unknown org owner still rejected with 403.
    const forbiddenRes = await fetch(`${apiUrl}/api/metrics?granularity=month&owner=not-my-org`, {
      headers: { cookie: sessionCookie },
    })
    expect(forbiddenRes.status).toBe(403)
  })

  afterAll(async () => {
    idp?.stop()
    await ctx?.cleanup()
  })
})

// Helpers ---------------------------------------------------------------------
type MetricsE2EEnv = Awaited<ReturnType<typeof bootMetricsEnv>>

type MetricsResponse = {
  orgCreatedAt: string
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
  buckets: Array<{
    bucketStart: string
  }>
  totals: {
    runs: number
    succeeded: number
    durationMs: number
    tokensCached: number
    prsMerged: number
    linesAdded: number
    linesDeleted: number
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
    durationMs: number | null
    tokensCached: number | null
    costUsdMicros: number | null
  }>
  modelUsage: Array<{
    id: string
    flowRunId: string
    harness: string | null
    model: string
    tokensCached: number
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
