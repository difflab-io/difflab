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
  type WebhookTriggerRule,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'
import { SandboxRunnerService } from '../sandboxes/runner-service.js'
import { SandboxForbiddenError } from '../sandboxes/service.js'
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  matchesWebhookRuleFilter,
  resolveWebhookEncryptionKey,
  WebhookUnauthorizedError,
  type WebhookAdapter,
} from './adapter.js'
import { githubWebhookAdapter } from './github.js'
import { linearWebhookAdapter } from './linear.js'

// Types -----------------------------------------------------------------------
/** Result returned by `WebhookService.ingestWebhook`. */
export type IngestWebhookResult = {
  readonly statusCode: 200 | 202
  readonly duplicate?: boolean
  readonly outcome: 'verified_ping' | 'dispatched' | 'ignored' | 'duplicate'
  readonly deliveryId: string
  readonly dispatchJobIds: string[]
}

/** Created webhook integration returned with its show-once signing secret and target URL. */
export type CreatedWebhookIntegration = {
  readonly integration: WebhookIntegration
  readonly webhookUrl: string
  readonly signingSecret: string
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
/** Inbound GitHub and Linear webhook ingestion, cryptographic verification, and management service. */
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
    }
  }

  /** Verify raw-byte signature, deduplicate delivery, stamp ping health, or dispatch matching rules. */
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
    const { inserted, delivery } = await db.webhooks.insertDeliveryIfNew({
      organizationId: integration.organizationId,
      integrationId: integration.id,
      provider,
      deliveryKey: event.deliveryKey,
      eventType: event.eventType,
      externalRef: event.externalRef,
      status: 'received',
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
    const rules = await db.webhooks.listEnabledRulesForEvent(integration.id, event.eventType)
    const matchingRules = rules.filter((rule) => matchesWebhookRuleFilter(rule.filterJson, event))

    if (matchingRules.length === 0) {
      await db.webhooks.updateDeliveryOutcome(delivery.id, { status: 'ignored' })
      return {
        statusCode: 202,
        outcome: 'ignored',
        deliveryId: delivery.id,
        dispatchJobIds: [],
      }
    }

    let resolvedAttributedUserId: string | null =
      integration.organizationId === 'local' ? 'local' : null
    let externalAuthorRef: string | null = event.externalAuthor?.externalHandle
      ? `${provider}:${event.externalAuthor.externalHandle}`
      : null

    if (event.externalAuthor && db.dialect === 'postgres') {
      const resolved = await db.attribution.resolveExternalAuthor({
        organizationId: integration.organizationId,
        provider,
        externalUserId: event.externalAuthor.externalUserId,
        externalHandle: event.externalAuthor.externalHandle,
        verifiedEmail: event.externalAuthor.verifiedEmail,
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
        const result = await this.runnerService.dispatch(webhookSession, {
          orgSlug: integration.organizationId,
          workspaceKey: rule.workspaceKey,
          flowName: rule.flowName,
          prompt: event.prompt,
          repoUrl: event.repoUrl,
          repoSlug: event.repoSlug,
          branchName: event.branchName ?? null,
          targetUserId:
            rule.targetUserId ??
            resolvedAttributedUserId ??
            (integration.organizationId === 'local' ? 'local' : null),
          sourceKind: 'webhook',
          externalRef: event.externalRef,
          executionTarget: rule.executionTarget,
          executorType: 'bot',
          attributedUserId: resolvedAttributedUserId,
          externalAuthorRef,
        })
        dispatchJobIds.push(result.job.id)
      }
      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'dispatched',
        dispatchJobId: dispatchJobIds[0] ?? null,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await db.webhooks.updateDeliveryOutcome(delivery.id, {
        status: 'failed',
        errorMessage: message,
      })
      throw error
    }

    this.logger
      .withMetadata({
        provider,
        integration_id: integration.id,
        event_type: event.eventType,
        dispatched_jobs: dispatchJobIds.length,
      })
      .info('Processed verified inbound webhook')

    return {
      statusCode: 202,
      outcome: 'dispatched',
      deliveryId: delivery.id,
      dispatchJobIds,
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
    } else {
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
    }
    headers.set(adapter.signatureHeader, await adapter.signPayload(bodyBuffer, secret))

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
    return this.env.LINEAR_WEBHOOK_SECRET?.trim() || null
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
