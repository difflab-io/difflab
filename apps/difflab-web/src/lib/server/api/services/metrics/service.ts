import {
  backfillLocalFlowRuns,
  deterministicBackfillFlowRunId,
  parseFlowArtifactToRunInput,
  FlowRunModel,
  WorkspaceNotFoundError,
  type AgentCatalogEntry,
  type AttributionOverrideInput,
  type DefectBucketDelta,
  type DifflabDb,
  type FlowRun,
  type FlowRunInput,
  type FlowRunModelUsage,
  type HarnessCatalogEntry,
  type MetricsCounters,
  type MetricsGranularity,
  type MetricsQueryResult,
  type MetricsStore,
  type OwnerType,
} from 'difflab-db'
import {
  extractRunHarness,
  extractRunModels,
  hydrateIdentityCatalog,
  normalizeHarnessName,
  shortModelName,
} from '../../../../metrics/identity.js'
import type { AuthenticatedSession } from '../../../auth/index.js'
import { getWebRuntime } from '../../../runtime.js'
import type { ObjectStorageAdapter } from '../../../storage/adapter.js'
import { buildArtifactObjectKey } from '../../../storage/keys.js'
import { resolveStorageOwner } from '../artifacts.js'

// Constants -------------------------------------------------------------------
/** Default per-flow baseline human minutes saved (never derived from CI runtime). */
export const DEFAULT_FLOW_BASELINE_MINUTES: Readonly<Record<string, number>> = {
  autospec: 45,
  autofix: 35,
  autoreview: 20,
  automerge: 10,
  autoblame: 25,
}

/** Fallback baseline minutes for custom flows without an explicit org override. */
export const DEFAULT_CUSTOM_FLOW_MINUTES = 15

/** Default blended hourly rate in USD for formulaic labor-saved display. */
export const DEFAULT_HOURLY_RATE_USD = 100

// Types -----------------------------------------------------------------------
/** Error thrown when a caller lacks organization membership or admin rights for a metrics operation. */
export class MetricsForbiddenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MetricsForbiddenError'
  }
}

/** Error thrown when a requested flow run does not exist in the caller's organization. */
export class MetricsNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MetricsNotFoundError'
  }
}

/** Org-configurable formulaic labor-saved baseline settings. */
export type LaborSavedFormulaConfig = {
  hourlyRateUsd: number
  flowMinutes: Record<string, number>
  minutesPer100Loc: number
}

/** Query parameters accepted by `MetricsService.queryMetrics`. */
export type MetricsServiceQuery = {
  organizationId?: string
  workspaceKey?: string
  repoFilter?: string
  userId?: string
  mine?: boolean
  ownerType?: OwnerType
  executorType?: 'human' | 'bot'
  flowName?: string
  harness?: string
  model?: string
  granularity: MetricsGranularity
  from?: string
  to?: string
  hourlyRateUsd?: number
}

/** Enriched labor-saved estimate derived formulaically at query time. */
export type DerivedLaborSaved = {
  hours: number
  usd: number
  formula: {
    hourlyRateUsd: number
    flowMinutes: Record<string, number>
    minutesPer100Loc: number
  }
}

/** Summary returned by `MetricsService.backfillFromCloudArtifacts`. */
export type CloudFlowBackfillResult = {
  scanned: number
  inserted: number
  skipped: number
}

/** Unified response returned by `MetricsService.queryMetrics` and `GET /api/metrics`. */
export type MetricsApiPayload = MetricsQueryResult & {
  scope: {
    organizationId: string
    workspaceKey: string | null
    repoFilter: string | null
    userId: string | null
    ownerType: OwnerType | null
    executorType: 'human' | 'bot' | null
    flowName: string | null
    harness: string | null
    model: string | null
  }
  availableHarnesses: string[]
  availableModels: string[]
  catalog: {
    agents: AgentCatalogEntry[]
    harnesses: HarnessCatalogEntry[]
  }
  orgCreatedAt: string
  laborSaved: DerivedLaborSaved
  defectRate: number
  autorunRate: number
  avgReviewCycles: number
}

// API -------------------------------------------------------------------------
/** Domain service fronting `MetricsStore` with scope checks, labor-saved derivation, CSV export, and admin overrides. */
export class MetricsService {
  constructor(
    private readonly overrides?: {
      db?: DifflabDb
      store?: MetricsStore
      formula?: Partial<LaborSavedFormulaConfig>
    },
  ) {}

