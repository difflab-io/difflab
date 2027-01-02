import { createHash, randomUUID } from 'node:crypto'
import { sql, type Kysely, type Transaction } from 'kysely'
import { toUtcMonthStart, toUtcWeekStart, toUtcYearStart } from 'utils/datex'
import {
  AttributionModel,
  type AttributionOverrideInput,
  type AttributionPayload,
} from '../schema/attribution.js'
import type { DifflabDatabase } from '../schema/index.js'
import {
  FlowRunModel,
  MetricsRollupModel,
  type BugMetricEvent,
  type DefectBucketDelta,
  type FlowRun,
  type FlowRunInput,
  type FlowRunModelUsage,
  type FlowRunModelUsageInput,
  type FlowSummaryPoint,
  type MergedPrMetricEvent,
  type MetricsBucketPoint,
  type MetricsCounters,
  type MetricsQuery,
  type MetricsQueryResult,
  type RollupSlice,
  type StoredRollupGranularity,
} from '../schema/metrics.js'
import type { MetricsStore } from './metrics-store.js'

// API -------------------------------------------------------------------------
/** PostgreSQL `MetricsStore` using deterministic write-time buckets and atomic `FOR UPDATE` deltas. */
export class PostgresMetricsStore implements MetricsStore {
  constructor(private readonly db: Kysely<DifflabDatabase>) {}

