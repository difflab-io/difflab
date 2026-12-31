import { randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import { isUniqueConstraintError } from '../db.js'
import {
  validateOrganizationId,
  WebhookDeliveryModel,
  WebhookIntegrationModel,
  WebhookTriggerRuleModel,
  type DifflabDatabase,
  type DispatchExecutionTarget,
  type WebhookDelivery,
  type WebhookDeliveryStatus,
  type WebhookIntegration,
  type WebhookIntegrationMode,
  type WebhookIntegrationStatus,
  type WebhookProvider,
  type WebhookSuppressedReason,
  type WebhookTriggerRule,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Input for creating a GitHub, Linear, or Standard Webhooks inbound integration. */
export type CreateWebhookIntegrationInput = {
  readonly id?: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly provider: WebhookProvider
  readonly mode?: WebhookIntegrationMode
  readonly externalAccountId?: string | null
  readonly secretCiphertext?: string | null
  readonly status?: WebhookIntegrationStatus
  readonly nowIso?: string
}

/** Input for creating an event-to-flow trigger rule under a webhook integration. */
export type CreateWebhookTriggerRuleInput = {
  readonly id?: string
  readonly integrationId: string
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly workspaceKey: string
  readonly eventType: string
  readonly filterJson?: string | null
  readonly flowName: string
  readonly executionTarget?: DispatchExecutionTarget
  readonly targetUserId?: string | null
  readonly cooldownSeconds?: number
  readonly allowBotActors?: boolean
  readonly enabled?: boolean
  readonly nowIso?: string
}

/** Input for recording an idempotent inbound webhook delivery. */
export type RecordWebhookDeliveryInput = {
  readonly organizationId: string
  readonly integrationId: string
  readonly provider: WebhookProvider
  readonly deliveryKey: string
  readonly eventType: string
  readonly externalRef?: string | null
  readonly actorRef?: string | null
  readonly status?: WebhookDeliveryStatus
  readonly suppressedReason?: WebhookSuppressedReason | null
  readonly payloadSummaryJson?: string | null
  readonly requestId?: string | null
  readonly receivedAt?: string
}

/** Result of an idempotent webhook delivery insert (`inserted: false` indicates duplicate). */
export type RecordWebhookDeliveryResult = {
  readonly inserted: boolean
  readonly delivery: WebhookDelivery
}

// API -------------------------------------------------------------------------
/** Create dual-dialect (SQLite + PostgreSQL) webhook integration, trigger rule, outbox, and retention queries. */
export function createWebhookQueries(db: Kysely<DifflabDatabase>) {
  return {
    async createIntegration(input: CreateWebhookIntegrationInput): Promise<WebhookIntegration> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const row = WebhookIntegrationModel.parse({
        id: input.id ?? randomUUID(),
        organizationId: orgId,
        workspaceId: input.workspaceId ?? null,
        provider: input.provider,
        mode: input.mode ?? 'manual_webhook',
        externalAccountId: input.externalAccountId ?? null,
        secretCiphertext: input.secretCiphertext ?? null,
        verifiedAt: null,
        lastDeliveryAt: null,
        lastEventType: null,
        status: input.status ?? 'pending',
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('webhook_integrations').values(row).execute()
      return row
    },

    async getIntegrationById(integrationId: string): Promise<WebhookIntegration | null> {
      const row = await db
        .selectFrom('webhook_integrations')
        .selectAll()
        .where('id', '=', integrationId)
        .executeTakeFirst()
      return row ? WebhookIntegrationModel.parse(row) : null
    },

    async listIntegrations(organizationId: string): Promise<WebhookIntegration[]> {
      const orgId = validateOrganizationId(organizationId)
      const rows = await db
        .selectFrom('webhook_integrations')
        .selectAll()
        .where('organizationId', '=', orgId)
        .orderBy('createdAt', 'desc')
        .execute()
      return rows.map((row) => WebhookIntegrationModel.parse(row))
    },

    async findActiveIntegrationsByProvider(
      provider: WebhookProvider,
      externalAccountId?: string | null,
    ): Promise<WebhookIntegration[]> {
      let query = db
        .selectFrom('webhook_integrations')
        .selectAll()
        .where('provider', '=', provider)
        .where('status', '!=', 'disabled')
      if (externalAccountId) {
        query = query.where('externalAccountId', '=', externalAccountId)
      }
      const rows = await query.orderBy('createdAt', 'asc').execute()
      return rows.map((row) => WebhookIntegrationModel.parse(row))
    },

    async markIntegrationDelivered(
      integrationId: string,
      eventType: string,
      options: { verify?: boolean; nowIso?: string } = {},
    ): Promise<WebhookIntegration | null> {
      const existing = await this.getIntegrationById(integrationId)
      if (!existing) return null
      const now = options.nowIso ?? new Date().toISOString()
      const updated = await db
        .updateTable('webhook_integrations')
        .set({
          verifiedAt: options.verify ? (existing.verifiedAt ?? now) : existing.verifiedAt,
          status: options.verify && existing.status === 'pending' ? 'active' : existing.status,
          lastDeliveryAt: now,
          lastEventType: eventType,
          updatedAt: now,
        })
        .where('id', '=', integrationId)
        .returningAll()
        .executeTakeFirst()
      return updated ? WebhookIntegrationModel.parse(updated) : null
    },

    async createTriggerRule(input: CreateWebhookTriggerRuleInput): Promise<WebhookTriggerRule> {
      const orgId = validateOrganizationId(input.organizationId)
      const now = input.nowIso ?? new Date().toISOString()
      const row = WebhookTriggerRuleModel.parse({
        id: input.id ?? randomUUID(),
        integrationId: input.integrationId,
        organizationId: orgId,
        workspaceId: input.workspaceId ?? null,
        workspaceKey: input.workspaceKey,
        eventType: input.eventType,
        filterJson: input.filterJson ?? null,
        flowName: input.flowName,
        executionTarget: input.executionTarget ?? 'auto',
        targetUserId: input.targetUserId ?? null,
        cooldownSeconds: input.cooldownSeconds ?? 60,
        allowBotActors: input.allowBotActors ? 1 : 0,
        enabled: input.enabled === false ? 0 : 1,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('webhook_trigger_rules').values(row).execute()
      return row
    },

    async listTriggerRules(integrationId: string): Promise<WebhookTriggerRule[]> {
      const rows = await db
        .selectFrom('webhook_trigger_rules')
        .selectAll()
        .where('integrationId', '=', integrationId)
        .orderBy('createdAt', 'asc')
        .execute()
      return rows.map((row) => WebhookTriggerRuleModel.parse(row))
    },

    async listEnabledRulesForEvent(
      integrationId: string,
      eventType: string,
    ): Promise<WebhookTriggerRule[]> {
      const rows = await db
        .selectFrom('webhook_trigger_rules')
        .selectAll()
        .where('integrationId', '=', integrationId)
        .where('eventType', '=', eventType)
        .where('enabled', '=', 1)
        .orderBy('createdAt', 'asc')
        .execute()
      return rows.map((row) => WebhookTriggerRuleModel.parse(row))
    },

    async deleteTriggerRule(ruleId: string, organizationId: string): Promise<boolean> {
      const orgId = validateOrganizationId(organizationId)
      const deleted = await db
        .deleteFrom('webhook_trigger_rules')
        .where('id', '=', ruleId)
        .where('organizationId', '=', orgId)
        .returning('id')
        .executeTakeFirst()
      return Boolean(deleted)
    },

    async insertDeliveryIfNew(
      input: RecordWebhookDeliveryInput,
    ): Promise<RecordWebhookDeliveryResult> {
      const orgId = validateOrganizationId(input.organizationId)
      const receivedAt = input.receivedAt ?? new Date().toISOString()
      const candidate = WebhookDeliveryModel.parse({
        id: randomUUID(),
        organizationId: orgId,
        integrationId: input.integrationId,
        provider: input.provider,
        deliveryKey: input.deliveryKey,
        eventType: input.eventType,
        externalRef: input.externalRef ?? null,
        actorRef: input.actorRef ?? null,
        status: input.status ?? 'received',
        suppressedReason: input.suppressedReason ?? null,
        payloadSummaryJson: input.payloadSummaryJson ?? null,
        retryCount: 0,
        nextRetryAt: null,
        dispatchJobId: null,
        errorMessage: null,
        requestId: input.requestId ?? null,
        receivedAt,
      })

      try {
        await db.insertInto('webhook_deliveries').values(candidate).execute()
        return { inserted: true, delivery: candidate }
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error
        }
        const existing = await db
          .selectFrom('webhook_deliveries')
          .selectAll()
          .where('provider', '=', input.provider)
          .where('integrationId', '=', input.integrationId)
          .where('deliveryKey', '=', input.deliveryKey)
          .executeTakeFirstOrThrow()
        return { inserted: false, delivery: WebhookDeliveryModel.parse(existing) }
      }
    },

    async getDeliveryById(deliveryId: string): Promise<WebhookDelivery | null> {
      const row = await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', deliveryId)
        .executeTakeFirst()
      return row ? WebhookDeliveryModel.parse(row) : null
    },

    async updateDeliveryOutcome(
      deliveryId: string,
      outcome: {
        readonly status: WebhookDeliveryStatus
        readonly suppressedReason?: WebhookSuppressedReason | null
        readonly dispatchJobId?: string | null
        readonly errorMessage?: string | null
        readonly retryCount?: number
        readonly nextRetryAt?: string | null
        readonly payloadSummaryJson?: string | null
      },
    ): Promise<WebhookDelivery | null> {
      const patch: Record<string, unknown> = {
        status: outcome.status,
        dispatchJobId: outcome.dispatchJobId ?? null,
        errorMessage: outcome.errorMessage ?? null,
      }
      if (outcome.suppressedReason !== undefined) {
        patch.suppressedReason = outcome.suppressedReason
      }
      if (outcome.retryCount !== undefined) {
        patch.retryCount = outcome.retryCount
      }
      if (outcome.nextRetryAt !== undefined) {
        patch.nextRetryAt = outcome.nextRetryAt
      }
      if (outcome.payloadSummaryJson !== undefined) {
        patch.payloadSummaryJson = outcome.payloadSummaryJson
      }

      const updated = await db
        .updateTable('webhook_deliveries')
        .set(patch)
        .where('id', '=', deliveryId)
        .returningAll()
        .executeTakeFirst()
      return updated ? WebhookDeliveryModel.parse(updated) : null
    },

    async listDeliveries(integrationId: string, limit = 25): Promise<WebhookDelivery[]> {
      const rows = await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('integrationId', '=', integrationId)
        .orderBy('receivedAt', 'desc')
        .limit(limit)
        .execute()
      return rows.map((row) => WebhookDeliveryModel.parse(row))
    },

    /** List `retry_pending` outbox deliveries whose `next_retry_at <= nowIso`. */
    async listDueOutboxDeliveries(
      nowIso: string = new Date().toISOString(),
      limit = 25,
    ): Promise<WebhookDelivery[]> {
      const rows = await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('status', '=', 'retry_pending')
        .where((eb) => eb.or([eb('nextRetryAt', 'is', null), eb('nextRetryAt', '<=', nowIso)]))
        .orderBy('nextRetryAt', 'asc')
        .limit(limit)
        .execute()
      return rows.map((row) => WebhookDeliveryModel.parse(row))
    },

    /** Return true if a dispatched delivery for `(integrationId, eventType, externalRef)` occurred since `sinceIso`. */
    async hasRecentDispatchedDelivery(input: {
      readonly integrationId: string
      readonly eventType: string
      readonly externalRef: string
      readonly sinceIso: string
      readonly excludeDeliveryId?: string
    }): Promise<boolean> {
      let query = db
        .selectFrom('webhook_deliveries')
        .select('id')
        .where('integrationId', '=', input.integrationId)
        .where('eventType', '=', input.eventType)
        .where('externalRef', '=', input.externalRef)
        .where('status', 'in', ['dispatched', 'retry_pending'])
        .where('receivedAt', '>=', input.sinceIso)
      if (input.excludeDeliveryId) {
        query = query.where('id', '!=', input.excludeDeliveryId)
      }
      const row = await query.executeTakeFirst()
      return Boolean(row)
    },

    /** Delete `webhook_deliveries` rows older than `cutoffIso` and return the deleted count. */
    async deleteDeliveriesOlderThan(cutoffIso: string): Promise<number> {
      const deleted = await db
        .deleteFrom('webhook_deliveries')
        .where('receivedAt', '<', cutoffIso)
        .returning('id')
        .execute()
      return deleted.length
    },

    /**
     * Atomically acquire an advisory transaction lock, select due `retry_pending` outbox rows,
     * and bump their `next_retry_at` lease inside the same transaction so outbound dispatch never
     * holds a DB connection or deadlocks single-connection pools.
     */
    async claimDueOutboxDeliveries(
      lockKey: number,
      nowIso: string = new Date().toISOString(),
      limit = 25,
      inFlightLeaseSeconds = 30,
    ): Promise<{ readonly acquired: boolean; readonly deliveries: WebhookDelivery[] }> {
      return await db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_xact_lock(${lockKey}) AS locked
        `.execute(trx)
        if (!rows[0]?.locked) {
          return { acquired: false, deliveries: [] }
        }
        const dueRows = await trx
          .selectFrom('webhook_deliveries')
          .selectAll()
          .where('status', '=', 'retry_pending')
          .where((eb) => eb.or([eb('nextRetryAt', 'is', null), eb('nextRetryAt', '<=', nowIso)]))
          .orderBy('nextRetryAt', 'asc')
          .limit(limit)
          .execute()
        if (dueRows.length > 0) {
          const leaseUntilIso = new Date(
            Date.parse(nowIso) + inFlightLeaseSeconds * 1_000,
          ).toISOString()
          await trx
            .updateTable('webhook_deliveries')
            .set({ nextRetryAt: leaseUntilIso })
            .where(
              'id',
              'in',
              dueRows.map((row) => row.id),
            )
            .execute()
        }
        return {
          acquired: true,
          deliveries: dueRows.map((row) => WebhookDeliveryModel.parse(row)),
        }
      })
    },

    /** Delete `webhook_deliveries` older than `cutoffIso` inside a single advisory-locked transaction. */
    async sweepDeliveriesOlderThan(
      lockKey: number,
      cutoffIso: string,
    ): Promise<{ readonly acquired: boolean; readonly deletedCount: number }> {
      return await db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_xact_lock(${lockKey}) AS locked
        `.execute(trx)
        if (!rows[0]?.locked) {
          return { acquired: false, deletedCount: 0 }
        }
        const deleted = await trx
          .deleteFrom('webhook_deliveries')
          .where('receivedAt', '<', cutoffIso)
          .returning('id')
          .execute()
        return { acquired: true, deletedCount: deleted.length }
      })
    },

    /** Run `fn` while holding a transaction-scoped Postgres advisory lock so only one replica executes each sweep. */
    async withAdvisoryLock<T>(
      lockKey: number,
      fn: () => Promise<T>,
    ): Promise<{ acquired: boolean; result?: T }> {
      return await db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_xact_lock(${lockKey}) AS locked
        `.execute(trx)
        if (!rows[0]?.locked) {
          return { acquired: false }
        }
        const result = await fn()
        return { acquired: true, result }
      })
    },
  }
}