  /** Query scoped metrics (`week`, `month`, or `year`) with formulaic labor-saved derivation. */
  async queryMetrics(
    session: AuthenticatedSession,
    query: MetricsServiceQuery,
  ): Promise<MetricsApiPayload> {
    const db = await this.getDb()
    const store = this.overrides?.store ?? db.metrics
    const organizationId = query.organizationId ?? session.organizationId

    if (session.via !== 'loopback') {
      if (!session.userId) {
        throw new MetricsForbiddenError('Authenticated user is required to query metrics')
      }
      const role = await db.organizations.getMemberRole(organizationId, session.userId)
      if (!role) {
        throw new MetricsForbiddenError('Not a member of this organization')
      }
    }

    let orgCreatedAt = '2026-01-01T00:00:00.000Z'
    if (session.via !== 'loopback') {
      const org = await db.organizations.getOrganizationById(organizationId)
      if (org) orgCreatedAt = org.createdAt
    } else if (db.sqliteMetrics) {
      const earliest = await db.sqliteMetrics.queryMetrics({
        organizationId,
        granularity: 'year',
        from: '2020-01-01',
        to: new Date().toISOString().slice(0, 10),
      })
      const oldestRun = earliest.recentRuns.at(-1)
      if (oldestRun?.startedAt) {
        orgCreatedAt = oldestRun.startedAt
      }
    }

    let workspaceId: string | null = null
    let gitRemoteId: string | null = null

    if (query.workspaceKey) {
      let ws
      try {
        ws = await db.workspaces.getWorkspaceById(query.workspaceKey, {
          organizationId,
          userId: session.userId,
        })
      } catch (err) {
        if (err instanceof WorkspaceNotFoundError) {
          throw new MetricsNotFoundError(`Workspace not found: ${query.workspaceKey}`)
        }
        throw err
      }
      workspaceId = ws.id
      if (query.repoFilter) {
        const remote = ws.gitRemotes.find((r) => r.slug === query.repoFilter)
        if (!remote) {
          throw new MetricsNotFoundError(
            `Repository not found in workspace ${query.workspaceKey}: ${query.repoFilter}`,
          )
        }
        gitRemoteId = remote.id
      }
    }

    const from = query.from ?? orgCreatedAt.slice(0, 10)
    const to = query.to ?? new Date().toISOString().slice(0, 10)

    if (!this.overrides?.store) {
      if (session.via === 'loopback') {
        await backfillLocalFlowRuns(db, getWebRuntime().config.paths.workspaces)
      } else if (!this.overrides?.db) {
        const storage = await getWebRuntime().getStorage()
        await this.backfillFromCloudArtifacts(db, storage, organizationId)
      }
    }

    let effectiveUserId: string | null = query.userId ?? null
    if (query.mine) {
      if (session.via === 'loopback') {
        effectiveUserId = session.userId ?? 'local'
      } else {
        if (!session.userId) {
          throw new MetricsForbiddenError('Authenticated user is required for mine=true metrics')
        }
        effectiveUserId = session.userId
      }
    }

    const catalogSnapshot = db.catalog
      ? await db.catalog.getSnapshot()
      : { agents: [], harnesses: [], modelPricing: [] }
    hydrateIdentityCatalog(catalogSnapshot)

    const baseResult = await store.queryMetrics({
      organizationId,
      workspaceId,
      gitRemoteId,
      userId: effectiveUserId,
      ownerType: query.ownerType ?? null,
      executorType: query.executorType ?? null,
      flowName: query.flowName ?? null,
      granularity: query.granularity,
      from,
      to,
    })

    let identityRuns = baseResult.recentRuns
    let identityUsage = baseResult.modelUsage
    if ((effectiveUserId || query.ownerType || query.executorType) && identityRuns.length === 0) {
      const unscoped = await store.queryMetrics({
        organizationId,
        workspaceId,
        gitRemoteId,
        userId: null,
        ownerType: null,
        executorType: null,
        flowName: query.flowName ?? null,
        granularity: query.granularity,
        from,
        to,
      })
      identityRuns = unscoped.recentRuns
      identityUsage = unscoped.modelUsage
    }
    const { availableHarnesses, availableModels } = collectUsedIdentities(
      identityRuns,
      identityUsage,
    )
    const normalizedHarness = normalizeHarnessName(query.harness)
    const normalizedModel = query.model?.trim() ? shortModelName(query.model) : null

    const result =
      normalizedHarness || normalizedModel
        ? filterMetricsByHarnessOrModel(
            baseResult.recentRuns,
            baseResult.modelUsage,
            query.granularity,
            normalizedHarness,
            normalizedModel,
          )
        : baseResult

    const formula = this.resolveFormula(query.hourlyRateUsd)
    const laborSaved = computeLaborSaved(result.totals, result.byFlow, formula)
    const defectRate =
      result.totals.prsMerged > 0
        ? Math.min(1, result.totals.defectsCaused / result.totals.prsMerged)
        : 0
    const autorunRate =
      result.totals.prsMerged > 0 ? result.totals.prsAutorun / result.totals.prsMerged : 0
    const avgReviewCycles =
      result.totals.reviewCyclesCount > 0
        ? result.totals.reviewCyclesSum / result.totals.reviewCyclesCount
        : 0

    return {
      ...result,
      scope: {
        organizationId,
        workspaceKey: query.workspaceKey ?? null,
        repoFilter: query.repoFilter ?? null,
        userId: effectiveUserId,
        ownerType: query.ownerType ?? null,
        executorType: query.executorType ?? null,
        flowName: query.flowName ?? null,
        harness: normalizedHarness,
        model: normalizedModel,
      },
      availableHarnesses,
      availableModels,
      catalog: {
        agents: catalogSnapshot.agents,
        harnesses: catalogSnapshot.harnesses,
      },
      orgCreatedAt,
      laborSaved,
      defectRate,
      autorunRate,
      avgReviewCycles,
    }
  }