  /**
   * Idempotently upsert `flow_runs` and atomically adjust affected `(week, month)` rollups.
   *
   * - Brand-new runs are batch-inserted and accumulate positive rollup deltas (unless `status = 'running'`).
   * - Identical duplicate retries are no-ops (idempotent).
   * - Enriched or transitioned re-syncs (for example `running -> succeeded` or added PR/LOC/spend)
   *   subtract the previous rollup delta, update `flow_runs` while preserving any admin attribution
   *   override, replace `flow_run_model_usage` when non-empty usage changes, and accumulate the new delta.
   * - All rollup deltas across the batch are coalesced by `(granularity, bucketStart, scopeKey)` and
   *   applied once at the end of the transaction so multi-run syncs execute in constant round-trips.
   */
  async recordFlowRuns(
    organizationId: string,
    runs: FlowRunInput[],
  ): Promise<{ acceptedIds: string[] }> {
    if (runs.length === 0) return { acceptedIds: [] }
    const now = new Date().toISOString()

    // Deduplicate same-ID entries within a single batch (last entry wins).
    const dedupedMap = new Map<string, FlowRunInput>()
    for (const run of runs) {
      dedupedMap.set(run.id, run)
    }
    const dedupedRuns = [...dedupedMap.values()]
    const scopedIdBySourceId = new Map<string, string>()
    const lookupIdSet = new Set<string>()
    for (const run of dedupedRuns) {
      const scopedId = deterministicOrgFlowRunId(organizationId, run.id)
      scopedIdBySourceId.set(run.id, scopedId)
      lookupIdSet.add(run.id)
      lookupIdSet.add(scopedId)
      if (run.parentFlowRunId) {
        lookupIdSet.add(run.parentFlowRunId)
        lookupIdSet.add(deterministicOrgFlowRunId(organizationId, run.parentFlowRunId))
      }
    }
    const lookupIds = [...lookupIdSet]
    const acceptedSourceIds = new Set<string>()

    await this.db.transaction().execute(async (trx) => {
      // 1. Lock any pre-existing raw or org-scoped flow_runs rows in one round-trip.
      const existingRows = await trx
        .selectFrom('flow_runs')
        .selectAll()
        .where('id', 'in', lookupIds)
        .forUpdate()
        .execute()
      const existingById = new Map<string, FlowRun>(
        existingRows.map((row) => [row.id, normalizeFlowRunRow(row)]),
      )

      const resolvedRuns = resolveOrgFlowRunTargets(
        organizationId,
        dedupedRuns,
        scopedIdBySourceId,
        existingById,
      )

      // 2. Fetch existing model usage in one round-trip for existing same-org runs with incoming usage.
      const existingUsageCheckIds = resolvedRuns
        .filter(({ existing, run }) =>
          Boolean(existing && run.modelUsage && run.modelUsage.length > 0),
        )
        .map(({ targetId }) => targetId)

      const existingUsageByRunId = new Map<string, FlowRunModelUsage[]>()
      if (existingUsageCheckIds.length > 0) {
        const usageRows = await trx
          .selectFrom('flow_run_model_usage')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .where('flowRunId', 'in', existingUsageCheckIds)
          .execute()
        for (const usageRow of usageRows) {
          const normalized = normalizeModelUsageRow(usageRow)
          const list = existingUsageByRunId.get(normalized.flowRunId) ?? []
          list.push(normalized)
          existingUsageByRunId.set(normalized.flowRunId, list)
        }
      }

      const newRunPairs: Array<{ sourceId: string; run: FlowRunInput; row: FlowRun }> = []
      const existingUpdates: Array<{ existing: FlowRun; merged: FlowRun }> = []
      const usageIdsToDelete: string[] = []
      const usageRowsToInsert: Array<Omit<FlowRunModelUsage, 'id'> & { id: string }> = []
      const batchDeltas = new Map<string, BatchRollupEntry>()

      for (const { sourceId, scopedInput, existing } of resolvedRuns) {
        const row = FlowRunModel.fromInput(organizationId, scopedInput, now)

        if (!existing) {
          newRunPairs.push({ sourceId, run: scopedInput, row })
          continue
        }

        acceptedSourceIds.add(sourceId)

        const existingAttribution = AttributionModel.parseJson(existing.attributionJson)
        const hasAdminOverride = Boolean(existingAttribution?.override)
        const merged: FlowRun = hasAdminOverride
          ? {
              ...row,
              ownerType: existing.ownerType,
              ownerUserId: existing.ownerUserId,
              ownerTeamId: existing.ownerTeamId,
              attributedUserId: existing.attributedUserId,
              humanContribution: existing.humanContribution,
              attributionJson: existing.attributionJson,
            }
          : row

        const incomingUsage =
          scopedInput.modelUsage && scopedInput.modelUsage.length > 0
            ? scopedInput.modelUsage
            : null
        const usageChanged = incomingUsage
          ? !modelUsageEquals(existingUsageByRunId.get(row.id) ?? [], incomingUsage)
          : false
        const rowChanged = hasMeaningfulFlowRunChange(existing, merged)

        if (!rowChanged && !usageChanged) {
          // True duplicate retry: stay idempotent without touching rollups or usage.
          continue
        }

        if (rowChanged) {
          existingUpdates.push({ existing, merged })
          if (existing.status !== 'running') {
            accumulateRollupDeltas(
              batchDeltas,
              existing.endedAt ?? existing.startedAt,
              MetricsRollupModel.expandSlices({
                workspaceId: existing.workspaceId,
                gitRemoteId: existing.gitRemoteId,
                userId: existing.attributedUserId,
                executorType: existing.executorType,
                flowName: existing.flowName,
              }),
              FlowRunModel.toDelta(existing, -1),
            )
          }
          if (merged.status !== 'running') {
            accumulateRollupDeltas(
              batchDeltas,
              merged.endedAt ?? merged.startedAt,
              MetricsRollupModel.expandSlices({
                workspaceId: merged.workspaceId,
                gitRemoteId: merged.gitRemoteId,
                userId: merged.attributedUserId,
                executorType: merged.executorType,
                flowName: merged.flowName,
              }),
              FlowRunModel.toDelta(merged, 1),
            )
          }
        }

        if (incomingUsage && usageChanged) {
          usageIdsToDelete.push(row.id)
          for (const item of incomingUsage) {
            usageRowsToInsert.push(buildModelUsageRow(organizationId, row.id, item))
          }
        }
      }

      // 3. Batch-insert brand-new flow_runs and accumulate deltas only for actually inserted rows.
      if (newRunPairs.length > 0) {
        const insertedIds = new Set<string>()
        for (const chunk of chunkArray(newRunPairs, 250)) {
          const inserted = await trx
            .insertInto('flow_runs')
            .values(chunk.map((pair) => pair.row))
            .onConflict((oc) => oc.column('id').doNothing())
            .returning('id')
            .execute()
          for (const entry of inserted) {
            insertedIds.add(entry.id)
          }
        }

        for (const { sourceId, run, row } of newRunPairs) {
          if (!insertedIds.has(row.id)) continue
          acceptedSourceIds.add(sourceId)
          if (run.modelUsage && run.modelUsage.length > 0) {
            for (const item of run.modelUsage) {
              usageRowsToInsert.push(buildModelUsageRow(organizationId, row.id, item))
            }
          }
          if (row.status !== 'running') {
            accumulateRollupDeltas(
              batchDeltas,
              row.endedAt ?? row.startedAt,
              MetricsRollupModel.expandSlices({
                workspaceId: row.workspaceId,
                gitRemoteId: row.gitRemoteId,
                userId: row.attributedUserId,
                executorType: row.executorType,
                flowName: row.flowName,
              }),
              FlowRunModel.toDelta(row, 1),
            )
          }
        }
      }

      // 4. Persist changed existing flow_runs rows.
      for (const { merged } of existingUpdates) {
        await trx
          .updateTable('flow_runs')
          .set({
            workspaceId: merged.workspaceId,
            workspaceKey: merged.workspaceKey,
            gitRemoteId: merged.gitRemoteId,
            repoSlug: merged.repoSlug,
            executorType: merged.executorType,
            executorId: merged.executorId,
            ownerType: merged.ownerType,
            ownerUserId: merged.ownerUserId,
            ownerTeamId: merged.ownerTeamId,
            attributedUserId: merged.attributedUserId,
            externalAuthorRef: merged.externalAuthorRef,
            humanContribution: merged.humanContribution,
            attributionJson: merged.attributionJson,
            parentFlowRunId: merged.parentFlowRunId,
            flowName: merged.flowName,
            flowRev: merged.flowRev,
            status: merged.status,
            branchName: merged.branchName,
            externalPrRef: merged.externalPrRef,
            externalIssueRef: merged.externalIssueRef,
            durationMs: merged.durationMs,
            tokensInput: merged.tokensInput,
            tokensOutput: merged.tokensOutput,
            tokensCached: merged.tokensCached,
            costUsdMicros: merged.costUsdMicros,
            metricsJson: merged.metricsJson,
            environment: merged.environment,
            runtimeKind: merged.runtimeKind,
            currentPhase: merged.currentPhase,
            logTail: merged.logTail,
            dispatchJobId: merged.dispatchJobId,
            startedAt: merged.startedAt,
            endedAt: merged.endedAt,
            syncedAt: merged.syncedAt,
          })
          .where('organizationId', '=', organizationId)
          .where('id', '=', merged.id)
          .execute()
      }

      // 5. Batch-replace model usage rows.
      if (usageIdsToDelete.length > 0) {
        await trx
          .deleteFrom('flow_run_model_usage')
          .where('organizationId', '=', organizationId)
          .where('flowRunId', 'in', usageIdsToDelete)
          .execute()
      }
      if (usageRowsToInsert.length > 0) {
        for (const chunk of chunkArray(usageRowsToInsert, 500)) {
          await trx.insertInto('flow_run_model_usage').values(chunk).execute()
        }
      }

      // 6. Apply all coalesced non-zero rollup deltas once at the end of the transaction.
      await applyCoalescedRollupDeltas(trx, organizationId, batchDeltas, now)
    })

    return { acceptedIds: runs.map((run) => run.id).filter((id) => acceptedSourceIds.has(id)) }
  }

