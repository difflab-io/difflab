import {
  flowDispatchJobDTO,
  sandboxPolicyDTO,
  type ApiSandboxesOverview,
} from '$lib/server/api/dtos/runners.js'
import { workstationConfigDTO } from '$lib/server/api/dtos/sandboxes.js'
import {
  webhookDeliveryDTO,
  webhookIntegrationDTO,
  webhookTriggerRuleDTO,
  type ApiWebhookIntegrationBundle,
} from '$lib/server/api/dtos/webhooks.js'
import { SandboxRunnerService } from '$lib/server/sandboxes/runner-service.js'
import { WebhookService } from '$lib/server/webhooks/service.js'
import { resolveUiOwner } from '$lib/server/workspace/loader.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  const rawTab = url.searchParams.get('tab')
  const tab: 'active' | 'config' = rawTab === 'config' ? 'config' : 'active'

  const session =
    locals.session ??
    (resolved.mode === 'local'
      ? {
          userId: 'local',
          organizationId: 'local',
          via: 'loopback' as const,
        }
      : null)

  if (!session) {
    return {
      ...resolved,
      tab,
      overview: null as ApiSandboxesOverview | null,
      webhookIntegrations: [] as ApiWebhookIntegrationBundle[],
    }
  }

  try {
    const runnerService = new SandboxRunnerService()
    const webhookService = new WebhookService({ runnerService })
    const [rawOverview, rawIntegrations] = await Promise.all([
      runnerService.getOverview(session, resolved.owner),
      webhookService.listIntegrations(session, resolved.owner),
    ])

    const overview: ApiSandboxesOverview = {
      organizationId: rawOverview.organizationId,
      organizationSlug: rawOverview.organizationSlug,
      connectedWorkstations: rawOverview.connectedWorkstations.map((machine) => ({
        ...machine,
        runningFlows: machine.runningFlows.map(flowDispatchJobDTO.toDTO),
      })),
      activeSandboxes: rawOverview.activeSandboxes.map((machine) => ({
        ...machine,
        runningFlows: machine.runningFlows.map(flowDispatchJobDTO.toDTO),
      })),
      unassignedJobs: rawOverview.unassignedJobs.map(flowDispatchJobDTO.toDTO),
      activeJobs: rawOverview.activeJobs.map(flowDispatchJobDTO.toDTO),
      policy: sandboxPolicyDTO.toDTO(rawOverview.policy),
      workstation: rawOverview.workstation
        ? workstationConfigDTO.toDTO(rawOverview.workstation)
        : null,
    }

    const webhookIntegrations: ApiWebhookIntegrationBundle[] = rawIntegrations.map((entry) => ({
      integration: webhookIntegrationDTO.toDTO(entry.integration),
      rules: entry.rules.map(webhookTriggerRuleDTO.toDTO),
      deliveries: entry.deliveries.map(webhookDeliveryDTO.toDTO),
    }))

    return {
      ...resolved,
      tab,
      overview,
      webhookIntegrations,
    }
  } catch {
    return {
      ...resolved,
      tab,
      overview: null as ApiSandboxesOverview | null,
      webhookIntegrations: [] as ApiWebhookIntegrationBundle[],
    }
  }
}
