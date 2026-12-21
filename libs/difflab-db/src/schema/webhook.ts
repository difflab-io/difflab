import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema } from './common.js'
import { dispatchExecutionTargetSchema } from './sandbox-runner.js'

// Constants -------------------------------------------------------------------
/** Supported inbound webhook source providers. */
export const webhookProviderSchema = z.enum(['github', 'linear'])

/** Registration mode for a webhook integration (`app_oauth` or `manual_webhook`). */
export const webhookIntegrationModeSchema = z.enum(['app_oauth', 'manual_webhook'])

/** Health and activation status of a webhook integration. */
export const webhookIntegrationStatusSchema = z.enum(['pending', 'active', 'disabled'])

/** Processing outcome recorded for each inbound webhook delivery. */
export const webhookDeliveryStatusSchema = z.enum([
  'received',
  'verified_ping',
  'dispatched',
  'ignored',
  'failed',
])

/** Zod schema for `webhook_integrations` rows (mapped via Kysely `CamelCasePlugin`). */
export const webhookIntegrationSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  provider: webhookProviderSchema,
  mode: webhookIntegrationModeSchema,
  externalAccountId: z.string().min(1).nullable().default(null),
  secretCiphertext: z.string().min(1).nullable().default(null),
  verifiedAt: isoTimestampSchema.nullable().default(null),
  lastDeliveryAt: isoTimestampSchema.nullable().default(null),
  lastEventType: z.string().min(1).nullable().default(null),
  status: webhookIntegrationStatusSchema,
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `webhook_trigger_rules` rows (mapped via Kysely `CamelCasePlugin`). */
export const webhookTriggerRuleSchema = z.strictObject({
  id: z.string().min(1),
  integrationId: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  workspaceKey: z.string().min(1),
  eventType: z.string().min(1),
  filterJson: z.string().nullable().default(null),
  flowName: z.string().min(1),
  executionTarget: dispatchExecutionTargetSchema.default('auto'),
  targetUserId: z.string().min(1).nullable().default(null),
  enabled: z.number().int().min(0).max(1).default(1),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `webhook_deliveries` rows (mapped via Kysely `CamelCasePlugin`). */
export const webhookDeliverySchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  integrationId: z.string().min(1),
  provider: webhookProviderSchema,
  deliveryKey: z.string().min(1),
  eventType: z.string().min(1),
  externalRef: z.string().min(1).nullable().default(null),
  status: webhookDeliveryStatusSchema,
  dispatchJobId: z.string().min(1).nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  receivedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Supported inbound webhook source provider (`github` or `linear`). */
export type WebhookProvider = z.infer<typeof webhookProviderSchema>

/** Webhook integration setup mode (`app_oauth` or `manual_webhook`). */
export type WebhookIntegrationMode = z.infer<typeof webhookIntegrationModeSchema>

/** Lifecycle state of a webhook integration (`pending`, `active`, or `disabled`). */
export type WebhookIntegrationStatus = z.infer<typeof webhookIntegrationStatusSchema>

/** Outcome status of a recorded webhook delivery. */
export type WebhookDeliveryStatus = z.infer<typeof webhookDeliveryStatusSchema>

/** Inbound GitHub or Linear webhook integration row. */
export type WebhookIntegration = z.infer<typeof webhookIntegrationSchema>

/** Event-to-flow trigger rule bound to a webhook integration. */
export type WebhookTriggerRule = z.infer<typeof webhookTriggerRuleSchema>

/** Deduplicated inbound webhook delivery audit row. */
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>

// API -------------------------------------------------------------------------
/** Model definition for `WebhookIntegration` records. */
export const WebhookIntegrationModel = defineModel({ schema: webhookIntegrationSchema })

/** Model definition for `WebhookTriggerRule` records. */
export const WebhookTriggerRuleModel = defineModel({ schema: webhookTriggerRuleSchema })

/** Model definition for `WebhookDelivery` records. */
export const WebhookDeliveryModel = defineModel({ schema: webhookDeliverySchema })