  /** Atomically increment merged-PR delivery counters in `(week, month)` rollups. */
  async recordMergedPr(organizationId: string, event: MergedPrMetricEvent): Promise<void> {
    const now = new Date().toISOString()
    const delta = MetricsRollupModel.emptyCounters()
    delta.prsMerged = 1
    delta.prsAutorun = event.hadAutorun ? 1 : 0
    delta.prsAutomerged = event.autoMerged ? 1 : 0
    delta.linesAdded = Math.max(0, event.linesAdded)
    delta.linesDeleted = Math.max(0, event.linesDeleted)
    if (event.reviewCycles >= 0) {
      delta.reviewCyclesSum = event.reviewCycles
      delta.reviewCyclesCount = 1
    }

    const slices = MetricsRollupModel.expandSlices({
      workspaceId: event.workspaceId ?? null,
      gitRemoteId: event.gitRemoteId ?? null,
      userId: event.authorUserId ?? null,
      executorType: event.executorType ?? null,
      flowName: null,
    })

    await this.db.transaction().execute(async (trx) => {
      await applyDeltaToBuckets(trx, organizationId, event.mergedAt, slices, delta, now)
    })
  }

  /** Atomically increment `bugsTracked` in `(week, month)` rollups. */
  async recordBugEvent(organizationId: string, event: BugMetricEvent): Promise<void> {
    const now = new Date().toISOString()
    const delta = MetricsRollupModel.emptyCounters()
    delta.bugsTracked = 1

    const slices = MetricsRollupModel.expandSlices({
      workspaceId: event.workspaceId ?? null,
      gitRemoteId: event.gitRemoteId ?? null,
      userId: event.reporterUserId ?? null,
      executorType: null,
      flowName: null,
    })

    await this.db.transaction().execute(async (trx) => {
      await applyDeltaToBuckets(trx, organizationId, event.reportedAt, slices, delta, now)
    })
  }

  /** Apply an atomic `+1` or `-1` `defectsCaused` delta to an originating `(week, month)` bucket. */
  async applyDefectDelta(organizationId: string, input: DefectBucketDelta): Promise<void> {
    const now = new Date().toISOString()
    const delta = MetricsRollupModel.emptyCounters()
    delta.defectsCaused = input.delta

    const slices = MetricsRollupModel.expandSlices({
      workspaceId: input.workspaceId ?? null,
      gitRemoteId: input.gitRemoteId ?? null,
      userId: input.userId ?? null,
      executorType: input.executorType ?? null,
      flowName: input.flowName ?? null,
    })

    await this.db.transaction().execute(async (trx) => {
      await applyDeltaToBuckets(trx, organizationId, input.originatedAt, slices, delta, now)
    })
  }

