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
export const load: PageServerLoad = async ({ params, locals }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })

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
      webhookIntegrations: [] as ApiWebhookIntegrationBundle[],
    }
  }

  try {
    const runnerService = new SandboxRunnerService()
    const webhookService = new WebhookService({ runnerService })
    const rawIntegrations = await webhookService.listIntegrations(session, resolved.owner)

    const webhookIntegrations: ApiWebhookIntegrationBundle[] = rawIntegrations.map((entry) => ({
      integration: webhookIntegrationDTO.toDTO(entry.integration),
      rules: entry.rules.map(webhookTriggerRuleDTO.toDTO),
      deliveries: entry.deliveries.map(webhookDeliveryDTO.toDTO),
    }))

    return {
      ...resolved,
      webhookIntegrations,
    }
  } catch {
    return {
      ...resolved,
      webhookIntegrations: [] as ApiWebhookIntegrationBundle[],
    }
  }
}
