import { defineViewModel } from 'utils/view-model'
import type { ApiWebhookIntegrationBundle } from '$lib/server/api/dtos/webhooks.js'

// Types -----------------------------------------------------------------------
/** Presentation view model for a recent webhook delivery row. */
export type WebhookDeliveryViewModel = {
  readonly id: string
  readonly eventType: string
  readonly status: string
  readonly suppressedReason: string | null
  readonly retryCount: number
  readonly externalRef: string | null
  readonly detailLabel: string
  readonly canReplay: boolean
}

/** Presentation view model for a GitHub/Linear webhook listener card row. */
export type WebhookIntegrationViewModel = {
  readonly id: string
  readonly provider: string
  readonly verified: boolean
  readonly endpointPath: string
  readonly ruleCount: number
  readonly deliveryCount: number
  readonly lastEventType: string | null
  readonly recentDeliveries: WebhookDeliveryViewModel[]
}

// API -------------------------------------------------------------------------
/** Pure view-model projection for webhook listener integrations and recent deliveries. */
export const webhookIntegrationViewModel = defineViewModel<
  ApiWebhookIntegrationBundle,
  WebhookIntegrationViewModel
>({
  from(entry) {
    return {
      id: entry.integration.id,
      provider: entry.integration.provider,
      verified: Boolean(entry.integration.verifiedAt),
      endpointPath: `/api/webhooks/${entry.integration.provider}/${entry.integration.id}`,
      ruleCount: entry.rules.length,
      deliveryCount: entry.deliveries.length,
      lastEventType: entry.integration.lastDeliveryAt ? entry.integration.lastEventType : null,
      recentDeliveries: entry.deliveries.slice(0, 5).map((delivery) => ({
        id: delivery.id,
        eventType: delivery.eventType,
        status: delivery.status,
        suppressedReason: delivery.suppressedReason ?? null,
        retryCount: delivery.retryCount ?? 0,
        externalRef: delivery.externalRef,
        detailLabel: delivery.dispatchJobId
          ? `job: ${delivery.dispatchJobId}`
          : delivery.suppressedReason
            ? `suppressed: ${delivery.suppressedReason}`
            : delivery.deliveryKey,
        canReplay:
          delivery.status === 'failed' ||
          delivery.status === 'ignored' ||
          delivery.status === 'retry_pending',
      })),
    }
  },
})