  /**
   * Override a flow run's human attribution or dismiss a false-positive `autoblame` defect.
   * Preserves original attribution + audit fields and shifts affected rollup buckets atomically.
   */
  async overrideAttribution(
    organizationId: string,
    flowRunId: string,
    input: AttributionOverrideInput,
  ): Promise<FlowRun | null> {
    const now = input.overriddenAt ?? new Date().toISOString()

    return await this.db.transaction().execute(async (trx) => {
      const rawExisting = await trx
        .selectFrom('flow_runs')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('id', '=', flowRunId)
        .forUpdate()
        .executeTakeFirst()

      if (!rawExisting) return null
      const existing = normalizeFlowRunRow(rawExisting)

      const requestedUserId =
        input.ownerUserId !== undefined
          ? input.ownerUserId
          : input.attributedUserId !== undefined
            ? input.attributedUserId
            : (existing.ownerUserId ?? existing.attributedUserId)
      const ownership = FlowRunModel.resolveOwnership({
        ownerType:
          input.ownerType ??
          (input.ownerUserId !== undefined || input.attributedUserId !== undefined
            ? requestedUserId
              ? 'user'
              : 'team'
            : existing.ownerType),
        ownerUserId: requestedUserId,
        ownerTeamId: input.ownerTeamId !== undefined ? input.ownerTeamId : existing.ownerTeamId,
        attributedUserId: requestedUserId,
      })
      const nextAttributedUserId = ownership.attributedUserId
      const nextHumanContribution =
        input.humanContribution !== undefined ? input.humanContribution : existing.humanContribution

      const priorPayload: AttributionPayload = AttributionModel.parseJson(
        existing.attributionJson,
      ) ?? {
        contributors: [],
        evidence: [],
      }
      const updatedPayload: AttributionPayload = {
        ...priorPayload,
        override: {
          overriddenByUserId: input.overriddenByUserId,
          overriddenAt: now,
          reason: input.reason,
          previousAttributedUserId: existing.attributedUserId,
          previousOwnerType: existing.ownerType,
          previousOwnerTeamId: existing.ownerTeamId,
          previousHumanContribution: existing.humanContribution,
          dismissedDefect: input.dismissedDefect,
        },
      }

      const updated = await trx
        .updateTable('flow_runs')
        .set({
          ownerType: ownership.ownerType,
          ownerUserId: ownership.ownerUserId,
          ownerTeamId: ownership.ownerTeamId,
          attributedUserId: nextAttributedUserId,
          humanContribution: nextHumanContribution,
          attributionJson: JSON.stringify(updatedPayload),
        })
        .where('organizationId', '=', organizationId)
        .where('id', '=', flowRunId)
        .returningAll()
        .executeTakeFirstOrThrow()

      // Shift user-scoped rollup buckets if attributedUserId changed on a completed run.
      if (existing.status !== 'running' && existing.attributedUserId !== nextAttributedUserId) {
        const eventTs = existing.endedAt ?? existing.startedAt
        if (existing.attributedUserId) {
          const decSlices = expandUserOnlySlices({
            workspaceId: existing.workspaceId,
            gitRemoteId: existing.gitRemoteId,
            userId: existing.attributedUserId,
            executorType: existing.executorType,
            flowName: existing.flowName,
          })
          await applyDeltaToBuckets(
            trx,
            organizationId,
            eventTs,
            decSlices,
            FlowRunModel.toDelta(existing, -1),
            now,
          )
        }
        if (nextAttributedUserId) {
          const incSlices = expandUserOnlySlices({
            workspaceId: existing.workspaceId,
            gitRemoteId: existing.gitRemoteId,
            userId: nextAttributedUserId,
            executorType: existing.executorType,
            flowName: existing.flowName,
          })
          await applyDeltaToBuckets(
            trx,
            organizationId,
            eventTs,
            incSlices,
            FlowRunModel.toDelta(existing, 1),
            now,
          )
        }
      }

      // If dismissing an autoblame defect, decrement defectsCaused on the blamed run's originating bucket.
      if (input.dismissedDefect && !priorPayload.override?.dismissedDefect) {
        const runMetrics = FlowRunModel.parseMetricsJson(existing.metricsJson)
        const blamedRunId =
          typeof runMetrics?.blamedFlowRunId === 'string' ? runMetrics.blamedFlowRunId : null
        if (blamedRunId) {
          const blamedRun = await trx
            .selectFrom('flow_runs')
            .selectAll()
            .where('organizationId', '=', organizationId)
            .where('id', '=', blamedRunId)
            .executeTakeFirst()
          if (blamedRun) {
            const dec = MetricsRollupModel.emptyCounters()
            dec.defectsCaused = -1
            const blamedSlices = MetricsRollupModel.expandSlices({
              workspaceId: blamedRun.workspaceId,
              gitRemoteId: blamedRun.gitRemoteId,
              userId: blamedRun.attributedUserId,
              executorType: blamedRun.executorType,
              flowName: blamedRun.flowName,
            })
            await applyDeltaToBuckets(
              trx,
              organizationId,
              blamedRun.endedAt ?? blamedRun.startedAt,
              blamedSlices,
              dec,
              now,
            )
          }
        }
      }

      return normalizeFlowRunRow(updated)
    })
  }

  /** Fetch one flow run by raw or org-scoped ID within an organization. */
  async getFlowRunById(organizationId: string, flowRunId: string): Promise<FlowRun | null> {
    const scopedId = deterministicOrgFlowRunId(organizationId, flowRunId)
    const rows = await this.db
      .selectFrom('flow_runs')
      .selectAll()
      .where('organizationId', '=', organizationId)
      .where('id', 'in', [flowRunId, scopedId])
      .execute()
    if (rows.length === 0) return null
    const matched = rows.find((row) => row.id === flowRunId) ?? rows[0]!
    return normalizeFlowRunRow(matched)
  }

  /** Return the subset of candidate flow run IDs already stored for an organization. */
  async listExistingFlowRunIds(
    organizationId: string,
    candidateIds: readonly string[],
  ): Promise<Set<string>> {
    const uniqueIds = [...new Set(candidateIds)]
    if (uniqueIds.length === 0) return new Set()
    const existing = new Set<string>()
    for (const chunk of chunkArray(uniqueIds, 500)) {
      const rows = await this.db
        .selectFrom('flow_runs')
        .select('id')
        .where('organizationId', '=', organizationId)
        .where('id', 'in', chunk)
        .execute()
      for (const row of rows) {
        existing.add(row.id)
      }
    }
    return existing
  }

  /** Return the earliest recorded `flow_runs.started_at` timestamp for an organization, if any. */
  async getEarliestFlowRunStartedAt(organizationId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('flow_runs')
      .select('startedAt')
      .where('organizationId', '=', organizationId)
      .where('status', '!=', 'running')
      .orderBy('startedAt', 'asc')
      .limit(1)
      .executeTakeFirst()
    return row?.startedAt ?? null
  }

