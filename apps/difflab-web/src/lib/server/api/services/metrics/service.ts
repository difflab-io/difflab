import {
  backfillLocalFlowRuns,
  DEFAULT_CUSTOM_FLOW_MINUTES,
  DEFAULT_FLOW_BASELINE_MINUTES,
  DEFAULT_HOURLY_RATE_USD,
  deterministicBackfillFlowRunId,
  deterministicOrgFlowRunId,
  FlowRunModel,
  parseFlowArtifactToRunInput,
  WorkspaceNotFoundError,
  type ArtifactRecord,
  type AttributionOverrideInput,
  type DefectBucketDelta,
  type DerivedLaborSaved,
  type DifflabDb,
  type FlowRun,
  type FlowRunInput,
  type FlowRunModelUsage,
  type LaborSavedFormulaConfig,
  type MetricsGranularity,
  type MetricsQueryResult,
  type MetricsStore,
  type Organization,
  type OwnerType,
  type WorkspaceWithRemotes,
} from 'difflab-db'
import {
  extractRunHarness,
  extractRunModels,
  hydrateIdentityCatalog,
  normalizeHarnessName,
  shortModelName,
} from '../../../../components/metrics/identity.js'
import type { AuthenticatedSession } from '../../../auth/index.js'
import { getWebRuntime } from '../../../runtime.js'
import { remoteStore, type RemoteStore } from 'difflab-storage/remote'
import { metricsResponseDTO, type MetricsResponseDto } from '../../dtos/metrics.js'
import { resolveStorageOwner } from '../artifacts.js'

export {
  DEFAULT_CUSTOM_FLOW_MINUTES,
  DEFAULT_FLOW_BASELINE_MINUTES,
  DEFAULT_HOURLY_RATE_USD,
  type DerivedLaborSaved,
  type LaborSavedFormulaConfig,
}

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

