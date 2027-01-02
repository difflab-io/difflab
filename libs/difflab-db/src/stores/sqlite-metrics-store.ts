import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { LOCAL_ORGANIZATION_ID } from '../schema/common.js'
import type { CoreDatabase, DifflabDatabase } from '../schema/index.js'
import {
  FlowRunModel,
  FlowRunModelUsageModel,
  type FlowRun,
  type FlowRunInput,
  type FlowRunModelUsage,
  type FlowRunModelUsageInput,
  type MetricsQuery,
  type MetricsQueryResult,
} from '../schema/metrics.js'
import type { MetricsStore } from './metrics-store.js'

// Types -----------------------------------------------------------------------
/** Input for starting a local flow run via MCP `flow_event(kind: 'start')`. */
export type StartLocalFlowRunInput = {
  id?: string
  workspaceKey?: string | null
  repoSlug?: string | null
  flowName: string
  flowRev?: string | null
  branchName?: string | null
  externalIssueRef?: string | null
  parentFlowRunId?: string | null
  executorId?: string
  startedAt?: string
}

/** Input for recording a phase transition via MCP `flow_event(kind: 'phase')`. */
export type RecordFlowPhaseInput = {
  flowRunId: string
  phaseName: string
  phaseStatus: 'started' | 'completed' | 'blocked' | 'failed'
  currentStep?: number
  totalSteps?: number
  metricsJson?: Record<string, unknown>
  at?: string
}

/** Input for finishing a local flow run via MCP `flow_event(kind: 'finish')`. */
export type FinishLocalFlowRunInput = {
  flowRunId: string
  status: 'succeeded' | 'failed' | 'cancelled'
  externalPrRef?: string | null
  externalIssueRef?: string | null
  metricsJson?: Record<string, unknown>
  ownerType?: FlowRun['ownerType']
  ownerUserId?: string | null
  ownerTeamId?: string | null
  humanContribution?: FlowRun['humanContribution']
  attributionJson?: Record<string, unknown> | null
  modelUsage?: FlowRunModelUsageInput[]
  endedAt?: string
}

/** Input for attaching host-level harness token and USD spend to a local flow run. */
export type AttachUsageInput = {
  flowRunId?: string
  tokensInput?: number | null
  tokensOutput?: number | null
  tokensCached?: number | null
  costUsdMicros?: number | null
  modelUsage?: FlowRunModelUsageInput[]
}

// API -------------------------------------------------------------------------
/** SQLite `MetricsStore` for local-only mode: user-scoped `flow_runs` outbox + in-memory reduction. */
export class SqliteMetricsStore implements MetricsStore {
  private readonly db: Kysely<CoreDatabase>

  constructor(db: Kysely<DifflabDatabase> | Kysely<CoreDatabase>) {
    this.db = db as Kysely<CoreDatabase>
  }

  /** Insert `flow_runs` (and optional `flow_run_model_usage`) rows into `local.sqlite` with `synced_at = null`. */
  async recordFlowRuns(
    organizationId: string,
    runs: FlowRunInput[],
  ): Promise<{ acceptedIds: string[] }> {
    const acceptedIds: string[] = []
    const orgId = organizationId || LOCAL_ORGANIZATION_ID
    for (const run of runs) {
      const row = FlowRunModel.fromInput(orgId, run, null)
      const inserted = await this.db
        .insertInto('flow_runs')
        .values(row)
        .onConflict((oc) => oc.column('id').doNothing())
        .returning('id')
        .executeTakeFirst()

      if (inserted && run.modelUsage && run.modelUsage.length > 0) {
        await this.replaceModelUsage(run.id, orgId, run.modelUsage)
      }
      acceptedIds.push(run.id)
    }
    return { acceptedIds }
  }

  /** Start a new local flow run (`status = 'running'`, `synced_at = null`) and return its ID. */
  async startFlowRun(input: StartLocalFlowRunInput): Promise<{ flowRunId: string }> {
    const flowRunId = input.id ?? randomUUID()
    const startedAt = input.startedAt ?? new Date().toISOString()
    await this.recordFlowRuns(LOCAL_ORGANIZATION_ID, [
      {
        id: flowRunId,
        workspaceKey: input.workspaceKey ?? null,
        repoSlug: input.repoSlug ?? null,
        executorType: 'human',
        executorId: input.executorId ?? 'local',
        ownerType: 'user',
        ownerUserId: input.executorId ?? 'local',
        attributedUserId: input.executorId ?? 'local',
        flowName: input.flowName,
        flowRev: input.flowRev ?? null,
        status: 'running',
        branchName: input.branchName ?? null,
        externalIssueRef: input.externalIssueRef ?? null,
        parentFlowRunId: input.parentFlowRunId ?? null,
        startedAt,
      },
    ])
    return { flowRunId }
  }

