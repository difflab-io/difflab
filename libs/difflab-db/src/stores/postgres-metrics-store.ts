import { randomUUID } from 'node:crypto'
import type { Kysely, Transaction } from 'kysely'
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
   * - Brand-new runs insert and increment rollups (unless `status = 'running'`).
   * - Identical duplicate retries are no-ops (idempotent).
   * - Enriched or transitioned re-syncs (for example `running -> succeeded` or added PR/LOC/spend)
   *   subtract the previous rollup delta, update `flow_runs` while preserving any admin attribution
   *   override, replace `flow_run_model_usage` when non-empty usage changes, and apply the new delta.
   */
  async recordFlowRuns(
    organizationId: string,
    runs: FlowRunInput[],
  ): Promise<{ acceptedIds: string[] }> {
    if (runs.length === 0) return { acceptedIds: [] }
    const acceptedIds: string[] = []
    const now = new Date().toISOString()

    await this.db.transaction().execute(async (trx) => {
      for (const run of runs) {
        const row = FlowRunModel.fromInput(organizationId, run, now)
        const inserted = await trx
          .insertInto('flow_runs')
          .values(row)
          .onConflict((oc) => oc.column('id').doNothing())
          .returning('id')
          .executeTakeFirst()

        acceptedIds.push(run.id)
        if (inserted) {
          if (run.modelUsage && run.modelUsage.length > 0) {
            await insertModelUsageRows(trx, organizationId, row.id, run.modelUsage)
          }

          if (row.status === 'running') {
            continue
          }

          const delta = FlowRunModel.toDelta(row, 1)
          const slices = MetricsRollupModel.expandSlices({
            workspaceId: row.workspaceId,
            gitRemoteId: row.gitRemoteId,
            userId: row.attributedUserId,
            executorType: row.executorType,
            flowName: row.flowName,
          })
          await applyDeltaToBuckets(
            trx,
            organizationId,
            row.endedAt ?? row.startedAt,
            slices,
            delta,
            now,
          )
          continue
        }

        // Existing run ID: lock row within this org to decide between idempotent no-op and delta update.
        const existing = await trx
          .selectFrom('flow_runs')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .where('id', '=', row.id)
          .forUpdate()
          .executeTakeFirst()
        if (!existing) {
          continue
        }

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

        const incomingUsage = run.modelUsage && run.modelUsage.length > 0 ? run.modelUsage : null
        let usageChanged = false
        if (incomingUsage) {
          const existingUsage = await trx
            .selectFrom('flow_run_model_usage')
            .selectAll()
            .where('organizationId', '=', organizationId)
            .where('flowRunId', '=', row.id)
            .execute()
          usageChanged = !modelUsageEquals(existingUsage, incomingUsage)
        }

        const rowChanged = hasMeaningfulFlowRunChange(existing, merged)
        if (!rowChanged && !usageChanged) {
          // True duplicate retry: stay idempotent without touching rollups or usage.
          continue
        }

        if (rowChanged) {
          if (existing.status !== 'running') {
            const oldDelta = FlowRunModel.toDelta(existing, -1)
            const oldSlices = MetricsRollupModel.expandSlices({
              workspaceId: existing.workspaceId,
              gitRemoteId: existing.gitRemoteId,
              userId: existing.attributedUserId,
              executorType: existing.executorType,
              flowName: existing.flowName,
            })
            await applyDeltaToBuckets(
              trx,
              organizationId,
              existing.endedAt ?? existing.startedAt,
              oldSlices,
              oldDelta,
              now,
            )
          }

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
              startedAt: merged.startedAt,
              endedAt: merged.endedAt,
              syncedAt: merged.syncedAt,
            })
            .where('organizationId', '=', organizationId)
            .where('id', '=', row.id)
            .execute()

          if (merged.status !== 'running') {
            const newDelta = FlowRunModel.toDelta(merged, 1)
            const newSlices = MetricsRollupModel.expandSlices({
              workspaceId: merged.workspaceId,
              gitRemoteId: merged.gitRemoteId,
              userId: merged.attributedUserId,
              executorType: merged.executorType,
              flowName: merged.flowName,
            })
            await applyDeltaToBuckets(
              trx,
              organizationId,
              merged.endedAt ?? merged.startedAt,
              newSlices,
              newDelta,
              now,
            )
          }
        }

        if (incomingUsage && usageChanged) {
          await trx
            .deleteFrom('flow_run_model_usage')
            .where('organizationId', '=', organizationId)
            .where('flowRunId', '=', row.id)
            .execute()
          await insertModelUsageRows(trx, organizationId, row.id, incomingUsage)
        }
      }
    })

    return { acceptedIds }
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
      const existing = await trx
        .selectFrom('flow_runs')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('id', '=', flowRunId)
        .forUpdate()
        .executeTakeFirst()

      if (!existing) return null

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

      return updated
    })
  }

  /** Fetch one flow run by ID within an organization. */
  async getFlowRunById(organizationId: string, flowRunId: string): Promise<FlowRun | null> {
    const row = await this.db
      .selectFrom('flow_runs')
      .selectAll()
      .where('organizationId', '=', organizationId)
      .where('id', '=', flowRunId)
      .executeTakeFirst()
    return row ?? null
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

    const recentRuns = await recentQuery.orderBy('startedAt', 'desc').limit(500).execute()
    const runIds = recentRuns.map((r) => r.id)
    const modelUsage =
      runIds.length > 0
        ? await this.db
            .selectFrom('flow_run_model_usage')
            .selectAll()
            .where('organizationId', '=', query.organizationId)
            .where('flowRunId', 'in', runIds)
            .execute()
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
      const runs = await trx
        .selectFrom('flow_runs')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('status', '!=', 'running')
        .where('startedAt', '>=', from)
        .where('startedAt', '<=', `${to.slice(0, 10)}T23:59:59.999Z`)
        .execute()

      await trx
        .deleteFrom('metrics_rollups')
        .where('organizationId', '=', organizationId)
        .where('bucketStart', '>=', from.slice(0, 10))
        .where('bucketStart', '<=', to.slice(0, 10))
        .execute()

      for (const run of runs) {
        const delta = FlowRunModel.toDelta(run, 1)
        const slices = MetricsRollupModel.expandSlices({
          workspaceId: run.workspaceId,
          gitRemoteId: run.gitRemoteId,
          userId: run.attributedUserId,
          executorType: run.executorType,
          flowName: run.flowName,
        })
        await applyDeltaToBuckets(
          trx,
          organizationId,
          run.endedAt ?? run.startedAt,
          slices,
          delta,
          now,
        )
      }
    })
  }
}

// Helpers ---------------------------------------------------------------------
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

async function insertModelUsageRows(
  trx: Transaction<DifflabDatabase>,
  organizationId: string,
  flowRunId: string,
  usage: readonly FlowRunModelUsageInput[],
): Promise<void> {
  await trx
    .insertInto('flow_run_model_usage')
    .values(
      usage.map((item) => ({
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
      })),
    )
    .execute()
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