  /** Query scoped rollups (`week`, `month`, or `year` summed from 12 `month` rows) and per-flow summaries. */
  async queryMetrics(query: MetricsQuery): Promise<MetricsQueryResult> {
    const storedGranularity: StoredRollupGranularity =
      query.granularity === 'week' ? 'week' : 'month'
    const fromDate = query.from.slice(0, 10)
    const toDate = query.to.slice(0, 10)
    const fromBucketStart =
      storedGranularity === 'week'
        ? toUtcWeekStart(`${fromDate}T00:00:00.000Z`)
        : toUtcMonthStart(`${fromDate}T00:00:00.000Z`)

    const targetScopeKey = MetricsRollupModel.buildScopeKey({
      workspaceId: query.workspaceId ?? null,
      gitRemoteId: query.gitRemoteId ?? null,
      userId: query.userId ?? null,
      executorType: query.executorType ?? 'all',
      flowName: query.flowName ?? null,
    })

    const rows = await this.db
      .selectFrom('metrics_rollups')
      .selectAll()
      .where('organizationId', '=', query.organizationId)
      .where('scopeKey', '=', targetScopeKey)
      .where('granularity', '=', storedGranularity)
      .where('bucketStart', '>=', fromBucketStart)
      .where('bucketStart', '<=', toDate)
      .orderBy('bucketStart', 'asc')
      .execute()

    const bucketMap = new Map<string, MetricsCounters>()
    for (const row of rows) {
      const counters = MetricsRollupModel.parseCounters(row.countersJson)
      const bucketKey =
        query.granularity === 'year' ? toUtcYearStart(row.bucketStart) : row.bucketStart
      const existing = bucketMap.get(bucketKey) ?? MetricsRollupModel.emptyCounters()
      bucketMap.set(bucketKey, MetricsRollupModel.applyDelta(existing, counters))
    }

    const buckets: MetricsBucketPoint[] = [...bucketMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucketStart, counters]) => ({ bucketStart, counters }))

    const totals = MetricsRollupModel.mergeCounters(buckets.map((b) => b.counters))

    // Query per-flow rollups for the same scope.
    let flowQuery = this.db
      .selectFrom('metrics_rollups')
      .select(['flowName', 'countersJson'])
      .where('organizationId', '=', query.organizationId)
      .where('granularity', '=', storedGranularity)
      .where('bucketStart', '>=', fromBucketStart)
      .where('bucketStart', '<=', toDate)
      .where('flowName', 'is not', null)
      .where('executorType', '=', query.executorType ?? 'all')

    flowQuery = query.workspaceId
      ? flowQuery.where('workspaceId', '=', query.workspaceId)
      : flowQuery.where('workspaceId', 'is', null)
    flowQuery = query.gitRemoteId
      ? flowQuery.where('gitRemoteId', '=', query.gitRemoteId)
      : flowQuery.where('gitRemoteId', 'is', null)
    flowQuery = query.userId
      ? flowQuery.where('userId', '=', query.userId)
      : flowQuery.where('userId', 'is', null)
    if (query.flowName) {
      flowQuery = flowQuery.where('flowName', '=', query.flowName)
    }

    const flowRows = await flowQuery.execute()
    const flowMap = new Map<string, MetricsCounters>()
    for (const row of flowRows) {
      if (!row.flowName) continue
      const existing = flowMap.get(row.flowName) ?? MetricsRollupModel.emptyCounters()
      flowMap.set(
        row.flowName,
        MetricsRollupModel.applyDelta(existing, MetricsRollupModel.parseCounters(row.countersJson)),
      )
    }
    const byFlow: FlowSummaryPoint[] = [...flowMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([flowName, counters]) => ({ flowName, counters }))

    // Recent flow_runs for History / Data drill-down.
    let recentQuery = this.db
      .selectFrom('flow_runs')
      .selectAll()
      .where('organizationId', '=', query.organizationId)
      .where('startedAt', '>=', query.from)
      .where('startedAt', '<=', `${query.to.slice(0, 10)}T23:59:59.999Z`)

    if (query.workspaceId) recentQuery = recentQuery.where('workspaceId', '=', query.workspaceId)
    if (query.gitRemoteId) recentQuery = recentQuery.where('gitRemoteId', '=', query.gitRemoteId)
    if (query.userId) recentQuery = recentQuery.where('ownerUserId', '=', query.userId)
    if (query.ownerType) recentQuery = recentQuery.where('ownerType', '=', query.ownerType)
    if (query.executorType) recentQuery = recentQuery.where('executorType', '=', query.executorType)
    if (query.flowName) recentQuery = recentQuery.where('flowName', '=', query.flowName)

    const rawRecentRuns = await recentQuery.orderBy('startedAt', 'desc').limit(500).execute()
    const recentRuns = rawRecentRuns.map(normalizeFlowRunRow)
    const runIds = recentRuns.map((r) => r.id)
    const modelUsage =
      runIds.length > 0
        ? (
            await this.db
              .selectFrom('flow_run_model_usage')
              .selectAll()
              .where('organizationId', '=', query.organizationId)
              .where('flowRunId', 'in', runIds)
              .execute()
          ).map(normalizeModelUsageRow)
        : []

    // When filtering by ownerType ('user' | 'team'), reduce from filtered flow_runs directly.
    if (query.ownerType) {
      return FlowRunModel.reduceRuns(
        recentRuns.filter((r) => r.status !== 'running'),
        query.granularity,
        modelUsage,
      )
    }

    return {
      granularity: query.granularity,
      totals,
      buckets,
      byFlow,
      recentRuns,
      modelUsage,
    }
  }

  /** Rebuild `flow_runs`-derived rollups for a range after a bulk historical import or repair. */
  async rebuildRollupsForRange(organizationId: string, from: string, to: string): Promise<void> {
    const now = new Date().toISOString()
    await this.db.transaction().execute(async (trx) => {
      const rawRuns = await trx
        .selectFrom('flow_runs')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('status', '!=', 'running')
        .where('startedAt', '>=', from)
        .where('startedAt', '<=', `${to.slice(0, 10)}T23:59:59.999Z`)
        .execute()
      const runs = rawRuns.map(normalizeFlowRunRow)

      await trx
        .deleteFrom('metrics_rollups')
        .where('organizationId', '=', organizationId)
        .where('bucketStart', '>=', from.slice(0, 10))
        .where('bucketStart', '<=', to.slice(0, 10))
        .execute()

      const batchDeltas = new Map<string, BatchRollupEntry>()
      for (const run of runs) {
        accumulateRollupDeltas(
          batchDeltas,
          run.endedAt ?? run.startedAt,
          MetricsRollupModel.expandSlices({
            workspaceId: run.workspaceId,
            gitRemoteId: run.gitRemoteId,
            userId: run.attributedUserId,
            executorType: run.executorType,
            flowName: run.flowName,
          }),
          FlowRunModel.toDelta(run, 1),
        )
      }
      await applyCoalescedRollupDeltas(trx, organizationId, batchDeltas, now)
    })
  }
}

