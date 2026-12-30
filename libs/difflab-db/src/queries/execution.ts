import { randomBytes, randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import { isUniqueConstraintError } from '../db.js'
import {
  ExecutionJobModel,
  ExecutionRunnerModel,
  ExecutionSandboxModel,
  validateOrganizationId,
  type CallbackStatus,
  type DifflabDatabase,
  type ExecutionEnvironment,
  type ExecutionJob,
  type ExecutionJobKind,
  type ExecutionJobStatus,
  type ExecutionMuxBackend,
  type ExecutionRunner,
  type ExecutionSandbox,
  type ExecutionSandboxStatus,
  type ExecutionTargetEnvironment,
  type SandboxRuntimeKind,
} from '../schema/index.js'

// Constants -------------------------------------------------------------------
export const DEFAULT_EXECUTION_PRESENCE_LEASE_MS = 60_000
export const DEFAULT_EXECUTION_LOCAL_LEASE_MS = 300_000
export const DEFAULT_EXECUTION_REMOTE_LEASE_MS = 120_000

// Types -----------------------------------------------------------------------
export type UpsertExecutionRunnerInput = {
  readonly id?: string
  readonly organizationId: string
  readonly userId?: string | null
  readonly sandboxId?: string | null
  readonly runnerKey: string
  readonly displayName: string
  readonly environment: ExecutionEnvironment
  readonly runtimeKind: SandboxRuntimeKind
  readonly muxBackend?: ExecutionMuxBackend
  readonly maxConcurrency?: number
  readonly presenceLeaseMs?: number
  readonly nowIso?: string
}

export type CreateExecutionSandboxInput = {
  readonly id?: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly environment?: ExecutionEnvironment
  readonly runtimeKind: SandboxRuntimeKind
  readonly externalRef: string
  readonly runtimeClass?: string
  readonly image?: string | null
  readonly status?: ExecutionSandboxStatus
  readonly nowIso?: string
}

export type EnqueueExecutionJobInput = {
  readonly id?: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly workspaceKey: string
  readonly flowRunId?: string
  readonly parentFlowRunId?: string | null
  readonly targetUserId?: string | null
  readonly requestedByUserId?: string | null
  readonly idempotencyKey: string
  readonly dedupeKey?: string | null
  readonly jobKind?: ExecutionJobKind
  readonly flowName: string
  readonly prompt?: string | null
  readonly command?: string | null
  readonly repoUrl?: string | null
  readonly repoSlug?: string | null
  readonly branchName?: string | null
  readonly sourceKind?: string
  readonly externalRef?: string | null
  readonly targetEnvironment?: ExecutionTargetEnvironment
  readonly assignedEnvironment?: ExecutionEnvironment | null
  readonly runtimeKind?: SandboxRuntimeKind | null
  readonly syncToken?: string | null
  readonly callbackUrl?: string | null
  readonly metadataJson?: string | null
  readonly requestId?: string | null
  readonly image?: string | null
  readonly localGraceUntil?: string | null
  readonly maxAttempts?: number
  readonly nowIso?: string
}

export type EnqueueExecutionJobResult = {
  readonly job: ExecutionJob
  readonly deduplicated: boolean
  readonly dedupeReason: 'idempotency_key' | 'dedupe_key' | null
}

export type ClaimExecutionJobResult = {
  readonly job: ExecutionJob
  readonly leaseToken: string
  readonly leaseExpiresAt: string
}

export type HeartbeatExecutionJobResult = {
  readonly ok: boolean
  readonly fenced: boolean
  readonly cancelRequested: boolean
  readonly leaseExpiresAt: string | null
  readonly job: ExecutionJob | null
  readonly phaseChanged: boolean
  readonly statusChanged: boolean
  readonly message: string
}

export type CompleteExecutionJobInput = {
  readonly organizationId: string
  readonly runnerId: string
  readonly jobId: string
  readonly leaseToken: string
  readonly status: Extract<ExecutionJobStatus, 'completed' | 'failed' | 'canceled' | 'interrupted'>
  readonly exitCode?: number | null
  readonly errorMessage?: string | null
  readonly logTail?: string | null
  readonly usageJson?: string | null
  readonly nowIso?: string
}

export type CompleteExecutionJobResult = {
  readonly ok: boolean
  readonly fenced: boolean
  readonly job: ExecutionJob | null
}

// API -------------------------------------------------------------------------
/** Create isolated PostgreSQL queries for `execution_runners`, `execution_sandboxes`, and `execution_jobs` (zero cross-domain joins). */
export function createExecutionQueries(db: Kysely<DifflabDatabase>) {
  return {
    /** Register or refresh a local or remote outbound runner. Local runners strictly require `userId`. */
    async upsertRunner(input: UpsertExecutionRunnerInput): Promise<ExecutionRunner> {
      const orgId = validateOrganizationId(input.organizationId)
      const userId = input.environment === 'local' ? input.userId?.trim() || null : null
      if (input.environment === 'local' && !userId) {
        throw new Error('Local runner registration requires a non-empty userId')
      }
      const now = input.nowIso ?? new Date().toISOString()
      const presenceExpiresAt = new Date(
        Date.parse(now) + (input.presenceLeaseMs ?? DEFAULT_EXECUTION_PRESENCE_LEASE_MS),
      ).toISOString()

      const existing = await db
        .selectFrom('execution_runners')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('environment', '=', input.environment)
        .where('runnerKey', '=', input.runnerKey)
        .executeTakeFirst()

      if (existing) {
        if (existing.status === 'revoked') {
          throw new Error(`Runner ${existing.id} has been revoked`)
        }
        const updated = await db
          .updateTable('execution_runners')
          .set({
            userId,
            sandboxId: input.sandboxId ?? existing.sandboxId,
            displayName: input.displayName,
            runtimeKind: input.runtimeKind,
            muxBackend: input.muxBackend ?? existing.muxBackend,
            maxConcurrency: input.maxConcurrency ?? existing.maxConcurrency,
            status: 'online',
            lastHeartbeatAt: now,
            presenceExpiresAt,
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirstOrThrow()
        return ExecutionRunnerModel.parse(updated)
      }

      const row = ExecutionRunnerModel.parse({
        id: input.id ?? randomUUID(),
        organizationId: orgId,
        userId,
        sandboxId: input.sandboxId ?? null,
        runnerKey: input.runnerKey,
        displayName: input.displayName,
        environment: input.environment,
        runtimeKind: input.runtimeKind,
        muxBackend: input.muxBackend ?? 'none',
        maxConcurrency: input.maxConcurrency ?? 2,
        activeJobs: 0,
        status: 'online',
        lastHeartbeatAt: now,
        presenceExpiresAt,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('execution_runners').values(row).execute()
      return row
    },

    async getRunnerById(organizationId: string, runnerId: string): Promise<ExecutionRunner | null> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('execution_runners')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('id', '=', runnerId)
        .executeTakeFirst()
      return row ? ExecutionRunnerModel.parse(row) : null
    },

    async listRunners(
      organizationId: string,
      options: { includeOffline?: boolean; nowIso?: string } = {},
    ): Promise<ExecutionRunner[]> {
      const orgId = validateOrganizationId(organizationId)
      const nowIso = options.nowIso ?? new Date().toISOString()
      await this.expireStaleRunners(nowIso, orgId)
      let query = db.selectFrom('execution_runners').selectAll().where('organizationId', '=', orgId)
      if (!options.includeOffline) {
        query = query.where('status', '=', 'online')
      }
      const rows = await query.orderBy('updatedAt', 'desc').execute()
      return rows.map((row) => ExecutionRunnerModel.parse(row))
    },

    async hasOnlineLocalRunnerForUser(
      organizationId: string,
      userId: string,
      nowIso: string = new Date().toISOString(),
    ): Promise<boolean> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('execution_runners')
        .select('id')
        .where('organizationId', '=', orgId)
        .where('environment', '=', 'local')
        .where('userId', '=', userId)
        .where('status', '=', 'online')
        .where('presenceExpiresAt', '>', nowIso)
        .where(sql<boolean>`active_jobs < max_concurrency`)
        .executeTakeFirst()
      return Boolean(row)
    },

    async hasOnlineRemoteRunner(
      organizationId: string,
      nowIso: string = new Date().toISOString(),
    ): Promise<boolean> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('execution_runners')
        .select('id')
        .where('organizationId', '=', orgId)
        .where('environment', '=', 'remote')
        .where('status', '=', 'online')
        .where('presenceExpiresAt', '>', nowIso)
        .where(sql<boolean>`active_jobs < max_concurrency`)
        .executeTakeFirst()
      return Boolean(row)
    },

    async revokeRunner(organizationId: string, runnerId: string): Promise<ExecutionRunner | null> {
      const orgId = validateOrganizationId(organizationId)
      const now = new Date().toISOString()
      const updated = await db
        .updateTable('execution_runners')
        .set({ status: 'revoked', updatedAt: now })
        .where('organizationId', '=', orgId)
        .where('id', '=', runnerId)
        .returningAll()
        .executeTakeFirst()
      return updated ? ExecutionRunnerModel.parse(updated) : null
    },

    async expireStaleRunners(
      nowIso: string = new Date().toISOString(),
      organizationId?: string,
    ): Promise<number> {
      let query = db
        .updateTable('execution_runners')
        .set({ status: 'offline', updatedAt: nowIso })
        .where('status', '=', 'online')
        .where('presenceExpiresAt', '<=', nowIso)
      if (organizationId) {
        query = query.where('organizationId', '=', validateOrganizationId(organizationId))
      }
      const rows = await query.returning('id').execute()
      return rows.length
    },

    async createSandbox(input: CreateExecutionSandboxInput): Promise<ExecutionSandbox> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const row = ExecutionSandboxModel.parse({
        id: input.id ?? randomUUID(),
        organizationId: orgId,
        workspaceId: input.workspaceId ?? null,
        environment: input.environment ?? 'remote',
        runtimeKind: input.runtimeKind,
        externalRef: input.externalRef,
        runtimeClass: input.runtimeClass ?? 'default',
        image: input.image ?? null,
        status: input.status ?? 'provisioning',
        lastActiveAt: now,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('execution_sandboxes').values(row).execute()
      return row
    },

    async getSandboxById(
      organizationId: string,
      sandboxId: string,
    ): Promise<ExecutionSandbox | null> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('execution_sandboxes')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('id', '=', sandboxId)
        .executeTakeFirst()
      return row ? ExecutionSandboxModel.parse(row) : null
    },

    async listSandboxes(
      organizationId: string,
      options: { workspaceId?: string; includeTerminated?: boolean } = {},
    ): Promise<ExecutionSandbox[]> {
      const orgId = validateOrganizationId(organizationId)
      let query = db
        .selectFrom('execution_sandboxes')
        .selectAll()
        .where('organizationId', '=', orgId)
      if (options.workspaceId) {
        query = query.where('workspaceId', '=', options.workspaceId)
      }
      if (!options.includeTerminated) {
        query = query.where('status', '!=', 'terminated')
      }
      const rows = await query.orderBy('updatedAt', 'desc').execute()
      return rows.map((row) => ExecutionSandboxModel.parse(row))
    },

    async updateSandboxStatus(
      organizationId: string,
      sandboxId: string,
      status: ExecutionSandboxStatus,
      nowIso: string = new Date().toISOString(),
    ): Promise<ExecutionSandbox | null> {
      const orgId = validateOrganizationId(organizationId)
      const updated = await db
        .updateTable('execution_sandboxes')
        .set({ status, lastActiveAt: nowIso, updatedAt: nowIso })
        .where('organizationId', '=', orgId)
        .where('id', '=', sandboxId)
        .returningAll()
        .executeTakeFirst()
      return updated ? ExecutionSandboxModel.parse(updated) : null
    },

    /**
     * Enqueue a new execution job with atomic Postgres `idempotency_key` and active `dedupe_key` guards.
     */
    async enqueueJob(input: EnqueueExecutionJobInput): Promise<EnqueueExecutionJobResult> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const targetUserId = input.targetUserId?.trim() || null
      const dedupeKey = input.dedupeKey?.trim() || null
      const targetEnvironment: ExecutionTargetEnvironment =
        !targetUserId && input.targetEnvironment !== 'remote'
          ? 'remote'
          : (input.targetEnvironment ?? 'auto')

      const candidate = ExecutionJobModel.parse({
        id: input.id ?? randomUUID(),
        organizationId: orgId,
        workspaceId: input.workspaceId ?? null,
        workspaceKey: input.workspaceKey.trim().toUpperCase(),
        flowRunId: input.flowRunId?.trim() || randomUUID(),
        parentFlowRunId: input.parentFlowRunId ?? null,
        targetUserId,
        requestedByUserId: input.requestedByUserId?.trim() || null,
        idempotencyKey: input.idempotencyKey.trim(),
        dedupeKey,
        jobKind: input.jobKind ?? 'sandbox_flow',
        flowName: input.flowName.trim(),
        prompt: input.prompt ?? null,
        command: input.command ?? null,
        repoUrl: input.repoUrl ?? null,
        repoSlug: input.repoSlug ?? null,
        branchName: input.branchName ?? null,
        sourceKind: input.sourceKind ?? 'web',
        externalRef: input.externalRef ?? null,
        targetEnvironment,
        assignedEnvironment:
          input.assignedEnvironment ?? (targetEnvironment === 'remote' ? 'remote' : null),
        runtimeKind: input.runtimeKind ?? null,
        runnerId: null,
        sandboxId: null,
        sandboxExternalRef: null,
        status: 'queued',
        currentPhase: null,
        leaseToken: null,
        leaseExpiresAt: null,
        attemptCount: 0,
        maxAttempts: input.maxAttempts ?? 3,
        syncToken: input.syncToken ?? null,
        callbackUrl: input.callbackUrl ?? null,
        callbackStatus: 'pending',
        callbackAttempts: 0,
        callbackLastError: null,
        exitCode: null,
        errorMessage: null,
        logTail: null,
        usageJson: null,
        metadataJson: input.metadataJson ?? null,
        requestId: input.requestId ?? null,
        image: input.image ?? null,
        localGraceUntil: input.localGraceUntil ?? null,
        createdAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      })

      try {
        await db.insertInto('execution_jobs').values(candidate).execute()
        return { job: candidate, deduplicated: false, dedupeReason: null }
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error
        }
        const byIdem = await db
          .selectFrom('execution_jobs')
          .selectAll()
          .where('organizationId', '=', orgId)
          .where('idempotencyKey', '=', candidate.idempotencyKey)
          .executeTakeFirst()
        if (byIdem) {
          return {
            job: ExecutionJobModel.parse(byIdem),
            deduplicated: true,
            dedupeReason: 'idempotency_key',
          }
        }
        if (dedupeKey) {
          const byDedupe = await db
            .selectFrom('execution_jobs')
            .selectAll()
            .where('organizationId', '=', orgId)
            .where('dedupeKey', '=', dedupeKey)
            .where('status', 'in', ['queued', 'leased', 'running'])
            .executeTakeFirst()
          if (byDedupe) {
            return {
              job: ExecutionJobModel.parse(byDedupe),
              deduplicated: true,
              dedupeReason: 'dedupe_key',
            }
          }
        }
        throw error
      }
    },

    async getJobById(organizationId: string, jobId: string): Promise<ExecutionJob | null> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('execution_jobs')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('id', '=', jobId)
        .executeTakeFirst()
      return row ? ExecutionJobModel.parse(row) : null
    },

    async listActiveJobs(organizationId: string, limit = 100): Promise<ExecutionJob[]> {
      const orgId = validateOrganizationId(organizationId)
      const rows = await db
        .selectFrom('execution_jobs')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('status', 'in', ['queued', 'leased', 'running'])
        .orderBy('createdAt', 'desc')
        .limit(limit)
        .execute()
      return rows.map((row) => ExecutionJobModel.parse(row))
    },

    async hasActiveJobForDedupeKey(organizationId: string, dedupeKey: string): Promise<boolean> {
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('execution_jobs')
        .select('id')
        .where('organizationId', '=', orgId)
        .where('dedupeKey', '=', dedupeKey)
        .where('status', 'in', ['queued', 'leased', 'running'])
        .executeTakeFirst()
      return Boolean(row)
    },

    async attachSandboxToJob(
      organizationId: string,
      jobId: string,
      sandbox: { id: string; externalRef: string; runtimeKind: SandboxRuntimeKind },
      nowIso: string = new Date().toISOString(),
    ): Promise<ExecutionJob | null> {
      const orgId = validateOrganizationId(organizationId)
      const updated = await db
        .updateTable('execution_jobs')
        .set({
          assignedEnvironment: 'remote',
          sandboxId: sandbox.id,
          sandboxExternalRef: sandbox.externalRef,
          runtimeKind: sandbox.runtimeKind,
          updatedAt: nowIso,
        })
        .where('organizationId', '=', orgId)
        .where('id', '=', jobId)
        .returningAll()
        .executeTakeFirst()
      return updated ? ExecutionJobModel.parse(updated) : null
    },

    /**
     * Atomically claim the next eligible queued job using PostgreSQL `FOR UPDATE SKIP LOCKED`.
     * Enforces strict local user-owned runner isolation (`job.target_user_id = runner.user_id`).
     */
    async claimNextJob(input: {
      readonly organizationId: string
      readonly runnerId: string
      readonly targetJobId?: string | null
      readonly localLeaseMs?: number
      readonly remoteLeaseMs?: number
      readonly nowIso?: string
    }): Promise<ClaimExecutionJobResult | null> {
      const orgId = validateOrganizationId(input.organizationId)
      const nowIso = input.nowIso ?? new Date().toISOString()

      return await db.transaction().execute(async (trx) => {
        const runnerRow = await trx
          .selectFrom('execution_runners')
          .selectAll()
          .where('organizationId', '=', orgId)
          .where('id', '=', input.runnerId)
          .forUpdate()
          .executeTakeFirst()

        if (!runnerRow) return null
        const runner = ExecutionRunnerModel.parse(runnerRow)
        if (runner.status !== 'online' || runner.activeJobs >= runner.maxConcurrency) {
          return null
        }

        if (runner.environment === 'local' && !runner.userId) {
          return null
        }

        const leaseMs =
          runner.environment === 'local'
            ? (input.localLeaseMs ?? DEFAULT_EXECUTION_LOCAL_LEASE_MS)
            : (input.remoteLeaseMs ?? DEFAULT_EXECUTION_REMOTE_LEASE_MS)
        const leaseToken = randomBytes(24).toString('hex')
        const leaseExpiresAt = new Date(Date.parse(nowIso) + leaseMs).toISOString()

        let selectQuery: ReturnType<typeof sql<ExecutionJob>>
        if (runner.environment === 'local') {
          if (input.targetJobId) {
            selectQuery = sql<ExecutionJob>`
              SELECT *
              FROM execution_jobs
              WHERE organization_id = ${orgId}
                AND id = ${input.targetJobId}
                AND status = 'queued'
                AND target_environment IN ('auto', 'local')
                AND target_user_id IS NOT NULL
                AND target_user_id = ${runner.userId}
              ORDER BY created_at ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          } else {
            selectQuery = sql<ExecutionJob>`
              SELECT *
              FROM execution_jobs
              WHERE organization_id = ${orgId}
                AND status = 'queued'
                AND target_environment IN ('auto', 'local')
                AND target_user_id IS NOT NULL
                AND target_user_id = ${runner.userId}
              ORDER BY created_at ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          }
        } else {
          if (input.targetJobId) {
            selectQuery = sql<ExecutionJob>`
              SELECT *
              FROM execution_jobs
              WHERE organization_id = ${orgId}
                AND id = ${input.targetJobId}
                AND status = 'queued'
              ORDER BY created_at ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          } else {
            selectQuery = sql<ExecutionJob>`
              SELECT *
              FROM execution_jobs
              WHERE organization_id = ${orgId}
                AND status = 'queued'
                AND (
                  target_environment = 'remote'
                  OR (
                    target_environment = 'auto'
                    AND (
                      target_user_id IS NULL
                      OR assigned_environment = 'remote'
                      OR (local_grace_until IS NOT NULL AND local_grace_until <= ${nowIso})
                    )
                  )
                )
              ORDER BY created_at ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          }
        }

        const { rows } = await selectQuery.execute(trx)
        const picked = rows[0]
        if (!picked) return null

        const updatedJob = await trx
          .updateTable('execution_jobs')
          .set({
            status: 'leased',
            runnerId: runner.id,
            assignedEnvironment: runner.environment,
            runtimeKind: runner.runtimeKind,
            leaseToken,
            leaseExpiresAt,
            attemptCount: picked.attemptCount + 1,
            updatedAt: nowIso,
          })
          .where('id', '=', picked.id)
          .returningAll()
          .executeTakeFirstOrThrow()

        await trx
          .updateTable('execution_runners')
          .set({
            activeJobs: runner.activeJobs + 1,
            lastHeartbeatAt: nowIso,
            updatedAt: nowIso,
          })
          .where('id', '=', runner.id)
          .execute()

        return {
          job: ExecutionJobModel.parse(updatedJob),
          leaseToken,
          leaseExpiresAt,
        }
      })
    },

    /** Renew an active job lease; returns `fenced: true` if lease token is stale or superseded. */
    async heartbeatJob(input: {
      readonly organizationId: string
      readonly runnerId: string
      readonly jobId: string
      readonly leaseToken: string
      readonly currentPhase?: string | null
      readonly markRunning?: boolean
      readonly localLeaseMs?: number
      readonly remoteLeaseMs?: number
      readonly presenceLeaseMs?: number
      readonly nowIso?: string
    }): Promise<HeartbeatExecutionJobResult> {
      const orgId = validateOrganizationId(input.organizationId)
      const nowIso = input.nowIso ?? new Date().toISOString()

      return await db.transaction().execute(async (trx) => {
        const existingRow = await trx
          .selectFrom('execution_jobs')
          .selectAll()
          .where('organizationId', '=', orgId)
          .where('id', '=', input.jobId)
          .forUpdate()
          .executeTakeFirst()

        if (!existingRow) {
          return {
            ok: false,
            fenced: true,
            cancelRequested: false,
            leaseExpiresAt: null,
            job: null,
            phaseChanged: false,
            statusChanged: false,
            message: 'job.fenced: job not found',
          }
        }
        const job = ExecutionJobModel.parse(existingRow)

        if (job.status === 'canceled') {
          return {
            ok: false,
            fenced: false,
            cancelRequested: true,
            leaseExpiresAt: null,
            job,
            phaseChanged: false,
            statusChanged: false,
            message: 'job.canceled: cancellation requested',
          }
        }

        if (
          (job.status !== 'leased' && job.status !== 'running') ||
          job.runnerId !== input.runnerId ||
          !job.leaseToken ||
          job.leaseToken !== input.leaseToken
        ) {
          return {
            ok: false,
            fenced: true,
            cancelRequested: false,
            leaseExpiresAt: null,
            job,
            phaseChanged: false,
            statusChanged: false,
            message: 'job.fenced: stale or mismatched lease_token',
          }
        }

        const leaseMs =
          job.assignedEnvironment === 'local'
            ? (input.localLeaseMs ?? DEFAULT_EXECUTION_LOCAL_LEASE_MS)
            : (input.remoteLeaseMs ?? DEFAULT_EXECUTION_REMOTE_LEASE_MS)
        const leaseExpiresAt = new Date(Date.parse(nowIso) + leaseMs).toISOString()
        const nextStatus: ExecutionJobStatus =
          input.markRunning && job.status === 'leased' ? 'running' : job.status
        const nextPhase = input.currentPhase?.trim() || job.currentPhase
        const statusChanged = nextStatus !== job.status
        const phaseChanged = nextPhase !== job.currentPhase

        const updatedRow = await trx
          .updateTable('execution_jobs')
          .set({
            status: nextStatus,
            currentPhase: nextPhase,
            startedAt: nextStatus === 'running' ? (job.startedAt ?? nowIso) : job.startedAt,
            leaseExpiresAt,
            updatedAt: nowIso,
          })
          .where('id', '=', job.id)
          .returningAll()
          .executeTakeFirstOrThrow()

        const presenceExpiresAt = new Date(
          Date.parse(nowIso) + (input.presenceLeaseMs ?? DEFAULT_EXECUTION_PRESENCE_LEASE_MS),
        ).toISOString()
        await trx
          .updateTable('execution_runners')
          .set({
            lastHeartbeatAt: nowIso,
            presenceExpiresAt,
            updatedAt: nowIso,
          })
          .where('id', '=', input.runnerId)
          .execute()

        return {
          ok: true,
          fenced: false,
          cancelRequested: false,
          leaseExpiresAt,
          job: ExecutionJobModel.parse(updatedRow),
          phaseChanged,
          statusChanged,
          message: 'ok',
        }
      })
    },

    /** Finalize a running or leased job; returns `fenced: true` on stale `lease_token`. */
    async completeJob(input: CompleteExecutionJobInput): Promise<CompleteExecutionJobResult> {
      const orgId = validateOrganizationId(input.organizationId)
      const nowIso = input.nowIso ?? new Date().toISOString()

      return await db.transaction().execute(async (trx) => {
        const existingRow = await trx
          .selectFrom('execution_jobs')
          .selectAll()
          .where('organizationId', '=', orgId)
          .where('id', '=', input.jobId)
          .forUpdate()
          .executeTakeFirst()

        if (!existingRow) {
          return { ok: false, fenced: true, job: null }
        }
        const job = ExecutionJobModel.parse(existingRow)

        if (job.status === 'canceled' && input.status === 'canceled') {
          return { ok: true, fenced: false, job }
        }

        if (
          (job.status !== 'leased' && job.status !== 'running') ||
          job.runnerId !== input.runnerId ||
          !job.leaseToken ||
          job.leaseToken !== input.leaseToken
        ) {
          return { ok: false, fenced: true, job }
        }

        const updatedRow = await trx
          .updateTable('execution_jobs')
          .set({
            status: input.status,
            exitCode: input.exitCode ?? null,
            errorMessage: input.errorMessage ?? null,
            logTail: input.logTail ?? null,
            usageJson: input.usageJson ?? job.usageJson,
            leaseToken: null,
            leaseExpiresAt: null,
            completedAt: nowIso,
            updatedAt: nowIso,
          })
          .where('id', '=', job.id)
          .returningAll()
          .executeTakeFirstOrThrow()

        await trx
          .updateTable('execution_runners')
          .set({
            activeJobs: sql<number>`GREATEST(active_jobs - 1, 0)`,
            lastHeartbeatAt: nowIso,
            updatedAt: nowIso,
          })
          .where('id', '=', input.runnerId)
          .execute()

        return { ok: true, fenced: false, job: ExecutionJobModel.parse(updatedRow) }
      })
    },

    /** Cancel a queued, leased, or running job immediately. */
    async cancelJob(
      organizationId: string,
      jobId: string,
      reason?: string,
      nowIso: string = new Date().toISOString(),
    ): Promise<{ job: ExecutionJob | null; canceled: boolean }> {
      const orgId = validateOrganizationId(organizationId)
      return await db.transaction().execute(async (trx) => {
        const existingRow = await trx
          .selectFrom('execution_jobs')
          .selectAll()
          .where('organizationId', '=', orgId)
          .where('id', '=', jobId)
          .forUpdate()
          .executeTakeFirst()

        if (!existingRow) return { job: null, canceled: false }
        const job = ExecutionJobModel.parse(existingRow)
        if (
          job.status === 'completed' ||
          job.status === 'failed' ||
          job.status === 'canceled' ||
          job.status === 'interrupted'
        ) {
          return { job, canceled: false }
        }

        const updatedRow = await trx
          .updateTable('execution_jobs')
          .set({
            status: 'canceled',
            errorMessage: reason?.trim() || 'Canceled by caller',
            leaseToken: null,
            leaseExpiresAt: null,
            completedAt: nowIso,
            updatedAt: nowIso,
          })
          .where('id', '=', job.id)
          .returningAll()
          .executeTakeFirstOrThrow()

        if (job.runnerId) {
          await trx
            .updateTable('execution_runners')
            .set({
              activeJobs: sql<number>`GREATEST(active_jobs - 1, 0)`,
              updatedAt: nowIso,
            })
            .where('id', '=', job.runnerId)
            .execute()
        }

        return { job: ExecutionJobModel.parse(updatedRow), canceled: true }
      })
    },

    /**
     * Sweep expired leases: clears stale `lease_token` (fencing the previous runner) and either
     * re-queues the job for remote takeover or marks it `interrupted` if `max_attempts` is reached.
     */
    async sweepExpiredLeases(
      nowIso: string = new Date().toISOString(),
      organizationId?: string,
    ): Promise<Array<{ job: ExecutionJob; previousRunnerId: string | null; requeued: boolean }>> {
      return await db.transaction().execute(async (trx) => {
        let query = trx
          .selectFrom('execution_jobs')
          .selectAll()
          .where('status', 'in', ['leased', 'running'])
          .where('leaseExpiresAt', '<=', nowIso)
          .forUpdate()
        if (organizationId) {
          query = query.where('organizationId', '=', validateOrganizationId(organizationId))
        }
        const expiredRows = await query.execute()
        const results: Array<{
          job: ExecutionJob
          previousRunnerId: string | null
          requeued: boolean
        }> = []

        for (const raw of expiredRows) {
          const job = ExecutionJobModel.parse(raw)
          const requeued = job.attemptCount < job.maxAttempts
          const updatedRow = await trx
            .updateTable('execution_jobs')
            .set({
              status: requeued ? 'queued' : 'interrupted',
              assignedEnvironment: requeued ? 'remote' : job.assignedEnvironment,
              runnerId: null,
              leaseToken: null,
              leaseExpiresAt: null,
              errorMessage: requeued
                ? 'Previous runner lease expired; requeued for remote failover'
                : 'Runner lease expired and max attempts exhausted',
              completedAt: requeued ? null : nowIso,
              updatedAt: nowIso,
            })
            .where('id', '=', job.id)
            .returningAll()
            .executeTakeFirstOrThrow()

          if (job.runnerId) {
            await trx
              .updateTable('execution_runners')
              .set({
                activeJobs: sql<number>`GREATEST(active_jobs - 1, 0)`,
                updatedAt: nowIso,
              })
              .where('id', '=', job.runnerId)
              .execute()
          }

          results.push({
            job: ExecutionJobModel.parse(updatedRow),
            previousRunnerId: job.runnerId,
            requeued,
          })
        }

        return results
      })
    },

    /** List auto-routed jobs whose local grace window has elapsed without being claimed. */
    async listSpillReadyJobs(nowIso: string = new Date().toISOString()): Promise<ExecutionJob[]> {
      const rows = await db
        .selectFrom('execution_jobs')
        .selectAll()
        .where('status', '=', 'queued')
        .where('targetEnvironment', '=', 'auto')
        .where('sandboxId', 'is', null)
        .where('localGraceUntil', 'is not', null)
        .where('localGraceUntil', '<=', nowIso)
        .orderBy('createdAt', 'asc')
        .limit(20)
        .execute()
      return rows.map((row) => ExecutionJobModel.parse(row))
    },

    /** Record callback delivery audit status, attempt count, and last error on `execution_jobs`. */
    async recordCallbackAudit(
      jobId: string,
      audit: {
        readonly callbackStatus: CallbackStatus
        readonly callbackAttempts: number
        readonly callbackLastError: string | null
      },
      nowIso: string = new Date().toISOString(),
    ): Promise<ExecutionJob | null> {
      const updated = await db
        .updateTable('execution_jobs')
        .set({
          callbackStatus: audit.callbackStatus,
          callbackAttempts: audit.callbackAttempts,
          callbackLastError: audit.callbackLastError,
          updatedAt: nowIso,
        })
        .where('id', '=', jobId)
        .returningAll()
        .executeTakeFirst()
      return updated ? ExecutionJobModel.parse(updated) : null
    },

    /** Emit a PostgreSQL `NOTIFY` payload on a safe channel name. */
    async notify(channel: string, payload: string): Promise<void> {
      await sql`SELECT pg_notify(${channel}, ${payload})`.execute(db)
    },
  }
}