  /** Append a phase transition and shallow-merge optional mid-run metrics into `metrics_json`. */
  async recordPhaseEvent(input: RecordFlowPhaseInput): Promise<FlowRun | null> {
    const existing = await this.getFlowRunById(LOCAL_ORGANIZATION_ID, input.flowRunId)
    if (!existing) return null

    const currentMetrics = FlowRunModel.parseMetricsJson(existing.metricsJson) ?? {}
    const phases = Array.isArray(currentMetrics.phases) ? [...currentMetrics.phases] : []
    phases.push({
      phaseName: input.phaseName,
      phaseStatus: input.phaseStatus,
      ...(input.currentStep !== undefined ? { currentStep: input.currentStep } : {}),
      ...(input.totalSteps !== undefined ? { totalSteps: input.totalSteps } : {}),
      at: input.at ?? new Date().toISOString(),
    })

    const mergedMetrics: Record<string, unknown> = {
      ...currentMetrics,
      ...(input.metricsJson ?? {}),
      ...(input.currentStep !== undefined ? { currentStep: input.currentStep } : {}),
      ...(input.totalSteps !== undefined ? { totalSteps: input.totalSteps } : {}),
      phases,
    }

    const updated = await this.db
      .updateTable('flow_runs')
      .set({ metricsJson: JSON.stringify(mergedMetrics), syncedAt: null })
      .where('id', '=', input.flowRunId)
      .returningAll()
      .executeTakeFirst()
    return updated ?? null
  }

  /** Finalize a local flow run with terminal status, `duration_ms`, attribution, and final `metrics_json`. */
  async finishFlowRun(
    input: FinishLocalFlowRunInput,
  ): Promise<{ flowRunId: string; durationMs: number } | null> {
    const existing = await this.getFlowRunById(LOCAL_ORGANIZATION_ID, input.flowRunId)
    if (!existing) return null

    const endedAt = input.endedAt ?? new Date().toISOString()
    const durationMs = Math.max(0, Date.parse(endedAt) - Date.parse(existing.startedAt))
    const mergedMetrics: Record<string, unknown> | null =
      input.metricsJson || existing.metricsJson
        ? {
            ...(FlowRunModel.parseMetricsJson(existing.metricsJson) ?? {}),
            ...(input.metricsJson ?? {}),
          }
        : null

    const ownership =
      input.ownerType !== undefined ||
      input.ownerUserId !== undefined ||
      input.ownerTeamId !== undefined
        ? FlowRunModel.resolveOwnership({
            ownerType: input.ownerType,
            ownerUserId: input.ownerUserId !== undefined ? input.ownerUserId : existing.ownerUserId,
            ownerTeamId: input.ownerTeamId !== undefined ? input.ownerTeamId : existing.ownerTeamId,
            attributedUserId: existing.attributedUserId,
          })
        : null
    const usageTotals = FlowRunModelUsageModel.summarize(input.modelUsage)

    await this.db
      .updateTable('flow_runs')
      .set({
        status: input.status,
        endedAt,
        durationMs,
        externalPrRef: input.externalPrRef ?? existing.externalPrRef,
        externalIssueRef: input.externalIssueRef ?? existing.externalIssueRef,
        ...(ownership
          ? {
              ownerType: ownership.ownerType,
              ownerUserId: ownership.ownerUserId,
              ownerTeamId: ownership.ownerTeamId,
              attributedUserId: ownership.attributedUserId,
            }
          : {}),
        humanContribution: input.humanContribution ?? existing.humanContribution,
        attributionJson: input.attributionJson
          ? JSON.stringify(input.attributionJson)
          : existing.attributionJson,
        ...(usageTotals
          ? {
              tokensInput: usageTotals.tokensInput,
              tokensOutput: usageTotals.tokensOutput,
              tokensCached: usageTotals.tokensCached,
              costUsdMicros: usageTotals.costUsdMicros,
            }
          : {}),
        metricsJson: mergedMetrics ? JSON.stringify(mergedMetrics) : null,
        syncedAt: null,
      })
      .where('id', '=', input.flowRunId)
      .execute()

    if (input.modelUsage && input.modelUsage.length > 0) {
      await this.replaceModelUsage(input.flowRunId, existing.organizationId, input.modelUsage)
    }

    return { flowRunId: input.flowRunId, durationMs }
  }

