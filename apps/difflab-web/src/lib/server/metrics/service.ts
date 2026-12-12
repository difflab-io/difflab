import {
  backfillLocalFlowRuns,
  WorkspaceNotFoundError,
  type AttributionOverrideInput,
  type DefectBucketDelta,
  type DifflabDb,
  type FlowRun,
  type FlowRunInput,
  type MetricsCounters,
  type MetricsGranularity,
  type MetricsQueryResult,
  type MetricsStore,
} from 'difflab-db'
import type { AuthenticatedSession } from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'
import { backfillCloudFlowRunsFromArtifacts } from './backfill.js'

// Constants -------------------------------------------------------------------
/** Default per-flow baseline human minutes saved (never derived from CI runtime). */
export const DEFAULT_FLOW_BASELINE_MINUTES: Readonly<Record<string, number>> = {
  autospec: 45,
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
  executorType?: 'human' | 'bot'
  flowName?: string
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

/** Unified response returned by `MetricsService.queryMetrics` and `GET /api/metrics`. */
export type MetricsApiPayload = MetricsQueryResult & {
  scope: {
    organizationId: string
    workspaceKey: string | null
    repoFilter: string | null
    userId: string | null
    executorType: 'human' | 'bot' | null
    flowName: string | null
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
        await backfillCloudFlowRunsFromArtifacts(db, storage, organizationId)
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

    const result = await store.queryMetrics({
      organizationId,
      workspaceId,
      gitRemoteId,
      userId: effectiveUserId,
      executorType: query.executorType ?? null,
      flowName: query.flowName ?? null,
      granularity: query.granularity,
      from,
      to,
    })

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
        executorType: query.executorType ?? null,
        flowName: query.flowName ?? null,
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