// Helpers ---------------------------------------------------------------------
type BatchRollupEntry = {
  granularity: StoredRollupGranularity
  bucketStart: string
  slice: RollupSlice
  delta: MetricsCounters
}

function toNullableNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  return Number(value)
}

function normalizeFlowRunRow(row: FlowRun): FlowRun {
  return {
    ...row,
    durationMs: toNullableNumber(row.durationMs),
    tokensInput: toNullableNumber(row.tokensInput),
    tokensOutput: toNullableNumber(row.tokensOutput),
    tokensCached: toNullableNumber(row.tokensCached),
    costUsdMicros: toNullableNumber(row.costUsdMicros),
  }
}

function normalizeModelUsageRow(row: FlowRunModelUsage): FlowRunModelUsage {
  return {
    ...row,
    tokensInput: Number(row.tokensInput ?? 0),
    tokensOutput: Number(row.tokensOutput ?? 0),
    tokensCached: Number(row.tokensCached ?? 0),
    costUsdMicros: Number(row.costUsdMicros ?? 0),
    calls: Number(row.calls ?? 1),
  }
}

function buildModelUsageRow(
  organizationId: string,
  flowRunId: string,
  item: FlowRunModelUsageInput,
): FlowRunModelUsage {
  return {
    id: randomUUID(),
    flowRunId,
    organizationId,
    harness: item.harness ?? null,
    model: item.model,
    tokensInput: item.tokensInput ?? 0,
    tokensOutput: item.tokensOutput ?? 0,
    tokensCached: item.tokensCached ?? 0,
    costUsdMicros: item.costUsdMicros ?? 0,
    calls: item.calls ?? 1,
  }
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function addSignedDelta(target: MetricsCounters, delta: MetricsCounters): void {
  target.runs += delta.runs
  target.succeeded += delta.succeeded
  target.failed += delta.failed
  target.cancelled += delta.cancelled
  target.durationMs += delta.durationMs
  target.tokensInput += delta.tokensInput
  target.tokensOutput += delta.tokensOutput
  target.tokensCached += delta.tokensCached
  target.costUsdMicros += delta.costUsdMicros
  target.prsMerged += delta.prsMerged
  target.prsAutorun += delta.prsAutorun
  target.prsAutomerged += delta.prsAutomerged
  target.linesAdded += delta.linesAdded
  target.linesDeleted += delta.linesDeleted
  target.reviewCyclesSum += delta.reviewCyclesSum
  target.reviewCyclesCount += delta.reviewCyclesCount
  target.bugsTracked += delta.bugsTracked
  target.defectsCaused += delta.defectsCaused
  for (const [key, value] of Object.entries(delta.custom)) {
    const next = (target.custom[key] ?? 0) + value
    if (next === 0) {
      delete target.custom[key]
    } else {
      target.custom[key] = next
    }
  }
}

function isZeroDelta(delta: MetricsCounters): boolean {
  return (
    delta.runs === 0 &&
    delta.succeeded === 0 &&
    delta.failed === 0 &&
    delta.cancelled === 0 &&
    delta.durationMs === 0 &&
    delta.tokensInput === 0 &&
    delta.tokensOutput === 0 &&
    delta.tokensCached === 0 &&
    delta.costUsdMicros === 0 &&
    delta.prsMerged === 0 &&
    delta.prsAutorun === 0 &&
    delta.prsAutomerged === 0 &&
    delta.linesAdded === 0 &&
    delta.linesDeleted === 0 &&
    delta.reviewCyclesSum === 0 &&
    delta.reviewCyclesCount === 0 &&
    delta.bugsTracked === 0 &&
    delta.defectsCaused === 0 &&
    Object.keys(delta.custom).length === 0
  )
}

function accumulateRollupDeltas(
  batch: Map<string, BatchRollupEntry>,
  isoTimestamp: string,
  slices: readonly RollupSlice[],
  delta: MetricsCounters,
): void {
  const buckets = MetricsRollupModel.affectedBuckets(isoTimestamp)
  for (const { granularity, bucketStart } of buckets) {
    for (const slice of slices) {
      const key = `${granularity}|${bucketStart}|${slice.scopeKey}`
      let entry = batch.get(key)
      if (!entry) {
        entry = {
          granularity,
          bucketStart,
          slice,
          delta: MetricsRollupModel.emptyCounters(),
        }
        batch.set(key, entry)
      }
      addSignedDelta(entry.delta, delta)
    }
  }
}

async function applyCoalescedRollupDeltas(
  trx: Transaction<DifflabDatabase>,
  organizationId: string,
  batch: Map<string, BatchRollupEntry>,
  now: string,
): Promise<void> {
  const nonZeroEntries = [...batch.entries()]
    .filter(([, entry]) => !isZeroDelta(entry.delta))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entry]) => entry)

  if (nonZeroEntries.length === 0) return

  const scopeKeys = [...new Set(nonZeroEntries.map((entry) => entry.slice.scopeKey))]
  const bucketStarts = [...new Set(nonZeroEntries.map((entry) => entry.bucketStart))]

  const existingRows = await trx
    .selectFrom('metrics_rollups')
    .selectAll()
    .where('organizationId', '=', organizationId)
    .where('scopeKey', 'in', scopeKeys)
    .where('bucketStart', 'in', bucketStarts)
    .forUpdate()
    .execute()

  const existingByKey = new Map(
    existingRows.map((row) => [`${row.granularity}|${row.bucketStart}|${row.scopeKey}`, row]),
  )

  const updates: Array<{ id: string; countersJson: string }> = []
  const inserts: Array<{
    id: string
    organizationId: string
    workspaceId: string | null
    gitRemoteId: string | null
    userId: string | null
    executorType: RollupSlice['executorType']
    flowName: string | null
    granularity: StoredRollupGranularity
    bucketStart: string
    scopeKey: string
    countersJson: string
    updatedAt: string
  }> = []

  for (const entry of nonZeroEntries) {
    const key = `${entry.granularity}|${entry.bucketStart}|${entry.slice.scopeKey}`
    const existing = existingByKey.get(key)
    if (existing) {
      const nextCounters = MetricsRollupModel.applyDelta(
        MetricsRollupModel.parseCounters(existing.countersJson),
        entry.delta,
      )
      updates.push({ id: existing.id, countersJson: JSON.stringify(nextCounters) })
    } else {
      const initialCounters = MetricsRollupModel.applyDelta(
        MetricsRollupModel.emptyCounters(),
        entry.delta,
      )
      inserts.push({
        id: randomUUID(),
        organizationId,
        workspaceId: entry.slice.workspaceId,
        gitRemoteId: entry.slice.gitRemoteId,
        userId: entry.slice.userId,
        executorType: entry.slice.executorType,
        flowName: entry.slice.flowName,
        granularity: entry.granularity,
        bucketStart: entry.bucketStart,
        scopeKey: entry.slice.scopeKey,
        countersJson: JSON.stringify(initialCounters),
        updatedAt: now,
      })
    }
  }

  for (const chunk of chunkArray(inserts, 500)) {
    await trx
      .insertInto('metrics_rollups')
      .values(chunk)
      .onConflict((oc) =>
        oc.columns(['organizationId', 'scopeKey', 'granularity', 'bucketStart']).doNothing(),
      )
      .execute()
  }

  for (const chunk of chunkArray(updates, 500)) {
    const ids = chunk.map((u) => u.id)
    const payloads = chunk.map((u) => u.countersJson)
    await sql`
      UPDATE metrics_rollups AS m
      SET counters_json = v.counters_json, updated_at = ${now}
      FROM unnest(${ids}::text[], ${payloads}::text[]) AS v(id, counters_json)
      WHERE m.id = v.id
    `.execute(trx)
  }
}
function hasMeaningfulFlowRunChange(existing: FlowRun, next: FlowRun): boolean {
  return (
    existing.workspaceId !== next.workspaceId ||
    existing.workspaceKey !== next.workspaceKey ||
    existing.gitRemoteId !== next.gitRemoteId ||
    existing.repoSlug !== next.repoSlug ||
    existing.executorType !== next.executorType ||
    existing.executorId !== next.executorId ||
    existing.ownerType !== next.ownerType ||
    existing.ownerUserId !== next.ownerUserId ||
    existing.ownerTeamId !== next.ownerTeamId ||
    existing.attributedUserId !== next.attributedUserId ||
    existing.externalAuthorRef !== next.externalAuthorRef ||
    existing.humanContribution !== next.humanContribution ||
    existing.attributionJson !== next.attributionJson ||
    existing.parentFlowRunId !== next.parentFlowRunId ||
    existing.flowName !== next.flowName ||
    existing.flowRev !== next.flowRev ||
    existing.status !== next.status ||
    existing.branchName !== next.branchName ||
    existing.externalPrRef !== next.externalPrRef ||
    existing.externalIssueRef !== next.externalIssueRef ||
    existing.durationMs !== next.durationMs ||
    existing.tokensInput !== next.tokensInput ||
    existing.tokensOutput !== next.tokensOutput ||
    existing.tokensCached !== next.tokensCached ||
    existing.costUsdMicros !== next.costUsdMicros ||
    existing.metricsJson !== next.metricsJson ||
    existing.environment !== next.environment ||
    existing.runtimeKind !== next.runtimeKind ||
    existing.currentPhase !== next.currentPhase ||
    existing.logTail !== next.logTail ||
    existing.dispatchJobId !== next.dispatchJobId ||
    existing.startedAt !== next.startedAt ||
    existing.endedAt !== next.endedAt
  )
}