  /** Replace per-model usage rows for a local flow run and mark it unsynced. */
  async replaceModelUsage(
    flowRunId: string,
    organizationId: string,
    usage: readonly FlowRunModelUsageInput[],
  ): Promise<void> {
    await this.db.deleteFrom('flow_run_model_usage').where('flowRunId', '=', flowRunId).execute()
    if (usage.length > 0) {
      await this.db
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
    await this.db
      .updateTable('flow_runs')
      .set({ syncedAt: null })
      .where('id', '=', flowRunId)
      .execute()
  }

  /** List per-model usage rows for a batch of local flow run IDs. */
  async listModelUsageForRuns(flowRunIds: readonly string[]): Promise<FlowRunModelUsage[]> {
    if (flowRunIds.length === 0) return []
    return await this.db
      .selectFrom('flow_run_model_usage')
      .selectAll()
      .where('flowRunId', 'in', [...flowRunIds])
      .execute()
  }

  /** Attach host-level harness token and USD spend to a specific or most recent local flow run. */
  async attachUsage(input: AttachUsageInput): Promise<FlowRun | null> {
    const target = input.flowRunId
      ? await this.db
          .selectFrom('flow_runs')
          .selectAll()
          .where('id', '=', input.flowRunId)
          .executeTakeFirst()
      : await this.db
          .selectFrom('flow_runs')
          .selectAll()
          .orderBy('startedAt', 'desc')
          .limit(1)
          .executeTakeFirst()

    if (!target) return null

    let mergedModelUsage: FlowRunModelUsageInput[] | undefined
    if (input.modelUsage && input.modelUsage.length > 0) {
      const existingRows = await this.listModelUsageForRuns([target.id])
      const incomingHarnesses = new Set(input.modelUsage.map((item) => item.harness ?? null))
      const preserved: FlowRunModelUsageInput[] = existingRows
        .filter((row) => !incomingHarnesses.has(row.harness ?? null))
        .map((row) => ({
          harness: row.harness,
          model: row.model,
          tokensInput: row.tokensInput,
          tokensOutput: row.tokensOutput,
          tokensCached: row.tokensCached,
          costUsdMicros: row.costUsdMicros,
          calls: row.calls,
        }))
      mergedModelUsage = [...preserved, ...input.modelUsage]
      await this.replaceModelUsage(target.id, target.organizationId, mergedModelUsage)
    }

    const usageTotals = FlowRunModelUsageModel.summarize(mergedModelUsage)

    const updated = await this.db
      .updateTable('flow_runs')
      .set({
        tokensInput: usageTotals
          ? usageTotals.tokensInput
          : (input.tokensInput ?? target.tokensInput),
        tokensOutput: usageTotals
          ? usageTotals.tokensOutput
          : (input.tokensOutput ?? target.tokensOutput),
        tokensCached: usageTotals
          ? usageTotals.tokensCached
          : (input.tokensCached ?? target.tokensCached),
        costUsdMicros: usageTotals
          ? usageTotals.costUsdMicros
          : (input.costUsdMicros ?? target.costUsdMicros),
        syncedAt: null,
      })
      .where('id', '=', target.id)
      .returningAll()
      .executeTakeFirst()
    return updated ?? null
  }

  /** List completed unsynced local `flow_runs` for `difflab sync` drain. */
  async listUnsyncedFlowRuns(filter?: {
    workspaceKey?: string | null
    repoSlug?: string | null
  }): Promise<FlowRun[]> {
    let query = this.db
      .selectFrom('flow_runs')
      .selectAll()
      .where('syncedAt', 'is', null)
      .where('status', '!=', 'running')

    if (filter?.workspaceKey) {
      query = query.where('workspaceKey', '=', filter.workspaceKey)
    }
    if (filter?.repoSlug) {
      query = query.where('repoSlug', '=', filter.repoSlug)
    }
    return await query.orderBy('startedAt', 'asc').execute()
  }

  /** Stamp `synced_at` on local `flow_runs` accepted by `/api/workspaces/:key/sync/commit`. */
  async markFlowRunsSynced(
    ids: readonly string[],
    syncedAt = new Date().toISOString(),
  ): Promise<number> {
    if (ids.length === 0) return 0
    const result = await this.db
      .updateTable('flow_runs')
      .set({ syncedAt })
      .where('id', 'in', [...ids])
      .executeTakeFirst()
    return Number(result.numUpdatedRows ?? 0)
  }

  /** Refresh metadata on an unsynced backfilled local flow run when the artifact parser improves. */
  async refreshBackfilledRun(
    id: string,
    patch: {
      flowName?: string
      branchName?: string | null
      externalPrRef: string | null
      externalIssueRef?: string | null
      metricsJson: string | null
    },
  ): Promise<void> {
    await this.db
      .updateTable('flow_runs')
      .set({
        ...(patch.flowName ? { flowName: patch.flowName } : {}),
        ...(patch.branchName !== undefined ? { branchName: patch.branchName } : {}),
        externalPrRef: patch.externalPrRef,
        ...(patch.externalIssueRef !== undefined
          ? { externalIssueRef: patch.externalIssueRef }
          : {}),
        metricsJson: patch.metricsJson,
      })
      .where('id', '=', id)
      .where('syncedAt', 'is', null)
      .execute()
  }

  /** No-op in local-only SQLite mode (forge PR webhooks require cloud PostgreSQL). */
  async recordMergedPr(): Promise<void> {}

  /** No-op in local-only SQLite mode (tracker bug webhooks require cloud PostgreSQL). */
  async recordBugEvent(): Promise<void> {}

  /** No-op in local-only SQLite mode. */
  async applyDefectDelta(): Promise<void> {}

  /** No-op in local-only SQLite mode (admin overrides apply in cloud PostgreSQL). */
  async overrideAttribution(): Promise<FlowRun | null> {
    return null
  }

  /** Fetch one local flow run by ID. */
  async getFlowRunById(_organizationId: string, flowRunId: string): Promise<FlowRun | null> {
    const row = await this.db
      .selectFrom('flow_runs')
      .selectAll()
      .where('id', '=', flowRunId)
      .executeTakeFirst()
    return row ?? null
  }

  /** Return the subset of candidate flow run IDs already stored locally. */
  async listExistingFlowRunIds(
    _organizationId: string,
    candidateIds: readonly string[],
  ): Promise<Set<string>> {
    const uniqueIds = [...new Set(candidateIds)]
    if (uniqueIds.length === 0) return new Set()
    const existing = new Set<string>()
    for (let i = 0; i < uniqueIds.length; i += 500) {
      const chunk = uniqueIds.slice(i, i + 500)
      const rows = await this.db
        .selectFrom('flow_runs')
        .select('id')
        .where('id', 'in', chunk)
        .execute()
      for (const row of rows) {
        existing.add(row.id)
      }
    }
    return existing
  }

  /** Return the earliest recorded local `flow_runs.started_at` timestamp, if any. */
  async getEarliestFlowRunStartedAt(): Promise<string | null> {
    const row = await this.db
      .selectFrom('flow_runs')
      .select('startedAt')
      .where('status', '!=', 'running')
      .orderBy('startedAt', 'asc')
      .limit(1)
      .executeTakeFirst()
    return row?.startedAt ?? null
  }

  /** Reduce user-scoped local `flow_runs` in memory using the shared TypeScript reducer. */
  async queryMetrics(query: MetricsQuery): Promise<MetricsQueryResult> {
    let q = this.db
      .selectFrom('flow_runs')
      .selectAll()
      .where('status', '!=', 'running')
      .where('startedAt', '>=', query.from)
      .where('startedAt', '<=', `${query.to.slice(0, 10)}T23:59:59.999Z`)

    if (query.workspaceId) q = q.where('workspaceId', '=', query.workspaceId)
    if (query.gitRemoteId) q = q.where('gitRemoteId', '=', query.gitRemoteId)
    if (query.userId) q = q.where('ownerUserId', '=', query.userId)
    if (query.ownerType) q = q.where('ownerType', '=', query.ownerType)
    if (query.executorType) q = q.where('executorType', '=', query.executorType)
    if (query.flowName) q = q.where('flowName', '=', query.flowName)

    const runs = await q.orderBy('startedAt', 'asc').execute()
    const modelUsage = await this.listModelUsageForRuns(runs.map((r) => r.id))
    return FlowRunModel.reduceRuns(runs, query.granularity, modelUsage)
  }

  /** No-op in local-only SQLite mode (no rollup table stored in SQLite). */
  async rebuildRollupsForRange(): Promise<void> {}
}