  /** Override human attribution or dismiss a false-positive defect (org owners/admins only). */
  async overrideAttribution(
    session: AuthenticatedSession,
    flowRunId: string,
    input: Omit<AttributionOverrideInput, 'overriddenByUserId'>,
  ): Promise<FlowRun> {
    const db = await this.getDb()
    const store = this.overrides?.store ?? db.metrics
    const organizationId = session.organizationId

    if (session.via !== 'loopback') {
      if (!session.userId) {
        throw new MetricsForbiddenError('Authenticated user is required to override attribution')
      }
      const role = await db.organizations.getMemberRole(organizationId, session.userId)
      if (role !== 'owner' && role !== 'admin') {
        throw new MetricsForbiddenError(
          'Only organization owners or admins can override flow attribution',
        )
      }
    }

    const updated = await store.overrideAttribution(organizationId, flowRunId, {
      ...input,
      overriddenByUserId: session.userId ?? 'local',
    })
    if (!updated) {
      throw new MetricsNotFoundError(`Flow run not found: ${flowRunId}`)
    }
    return updated
  }

  /** Record synced `flow_runs` for an organization through `MetricsStore`. */
  async recordFlowRuns(
    organizationId: string,
    runs: FlowRunInput[],
  ): Promise<{ acceptedIds: string[] }> {
    const db = await this.getDb()
    const store = this.overrides?.store ?? db.metrics
    return await store.recordFlowRuns(organizationId, runs)
  }

  /** Apply an atomic defect delta (`+1` or `-1`) on an originating `(week, month)` bucket. */
  async applyDefectDelta(organizationId: string, delta: DefectBucketDelta): Promise<void> {
    const db = await this.getDb()
    const store = this.overrides?.store ?? db.metrics
    await store.applyDefectDelta(organizationId, delta)
  }