/** Query parameters accepted by `MetricsService.queryMetrics`. */
export type MetricsServiceQuery = {
  owner?: string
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

/** Summary returned by `MetricsService.backfillFromCloudArtifacts`. */
export type CloudFlowBackfillResult = {
  scanned: number
  inserted: number
  skipped: number
}

/** Unified response returned by `MetricsService.queryMetrics` and `GET /api/metrics`. */
export type MetricsApiPayload = MetricsResponseDto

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
    const organizationId = await this.resolveOrganizationId(db, session, {
      organizationId: query.organizationId,
      owner: query.owner,
    })

    if (session.via !== 'loopback') {
      if (!session.userId) {
        throw new MetricsForbiddenError('Authenticated user is required to query metrics')
      }
      const role = await db.organizations.getMemberRole(organizationId, session.userId)
      if (!role) {
        throw new MetricsForbiddenError('Not a member of this organization')
      }
    }

    const { workspaceId, gitRemoteId } = await this.resolveWorkspaceScope(
      db,
      organizationId,
      session.userId,
      query.workspaceKey,
      query.repoFilter,
    )

    if (!this.overrides?.store) {
      if (session.via === 'loopback') {
        await backfillLocalFlowRuns(db, getWebRuntime().config.paths.workspaces)
      } else if (!this.overrides?.db) {
        const storage = await getWebRuntime().getStorage()
        await this.backfillFromCloudArtifacts(db, storage, organizationId)
      }
    }

    const orgCreatedAt = await this.resolveOrgCreatedAt(db, store, session, organizationId)
    const from = query.from ?? orgCreatedAt.slice(0, 10)
    const to = query.to ?? new Date().toISOString().slice(0, 10)

    const effectiveUserId = resolveEffectiveUserId(session, query)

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
    return metricsResponseDTO.toDTO({
      result,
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
      formula,
    })
  }

  /** Override human attribution or dismiss a false-positive defect (org owners/admins only). */
  async overrideAttribution(
    session: AuthenticatedSession,
    flowRunId: string,
    input: Omit<AttributionOverrideInput, 'overriddenByUserId'> & {
      organizationId?: string
      owner?: string
    },
  ): Promise<FlowRun> {
    const db = await this.getDb()
    const store = this.overrides?.store ?? db.metrics
    const organizationId = await this.resolveOrganizationId(db, session, {
      organizationId: input.organizationId,
      owner: input.owner,
    })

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
      ownerType: input.ownerType,
      ownerUserId: input.ownerUserId,
      ownerTeamId: input.ownerTeamId,
      attributedUserId: input.attributedUserId,
      humanContribution: input.humanContribution,
      dismissedDefect: input.dismissedDefect,
      reason: input.reason,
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
    storage: RemoteStore | null,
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

    const candidates = flowArtifacts.map((record) => {
      const rawId = deterministicBackfillFlowRunId(
        record.workspaceKey,
        record.repoSlug,
        record.slug,
      )
      const scopedId = deterministicOrgFlowRunId(organizationId, rawId)
      return { record, rawId, scopedId }
    })

    const existingIds = await db.metrics.listExistingFlowRunIds(
      organizationId,
      candidates.flatMap((c) => [c.rawId, c.scopedId]),
    )
    const missing = candidates.filter(
      (c) => !existingIds.has(c.rawId) && !existingIds.has(c.scopedId),
    )

    if (missing.length === 0) {
      return { scanned: flowArtifacts.length, inserted: 0, skipped: flowArtifacts.length }
    }

    const toInsert: FlowRunInput[] = []
    const BACKFILL_FETCH_CONCURRENCY = 10
    for (let i = 0; i < missing.length; i += BACKFILL_FETCH_CONCURRENCY) {
      const batch = missing.slice(i, i + BACKFILL_FETCH_CONCURRENCY)
      const inputs = await Promise.all(
        batch.map(({ record }) => loadCloudBackfillRunInput({ org, wsByKey, record, storage })),
      )
      for (const input of inputs) {
        if (input) toInsert.push(input)
      }
    }

    if (toInsert.length === 0) {
      return { scanned: flowArtifacts.length, inserted: 0, skipped: flowArtifacts.length }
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
        ...this.overrides?.formula?.flowMinutes,
      },
      minutesPer100Loc: this.overrides?.formula?.minutesPer100Loc ?? 5,
    }
  }

  private async resolveWorkspaceScope(
    db: DifflabDb,
    organizationId: string,
    userId: string | null,
    workspaceKey?: string,
    repoFilter?: string,
  ): Promise<{ workspaceId: string | null; gitRemoteId: string | null }> {
    if (!workspaceKey) return { workspaceId: null, gitRemoteId: null }
    let ws
    try {
      ws = await db.workspaces.getWorkspaceById(workspaceKey, { organizationId, userId })
    } catch (err) {
      if (err instanceof WorkspaceNotFoundError) {
        throw new MetricsNotFoundError(`Workspace not found: ${workspaceKey}`)
      }
      throw err
    }
    if (!repoFilter) return { workspaceId: ws.id, gitRemoteId: null }
    const remote = ws.gitRemotes.find((r) => r.slug === repoFilter)
    if (!remote) {
      throw new MetricsNotFoundError(
        `Repository not found in workspace ${workspaceKey}: ${repoFilter}`,
      )
    }
    return { workspaceId: ws.id, gitRemoteId: remote.id }
  }

  private async resolveOrgCreatedAt(
    db: DifflabDb,
    store: MetricsStore,
    session: AuthenticatedSession,
    organizationId: string,
  ): Promise<string> {
    let orgCreatedAt = '2026-01-01T00:00:00.000Z'
    if (session.via !== 'loopback') {
      const org = await db.organizations.getOrganizationById(organizationId)
      if (org) orgCreatedAt = org.createdAt
    }
    const earliestStartedAt = await store.getEarliestFlowRunStartedAt(organizationId)
    if (earliestStartedAt && (session.via === 'loopback' || earliestStartedAt < orgCreatedAt)) {
      orgCreatedAt = earliestStartedAt
    }
    return orgCreatedAt
  }

  private async resolveOrganizationId(
    db: DifflabDb,
    session: AuthenticatedSession,
    scope?: { organizationId?: string; owner?: string },
  ): Promise<string> {
    if (session.via === 'loopback') {
      return scope?.organizationId ?? session.organizationId
    }
    const explicitRef = scope?.organizationId?.trim() || scope?.owner?.trim()
    if (explicitRef) {
      const org =
        (await db.organizations.getOrganizationById(explicitRef)) ??
        (await db.organizations.getOrganizationBySlug(explicitRef))
      if (!org) {
        throw new MetricsForbiddenError('Not a member of this organization')
      }
      return org.id
    }
    if (session.organizationId && session.organizationId !== 'default') {
      return session.organizationId
    }
    if (session.via === 'session' && session.userId) {
      const orgs = await db.organizations.listOrganizationsForUser(session.userId)
      const primary = orgs.find((o) => o.kind === 'personal') ?? orgs[0]
      if (!primary) {
        throw new MetricsForbiddenError('Not a member of this organization')
      }
      return primary.id
    }
    return session.organizationId
  }

  private async getDb(): Promise<DifflabDb> {
    if (this.overrides?.db) return this.overrides.db
    const runtime = getWebRuntime()
    return await runtime.getDb()
  }
}

