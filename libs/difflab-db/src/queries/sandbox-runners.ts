import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import type { DatabaseConfig } from '../db.js'
import {
  DEFAULT_LOCAL_JOB_LEASE_MS,
  DEFAULT_REMOTE_JOB_LEASE_MS,
  DEFAULT_RUNNER_PRESENCE_LEASE_MS,
  FlowDispatchJobModel,
  SandboxPolicyModel,
  SandboxRunnerModel,
  validateOrganizationId,
  type DifflabDatabase,
  type DispatchAssignedTarget,
  type DispatchExecutionTarget,
  type DispatchSourceKind,
  type ExecutorType,
  type FlowDispatchJob,
  type FlowDispatchJobStatus,
  type MuxBackend,
  type SandboxLocalInterruptionPolicy,
  type SandboxPolicy,
  type SandboxRunner,
  type SandboxRunnerEnvironment,
  type SandboxRunnerStatus,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Input for registering or updating a connected sandbox runner daemon. */
export type RegisterSandboxRunnerInput = {
  readonly organizationId: string
  readonly userId?: string | null
  readonly sandboxId?: string | null
  readonly environment: SandboxRunnerEnvironment
  readonly runnerKey: string
  readonly displayName: string
  readonly muxBackend: MuxBackend
  readonly muxSession?: string
  readonly defaultHarness?: string | null
  readonly maxConcurrency: number
  readonly workstationConfigSha256?: string | null
  readonly presenceLeaseMs?: number
  readonly nowIso?: string
}

/** Input for refreshing a runner presence lease and live active job count. */
export type HeartbeatSandboxRunnerInput = {
  readonly runnerId: string
  readonly activeJobs?: number
  readonly status?: SandboxRunnerStatus
  readonly workstationConfigSha256?: string | null
  readonly presenceLeaseMs?: number
  readonly nowIso?: string
}

/** Input for enqueueing a durable flow dispatch job. */
export type EnqueueFlowDispatchJobInput = {
  readonly id?: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly workspaceKey: string
  readonly targetUserId: string
  readonly requestedByUserId: string
  readonly flowRunId?: string
  readonly parentFlowRunId?: string | null
  readonly executorType?: ExecutorType
  readonly executorId?: string
  readonly attributedUserId?: string | null
  readonly externalAuthorRef?: string | null
  readonly repoUrl?: string | null
  readonly repoSlug?: string | null
  readonly branchName?: string | null
  readonly flowName: string
  readonly prompt?: string | null
  readonly command?: string | null
  readonly sourceKind: DispatchSourceKind
  readonly externalRef?: string | null
  readonly executionTarget: DispatchExecutionTarget
  readonly assignedTarget: DispatchAssignedTarget
  readonly targetSandboxId?: string | null
  readonly workstationConfigSha256?: string | null
  readonly muxBackend?: MuxBackend | null
  readonly maxAttempts?: number
  readonly nowIso?: string
}

/** Input for atomically claiming the next eligible job for a connected runner. */
export type ClaimNextFlowDispatchJobInput = {
  readonly runnerId: string
  readonly leaseTtlMs?: number
  readonly nowIso?: string
}

/** Claimed flow dispatch job paired with its freshly minted lease token. */
export type ClaimedFlowDispatchJob = {
  readonly job: FlowDispatchJob
  readonly leaseToken: string
  readonly leaseExpiresAt: string
}

/** Input for marking a claimed job as running with mux and harness metadata. */
export type MarkJobStartedInput = {
  readonly jobId: string
  readonly leaseToken: string
  readonly muxBackend?: MuxBackend | null
  readonly muxSession?: string | null
  readonly muxWindow?: string | null
  readonly harnessKind?: string | null
  readonly conversationId?: string | null
  readonly sandboxSessionId?: string | null
  readonly leaseTtlMs?: number
  readonly nowIso?: string
}

/** Input for renewing a running job lease and optionally recording harness metadata. */
export type RenewJobLeaseInput = {
  readonly jobId: string
  readonly leaseToken: string
  readonly leaseTtlMs?: number
  readonly conversationId?: string | null
  readonly muxWindow?: string | null
  readonly nowIso?: string
}

/** Input for completing a running job under an active lease token. */
export type MarkJobCompletedInput = {
  readonly jobId: string
  readonly leaseToken: string
  readonly resultFlowPath?: string | null
  readonly conversationId?: string | null
  readonly nowIso?: string
}

/** Input for failing a running job under an active lease token. */
export type MarkJobFailedInput = {
  readonly jobId: string
  readonly leaseToken: string
  readonly errorMessage: string
  readonly nowIso?: string
}

/** Outcome of an expired-lease sweep entry. */
export type ExpiredLeaseOutcome = {
  readonly jobId: string
  readonly organizationId: string
  readonly previousTarget: DispatchAssignedTarget
  readonly action: 'requeued_remote' | 'requeued_local' | 'marked_interrupted' | 'marked_failed'
  readonly job: FlowDispatchJob
}

/** Input for saving organization-level sandbox runner policy and tool defaults. */
export type UpsertSandboxPolicyInput = {
  readonly organizationId: string
  readonly miseToml?: string
  readonly fnoxToml?: string | null
  readonly harnessConfigJson?: string | null
  readonly presenceLeaseMs?: number
  readonly localJobLeaseMs?: number
  readonly remoteJobLeaseMs?: number
  readonly localInterruptionPolicy?: SandboxLocalInterruptionPolicy
  readonly updatedByUserId?: string | null
  readonly nowIso?: string
}

/** Filter options for listing online runners or dispatch jobs. */
export type ListRunnersFilter = {
  readonly environment?: SandboxRunnerEnvironment
  readonly userId?: string
  readonly sandboxId?: string
  readonly nowIso?: string
}

/** Filter options for listing dispatch jobs. */
export type ListDispatchJobsFilter = {
  readonly statuses?: readonly FlowDispatchJobStatus[]
  readonly runnerId?: string
  readonly workspaceKey?: string
  readonly repoSlug?: string
  readonly limit?: number
}

// API -------------------------------------------------------------------------
/** Create dual-dialect (SQLite + PostgreSQL) runner, dispatch queue, and sandbox policy queries. */
export function createSandboxRunnerQueries(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'],
) {
  return {
    async getPolicy(organizationId: string): Promise<SandboxPolicy | null> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('sandbox_policies')
        .selectAll()
        .where('organizationId', '=', orgId)
        .executeTakeFirst()
      return row ? SandboxPolicyModel.parse(row) : null
    },

    async upsertPolicy(input: UpsertSandboxPolicyInput): Promise<SandboxPolicy> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const existing = await this.getPolicy(orgId)
      const miseToml = input.miseToml ?? existing?.miseToml ?? ''
      const fnoxToml = input.fnoxToml !== undefined ? input.fnoxToml : (existing?.fnoxToml ?? null)
      const harnessConfigJson =
        input.harnessConfigJson !== undefined
          ? input.harnessConfigJson
          : (existing?.harnessConfigJson ?? null)
      const presenceLeaseMs =
        input.presenceLeaseMs ?? existing?.presenceLeaseMs ?? DEFAULT_RUNNER_PRESENCE_LEASE_MS
      const localJobLeaseMs =
        input.localJobLeaseMs ?? existing?.localJobLeaseMs ?? DEFAULT_LOCAL_JOB_LEASE_MS
      const remoteJobLeaseMs =
        input.remoteJobLeaseMs ?? existing?.remoteJobLeaseMs ?? DEFAULT_REMOTE_JOB_LEASE_MS
      const localInterruptionPolicy =
        input.localInterruptionPolicy ?? existing?.localInterruptionPolicy ?? 'mark-interrupted'
      const sha256 = hashPolicy(miseToml, fnoxToml, harnessConfigJson)

      if (existing) {
        const updated = await db
          .updateTable('sandbox_policies')
          .set({
            miseToml,
            fnoxToml,
            harnessConfigJson,
            presenceLeaseMs,
            localJobLeaseMs,
            remoteJobLeaseMs,
            localInterruptionPolicy,
            sha256,
            updatedByUserId: input.updatedByUserId ?? existing.updatedByUserId,
            updatedAt: now,
          })
          .where('organizationId', '=', orgId)
          .returningAll()
          .executeTakeFirstOrThrow()
        return SandboxPolicyModel.parse(updated)
      }

      const row = SandboxPolicyModel.parse({
        organizationId: orgId,
        miseToml,
        fnoxToml,
        harnessConfigJson,
        presenceLeaseMs,
        localJobLeaseMs,
        remoteJobLeaseMs,
        localInterruptionPolicy,
        sha256,
        updatedByUserId: input.updatedByUserId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('sandbox_policies').values(row).execute()
      return row
    },

    async registerRunner(input: RegisterSandboxRunnerInput): Promise<SandboxRunner> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const policy = await this.getPolicy(orgId)
      const presenceLeaseMs =
        input.presenceLeaseMs ?? policy?.presenceLeaseMs ?? DEFAULT_RUNNER_PRESENCE_LEASE_MS
      const leaseExpiresAt = addMs(now, presenceLeaseMs)

      const existing = await db
        .selectFrom('sandbox_runners')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('environment', '=', input.environment)
        .where('runnerKey', '=', input.runnerKey)
        .executeTakeFirst()

      if (existing) {
        const updated = await db
          .updateTable('sandbox_runners')
          .set({
            userId: input.userId !== undefined ? input.userId : existing.userId,
            sandboxId: input.sandboxId !== undefined ? input.sandboxId : existing.sandboxId,
            displayName: input.displayName,
            muxBackend: input.muxBackend,
            muxSession: input.muxSession ?? 'difflab-flows',
            defaultHarness:
              input.defaultHarness !== undefined ? input.defaultHarness : existing.defaultHarness,
            maxConcurrency: input.maxConcurrency,
            workstationConfigSha256:
              input.workstationConfigSha256 !== undefined
                ? input.workstationConfigSha256
                : existing.workstationConfigSha256,
            status: 'online',
            lastHeartbeatAt: now,
            leaseExpiresAt,
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirstOrThrow()
        return SandboxRunnerModel.parse(updated)
      }

      const row = SandboxRunnerModel.parse({
        id: randomUUID(),
        organizationId: orgId,
        userId: input.userId ?? null,
        sandboxId: input.sandboxId ?? null,
        environment: input.environment,
        runnerKey: input.runnerKey,
        displayName: input.displayName,
        muxBackend: input.muxBackend,
        muxSession: input.muxSession ?? 'difflab-flows',
        defaultHarness: input.defaultHarness ?? null,
        maxConcurrency: input.maxConcurrency,
        activeJobs: 0,
        workstationConfigSha256: input.workstationConfigSha256 ?? null,
        status: 'online',
        lastHeartbeatAt: now,
        leaseExpiresAt,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('sandbox_runners').values(row).execute()
      return row
    },

    async getRunnerById(runnerId: string): Promise<SandboxRunner | null> {
      const row = await db
        .selectFrom('sandbox_runners')
        .selectAll()
        .where('id', '=', runnerId)
        .executeTakeFirst()
      return row ? SandboxRunnerModel.parse(row) : null
    },

    async heartbeatRunner(input: HeartbeatSandboxRunnerInput): Promise<SandboxRunner | null> {
      const existing = await this.getRunnerById(input.runnerId)
      if (!existing) return null
      const now = input.nowIso ?? new Date().toISOString()
      const policy = await this.getPolicy(existing.organizationId)
      const presenceLeaseMs =
        input.presenceLeaseMs ?? policy?.presenceLeaseMs ?? DEFAULT_RUNNER_PRESENCE_LEASE_MS
      const leaseExpiresAt = addMs(now, presenceLeaseMs)

      const updated = await db
        .updateTable('sandbox_runners')
        .set({
          activeJobs:
            input.activeJobs !== undefined ? Math.max(0, input.activeJobs) : existing.activeJobs,
          status: input.status ?? (existing.status === 'offline' ? 'online' : existing.status),
          workstationConfigSha256:
            input.workstationConfigSha256 !== undefined
              ? input.workstationConfigSha256
              : existing.workstationConfigSha256,
          lastHeartbeatAt: now,
          leaseExpiresAt,
          updatedAt: now,
        })
        .where('id', '=', input.runnerId)
        .returningAll()
        .executeTakeFirst()
      return updated ? SandboxRunnerModel.parse(updated) : null
    },

    async disconnectRunner(runnerId: string, nowIso?: string): Promise<SandboxRunner | null> {
      const now = nowIso ?? new Date().toISOString()
      const updated = await db
        .updateTable('sandbox_runners')
        .set({
          status: 'offline',
          activeJobs: 0,
          leaseExpiresAt: now,
          updatedAt: now,
        })
        .where('id', '=', runnerId)
        .returningAll()
        .executeTakeFirst()
      return updated ? SandboxRunnerModel.parse(updated) : null
    },

    async deleteRunner(runnerId: string): Promise<boolean> {
      const deleted = await db
        .deleteFrom('sandbox_runners')
        .where('id', '=', runnerId)
        .executeTakeFirst()
      return Number(deleted.numDeletedRows ?? 0) > 0
    },

    async listRunners(
      organizationId: string,
      filter: ListRunnersFilter = {},
    ): Promise<SandboxRunner[]> {
      const orgId = validateOrganizationId(organizationId)
      let query = db.selectFrom('sandbox_runners').selectAll().where('organizationId', '=', orgId)
      if (filter.environment) {
        query = query.where('environment', '=', filter.environment)
      }
      if (filter.userId) {
        query = query.where('userId', '=', filter.userId)
      }
      if (filter.sandboxId) {
        query = query.where('sandboxId', '=', filter.sandboxId)
      }
      const rows = await query.orderBy('updatedAt', 'desc').execute()
      const nowIso = filter.nowIso ?? new Date().toISOString()
      return rows.map((row) => {
        const parsed = SandboxRunnerModel.parse(row)
        if (parsed.status !== 'offline' && parsed.leaseExpiresAt <= nowIso) {
          return { ...parsed, status: 'offline' as const }
        }
        return parsed
      })
    },

    async listOnlineRunners(
      organizationId: string,
      filter: ListRunnersFilter = {},
    ): Promise<SandboxRunner[]> {
      const nowIso = filter.nowIso ?? new Date().toISOString()
      const runners = await this.listRunners(organizationId, { ...filter, nowIso })
      return runners.filter(
        (runner) => runner.status === 'online' && runner.leaseExpiresAt > nowIso,
      )
    },

    async enqueueJob(input: EnqueueFlowDispatchJobInput): Promise<FlowDispatchJob> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const row = FlowDispatchJobModel.parse({
        id: input.id ?? randomUUID(),
        organizationId: orgId,
        workspaceId: input.workspaceId ?? null,
        workspaceKey: input.workspaceKey,
        targetUserId: input.targetUserId,
        requestedByUserId: input.requestedByUserId,
        flowRunId: input.flowRunId ?? randomUUID(),
        parentFlowRunId: input.parentFlowRunId ?? null,
        executorType: input.executorType ?? 'bot',
        executorId: input.executorId ?? (orgId === 'local' ? 'bot_local' : `bot_${orgId}`),
        attributedUserId: input.attributedUserId ?? null,
        externalAuthorRef: input.externalAuthorRef ?? null,
        repoUrl: input.repoUrl ?? null,
        repoSlug: input.repoSlug ?? null,
        branchName: input.branchName ?? null,
        flowName: input.flowName,
        prompt: input.prompt ?? null,
        command: input.command ?? null,
        sourceKind: input.sourceKind,
        externalRef: input.externalRef ?? null,
        executionTarget: input.executionTarget,
        assignedTarget: input.assignedTarget,
        targetSandboxId: input.targetSandboxId ?? null,
        workstationConfigSha256: input.workstationConfigSha256 ?? null,
        runnerId: null,
        sandboxSessionId: null,
        muxBackend: input.muxBackend ?? null,
        muxSession: null,
        muxWindow: null,
        harnessKind: null,
        conversationId: null,
        status: 'queued',
        leaseToken: null,
        leaseExpiresAt: null,
        attemptCount: 0,
        maxAttempts: input.maxAttempts ?? 3,
        errorMessage: null,
        resultFlowPath: null,
        createdAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      })
      await db.insertInto('flow_dispatch_jobs').values(row).execute()
      return row
    },

    async getJobById(jobId: string): Promise<FlowDispatchJob | null> {
      const row = await db
        .selectFrom('flow_dispatch_jobs')
        .selectAll()
        .where('id', '=', jobId)
        .executeTakeFirst()
      return row ? FlowDispatchJobModel.parse(row) : null
    },

    async listJobs(
      organizationId: string,
      filter: ListDispatchJobsFilter = {},
    ): Promise<FlowDispatchJob[]> {
      const orgId = validateOrganizationId(organizationId)
      let query = db
        .selectFrom('flow_dispatch_jobs')
        .selectAll()
        .where('organizationId', '=', orgId)
      if (filter.statuses && filter.statuses.length > 0) {
        query = query.where('status', 'in', [...filter.statuses])
      }
      if (filter.runnerId) {
        query = query.where('runnerId', '=', filter.runnerId)
      }
      if (filter.workspaceKey) {
        query = query.where('workspaceKey', '=', filter.workspaceKey)
      }
      if (filter.repoSlug) {
        query = query.where('repoSlug', '=', filter.repoSlug)
      }
      const rows = await query
        .orderBy('createdAt', 'desc')
        .limit(filter.limit ?? 100)
        .execute()
      return rows.map((row) => FlowDispatchJobModel.parse(row))
    },

    async listActiveJobs(
      organizationId: string,
      filter: Omit<ListDispatchJobsFilter, 'statuses'> = {},
    ): Promise<FlowDispatchJob[]> {
      return await this.listJobs(organizationId, {
        ...filter,
        statuses: ['queued', 'claimed', 'running', 'interrupted'],
      })
    },

    async claimNextJob(
      input: ClaimNextFlowDispatchJobInput,
    ): Promise<ClaimedFlowDispatchJob | null> {
      const now = input.nowIso ?? new Date().toISOString()
      return await db.transaction().execute(async (trx) => {
        let runnerQuery = trx
          .selectFrom('sandbox_runners')
          .selectAll()
          .where('id', '=', input.runnerId)
        if (dialect === 'postgres') {
          runnerQuery = runnerQuery.forUpdate()
        }
        const runnerRow = await runnerQuery.executeTakeFirst()
        if (!runnerRow) return null
        const runner = SandboxRunnerModel.parse(runnerRow)
        if (runner.status !== 'online' || runner.activeJobs >= runner.maxConcurrency) {
          return null
        }

        const policyRow = await trx
          .selectFrom('sandbox_policies')
          .selectAll()
          .where('organizationId', '=', runner.organizationId)
          .executeTakeFirst()
        const policy = policyRow ? SandboxPolicyModel.parse(policyRow) : null
        const defaultLeaseMs =
          runner.environment === 'local'
            ? (policy?.localJobLeaseMs ?? DEFAULT_LOCAL_JOB_LEASE_MS)
            : (policy?.remoteJobLeaseMs ?? DEFAULT_REMOTE_JOB_LEASE_MS)
        const leaseTtlMs = input.leaseTtlMs ?? defaultLeaseMs
        const leaseExpiresAt = addMs(now, leaseTtlMs)
        const presenceLeaseMs = policy?.presenceLeaseMs ?? DEFAULT_RUNNER_PRESENCE_LEASE_MS
        const presenceExpiresAt = addMs(now, presenceLeaseMs)

        let candidateId: string | null

        if (dialect === 'postgres') {
          let selectSql
          if (runner.environment === 'local') {
            if (!runner.userId) return null
            selectSql = sql<{ id: string }>`
              SELECT id FROM flow_dispatch_jobs
              WHERE organization_id = ${runner.organizationId}
                AND assigned_target = 'local'
                AND target_user_id = ${runner.userId}
                AND status = 'queued'
              ORDER BY created_at ASC
              LIMIT 1
              FOR UPDATE SKIP LOCKED
            `
          } else {
            selectSql = sql<{ id: string }>`
              SELECT id FROM flow_dispatch_jobs
              WHERE organization_id = ${runner.organizationId}
                AND assigned_target = 'remote'
                AND status = 'queued'
                AND (target_sandbox_id IS NULL OR target_sandbox_id = ${runner.sandboxId ?? ''})
              ORDER BY created_at ASC
              LIMIT 1
              FOR UPDATE SKIP LOCKED
            `
          }
          const found = await selectSql.execute(trx)
          candidateId = found.rows[0]?.id ?? null
        } else {
          let query = trx
            .selectFrom('flow_dispatch_jobs')
            .select('id')
            .where('organizationId', '=', runner.organizationId)
            .where('assignedTarget', '=', runner.environment)
            .where('status', '=', 'queued')
          if (runner.environment === 'local') {
            if (!runner.userId) return null
            query = query.where('targetUserId', '=', runner.userId)
          } else if (runner.sandboxId) {
            query = query.where((eb) =>
              eb.or([
                eb('targetSandboxId', 'is', null),
                eb('targetSandboxId', '=', runner.sandboxId),
              ]),
            )
          } else {
            query = query.where('targetSandboxId', 'is', null)
          }
          const candidate = await query.orderBy('createdAt', 'asc').limit(1).executeTakeFirst()
          candidateId = candidate?.id ?? null
        }

        if (!candidateId) return null

        const reservedSlot = await trx
          .updateTable('sandbox_runners')
          .set({
            activeJobs: sql`active_jobs + 1`,
            lastHeartbeatAt: now,
            leaseExpiresAt: presenceExpiresAt,
            updatedAt: now,
          })
          .where('id', '=', runner.id)
          .where('status', '=', 'online')
          .where(sql<boolean>`active_jobs < max_concurrency`)
          .returning('id')
          .executeTakeFirst()
        if (!reservedSlot) return null

        const leaseToken = generateLeaseToken()
        const claimed = await trx
          .updateTable('flow_dispatch_jobs')
          .set({
            status: 'claimed',
            runnerId: runner.id,
            leaseToken,
            leaseExpiresAt,
            attemptCount: sql`attempt_count + 1`,
            updatedAt: now,
          })
          .where('id', '=', candidateId)
          .where('status', '=', 'queued')
          .returningAll()
          .executeTakeFirst()

        if (!claimed) {
          await decrementRunnerActiveJobs(trx, runner.id, now)
          return null
        }

        return {
          job: FlowDispatchJobModel.parse(claimed),
          leaseToken,
          leaseExpiresAt,
        }
      })
    },

    async markJobStarted(input: MarkJobStartedInput): Promise<FlowDispatchJob | null> {
      const existing = await this.getJobById(input.jobId)
      if (!existing || existing.leaseToken !== input.leaseToken) return null
      if (existing.status !== 'claimed' && existing.status !== 'running') return null

      const now = input.nowIso ?? new Date().toISOString()
      const policy = await this.getPolicy(existing.organizationId)
      const defaultLeaseMs =
        existing.assignedTarget === 'local'
          ? (policy?.localJobLeaseMs ?? DEFAULT_LOCAL_JOB_LEASE_MS)
          : (policy?.remoteJobLeaseMs ?? DEFAULT_REMOTE_JOB_LEASE_MS)
      const leaseExpiresAt = addMs(now, input.leaseTtlMs ?? defaultLeaseMs)

      const updated = await db
        .updateTable('flow_dispatch_jobs')
        .set({
          status: 'running',
          muxBackend: input.muxBackend !== undefined ? input.muxBackend : existing.muxBackend,
          muxSession: input.muxSession !== undefined ? input.muxSession : existing.muxSession,
          muxWindow: input.muxWindow !== undefined ? input.muxWindow : existing.muxWindow,
          harnessKind: input.harnessKind !== undefined ? input.harnessKind : existing.harnessKind,
          conversationId:
            input.conversationId !== undefined ? input.conversationId : existing.conversationId,
          sandboxSessionId:
            input.sandboxSessionId !== undefined
              ? input.sandboxSessionId
              : existing.sandboxSessionId,
          leaseExpiresAt,
          startedAt: existing.startedAt ?? now,
          updatedAt: now,
        })
        .where('id', '=', input.jobId)
        .where('leaseToken', '=', input.leaseToken)
        .returningAll()
        .executeTakeFirst()
      return updated ? FlowDispatchJobModel.parse(updated) : null
    },

    async renewJobLease(input: RenewJobLeaseInput): Promise<{ leaseExpiresAt: string } | null> {
      const existing = await this.getJobById(input.jobId)
      if (!existing || existing.leaseToken !== input.leaseToken) return null
      if (existing.status !== 'claimed' && existing.status !== 'running') return null

      const now = input.nowIso ?? new Date().toISOString()
      const policy = await this.getPolicy(existing.organizationId)
      const defaultLeaseMs =
        existing.assignedTarget === 'local'
          ? (policy?.localJobLeaseMs ?? DEFAULT_LOCAL_JOB_LEASE_MS)
          : (policy?.remoteJobLeaseMs ?? DEFAULT_REMOTE_JOB_LEASE_MS)
      const leaseExpiresAt = addMs(now, input.leaseTtlMs ?? defaultLeaseMs)

      const updated = await db
        .updateTable('flow_dispatch_jobs')
        .set({
          leaseExpiresAt,
          conversationId:
            input.conversationId !== undefined ? input.conversationId : existing.conversationId,
          muxWindow: input.muxWindow !== undefined ? input.muxWindow : existing.muxWindow,
          updatedAt: now,
        })
        .where('id', '=', input.jobId)
        .where('leaseToken', '=', input.leaseToken)
        .returning('leaseExpiresAt')
        .executeTakeFirst()
      if (!updated?.leaseExpiresAt) return null
      return { leaseExpiresAt: updated.leaseExpiresAt }
    },

    async markJobCompleted(input: MarkJobCompletedInput): Promise<FlowDispatchJob | null> {
      const now = input.nowIso ?? new Date().toISOString()
      return await db.transaction().execute(async (trx) => {
        const updated = await trx
          .updateTable('flow_dispatch_jobs')
          .set({
            status: 'completed',
            resultFlowPath: input.resultFlowPath ?? null,
            conversationId: input.conversationId ?? undefined,
            leaseToken: null,
            leaseExpiresAt: null,
            completedAt: now,
            updatedAt: now,
          })
          .where('id', '=', input.jobId)
          .where('leaseToken', '=', input.leaseToken)
          .where('status', 'in', ['claimed', 'running'])
          .returningAll()
          .executeTakeFirst()
        if (!updated) return null
        const job = FlowDispatchJobModel.parse(updated)
        if (job.runnerId) {
          await decrementRunnerActiveJobs(trx, job.runnerId, now)
        }
        return job
      })
    },

    async markJobFailed(input: MarkJobFailedInput): Promise<FlowDispatchJob | null> {
      const now = input.nowIso ?? new Date().toISOString()
      return await db.transaction().execute(async (trx) => {
        const updated = await trx
          .updateTable('flow_dispatch_jobs')
          .set({
            status: 'failed',
            errorMessage: input.errorMessage,
            leaseToken: null,
            leaseExpiresAt: null,
            completedAt: now,
            updatedAt: now,
          })
          .where('id', '=', input.jobId)
          .where('leaseToken', '=', input.leaseToken)
          .where('status', 'in', ['claimed', 'running'])
          .returningAll()
          .executeTakeFirst()
        if (!updated) return null
        const job = FlowDispatchJobModel.parse(updated)
        if (job.runnerId) {
          await decrementRunnerActiveJobs(trx, job.runnerId, now)
        }
        return job
      })
    },

    async cancelJob(
      jobId: string,
      organizationId: string,
      reason?: string,
      nowIso: string = new Date().toISOString(),
    ): Promise<{ job: FlowDispatchJob | null; canceled: boolean }> {
      const orgId = validateOrganizationId(organizationId)
      return await db.transaction().execute(async (trx) => {
        const existingRow = await trx
          .selectFrom('flow_dispatch_jobs')
          .selectAll()
          .where('id', '=', jobId)
          .where('organizationId', '=', orgId)
          .executeTakeFirst()
        if (!existingRow) return { job: null, canceled: false }
        const existing = FlowDispatchJobModel.parse(existingRow)
        if (
          existing.status === 'completed' ||
          existing.status === 'failed' ||
          existing.status === 'canceled' ||
          existing.status === 'interrupted'
        ) {
          return { job: existing, canceled: false }
        }
        const updated = await trx
          .updateTable('flow_dispatch_jobs')
          .set({
            status: 'canceled',
            errorMessage: reason?.trim() || 'Canceled by user',
            leaseToken: null,
            leaseExpiresAt: null,
            completedAt: nowIso,
            updatedAt: nowIso,
          })
          .where('id', '=', jobId)
          .where('organizationId', '=', orgId)
          .returningAll()
          .executeTakeFirstOrThrow()
        const canceledJob = FlowDispatchJobModel.parse(updated)
        if (existing.runnerId) {
          await decrementRunnerActiveJobs(trx, existing.runnerId, nowIso)
        }
        return { job: canceledJob, canceled: true }
      })
    },

    async retryJob(
      jobId: string,
      organizationId: string,
      options: { assignedTarget?: DispatchAssignedTarget; nowIso?: string } = {},
    ): Promise<FlowDispatchJob | null> {
      const orgId = validateOrganizationId(organizationId)
      const now = options.nowIso ?? new Date().toISOString()
      const existing = await this.getJobById(jobId)
      if (!existing || existing.organizationId !== orgId) return null
      if (existing.status !== 'interrupted' && existing.status !== 'failed') return null

      const nextTarget = options.assignedTarget ?? existing.assignedTarget
      const updated = await db
        .updateTable('flow_dispatch_jobs')
        .set({
          status: 'queued',
          assignedTarget: nextTarget,
          runnerId: null,
          leaseToken: null,
          leaseExpiresAt: null,
          errorMessage: null,
          completedAt: null,
          maxAttempts: Math.max(existing.maxAttempts, existing.attemptCount + 1),
          updatedAt: now,
        })
        .where('id', '=', jobId)
        .where('organizationId', '=', orgId)
        .returningAll()
        .executeTakeFirst()
      return updated ? FlowDispatchJobModel.parse(updated) : null
    },

    async sweepExpiredLeases(
      nowIso: string = new Date().toISOString(),
      options: { organizationId?: string } = {},
    ): Promise<ExpiredLeaseOutcome[]> {
      return await db.transaction().execute(async (trx) => {
        let expireRunners = trx
          .updateTable('sandbox_runners')
          .set({ status: 'offline', updatedAt: nowIso })
          .where('status', '!=', 'offline')
          .where('leaseExpiresAt', '<=', nowIso)
        if (options.organizationId) {
          expireRunners = expireRunners.where(
            'organizationId',
            '=',
            validateOrganizationId(options.organizationId),
          )
        }
        await expireRunners.execute()

        let expiredJobsQuery = trx
          .selectFrom('flow_dispatch_jobs')
          .selectAll()
          .where('status', 'in', ['claimed', 'running'])
          .where('leaseExpiresAt', '<=', nowIso)
        if (options.organizationId) {
          expiredJobsQuery = expiredJobsQuery.where(
            'organizationId',
            '=',
            validateOrganizationId(options.organizationId),
          )
        }
        const expiredRows = await expiredJobsQuery.execute()
        const outcomes: ExpiredLeaseOutcome[] = []

        for (const rawRow of expiredRows) {
          const job = FlowDispatchJobModel.parse(rawRow)
          if (job.runnerId) {
            await decrementRunnerActiveJobs(trx, job.runnerId, nowIso)
          }

          const policyRow = await trx
            .selectFrom('sandbox_policies')
            .selectAll()
            .where('organizationId', '=', job.organizationId)
            .executeTakeFirst()
          const interruptionPolicy: SandboxLocalInterruptionPolicy =
            (policyRow ? SandboxPolicyModel.parse(policyRow).localInterruptionPolicy : null) ??
            'mark-interrupted'

          let nextStatus: FlowDispatchJobStatus
          let nextTarget: DispatchAssignedTarget = job.assignedTarget
          let action: ExpiredLeaseOutcome['action']
          let errorMessage: string | null = null

          if (job.assignedTarget === 'remote') {
            if (job.attemptCount < job.maxAttempts) {
              nextStatus = 'queued'
              action = 'requeued_remote'
            } else {
              nextStatus = 'failed'
              action = 'marked_failed'
              errorMessage = 'Remote sandbox job lease expired after maximum attempts'
            }
          } else if (
            interruptionPolicy === 'failover-remote' &&
            job.executionTarget === 'auto' &&
            job.attemptCount < job.maxAttempts
          ) {
            nextStatus = 'queued'
            nextTarget = 'remote'
            action = 'requeued_remote'
          } else {
            nextStatus = 'interrupted'
            action = 'marked_interrupted'
            errorMessage = 'Local workstation job lease expired while runner was offline'
          }

          const updated = await trx
            .updateTable('flow_dispatch_jobs')
            .set({
              status: nextStatus,
              assignedTarget: nextTarget,
              runnerId: null,
              leaseToken: null,
              leaseExpiresAt: null,
              errorMessage,
              completedAt: nextStatus === 'failed' ? nowIso : null,
              updatedAt: nowIso,
            })
            .where('id', '=', job.id)
            .where('status', 'in', ['claimed', 'running'])
            .returningAll()
            .executeTakeFirst()

          if (updated) {
            outcomes.push({
              jobId: job.id,
              organizationId: job.organizationId,
              previousTarget: job.assignedTarget,
              action,
              job: FlowDispatchJobModel.parse(updated),
            })
          }
        }

        return outcomes
      })
    },
  }
}

// Helpers ---------------------------------------------------------------------
function addMs(iso: string, deltaMs: number): string {
  return new Date(Date.parse(iso) + deltaMs).toISOString()
}

function generateLeaseToken(): string {
  return randomBytes(24).toString('hex')
}

function hashPolicy(
  miseToml: string,
  fnoxToml: string | null,
  harnessConfigJson: string | null,
): string {
  return createHash('sha256')
    .update(miseToml)
    .update('\0')
    .update(fnoxToml ?? '')
    .update('\0')
    .update(harnessConfigJson ?? '')
    .digest('hex')
}

async function decrementRunnerActiveJobs(
  trx: Kysely<DifflabDatabase>,
  runnerId: string,
  nowIso: string,
): Promise<void> {
  await trx
    .updateTable('sandbox_runners')
    .set({
      activeJobs: sql`CASE WHEN active_jobs > 0 THEN active_jobs - 1 ELSE 0 END`,
      updatedAt: nowIso,
    })
    .where('id', '=', runnerId)
    .execute()
}
