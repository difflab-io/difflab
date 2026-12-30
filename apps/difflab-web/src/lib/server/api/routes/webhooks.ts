import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { WebhookService } from '../../webhooks/service.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  createWebhookIntegrationRequestSchema,
  createWebhookIntegrationResponseSchema,
  createWebhookTriggerRuleRequestSchema,
  deleteWebhookRuleResponseSchema,
  listWebhookDeliveriesResponseSchema,
  listWebhookIntegrationsResponseSchema,
  replayWebhookDeliveryResponseSchema,
  testWebhookPingResponseSchema,
  webhookDeliveryDTO,
  webhookIngestResponseSchema,
  webhookIntegrationDTO,
  webhookTriggerRuleDTO,
  webhookTriggerRuleResponseSchema,
} from '../dtos/webhooks.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/webhooks` route group (public raw-byte HMAC ingestion + authenticated management). */
export function createWebhookRoutes(
  webhookService = new WebhookService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.post(
    '/github',
    describeRoute({
      operationId: 'ingestGithubWebhook',
      summary: 'Receive and verify an inbound GitHub webhook delivery',
      responses: {
        200: jsonDoc('Ping verified or duplicate delivery', webhookIngestResponseSchema),
        202: jsonDoc('Event dispatched or ignored', webhookIngestResponseSchema),
        401: jsonDoc('Invalid HMAC signature', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const rawBody = Buffer.from(await c.req.arrayBuffer())
      const result = await webhookService.ingestWebhook('github', rawBody, c.req.raw.headers)
      annotateWideEvent({
        webhook_provider: 'github',
        webhook_outcome: result.outcome,
        webhook_delivery_id: result.deliveryId,
      })
      return c.json(
        {
          outcome: result.outcome,
          ...(result.duplicate ? { duplicate: true } : {}),
          ...(result.suppressedReason ? { suppressedReason: result.suppressedReason } : {}),
          deliveryId: result.deliveryId,
          dispatchJobIds: result.dispatchJobIds,
        },
        result.statusCode,
      )
    },
  )

  router.post(
    '/github/:integrationId',
    describeRoute({
      operationId: 'ingestGithubIntegrationWebhook',
      summary: 'Receive and verify an inbound GitHub webhook delivery for a specific integration',
      responses: {
        200: jsonDoc('Ping verified or duplicate delivery', webhookIngestResponseSchema),
        202: jsonDoc('Event dispatched or ignored', webhookIngestResponseSchema),
        401: jsonDoc('Invalid HMAC signature', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const rawBody = Buffer.from(await c.req.arrayBuffer())
      const result = await webhookService.ingestWebhook(
        'github',
        rawBody,
        c.req.raw.headers,
        c.req.param('integrationId') ?? '',
      )
      annotateWideEvent({
        webhook_provider: 'github',
        webhook_outcome: result.outcome,
        webhook_delivery_id: result.deliveryId,
      })
      return c.json(
        {
          outcome: result.outcome,
          ...(result.duplicate ? { duplicate: true } : {}),
          ...(result.suppressedReason ? { suppressedReason: result.suppressedReason } : {}),
          deliveryId: result.deliveryId,
          dispatchJobIds: result.dispatchJobIds,
        },
        result.statusCode,
      )
    },
  )

  router.post(
    '/linear',
    describeRoute({
      operationId: 'ingestLinearWebhook',
      summary: 'Receive and verify an inbound Linear webhook delivery',
      responses: {
        200: jsonDoc('Ping verified or duplicate delivery', webhookIngestResponseSchema),
        202: jsonDoc('Event dispatched or ignored', webhookIngestResponseSchema),
        401: jsonDoc('Invalid signature or expired timestamp', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const rawBody = Buffer.from(await c.req.arrayBuffer())
      const result = await webhookService.ingestWebhook('linear', rawBody, c.req.raw.headers)
      annotateWideEvent({
        webhook_provider: 'linear',
        webhook_outcome: result.outcome,
        webhook_delivery_id: result.deliveryId,
      })
      return c.json(
        {
          outcome: result.outcome,
          ...(result.duplicate ? { duplicate: true } : {}),
          ...(result.suppressedReason ? { suppressedReason: result.suppressedReason } : {}),
          deliveryId: result.deliveryId,
          dispatchJobIds: result.dispatchJobIds,
        },
        result.statusCode,
      )
    },
  )

  router.post(
    '/linear/:integrationId',
    describeRoute({
      operationId: 'ingestLinearIntegrationWebhook',
      summary: 'Receive and verify an inbound Linear webhook delivery for a specific integration',
      responses: {
        200: jsonDoc('Ping verified or duplicate delivery', webhookIngestResponseSchema),
        202: jsonDoc('Event dispatched or ignored', webhookIngestResponseSchema),
        401: jsonDoc('Invalid signature or expired timestamp', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const rawBody = Buffer.from(await c.req.arrayBuffer())
      const result = await webhookService.ingestWebhook(
        'linear',
        rawBody,
        c.req.raw.headers,
        c.req.param('integrationId') ?? '',
      )
      annotateWideEvent({
        webhook_provider: 'linear',
        webhook_outcome: result.outcome,
        webhook_delivery_id: result.deliveryId,
      })
      return c.json(
        {
          outcome: result.outcome,
          ...(result.duplicate ? { duplicate: true } : {}),
          ...(result.suppressedReason ? { suppressedReason: result.suppressedReason } : {}),
          deliveryId: result.deliveryId,
          dispatchJobIds: result.dispatchJobIds,
        },
        result.statusCode,
      )
    },
  )

  router.post(
    '/standard/:integrationId',
    describeRoute({
      operationId: 'ingestStandardIntegrationWebhook',
      summary:
        'Receive and verify a generic Standard Webhooks (standardwebhooks) delivery for a specific integration',
      responses: {
        200: jsonDoc('Ping verified or duplicate delivery', webhookIngestResponseSchema),
        202: jsonDoc(
          'Event dispatched, queued for outbox retry, or ignored',
          webhookIngestResponseSchema,
        ),
        401: jsonDoc('Invalid Standard Webhooks signature or timestamp', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const rawBody = Buffer.from(await c.req.arrayBuffer())
      const result = await webhookService.ingestWebhook(
        'standard',
        rawBody,
        c.req.raw.headers,
        c.req.param('integrationId') ?? '',
      )
      annotateWideEvent({
        webhook_provider: 'standard',
        webhook_outcome: result.outcome,
        webhook_delivery_id: result.deliveryId,
        webhook_suppressed_reason: result.suppressedReason ?? null,
      })
      return c.json(
        {
          outcome: result.outcome,
          ...(result.duplicate ? { duplicate: true } : {}),
          ...(result.suppressedReason ? { suppressedReason: result.suppressedReason } : {}),
          deliveryId: result.deliveryId,
          dispatchJobIds: result.dispatchJobIds,
        },
        result.statusCode,
      )
    },
  )

  const deliveries = new Hono<ApiEnv>()
  deliveries.use('*', createRequireAuthMiddleware(authService))
  deliveries.post(
    '/:id/replay',
    describeRoute({
      operationId: 'replayWebhookDelivery',
      summary:
        'Org-admin manual replay of a stored webhook delivery using its redacted payload summary and a fresh idempotency key',
      responses: {
        202: jsonDoc('Replayed delivery outcome', replayWebhookDeliveryResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden (requires org admin or owner)', apiErrorResponseSchema),
        404: jsonDoc('Delivery not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const replayed = await webhookService.replayDelivery(session, c.req.param('id') ?? '')
      return c.json(
        {
          delivery: webhookDeliveryDTO.toDTO(replayed.delivery),
          outcome: replayed.outcome,
          dispatchJobIds: replayed.dispatchJobIds,
          replayIdempotencyKey: replayed.replayIdempotencyKey,
        },
        202,
      )
    },
  )
  router.route('/deliveries', deliveries)

  const integrations = new Hono<ApiEnv>()
  integrations.use('*', createRequireAuthMiddleware(authService))

  integrations.get(
    '/',
    describeRoute({
      operationId: 'listWebhookIntegrations',
      summary:
        'List webhook integrations, trigger rules, and recent deliveries for an organization',
      responses: {
        200: jsonDoc('Webhook integrations', listWebhookIntegrationsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const list = await webhookService.listIntegrations(
        session,
        c.req.query('orgSlug') || undefined,
      )
      return c.json({
        integrations: list.map((entry) => ({
          integration: webhookIntegrationDTO.toDTO(entry.integration),
          rules: entry.rules.map(webhookTriggerRuleDTO.toDTO),
          deliveries: entry.deliveries.map(webhookDeliveryDTO.toDTO),
        })),
      })
    },
  )

  integrations.post(
    '/',
    describeRoute({
      operationId: 'createWebhookIntegration',
      summary: 'Create a GitHub or Linear webhook integration and return its show-once secret',
      responses: {
        201: jsonDoc('Created webhook integration', createWebhookIntegrationResponseSchema),
        400: jsonDoc('Invalid payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
      },
    }),
    validator('json', createWebhookIntegrationRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const origin = new URL(c.req.url).origin
      const created = await webhookService.createIntegration(session, body, origin)
      return c.json(
        {
          integration: webhookIntegrationDTO.toDTO(created.integration),
          webhookUrl: created.webhookUrl,
          signingSecret: created.signingSecret,
        },
        201,
      )
    },
  )

  integrations.post(
    '/:id/rules',
    describeRoute({
      operationId: 'createWebhookTriggerRule',
      summary: 'Add an event-to-flow trigger rule to a webhook integration',
      responses: {
        201: jsonDoc('Created trigger rule', webhookTriggerRuleResponseSchema),
        400: jsonDoc('Invalid payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Integration not found', apiErrorResponseSchema),
      },
    }),
    validator('json', createWebhookTriggerRuleRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const rule = await webhookService.createTriggerRule(session, c.req.param('id') ?? '', body)
      return c.json({ rule: webhookTriggerRuleDTO.toDTO(rule) }, 201)
    },
  )

  integrations.delete(
    '/:id/rules/:ruleId',
    describeRoute({
      operationId: 'deleteWebhookTriggerRule',
      summary: 'Delete a trigger rule from a webhook integration',
      responses: {
        200: jsonDoc('Deleted confirmation', deleteWebhookRuleResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Integration not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const ok = await webhookService.deleteTriggerRule(
        session,
        c.req.param('id') ?? '',
        c.req.param('ruleId') ?? '',
      )
      return c.json({ ok })
    },
  )

  integrations.get(
    '/:id/deliveries',
    describeRoute({
      operationId: 'listWebhookDeliveries',
      summary: 'List recent deliveries received by a webhook integration',
      responses: {
        200: jsonDoc('Webhook deliveries', listWebhookDeliveriesResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Integration not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const deliveries = await webhookService.listDeliveries(session, c.req.param('id') ?? '')
      return c.json({ deliveries: deliveries.map(webhookDeliveryDTO.toDTO) })
    },
  )

  integrations.post(
    '/:id/test',
    describeRoute({
      operationId: 'testWebhookIntegration',
      summary:
        'Send a self-signed synthetic ping through the real verifier to prove webhook hearing',
      responses: {
        200: jsonDoc('Verified ping delivery', testWebhookPingResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Integration not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const result = await webhookService.sendTestPing(session, c.req.param('id') ?? '')
      return c.json({
        verified: true as const,
        delivery: webhookDeliveryDTO.toDTO(result.delivery),
      })
    },
  )

  router.route('/integrations', integrations)
  return router
}
