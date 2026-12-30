import type { ApiWebhookIntegrationBundle } from '$lib/server/api/dtos/webhooks.js'
import {
  webhookIntegrationViewModel,
  type WebhookIntegrationViewModel,
} from './view-models/index.js'

// Types -----------------------------------------------------------------------
/** Initial server-loaded snapshot hydrated into `WebhooksPresenter`. */
export type WebhooksPresenterInitialState = {
  readonly owner: string
  readonly webhookIntegrations: ApiWebhookIntegrationBundle[]
}

/** One-time signing secret banner returned after creating a webhook listener. */
export type CreatedWebhookSecret = {
  readonly url: string
  readonly secret: string
}

// API -------------------------------------------------------------------------
/** Feature-level reactive presenter owning webhook listener state and delivery actions. */
export class WebhooksPresenter {
  owner = $state('')
  webhookIntegrations = $state<ApiWebhookIntegrationBundle[]>([])

  refreshing = $state(false)
  creating = $state(false)
  testingId = $state<string | null>(null)
  replayingId = $state<string | null>(null)
  createdSecret = $state<CreatedWebhookSecret | null>(null)
  error = $state<string | null>(null)

  constructor(initial: WebhooksPresenterInitialState) {
    this.hydrate(initial)
  }

  /** Synchronize presenter state when SvelteKit route `data` updates. */
  hydrate(next: WebhooksPresenterInitialState): void {
    this.owner = next.owner
    this.webhookIntegrations = next.webhookIntegrations
  }

  /** Projected webhook listener rows for `WebhookListenersCard`. */
  readonly webhooks: WebhookIntegrationViewModel[] = $derived(
    this.webhookIntegrations.map(webhookIntegrationViewModel.from),
  )

  /** Reload webhook integrations and recent deliveries from the backend API. */
  async refresh(): Promise<void> {
    this.refreshing = true
    this.error = null
    try {
      const res = await fetch(
        `/api/webhooks/integrations?orgSlug=${encodeURIComponent(this.owner)}`,
      )
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, `Refresh failed (HTTP ${res.status})`))
      }
      const data = (await res.json()) as { integrations: ApiWebhookIntegrationBundle[] }
      this.webhookIntegrations = data.integrations
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.refreshing = false
    }
  }

  /** Create a new GitHub, Linear, or Standard Webhooks integration and surface its one-time signing secret. */
  async createWebhook(provider: 'github' | 'linear' | 'standard'): Promise<void> {
    this.creating = true
    this.error = null
    this.createdSecret = null
    try {
      const res = await fetch('/api/webhooks/integrations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orgSlug: this.owner, provider }),
      })
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, `Create failed (HTTP ${res.status})`))
      }
      const data = (await res.json()) as { webhookUrl: string; signingSecret: string }
      this.createdSecret = { url: data.webhookUrl, secret: data.signingSecret }
      await this.refresh()
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.creating = false
    }
  }

  /** Trigger a signed test ping delivery against a configured webhook integration. */
  async sendTestPing(integrationId: string): Promise<void> {
    this.testingId = integrationId
    this.error = null
    try {
      const res = await fetch(
        `/api/webhooks/integrations/${encodeURIComponent(integrationId)}/test`,
        {
          method: 'POST',
        },
      )
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, `Test ping failed (HTTP ${res.status})`))
      }
      await this.refresh()
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.testingId = null
    }
  }

  /** Manually replay a failed, ignored, or retry-pending delivery with a fresh idempotency key. */
  async replayDelivery(deliveryId: string): Promise<void> {
    this.replayingId = deliveryId
    this.error = null
    try {
      const res = await fetch(`/api/webhooks/deliveries/${encodeURIComponent(deliveryId)}/replay`, {
        method: 'POST',
      })
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, `Replay failed (HTTP ${res.status})`))
      }
      await this.refresh()
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.replayingId = null
    }
  }
}

// Helpers ---------------------------------------------------------------------
async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  return err.error?.message || fallback
}