  /**
   * Idempotently backfill pre-existing cloud `artifacts` (`kind = 'flow'`) into PostgreSQL
   * `flow_runs` and `metrics_rollups` so orgs with synced flow docs see historical metrics
   * immediately without a separate CLI migration. Already-backfilled orgs perform zero storage reads.
   */
  async backfillFromCloudArtifacts(
    db: DifflabDb,
    storage: ObjectStorageAdapter | null,
    organizationId: string,
  ): Promise<CloudFlowBackfillResult> {
    const org = await db.organizations.getOrganizationById(organizationId)
    if (!org) return { scanned: 0, inserted: 0, skipped: 0 }

    const workspaces = await db.workspaces.listWorkspaces({
      organizationId,
      userId: null,
    })
    const wsByKey = new Map(workspaces.map((ws) => [ws.key, ws]))

    const flowArtifacts = (
      await Promise.all(
        workspaces.map((ws) =>
          db.artifacts.listArtifacts({
            organizationId,
            workspaceKey: ws.key,
            kind: 'flow',
          }),
        ),
      )
    ).flat()
    if (flowArtifacts.length === 0) {
      return { scanned: 0, inserted: 0, skipped: 0 }
    }

    const missing: Array<{ record: (typeof flowArtifacts)[number]; id: string }> = []
    for (const record of flowArtifacts) {
      const id = deterministicBackfillFlowRunId(record.workspaceKey, record.repoSlug, record.slug)
      const existing = await db.metrics.getFlowRunById(organizationId, id)
      if (!existing) {
        missing.push({ record, id })
      }
    }

    if (missing.length === 0) {
      return { scanned: flowArtifacts.length, inserted: 0, skipped: flowArtifacts.length }
    }

    const toInsert: FlowRunInput[] = []
    for (const { record } of missing) {
      const owner = resolveStorageOwner(org, record.createdByUserId)
      const wsRecord = wsByKey.get(record.workspaceKey)
      const remote = wsRecord?.gitRemotes.find((r) => r.slug === record.repoSlug)

      let flowMd = `# Flow run: ${record.title || record.slug}\n- **Status:** ${record.status}\n`
      let logsTxt: string | null = null

      if (storage) {
        const flowFile = record.files.find((f) => f.relativePath === 'FLOW.md')
        if (flowFile) {
          const key = buildArtifactObjectKey({
            owner,
            workspaceKey: record.workspaceKey,
            repoSlug: record.repoSlug,
            kind: record.kind,
            slug: record.slug,
            relativePath: flowFile.relativePath,
          })
          const content = await storage.getObjectText(key).catch(() => null)
          if (content) flowMd = content
        }
        const logsFile = record.files.find((f) => f.relativePath === 'logs.txt')
        if (logsFile) {
          const key = buildArtifactObjectKey({
            owner,
            workspaceKey: record.workspaceKey,
            repoSlug: record.repoSlug,
            kind: record.kind,
            slug: record.slug,
            relativePath: logsFile.relativePath,
          })
          logsTxt = await storage.getObjectText(key).catch(() => null)
        }
      }

      toInsert.push(
        parseFlowArtifactToRunInput({
          workspaceKey: record.workspaceKey,
          repoSlug: record.repoSlug,
          slug: record.slug,
          flowMd,
          logsTxt,
          workspaceId: record.workspaceId,
          gitRemoteId: remote?.id ?? null,
          fallbackDateIso: record.updatedAt,
          executorId: record.createdByUserId,
          attributedUserId: record.createdByUserId,
        }),
      )
    }

    const result = await db.metrics.recordFlowRuns(organizationId, toInsert)
    return {
      scanned: flowArtifacts.length,
      inserted: result.acceptedIds.length,
      skipped: flowArtifacts.length - result.acceptedIds.length,
    }
  }

  /** Format a `MetricsApiPayload` into RFC 4180 CSV rows for `format=csv`. */
  formatCsv(payload: MetricsApiPayload): string {
    const headers = [
      'bucket_start',
      'runs',
      'succeeded',
      'failed',
      'prs_merged',
      'prs_autorun',
      'lines_added',
      'lines_deleted',
      'bugs_tracked',
      'defects_caused',
      'tokens_total',
      'cost_usd',
      'duration_ms',
    ]
    const lines = [headers.join(',')]
    for (const bucket of payload.buckets) {
      const c = bucket.counters
      const tokensTotal = c.tokensInput + c.tokensOutput + c.tokensCached
      const costUsd = (c.costUsdMicros / 1_000_000).toFixed(6)
      lines.push(
        [
          bucket.bucketStart,
          c.runs,
          c.succeeded,
          c.failed,
          c.prsMerged,
          c.prsAutorun,
          c.linesAdded,
          c.linesDeleted,
          c.bugsTracked,
          c.defectsCaused,
          tokensTotal,
          costUsd,
          c.durationMs,
        ].join(','),
      )
    }
    return `${lines.join('\n')}\n`
  }

  private resolveFormula(overrideHourlyRate?: number): LaborSavedFormulaConfig {
    return {
      hourlyRateUsd:
        overrideHourlyRate ?? this.overrides?.formula?.hourlyRateUsd ?? DEFAULT_HOURLY_RATE_USD,
      flowMinutes: {
        ...DEFAULT_FLOW_BASELINE_MINUTES,
        ...(this.overrides?.formula?.flowMinutes ?? {}),
      },
      minutesPer100Loc: this.overrides?.formula?.minutesPer100Loc ?? 5,
    }
  }

  private async getDb(): Promise<DifflabDb> {
    if (this.overrides?.db) return this.overrides.db
    const runtime = getWebRuntime()
    return await runtime.getDb()
  }
}

