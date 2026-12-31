import {
  dispatchExecutionTargetSchema,
  webhookDeliveryStatusSchema,
  webhookIntegrationModeSchema,
  webhookIntegrationStatusSchema,
  webhookProviderSchema,
  webhookSuppressedReasonSchema,
  type WebhookDelivery,
  type WebhookIntegration,
  type WebhookTriggerRule,
} from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Serialized webhook integration DTO schema (never exposes plaintext or encrypted secrets). */
export const webhookIntegrationDtoSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().nullable(),
  provider: webhookProviderSchema,
  mode: webhookIntegrationModeSchema,
  externalAccountId: z.string().nullable(),
  verifiedAt: z.string().nullable(),
  lastDeliveryAt: z.string().nullable(),
  lastEventType: z.string().nullable(),
  status: webhookIntegrationStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Serialized webhook trigger rule DTO schema. */
export const webhookTriggerRuleDtoSchema = z.strictObject({
  id: z.string().min(1),
  integrationId: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().nullable(),
  workspaceKey: z.string().min(1),
  eventType: z.string().min(1),
  filterJson: z.string().nullable(),
  flowName: z.string().min(1),
  executionTarget: dispatchExecutionTargetSchema,
  targetUserId: z.string().nullable(),
  cooldownSeconds: z.number().int().min(0),
  allowBotActors: z.boolean(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Serialized webhook delivery audit DTO schema. */
export const webhookDeliveryDtoSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  integrationId: z.string().min(1),
  provider: webhookProviderSchema,
  deliveryKey: z.string().min(1),
  eventType: z.string().min(1),
  externalRef: z.string().nullable(),
  actorRef: z.string().nullable(),
  status: webhookDeliveryStatusSchema,
  suppressedReason: webhookSuppressedReasonSchema.nullable(),
  retryCount: z.number().int().min(0),
  nextRetryAt: z.string().nullable(),
  dispatchJobId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  receivedAt: z.string(),
})

/** Response schema for public webhook ingestion endpoints. */
export const webhookIngestResponseSchema = z.strictObject({
  outcome: z.enum([
    'verified_ping',
    'dispatched',
    'retry_pending',
    'ignored',
    'duplicate',
    'failed',
  ]),
  duplicate: z.boolean().optional(),
  suppressedReason: webhookSuppressedReasonSchema.nullable().optional(),
  deliveryId: z.string().min(1),
  dispatchJobIds: z.array(z.string()),
})

/** Response schema for `POST /api/webhooks/deliveries/:id/replay`. */
export const replayWebhookDeliveryResponseSchema = z.strictObject({
  delivery: webhookDeliveryDtoSchema,
  outcome: z.enum(['dispatched', 'retry_pending', 'ignored']),
  dispatchJobIds: z.array(z.string()),
  replayIdempotencyKey: z.string().min(1),
})

/** Request schema for `POST /api/webhooks/integrations`. */
export const createWebhookIntegrationRequestSchema = z.strictObject({
  orgSlug: z.string().trim().min(1).optional(),
  provider: webhookProviderSchema,
  mode: webhookIntegrationModeSchema.optional(),
  workspaceId: z.string().trim().min(1).nullable().optional(),
  externalAccountId: z.string().trim().min(1).nullable().optional(),
  signingSecret: z.string().trim().min(8).optional(),
})

/** Response schema for `POST /api/webhooks/integrations` (includes show-once `signingSecret`). */
export const createWebhookIntegrationResponseSchema = z.strictObject({
  integration: webhookIntegrationDtoSchema,
  webhookUrl: z.string().min(1),
  signingSecret: z.string().min(1),
})

/** Response schema for `GET /api/webhooks/integrations`. */
export const listWebhookIntegrationsResponseSchema = z.strictObject({
  integrations: z.array(
    z.strictObject({
      integration: webhookIntegrationDtoSchema,
      rules: z.array(webhookTriggerRuleDtoSchema),
      deliveries: z.array(webhookDeliveryDtoSchema),
    }),
  ),
})

/** Request schema for `POST /api/webhooks/integrations/:id/rules`. */
export const createWebhookTriggerRuleRequestSchema = z.strictObject({
  workspaceKey: z.string().trim().min(1),
  eventType: z.string().trim().min(1),
  filterJson: z.string().nullable().optional(),
  flowName: z.string().trim().min(1),
  executionTarget: dispatchExecutionTargetSchema.optional(),
  targetUserId: z.string().trim().min(1).nullable().optional(),
  cooldownSeconds: z.number().int().min(0).max(86_400).optional(),
  allowBotActors: z.boolean().optional(),
})

/** Response schema for `POST /api/webhooks/integrations/:id/rules`. */
export const webhookTriggerRuleResponseSchema = z.strictObject({
  rule: webhookTriggerRuleDtoSchema,
})

/** Response schema for `DELETE /api/webhooks/integrations/:id/rules/:ruleId`. */
export const deleteWebhookRuleResponseSchema = z.strictObject({
  ok: z.boolean(),
})

/** Response schema for `GET /api/webhooks/integrations/:id/deliveries`. */
export const listWebhookDeliveriesResponseSchema = z.strictObject({
  deliveries: z.array(webhookDeliveryDtoSchema),
})

/** Response schema for `POST /api/webhooks/integrations/:id/test`. */
export const testWebhookPingResponseSchema = z.strictObject({
  verified: z.literal(true),
  delivery: webhookDeliveryDtoSchema,
})

// Types -----------------------------------------------------------------------
export type ApiWebhookIntegration = z.infer<typeof webhookIntegrationDtoSchema>
export type ApiWebhookTriggerRule = z.infer<typeof webhookTriggerRuleDtoSchema>
export type ApiWebhookDelivery = z.infer<typeof webhookDeliveryDtoSchema>
export type ApiWebhookIntegrationBundle = {
  readonly integration: ApiWebhookIntegration
  readonly rules: ApiWebhookTriggerRule[]
  readonly deliveries: ApiWebhookDelivery[]
}

// API -------------------------------------------------------------------------
/** Contract mapper between `WebhookIntegration` rows and `ApiWebhookIntegration` payloads. */
export const webhookIntegrationDTO = defineDTO<
  WebhookIntegration,
  typeof webhookIntegrationDtoSchema
>({
  schema: webhookIntegrationDtoSchema,
  toDTO(integration) {
    return {
      id: integration.id,
      organizationId: integration.organizationId,
      workspaceId: integration.workspaceId ?? null,
      provider: integration.provider,
      mode: integration.mode,
      externalAccountId: integration.externalAccountId ?? null,
      verifiedAt: integration.verifiedAt ? toIsoString(integration.verifiedAt) : null,
      lastDeliveryAt: integration.lastDeliveryAt ? toIsoString(integration.lastDeliveryAt) : null,
      lastEventType: integration.lastEventType ?? null,
      status: integration.status,
      createdAt: toIsoString(integration.createdAt),
      updatedAt: toIsoString(integration.updatedAt),
    }
  },
})

/** Contract mapper between `WebhookTriggerRule` rows and `ApiWebhookTriggerRule` payloads. */
export const webhookTriggerRuleDTO = defineDTO<
  WebhookTriggerRule,
  typeof webhookTriggerRuleDtoSchema
>({
  schema: webhookTriggerRuleDtoSchema,
  toDTO(rule) {
    return {
      id: rule.id,
      integrationId: rule.integrationId,
      organizationId: rule.organizationId,
      workspaceId: rule.workspaceId ?? null,
      workspaceKey: rule.workspaceKey,
      eventType: rule.eventType,
      filterJson: rule.filterJson ?? null,
      flowName: rule.flowName,
      executionTarget: rule.executionTarget,
      targetUserId: rule.targetUserId ?? null,
      cooldownSeconds: rule.cooldownSeconds ?? 60,
      allowBotActors: rule.allowBotActors === 1,
      enabled: rule.enabled === 1,
      createdAt: toIsoString(rule.createdAt),
      updatedAt: toIsoString(rule.updatedAt),
    }
  },
})

/** Contract mapper between `WebhookDelivery` rows and `ApiWebhookDelivery` payloads. */
export const webhookDeliveryDTO = defineDTO<WebhookDelivery, typeof webhookDeliveryDtoSchema>({
  schema: webhookDeliveryDtoSchema,
  toDTO(delivery) {
    return {
      id: delivery.id,
      organizationId: delivery.organizationId,
      integrationId: delivery.integrationId,
      provider: delivery.provider,
      deliveryKey: delivery.deliveryKey,
      eventType: delivery.eventType,
      externalRef: delivery.externalRef ?? null,
      actorRef: delivery.actorRef ?? null,
      status: delivery.status,
      suppressedReason: delivery.suppressedReason ?? null,
      retryCount: delivery.retryCount ?? 0,
      nextRetryAt: delivery.nextRetryAt ? toIsoString(delivery.nextRetryAt) : null,
      dispatchJobId: delivery.dispatchJobId ?? null,
      errorMessage: delivery.errorMessage ?? null,
      receivedAt: toIsoString(delivery.receivedAt),
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
