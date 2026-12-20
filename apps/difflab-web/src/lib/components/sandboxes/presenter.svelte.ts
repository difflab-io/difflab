import type { ApiSandboxesOverview, ApiSandboxPolicy } from '$lib/server/api/dtos/sandboxes.js'
import type { ApiWebhookIntegrationBundle } from '$lib/server/api/dtos/webhooks.js'
import {
  activeMachineViewModel,
  sandboxPolicyViewModel,
  unassignedJobViewModel,
  webhookIntegrationViewModel,
  type ActiveMachineViewModel,
  type SandboxPolicyFormState,
  type UnassignedJobViewModel,
  type WebhookIntegrationViewModel,
} from './view-models/index.js'

// Types -----------------------------------------------------------------------
/** Initial server-loaded snapshot hydrated into `SandboxesPresenter`. */
export type SandboxesPresenterInitialState = {
  readonly owner: string
  readonly overview: ApiSandboxesOverview | null
  readonly webhookIntegrations: ApiWebhookIntegrationBundle[]
}

/** One-time signing secret banner returned after creating a webhook listener. */
export type CreatedWebhookSecret = {
  readonly url: string
  readonly secret: string
}

// API -------------------------------------------------------------------------
/** Feature-level reactive presenter owning Sandboxes overview, policy, runner, and webhook actions. */
export class SandboxesPresenter {
  owner = $state('')
  overview = $state<ApiSandboxesOverview | null>(null)
  webhookIntegrations = $state<ApiWebhookIntegrationBundle[]>([])

  refreshing = $state(false)
  refreshError = $state<string | null>(null)
  dismissingRunnerId = $state<string | null>(null)
  retryingJobId = $state<string | null>(null)

  savingPolicy = $state(false)
  policyMessage = $state<string | null>(null)
  policyError = $state<string | null>(null)

  creatingWebhook = $state(false)
  testingWebhookId = $state<string | null>(null)
  createdWebhookSecret = $state<CreatedWebhookSecret | null>(null)
  webhookError = $state<string | null>(null)

  constructor(initial: SandboxesPresenterInitialState) {
    this.hydrate(initial)
  }

  /** Synchronize presenter state when SvelteKit route `data` updates. */
  hydrate(next: SandboxesPresenterInitialState): void {
    this.owner = next.owner
    this.overview = next.overview
    this.webhookIntegrations = next.webhookIntegrations
  }

  /** Projected developer workstation rows for `ConnectedWorkstationsCard`. */
  readonly workstations: ActiveMachineViewModel[] = $derived(
    (this.overview?.connectedWorkstations ?? []).map(activeMachineViewModel.from),
  )

  /** Projected active remote sandbox rows for `ActiveSandboxesCard`. */
  readonly sandboxes: ActiveMachineViewModel[] = $derived(
    (this.overview?.activeSandboxes ?? []).map(activeMachineViewModel.from),
  )

  /** Projected queued and interrupted jobs for `ActiveSandboxesCard`. */
  readonly unassignedJobs: UnassignedJobViewModel[] = $derived(
    (this.overview?.unassignedJobs ?? []).map(unassignedJobViewModel.from),
  )

  /** Projected initial form values for `WorkstationConfigCard`. */
  readonly policyFormDefaults: SandboxPolicyFormState = $derived(
    sandboxPolicyViewModel.from(this.overview?.policy ?? null),
  )

  /** Projected webhook listener rows for `WebhookListenersCard`. */
  readonly webhooks: WebhookIntegrationViewModel[] = $derived(
    this.webhookIntegrations.map(webhookIntegrationViewModel.from),
  )

  /** Reload overview and webhook integrations from the backend API. */
  async refresh(): Promise<void> {
    this.refreshing = true
    this.refreshError = null
    try {
      const [ovRes, whRes] = await Promise.all([
        fetch(`/api/sandboxes/overview?orgSlug=${encodeURIComponent(this.owner)}`),
        fetch(`/api/webhooks/integrations?orgSlug=${encodeURIComponent(this.owner)}`),
      ])
      if (ovRes.ok) {
        this.overview = (await ovRes.json()) as ApiSandboxesOverview
      } else {
        throw new Error(`Overview refresh failed (HTTP ${ovRes.status})`)
      }
      if (whRes.ok) {
        const whJson = (await whRes.json()) as { integrations: ApiWebhookIntegrationBundle[] }
        this.webhookIntegrations = whJson.integrations
      }
    } catch (error) {
      this.refreshError = error instanceof Error ? error.message : String(error)
    } finally {
      this.refreshing = false
    }
  }

  /** Requeue an interrupted or failed job (optionally targeting remote sandboxes). */
  async retryJob(jobId: string, assignedTarget?: 'local' | 'remote'): Promise<void> {
    this.retryingJobId = jobId
    this.refreshError = null
    try {
      const res = await fetch(`/api/sandboxes/dispatch/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(assignedTarget ? { assignedTarget } : {}),
      })
      if (!res.ok) {
        this.refreshError = await readApiErrorMessage(res, `Retry failed (HTTP ${res.status})`)
        return
      }
      await this.refresh()
    } finally {
      this.retryingJobId = null
    }
  }

  /** Permanently dismiss an idle offline runner registration. */
  async dismissRunner(runnerId: string): Promise<void> {
    this.dismissingRunnerId = runnerId
    this.refreshError = null
    try {
      const res = await fetch(`/api/sandboxes/runners/${encodeURIComponent(runnerId)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        this.refreshError = await readApiErrorMessage(res, `Dismiss failed (HTTP ${res.status})`)
        return
      }
      await this.refresh()
    } finally {
      this.dismissingRunnerId = null
    }
  }

  /** Validate and persist organization sandbox policy configuration. */
  async savePolicy(form: SandboxPolicyFormState): Promise<void> {
    this.policyMessage = null
    this.policyError = null
    const validation = sandboxPolicyViewModel.validateTools(form.toolsBody)
    if (!validation.valid) {
      this.policyError = validation.error
      return
    }
    this.savingPolicy = true
    try {
      const payload = sandboxPolicyViewModel.toUpdatePayload(form, validation.tools)
      const res = await fetch(`/api/sandboxes/policy/${encodeURIComponent(this.owner)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, `Save failed (HTTP ${res.status})`))
      }
      const saved = (await res.json()) as { policy: ApiSandboxPolicy }
      if (this.overview) {
        this.overview = { ...this.overview, policy: saved.policy }
      }
      this.policyMessage = 'Saved organization sandbox configuration.'
    } catch (error) {
      this.policyError = error instanceof Error ? error.message : String(error)
    } finally {
      this.savingPolicy = false
    }
  }

  /** Create a new GitHub or Linear webhook integration and surface its one-time signing secret. */
  async createWebhook(provider: 'github' | 'linear'): Promise<void> {
    this.creatingWebhook = true
    this.webhookError = null
    this.createdWebhookSecret = null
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
      this.createdWebhookSecret = { url: data.webhookUrl, secret: data.signingSecret }
      await this.refresh()
    } catch (error) {
      this.webhookError = error instanceof Error ? error.message : String(error)
    } finally {
      this.creatingWebhook = false
    }
  }

  /** Trigger a signed test ping delivery against a configured webhook integration. */
  async sendWebhookTestPing(integrationId: string): Promise<void> {
    this.testingWebhookId = integrationId
    this.webhookError = null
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
      this.webhookError = error instanceof Error ? error.message : String(error)
    } finally {
      this.testingWebhookId = null
    }
  }
}

// Helpers ---------------------------------------------------------------------
async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  return err.error?.message || fallback
}
