import { sandboxesOverviewDTO, type ApiSandboxesOverview } from '$lib/server/api/dtos/sandboxes.js'
import { SandboxRunnerService } from '$lib/server/sandboxes/runner-service.js'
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
    }
  }

  try {
    const runnerService = new SandboxRunnerService()
    const rawOverview = await runnerService.getOverview(session, resolved.owner)
    const overview = sandboxesOverviewDTO.toDTO(rawOverview)

    return {
      ...resolved,
      tab,
      overview,
    }
  } catch {
    return {
      ...resolved,
      tab,
      overview: null as ApiSandboxesOverview | null,
    }
  }
}