// Helpers ---------------------------------------------------------------------
async function loadCloudBackfillRunInput(input: {
  org: Organization
  wsByKey: ReadonlyMap<string, WorkspaceWithRemotes>
  record: ArtifactRecord
  storage: RemoteStore | null
}): Promise<FlowRunInput | null> {
  const { org, wsByKey, record, storage } = input
  const owner = resolveStorageOwner(org, record.createdByUserId)
  const wsRecord = wsByKey.get(record.workspaceKey)
  const remote = wsRecord?.gitRemotes.find((r) => r.slug === record.repoSlug)

  let flowMd = `# Flow run: ${record.title || record.slug}\n- **Status:** ${record.status}\n`
  let logsJsonl: string | null = null
  let logsTxt: string | null = null

  if (storage) {
    const readFile = async (relativePath: string): Promise<string | null> => {
      const key = remoteStore.buildKey({
        owner,
        workspaceKey: record.workspaceKey,
        repoSlug: record.repoSlug,
        kind: record.kind,
        slug: record.slug,
        relativePath,
      })
      return await storage.getObjectText(key).catch(() => null)
    }

    const flowFile = record.files.find((f) => f.relativePath === 'FLOW.md')
    if (flowFile) {
      const content = await readFile(flowFile.relativePath)
      if (content) flowMd = content
    }

    // Dispatched sandbox jobs already record an authoritative bot-attributed flow_runs row via markJobCompleted.
    if (/^-\s+\*\*Job ID:\*\*\s*\S+/m.test(flowMd)) return null

    const logsJsonlFile = record.files.find((f) => f.relativePath === 'logs.jsonl')
    if (logsJsonlFile) {
      logsJsonl = await readFile(logsJsonlFile.relativePath)
    }
    if (!logsJsonl) {
      const logsFile = record.files.find((f) => f.relativePath === 'logs.txt')
      if (logsFile) {
        logsTxt = await readFile(logsFile.relativePath)
      }
    }
  } else if (/^-\s+\*\*Job ID:\*\*\s*\S+/m.test(flowMd)) {
    return null
  }

  return parseFlowArtifactToRunInput({
    workspaceKey: record.workspaceKey,
    repoSlug: record.repoSlug,
    slug: record.slug,
    flowMd,
    logsJsonl,
    logsTxt,
    workspaceId: record.workspaceId,
    gitRemoteId: remote?.id ?? null,
    fallbackDateIso: record.updatedAt,
    executorId: record.createdByUserId,
    attributedUserId: record.createdByUserId,
  })
}

function resolveEffectiveUserId(
  session: AuthenticatedSession,
  query: MetricsServiceQuery,
): string | null {
  if (!query.mine) return query.userId ?? null
  if (session.via === 'loopback') return session.userId ?? 'local'
  if (!session.userId) {
    throw new MetricsForbiddenError('Authenticated user is required for mine=true metrics')
  }
  return session.userId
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
