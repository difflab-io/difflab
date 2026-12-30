import { randomBytes } from 'node:crypto'
import {
  OrganizationNotFoundError,
  WorkspaceNotFoundError,
  type DifflabDb,
  type DispatchExecutionTarget,
  type WebhookDelivery,
  type WebhookIntegration,
  type WebhookIntegrationMode,
  type WebhookProvider,
  type WebhookSuppressedReason,
  type WebhookTriggerRule,
} from 'difflab-db'
import { emitCanonicalFailureEvent, signSandboxCallbackHeaders } from 'sandbox'
import { createAppLogger, getActiveRequestId, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'
import { resolveSandboxBackendMode } from '../sandbox/index.js'
import { SandboxRunnerService } from '../sandboxes/runner-service.js'
import { SandboxForbiddenError } from '../sandboxes/service.js'
import {
  buildRedactedPayloadSummary,
  decryptWebhookSecret,
  encryptWebhookSecret,
  matchesWebhookRuleFilter,
  resolveWebhookEncryptionKey,
  WebhookUnauthorizedError,
  type NormalizedWebhookEvent,
  type RedactedWebhookPayloadSummary,
  type WebhookAdapter,
} from './adapter.js'
import { githubWebhookAdapter } from './github.js'
import { linearWebhookAdapter } from './linear.js'
import { standardWebhookAdapter } from './standard.js'

// Constants -------------------------------------------------------------------
const OUTBOX_ADVISORY_LOCK_KEY = 445_001
const RETENTION_ADVISORY_LOCK_KEY = 445_002
const MAX_OUTBOX_ATTEMPTS = 5
const OUTBOX_BACKOFF_SECONDS = [15, 30, 60, 120, 300] as const
const DEFAULT_RETENTION_DAYS = 30

// Types -----------------------------------------------------------------------
/** Result returned by `WebhookService.ingestWebhook`. */
export type IngestWebhookResult = {
  readonly statusCode: 200 | 202
  readonly duplicate?: boolean
  readonly outcome:
    'verified_ping' | 'dispatched' | 'retry_pending' | 'ignored' | 'duplicate' | 'failed'
  readonly suppressedReason?: WebhookSuppressedReason | null
  readonly deliveryId: string
  readonly dispatchJobIds: string[]
}

/** Created webhook integration returned with its show-once signing secret and target URL. */
export type CreatedWebhookIntegration = {
  readonly integration: WebhookIntegration
  readonly webhookUrl: string
  readonly signingSecret: string
}

/** Result returned by `WebhookService.replayDelivery`. */
export type ReplayWebhookDeliveryResult = {
  readonly delivery: WebhookDelivery
  readonly outcome: 'dispatched' | 'retry_pending' | 'ignored'
  readonly dispatchJobIds: string[]
  readonly replayIdempotencyKey: string
}

/** Injectable dependencies for `WebhookService`. */
export type WebhookServiceOptions = {
  readonly db?: DifflabDb
  readonly runnerService?: SandboxRunnerService
  readonly encryptionKey?: string
  readonly publicBaseUrl?: string
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/**
 * Inbound GitHub, Linear, and generic Standard Webhooks ingestion, bot-echo loop suppression,
 * redacted summary persistence, Postgres outbox retry sweeper, 30-day retention cleanup, and admin replay service.
 */
export class WebhookService {
  private readonly injectedDb?: DifflabDb
  private readonly runnerService: SandboxRunnerService
  private readonly encryptionKey: string
  private readonly publicBaseUrl?: string
  private readonly env: NodeJS.ProcessEnv
  private readonly logger: ILogLayer
  private readonly adapters: Record<WebhookProvider, WebhookAdapter>

  constructor(options: WebhookServiceOptions = {}) {
    this.injectedDb = options.db
    this.runnerService = options.runnerService ?? new SandboxRunnerService({ db: options.db })
    this.env = options.env ?? process.env
    this.encryptionKey = options.encryptionKey ?? resolveWebhookEncryptionKey(this.env)
    this.publicBaseUrl = options.publicBaseUrl
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'webhooks'])
    this.adapters = {
      github: githubWebhookAdapter,
      linear: linearWebhookAdapter,
      standard: standardWebhookAdapter,
    }
  }

  /** Verify raw-byte signature, suppress bot loops, store redacted summary, and dispatch inline or queue in Postgres outbox. */
  async ingestWebhook(
    provider: WebhookProvider,
    rawBody: Buffer,
    headers: Headers,
    integrationId?: string,
  ): Promise<IngestWebhookResult> {
    const db = await this.getDb()
    const adapter = this.adapters[provider]

    const integration = await this.resolveAndVerifyIntegration(
      db,
      adapter,
      provider,
      rawBody,
      headers,
      integrationId,
    )

    const event = adapter.parseEvent(rawBody, headers)
    const summary = buildRedactedPayloadSummary(event)
    const summaryJson = JSON.stringify(summary)
    const requestId = getActiveRequestId() ?? null

    const { inserted, delivery } = await db.webhooks.insertDeliveryIfNew({
      organizationId: integration.organizationId,
      integrationId: integration.id,
      provider,
      deliveryKey: event.deliveryKey,
      eventType: event.eventType,
      externalRef: event.externalRef,
      actorRef: event.actorRef ?? null,
      status: 'received',
      payloadSummaryJson: summaryJson,
      requestId,
    })

    if (!inserted) {
      return {
        statusCode: 200,
        duplicate: true,
        outcome: 'duplicate',
        deliveryId: delivery.id,
        dispatchJobIds: delivery.dispatchJobId ? [delivery.dispatchJobId] : [],
      }
    }

    if (event.isPing) {
      await db.webhooks.markIntegrationDelivered(integration.id, event.eventType, { verify: true })
      await db.webhooks.updateDeliveryOutcome(delivery.id, { status: 'verified_ping' })
      return {
        statusCode: 200,
        outcome: 'verified_ping',
        deliveryId: delivery.id,
        dispatchJobIds: [],
      }
    }

    await db.webhooks.markIntegrationDelivered(integration.id, event.eventType, { verify: true })

    // Layer 1 & 2: Origin marker & bot actor loop suppression (ADR 0010).
    const rules = await db.webhooks.listEnabledRulesForEvent(integration.id, event.eventType)
    const matchingRules = rules.filter((rule) => matchesWebhookRuleFilter(rule.filterJson, event))

    if (event.hasOriginMarker) {
      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'ignored',
        suppressedReason: 'origin_marker',
      })
      return {
        statusCode: 202,
        outcome: 'ignored',
        suppressedReason: 'origin_marker',
        deliveryId: delivery.id,
        dispatchJobIds: [],
      }
    }

    const isOrgBot = await this.isConfiguredBotActor(db, integration.organizationId, event)
    const anyRuleAllowsBot = matchingRules.some((rule) => rule.allowBotActors === 1)
    if ((event.isBotActor || isOrgBot) && !anyRuleAllowsBot) {
      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'ignored',
        suppressedReason: 'bot_actor',
      })
      return {
        statusCode: 202,
        outcome: 'ignored',
        suppressedReason: 'bot_actor',
        deliveryId: delivery.id,
        dispatchJobIds: [],
      }
    }

    if (matchingRules.length === 0) {
      await db.webhooks.updateDeliveryOutcome(delivery.id, { status: 'ignored' })
      return {
        statusCode: 202,
        outcome: 'ignored',
        deliveryId: delivery.id,
        dispatchJobIds: [],
      }
    }

    // Layer 3: Active-run dedupe & per-rule cooldown suppression.
    const suppressedByOverlap = await this.checkOverlapOrCooldown(
      db,
      integration,
      delivery.id,
      event.eventType,
      event.externalRef,
      matchingRules,
    )
    if (suppressedByOverlap) {
      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'ignored',
        suppressedReason: suppressedByOverlap,
      })
      return {
        statusCode: 202,
        outcome: 'ignored',
        suppressedReason: suppressedByOverlap,
        deliveryId: delivery.id,
        dispatchJobIds: [],
      }
    }

    const outcome = await this.dispatchMatchingRules({
      db,
      integration,
      delivery,
      summary,
      matchingRules,
      idempotencyKeyBase: delivery.deliveryKey,
      requestId,
      isOutboxRetry: false,
    })

    return {
      statusCode: 202,
      outcome: outcome.status,
      deliveryId: delivery.id,
      dispatchJobIds: outcome.dispatchJobIds,
    }
  }

  /** Sweep due `retry_pending` webhook outbox rows under a Postgres advisory lock (15s cadence, max 5 attempts). */
  async sweepOutboxOnce(nowIso: string = new Date().toISOString()): Promise<{
    readonly acquired: boolean
    readonly processed: number
    readonly dispatched: number
    readonly failed: number
  }> {
    const db = await this.getDb()
    if (db.dialect !== 'postgres') {
      return { acquired: false, processed: 0, dispatched: 0, failed: 0 }
    }
    const claimed = await db.webhooks.claimDueOutboxDeliveries(OUTBOX_ADVISORY_LOCK_KEY, nowIso, 25)
    if (!claimed.acquired) {
      return { acquired: false, processed: 0, dispatched: 0, failed: 0 }
    }

    let dispatched = 0
    let failed = 0
    for (const delivery of claimed.deliveries) {
      const integration = await db.webhooks.getIntegrationById(delivery.integrationId)
      if (!integration || integration.status === 'disabled') {
        await db.webhooks.updateDeliveryOutcome(delivery.id, {
          status: 'failed',
          errorMessage: 'Webhook integration deleted or disabled',
          nextRetryAt: null,
        })
        failed += 1
        continue
      }
      const summary = parsePayloadSummary(delivery.payloadSummaryJson)
      if (!summary) {
        await db.webhooks.updateDeliveryOutcome(delivery.id, {
          status: 'failed',
          errorMessage: 'Missing redacted payload summary for outbox retry',
          nextRetryAt: null,
        })
        failed += 1
        continue
      }

      const rules = await db.webhooks.listEnabledRulesForEvent(integration.id, delivery.eventType)
      const matchingRules = rules.filter((rule) =>
        matchesWebhookRuleFilter(rule.filterJson, summary),
      )
      if (matchingRules.length === 0) {
        await db.webhooks.updateDeliveryOutcome(delivery.id, {
          status: 'ignored',
          nextRetryAt: null,
        })
        continue
      }

      const outcome = await this.dispatchMatchingRules({
        db,
        integration,
        delivery,
        summary,
        matchingRules,
        idempotencyKeyBase: delivery.deliveryKey,
        requestId: delivery.requestId,
        isOutboxRetry: true,
      })
      if (outcome.status === 'dispatched') dispatched += 1
      else if (outcome.status === 'failed') failed += 1
    }

    return {
      acquired: true,
      processed: claimed.deliveries.length,
      dispatched,
      failed,
    }
  }

  /** Delete `webhook_deliveries` rows older than `DIFFLAB_WEBHOOK_RETENTION_DAYS` (default 30) under a Postgres advisory lock. */
  async sweepRetentionOnce(
    options: { readonly retentionDays?: number; readonly nowMs?: number } = {},
  ): Promise<{
    readonly acquired: boolean
    readonly deletedCount: number
  }> {
    const db = await this.getDb()
    if (db.dialect !== 'postgres') {
      return { acquired: false, deletedCount: 0 }
    }
    const envDays = Number.parseInt(this.env.DIFFLAB_WEBHOOK_RETENTION_DAYS ?? '', 10)
    const retentionDays =
      options.retentionDays ??
      (Number.isFinite(envDays) && envDays >= 1 ? envDays : DEFAULT_RETENTION_DAYS)
    const nowMs = options.nowMs ?? Date.now()
    const cutoffIso = new Date(nowMs - retentionDays * 86_400_000).toISOString()

    return await db.webhooks.sweepDeliveriesOlderThan(RETENTION_ADVISORY_LOCK_KEY, cutoffIso)
  }

  /** Org-admin manual replay of a saved delivery using its redacted `payload_summary_json` and fresh idempotency key. */
  async replayDelivery(
    session: AuthenticatedSession,
    deliveryId: string,
  ): Promise<ReplayWebhookDeliveryResult> {
    const db = await this.getDb()
    if (db.dialect !== 'postgres') {
      throw new WorkspaceNotFoundError('Webhook delivery replay requires PostgreSQL mode')
    }
    const delivery = await db.webhooks.getDeliveryById(deliveryId)
    if (!delivery) {
      throw new WorkspaceNotFoundError(`Webhook delivery not found: ${deliveryId}`)
    }
    await this.assertOrgAccess(db, session, delivery.organizationId, { requireAdmin: true })

    const integration = await db.webhooks.getIntegrationById(delivery.integrationId)
    if (!integration) {
      throw new WorkspaceNotFoundError(`Webhook integration not found: ${delivery.integrationId}`)
    }
    const summary = parsePayloadSummary(delivery.payloadSummaryJson)
    if (!summary) {
      throw new WorkspaceNotFoundError(
        `Delivery ${deliveryId} has no stored payload summary to replay`,
      )
    }

    const rules = await db.webhooks.listEnabledRulesForEvent(integration.id, delivery.eventType)
    const matchingRules = rules.filter((rule) => matchesWebhookRuleFilter(rule.filterJson, summary))
    const replayIdempotencyKey = `${delivery.deliveryKey}:replay:${Date.now()}`

    if (matchingRules.length === 0) {
      const updated =
        (await db.webhooks.updateDeliveryOutcome(delivery.id, {
          status: 'ignored',
          errorMessage: null,
        })) ?? delivery
      return {
        delivery: updated,
        outcome: 'ignored',
        dispatchJobIds: [],
        replayIdempotencyKey,
      }
    }

    const outcome = await this.dispatchMatchingRules({
      db,
      integration,
      delivery,
      summary,
      matchingRules,
      idempotencyKeyBase: replayIdempotencyKey,
      requestId: getActiveRequestId() ?? delivery.requestId,
      isOutboxRetry: false,
      skipDedupeKey: true,
    })

    const updated = (await db.webhooks.getDeliveryById(delivery.id)) ?? delivery
    return {
      delivery: updated,
      outcome: outcome.status === 'failed' ? 'retry_pending' : outcome.status,
      dispatchJobIds: outcome.dispatchJobIds,
      replayIdempotencyKey,
    }
  }

  /** Create a webhook integration with an encrypted signing secret and return the show-once secret. */
  async createIntegration(
    session: AuthenticatedSession,
    input: {
      readonly orgSlug?: string
      readonly provider: WebhookProvider
      readonly mode?: WebhookIntegrationMode
      readonly workspaceId?: string | null
      readonly externalAccountId?: string | null
      readonly signingSecret?: string
    },
    requestBaseUrl?: string,
  ): Promise<CreatedWebhookIntegration> {
    const db = await this.getDb()
    const orgId = await this.resolveOrgId(db, session, input.orgSlug, { requireAdmin: true })
    const signingSecret = input.signingSecret?.trim() || randomBytes(24).toString('hex')
    const secretCiphertext = await encryptWebhookSecret(signingSecret, this.encryptionKey)
    const integration = await db.webhooks.createIntegration({
      organizationId: orgId,
      workspaceId: input.workspaceId ?? null,
      provider: input.provider,
      mode: input.mode ?? 'manual_webhook',
      externalAccountId: input.externalAccountId ?? null,
      secretCiphertext,
      status: 'pending',
    })
    const baseUrl = (
      this.publicBaseUrl ??
      this.env.DIFFLAB_PUBLIC_URL ??
      requestBaseUrl ??
      'http://127.0.0.1:8787'
    ).replace(/\/+$/, '')
    return {
      integration,
      webhookUrl: `${baseUrl}/api/webhooks/${input.provider}/${integration.id}`,
      signingSecret,
    }
  }

  /** List all webhook integrations (along with rules and recent deliveries) for an organization. */
  async listIntegrations(
    session: AuthenticatedSession,
    orgSlug?: string,
  ): Promise<
    Array<{
      integration: WebhookIntegration
      rules: WebhookTriggerRule[]
      deliveries: WebhookDelivery[]
    }>
  > {
    const db = await this.getDb()
    const orgId = await this.resolveOrgId(db, session, orgSlug)
    const integrations = await db.webhooks.listIntegrations(orgId)
    return await Promise.all(
      integrations.map(async (integration) => ({
        integration,
        rules: await db.webhooks.listTriggerRules(integration.id),
        deliveries: await db.webhooks.listDeliveries(integration.id, 15),
      })),
    )
  }

  /** Create an event-to-flow trigger rule under an organization's webhook integration. */
  async createTriggerRule(
    session: AuthenticatedSession,
    integrationId: string,
    input: {
      readonly workspaceKey: string
      readonly eventType: string
      readonly filterJson?: string | null
      readonly flowName: string
      readonly executionTarget?: DispatchExecutionTarget
      readonly targetUserId?: string | null
      readonly cooldownSeconds?: number
      readonly allowBotActors?: boolean
    },
  ): Promise<WebhookTriggerRule> {
    const db = await this.getDb()
    const integration = await db.webhooks.getIntegrationById(integrationId)
    if (!integration) {
      throw new WorkspaceNotFoundError(`Webhook integration not found: ${integrationId}`)
    }
    await this.assertOrgAccess(db, session, integration.organizationId, { requireAdmin: true })
    return await db.webhooks.createTriggerRule({
      integrationId: integration.id,
      organizationId: integration.organizationId,
      workspaceKey: input.workspaceKey.trim().toUpperCase(),
      eventType: input.eventType.trim(),
      filterJson: input.filterJson ?? null,
      flowName: input.flowName.trim(),
      executionTarget: input.executionTarget ?? 'auto',
      targetUserId: input.targetUserId ?? session.userId,
      cooldownSeconds: input.cooldownSeconds ?? 60,
      allowBotActors: input.allowBotActors ?? false,
    })
  }

  /** Delete a trigger rule under an integration. */
  async deleteTriggerRule(
    session: AuthenticatedSession,
    integrationId: string,
    ruleId: string,
  ): Promise<boolean> {
    const db = await this.getDb()
    const integration = await db.webhooks.getIntegrationById(integrationId)
    if (!integration) {
      throw new WorkspaceNotFoundError(`Webhook integration not found: ${integrationId}`)
    }
    await this.assertOrgAccess(db, session, integration.organizationId, { requireAdmin: true })
    return await db.webhooks.deleteTriggerRule(ruleId, integration.organizationId)
  }

  /** List recent deliveries for a webhook integration. */
  async listDeliveries(
    session: AuthenticatedSession,
    integrationId: string,
    limit = 25,
  ): Promise<WebhookDelivery[]> {
    const db = await this.getDb()
    const integration = await db.webhooks.getIntegrationById(integrationId)
    if (!integration) {
      throw new WorkspaceNotFoundError(`Webhook integration not found: ${integrationId}`)
    }
    await this.assertOrgAccess(db, session, integration.organizationId)
    return await db.webhooks.listDeliveries(integration.id, limit)
  }

  /** Send a self-signed synthetic ping through the real signature verifier to validate hearing health. */
  async sendTestPing(
    session: AuthenticatedSession,
    integrationId: string,
  ): Promise<{ verified: true; delivery: WebhookDelivery }> {
    const db = await this.getDb()
    const integration = await db.webhooks.getIntegrationById(integrationId)
    if (!integration) {
      throw new WorkspaceNotFoundError(`Webhook integration not found: ${integrationId}`)
    }
    await this.assertOrgAccess(db, session, integration.organizationId, { requireAdmin: true })
    const secret = await this.resolveSecretForIntegration(integration)
    if (!secret) {
      throw new WebhookUnauthorizedError('Integration has no configured signing secret')
    }

    const nowMs = Date.now()
    const headers = new Headers()
    const adapter = this.adapters[integration.provider]
    let bodyBuffer: Buffer
    if (integration.provider === 'github') {
      bodyBuffer = Buffer.from(JSON.stringify({ zen: 'Difflab synthetic ping' }), 'utf8')
      headers.set('x-github-event', 'ping')
      headers.set('x-github-delivery', `synthetic-ping-${nowMs}`)
      headers.set(adapter.signatureHeader, await adapter.signPayload(bodyBuffer, secret))
    } else if (integration.provider === 'linear') {
      bodyBuffer = Buffer.from(
        JSON.stringify({
          type: 'Ping',
          action: 'ping',
          webhookId: integration.id,
          webhookTimestamp: nowMs,
        }),
        'utf8',
      )
      headers.set('linear-delivery', `synthetic-ping-${nowMs}`)
      headers.set(adapter.signatureHeader, await adapter.signPayload(bodyBuffer, secret))
    } else {
      bodyBuffer = Buffer.from(JSON.stringify({ type: 'ping', data: { ok: true } }), 'utf8')
      const signed = signSandboxCallbackHeaders(bodyBuffer, secret, {
        msgId: `synthetic-ping-${nowMs}`,
      })
      headers.set('webhook-id', signed['webhook-id'])
      headers.set('webhook-timestamp', signed['webhook-timestamp'])
      headers.set('webhook-signature', signed['webhook-signature'])
    }

    const result = await this.ingestWebhook(
      integration.provider,
      bodyBuffer,
      headers,
      integration.id,
    )
    const deliveries = await db.webhooks.listDeliveries(integration.id, 10)
    const delivery = deliveries.find((entry) => entry.id === result.deliveryId) ?? deliveries[0]!
    return { verified: true, delivery }
  }

  // Helpers -------------------------------------------------------------------
  private async getDb(): Promise<DifflabDb> {
    return this.injectedDb ?? (await getWebRuntime().getDb())
  }

  private async isConfiguredBotActor(
    db: DifflabDb,
    organizationId: string,
    event: NormalizedWebhookEvent,
  ): Promise<boolean> {
    if (db.dialect !== 'postgres') return false
    const handle = event.externalAuthor?.externalHandle?.toLowerCase() ?? ''
    const actorRef = event.actorRef?.toLowerCase() ?? ''
    if (!handle && !actorRef) return false
    const bots = await db.attribution.listActiveBotPrincipals(organizationId).catch(() => [])
    for (const bot of bots) {
      const slug = bot.slug.toLowerCase()
      const display = bot.displayName.toLowerCase()
      if (
        handle === slug ||
        handle === `${slug}[bot]` ||
        handle === display ||
        actorRef.endsWith(`:${slug}`) ||
        actorRef.endsWith(`:${slug}[bot]`)
      ) {
        return true
      }
    }
    return false
  }

  private async checkOverlapOrCooldown(
    db: DifflabDb,
    integration: WebhookIntegration,
    deliveryId: string,
    eventType: string,
    externalRef: string | null,
    rules: readonly WebhookTriggerRule[],
  ): Promise<'active_run' | 'cooldown' | null> {
    if (!externalRef || db.dialect !== 'postgres') return null

    if (resolveSandboxBackendMode(this.env) === 'connectrpc') {
      for (const rule of rules) {
        const dedupeKey = `${rule.workspaceKey}:${externalRef}:${rule.flowName}`
        const active = await db.execution.hasActiveJobForDedupeKey(
          integration.organizationId,
          dedupeKey,
        )
        if (active) return 'active_run'
      }
    }

    const maxCooldown = Math.max(...rules.map((r) => r.cooldownSeconds ?? 0))
    if (maxCooldown > 0) {
      const sinceIso = new Date(Date.now() - maxCooldown * 1_000).toISOString()
      const recent = await db.webhooks.hasRecentDispatchedDelivery({
        integrationId: integration.id,
        eventType,
        externalRef,
        sinceIso,
        excludeDeliveryId: deliveryId,
      })
      if (recent) return 'cooldown'
    }

    return null
  }

  private async dispatchMatchingRules(input: {
    readonly db: DifflabDb
    readonly integration: WebhookIntegration
    readonly delivery: WebhookDelivery
    readonly summary: RedactedWebhookPayloadSummary
    readonly matchingRules: readonly WebhookTriggerRule[]
    readonly idempotencyKeyBase: string
    readonly requestId: string | null
    readonly isOutboxRetry: boolean
    readonly skipDedupeKey?: boolean
  }): Promise<{
    readonly status: 'dispatched' | 'retry_pending' | 'failed'
    readonly dispatchJobIds: string[]
  }> {
    const { db, integration, delivery, summary, matchingRules } = input
    let resolvedAttributedUserId: string | null =
      integration.organizationId === 'local' ? 'local' : null
    let externalAuthorRef: string | null = summary.externalAuthor?.externalHandle
      ? `${summary.provider}:${summary.externalAuthor.externalHandle}`
      : summary.actorRef

    if (summary.externalAuthor && db.dialect === 'postgres') {
      const resolved = await db.attribution.resolveExternalAuthor({
        organizationId: integration.organizationId,
        provider: summary.provider,
        externalUserId: summary.externalAuthor.externalUserId,
        externalHandle: summary.externalAuthor.externalHandle,
        verifiedEmail: summary.externalAuthor.verifiedEmail,
      })
      resolvedAttributedUserId = resolved.userId
      externalAuthorRef = resolved.externalAuthorRef
    }

    const dispatchJobIds: string[] = []
    const webhookSession: AuthenticatedSession = {
      userId: null,
      organizationId: integration.organizationId,
      via: integration.organizationId === 'local' ? 'loopback' : 'bearer',
    }

    try {
      for (const rule of matchingRules) {
        const idempotencyKey =
          matchingRules.length === 1
            ? input.idempotencyKeyBase
            : `${input.idempotencyKeyBase}:${rule.id}`
        const dedupeKey =
          !input.skipDedupeKey && summary.externalRef
            ? `${rule.workspaceKey}:${summary.externalRef}:${rule.flowName}`
            : null
        const result = await this.runnerService.dispatch(webhookSession, {
          orgSlug: integration.organizationId,
          workspaceKey: rule.workspaceKey,
          flowName: rule.flowName,
          prompt: summary.prompt,
          repoUrl: summary.repoUrl,
          repoSlug: summary.repoSlug,
          branchName: summary.branchName,
          targetUserId: rule.targetUserId ?? resolvedAttributedUserId ?? null,
          sourceKind: 'webhook',
          externalRef: summary.externalRef,
          executionTarget: rule.executionTarget,
          executorType: 'bot',
          attributedUserId: resolvedAttributedUserId,
          externalAuthorRef,
          idempotencyKey,
          dedupeKey,
          requestId: input.requestId,
        })
        dispatchJobIds.push(result.job.id)
      }

      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'dispatched',
        dispatchJobId: dispatchJobIds[0] ?? null,
        errorMessage: null,
        nextRetryAt: null,
      })

      this.logger
        .withMetadata({
          provider: summary.provider,
          integration_id: integration.id,
          delivery_id: delivery.id,
          event_type: summary.eventType,
          dispatched_jobs: dispatchJobIds.length,
          request_id: input.requestId,
        })
        .info('Processed verified inbound webhook')

      return { status: 'dispatched', dispatchJobIds }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const nextAttempt = delivery.retryCount + 1

      if (nextAttempt < MAX_OUTBOX_ATTEMPTS) {
        const backoffSec =
          OUTBOX_BACKOFF_SECONDS[Math.min(nextAttempt - 1, OUTBOX_BACKOFF_SECONDS.length - 1)]!
        const nextRetryAt = new Date(Date.now() + backoffSec * 1_000).toISOString()
        await db.webhooks.updateDeliveryOutcome(delivery.id, {
          status: 'retry_pending',
          retryCount: nextAttempt,
          nextRetryAt,
          errorMessage: message,
        })
        await emitCanonicalFailureEvent({
          logger: this.logger,
          event: 'webhook.dispatch_failed',
          service: 'difflab-web',
          severity: 'WARNING',
          message,
          requestId: input.requestId,
          organizationId: integration.organizationId,
          metadata: {
            delivery_id: delivery.id,
            provider: summary.provider,
            retry_count: nextAttempt,
            next_retry_at: nextRetryAt,
          },
          alertWebhookUrl: this.env.DIFFLAB_ALERT_WEBHOOK_URL,
        })
        return { status: 'retry_pending', dispatchJobIds: [] }
      }

      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'failed',
        retryCount: nextAttempt,
        nextRetryAt: null,
        errorMessage: message,
      })
      await emitCanonicalFailureEvent({
        logger: this.logger,
        event: 'webhook.outbox_exhausted',
        service: 'difflab-web',
        message,
        requestId: input.requestId,
        organizationId: integration.organizationId,
        metadata: {
          delivery_id: delivery.id,
          provider: summary.provider,
          retry_count: nextAttempt,
        },
        alertWebhookUrl: this.env.DIFFLAB_ALERT_WEBHOOK_URL,
      })
      return { status: 'failed', dispatchJobIds: [] }
    }
  }

  private async resolveAndVerifyIntegration(
    db: DifflabDb,
    adapter: WebhookAdapter,
    provider: WebhookProvider,
    rawBody: Buffer,
    headers: Headers,
    integrationId?: string,
  ): Promise<WebhookIntegration> {
    if (integrationId) {
      const integration = await db.webhooks.getIntegrationById(integrationId)
      if (!integration || integration.provider !== provider || integration.status === 'disabled') {
        throw new WebhookUnauthorizedError('Unknown or disabled webhook integration')
      }
      const secret = await this.resolveSecretForIntegration(integration)
      if (!secret || !(await adapter.verifySignature(rawBody, headers, secret))) {
        throw new WebhookUnauthorizedError(`Invalid ${provider} webhook signature or timestamp`)
      }
      return integration
    }

    const candidates = await db.webhooks.findActiveIntegrationsByProvider(provider)
    for (const candidate of candidates) {
      const secret = await this.resolveSecretForIntegration(candidate)
      if (secret && (await adapter.verifySignature(rawBody, headers, secret))) {
        return candidate
      }
    }
    throw new WebhookUnauthorizedError(`Invalid ${provider} webhook signature or timestamp`)
  }

  private async resolveSecretForIntegration(
    integration: WebhookIntegration,
  ): Promise<string | null> {
    if (integration.secretCiphertext) {
      try {
        return await decryptWebhookSecret(integration.secretCiphertext, this.encryptionKey)
      } catch {
        return null
      }
    }
    if (integration.provider === 'github') {
      return this.env.GITHUB_WEBHOOK_SECRET?.trim() || null
    }
    if (integration.provider === 'linear') {
      return this.env.LINEAR_WEBHOOK_SECRET?.trim() || null
    }
    return null
  }

  private async resolveOrgId(
    db: DifflabDb,
    session: AuthenticatedSession,
    orgSlug?: string,
    options: { requireAdmin?: boolean } = {},
  ): Promise<string> {
    if (session.organizationId === 'local' && session.via === 'loopback') {
      return 'local'
    }
    const target = orgSlug?.trim() || session.organizationId
    const org =
      (await db.organizations.getOrganizationBySlug(target)) ??
      (await db.organizations.getOrganizationById(target))
    if (!org) {
      throw new OrganizationNotFoundError(`Organization not found: ${target}`)
    }
    await this.assertOrgAccess(db, session, org.id, options)
    return org.id
  }

  private async assertOrgAccess(
    db: DifflabDb,
    session: AuthenticatedSession,
    organizationId: string,
    options: { requireAdmin?: boolean } = {},
  ): Promise<void> {
    if (organizationId === 'local' && session.via === 'loopback') return
    if (session.via === 'bearer') {
      if (session.organizationId !== organizationId) {
        throw new SandboxForbiddenError('Bearer token does not match organization')
      }
      return
    }
    if (!session.userId) {
      throw new SandboxForbiddenError('Authenticated user is required')
    }
    const role = await db.organizations.getMemberRole(organizationId, session.userId)
    if (!role) {
      throw new SandboxForbiddenError('Caller is not a member of the organization')
    }
    if (options.requireAdmin && role !== 'owner' && role !== 'admin') {
      throw new SandboxForbiddenError('Organization owner or admin role is required')
    }
  }
}

// Helpers ---------------------------------------------------------------------
function parsePayloadSummary(raw: string | null): RedactedWebhookPayloadSummary | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as RedactedWebhookPayloadSummary
  } catch {
    return null
  }
}