// Helpers ---------------------------------------------------------------------
/** Formulaically derive human labor saved from completed flow counts and PR LOC (never from CI runtime). */
export function computeLaborSaved(
  totals: MetricsCounters,
  byFlow: ReadonlyArray<{ flowName: string; counters: MetricsCounters }>,
  formula: LaborSavedFormulaConfig,
): DerivedLaborSaved {
  let totalMinutes = 0
  if (byFlow.length > 0) {
    for (const entry of byFlow) {
      const perRun = formula.flowMinutes[entry.flowName] ?? DEFAULT_CUSTOM_FLOW_MINUTES
      totalMinutes += entry.counters.succeeded * perRun
    }
  } else {
    totalMinutes += totals.succeeded * DEFAULT_CUSTOM_FLOW_MINUTES
  }

  const totalLoc = totals.linesAdded + totals.linesDeleted
  if (totalLoc > 0 && totals.prsAutorun > 0 && totals.prsMerged > 0) {
    const autorunShare = Math.min(1, totals.prsAutorun / totals.prsMerged)
    totalMinutes += ((totalLoc * autorunShare) / 100) * formula.minutesPer100Loc
  }

  const hours = Math.round((totalMinutes / 60) * 10) / 10
  const usd = Math.round(hours * formula.hourlyRateUsd * 100) / 100
  return { hours, usd, formula }
}

function collectUsedIdentities(
  runs: readonly FlowRun[],
  modelUsage: readonly FlowRunModelUsage[],
): {
  availableHarnesses: string[]
  availableModels: string[]
} {
  const harnessCounts = new Map<string, number>()
  const modelCounts = new Map<string, number>()
  const usageRunIds = new Set<string>()

  for (const row of modelUsage) {
    usageRunIds.add(row.flowRunId)
    const h = normalizeHarnessName(row.harness)
    if (h) harnessCounts.set(h, (harnessCounts.get(h) ?? 0) + 1)
    const m = shortModelName(row.model)
    if (m && m !== 'unrecorded') modelCounts.set(m, (modelCounts.get(m) ?? 0) + 1)
  }

  for (const run of runs) {
    if (usageRunIds.has(run.id)) continue
    const h = extractRunHarness(run)
    if (h) harnessCounts.set(h, (harnessCounts.get(h) ?? 0) + 1)
    for (const m of extractRunModels(run)) {
      modelCounts.set(m, (modelCounts.get(m) ?? 0) + 1)
    }
  }
  const sortByFreq = (map: Map<string, number>): string[] =>
    [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key)
  return {
    availableHarnesses: sortByFreq(harnessCounts),
    availableModels: sortByFreq(modelCounts),
  }
}

function filterMetricsByHarnessOrModel(
  runs: readonly FlowRun[],
  modelUsage: readonly FlowRunModelUsage[],
  granularity: MetricsGranularity,
  harnessFilter: string | null,
  modelFilter: string | null,
): MetricsQueryResult {
  const usageByRun = new Map<string, FlowRunModelUsage[]>()
  for (const row of modelUsage) {
    const list = usageByRun.get(row.flowRunId) ?? []
    list.push(row)
    usageByRun.set(row.flowRunId, list)
  }

  const matchedRuns: FlowRun[] = []
  const matchedUsage: FlowRunModelUsage[] = []

  for (const run of runs) {
    const rows = usageByRun.get(run.id)
    if (rows && rows.length > 0) {
      const matchingRows = rows.filter((row) => {
        if (harnessFilter && normalizeHarnessName(row.harness) !== harnessFilter) return false
        if (modelFilter && shortModelName(row.model) !== modelFilter) return false
        return true
      })
      if (matchingRows.length === 0) continue
      matchedUsage.push(...matchingRows)
      // Scope token and cost totals on this run to the matching model/harness rows.
      const tokensInput = matchingRows.reduce((s, r) => s + r.tokensInput, 0)
      const tokensOutput = matchingRows.reduce((s, r) => s + r.tokensOutput, 0)
      const tokensCached = matchingRows.reduce((s, r) => s + r.tokensCached, 0)
      const costUsdMicros = matchingRows.reduce((s, r) => s + r.costUsdMicros, 0)
      matchedRuns.push({
        ...run,
        tokensInput,
        tokensOutput,
        tokensCached,
        costUsdMicros,
      })
      continue
    }

    if (harnessFilter && extractRunHarness(run) !== harnessFilter) continue
    if (modelFilter && !extractRunModels(run).includes(modelFilter)) continue
    matchedRuns.push(run)
  }

  return FlowRunModel.reduceRuns(matchedRuns, granularity, matchedUsage)
}