function modelUsageEquals(
  existing: readonly FlowRunModelUsage[],
  incoming: readonly FlowRunModelUsageInput[],
): boolean {
  if (existing.length !== incoming.length) return false
  const normalizeExisting = existing
    .map((item) =>
      JSON.stringify([
        item.harness ?? null,
        item.model,
        item.tokensInput,
        item.tokensOutput,
        item.tokensCached,
        item.costUsdMicros,
        item.calls,
      ]),
    )
    .sort()
  const normalizeIncoming = incoming
    .map((item) =>
      JSON.stringify([
        item.harness ?? null,
        item.model,
        item.tokensInput ?? 0,
        item.tokensOutput ?? 0,
        item.tokensCached ?? 0,
        item.costUsdMicros ?? 0,
        item.calls ?? 1,
      ]),
    )
    .sort()
  return normalizeExisting.every((entry, idx) => entry === normalizeIncoming[idx])
}

function expandUserOnlySlices(input: {
  workspaceId: string | null
  gitRemoteId: string | null
  userId: string
  executorType: FlowRun['executorType']
  flowName: string
}): RollupSlice[] {
  return MetricsRollupModel.expandSlices(input).filter((slice) => slice.userId === input.userId)
}

async function applyDeltaToBuckets(
  trx: Transaction<DifflabDatabase>,
  organizationId: string,
  isoTimestamp: string,
  slices: readonly RollupSlice[],
  delta: MetricsCounters,
  now: string,
): Promise<void> {
  const buckets = MetricsRollupModel.affectedBuckets(isoTimestamp)

  for (const { granularity, bucketStart } of buckets) {
    for (const slice of slices) {
      const existing = await trx
        .selectFrom('metrics_rollups')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('scopeKey', '=', slice.scopeKey)
        .where('granularity', '=', granularity)
        .where('bucketStart', '=', bucketStart)
        .forUpdate()
        .executeTakeFirst()

      if (existing) {
        const nextCounters = MetricsRollupModel.applyDelta(
          MetricsRollupModel.parseCounters(existing.countersJson),
          delta,
        )
        await trx
          .updateTable('metrics_rollups')
          .set({
            countersJson: JSON.stringify(nextCounters),
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .execute()
      } else {
        const initialCounters = MetricsRollupModel.applyDelta(
          MetricsRollupModel.emptyCounters(),
          delta,
        )
        await trx
          .insertInto('metrics_rollups')
          .values({
            id: randomUUID(),
            organizationId,
            workspaceId: slice.workspaceId,
            gitRemoteId: slice.gitRemoteId,
            userId: slice.userId,
            executorType: slice.executorType,
            flowName: slice.flowName,
            granularity,
            bucketStart,
            scopeKey: slice.scopeKey,
            countersJson: JSON.stringify(initialCounters),
            updatedAt: now,
          })
          .onConflict((oc) =>
            oc.columns(['organizationId', 'scopeKey', 'granularity', 'bucketStart']).doNothing(),
          )
          .execute()
      }
    }
  }
}

type ResolvedOrgFlowRun = {
  sourceId: string
  targetId: string
  run: FlowRunInput
  scopedInput: FlowRunInput
  existing: FlowRun | undefined
}

function resolveOrgFlowRunTargets(
  organizationId: string,
  dedupedRuns: readonly FlowRunInput[],
  scopedIdBySourceId: ReadonlyMap<string, string>,
  existingById: ReadonlyMap<string, FlowRun>,
): ResolvedOrgFlowRun[] {
  const prelim: Array<{
    sourceId: string
    targetId: string
    run: FlowRunInput
    existing: FlowRun | undefined
  }> = []
  const targetIdBySourceId = new Map<string, string>()

  for (const run of dedupedRuns) {
    const scopedId = scopedIdBySourceId.get(run.id)!
    const existingScoped = existingById.get(scopedId)
    const existingRaw = existingById.get(run.id)

    let targetId: string | null = null
    let existing: FlowRun | undefined
    if (existingScoped && existingScoped.organizationId === organizationId) {
      targetId = scopedId
      existing = existingScoped
    } else if (!existingRaw || existingRaw.organizationId === organizationId) {
      targetId = run.id
      existing = existingRaw
    } else if (!existingScoped) {
      targetId = scopedId
      existing = undefined
    }

    if (!targetId) continue
    targetIdBySourceId.set(run.id, targetId)
    prelim.push({ sourceId: run.id, targetId, run, existing })
  }

  return prelim.map(({ sourceId, targetId, run, existing }) => {
    let resolvedParentId = run.parentFlowRunId ?? null
    if (resolvedParentId) {
      const remappedInBatch = targetIdBySourceId.get(resolvedParentId)
      if (remappedInBatch) {
        resolvedParentId = remappedInBatch
      } else {
        const scopedParentId = deterministicOrgFlowRunId(organizationId, resolvedParentId)
        if (existingById.get(scopedParentId)?.organizationId === organizationId) {
          resolvedParentId = scopedParentId
        }
      }
    }
    const scopedInput: FlowRunInput =
      targetId !== run.id || resolvedParentId !== (run.parentFlowRunId ?? null)
        ? { ...run, id: targetId, parentFlowRunId: resolvedParentId }
        : run
    return { sourceId, targetId, run, scopedInput, existing }
  })
}

/** Derive the deterministic org-scoped `flow_runs.id` used when another org already owns `sourceRunId`. */
export function deterministicOrgFlowRunId(organizationId: string, sourceRunId: string): string {
  const hex = createHash('sha256')
    .update(`difflab:org-flow-run:v1:${organizationId}:${sourceRunId}`)
    .digest('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}
