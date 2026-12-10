import { SandboxService } from '$lib/server/sandboxes/service.js'
import { resolveUiOwner } from '$lib/server/workspace/loader.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  if (resolved.mode !== 'cloud' || !locals.session?.userId) {
    return {
      ...resolved,
      workstation: null,
      sandbox: null,
    }
  }

  try {
    const service = new SandboxService()
    const summary = await service.getOrgSandboxSummary(locals.session, resolved.owner)
    return {
      ...resolved,
      workstation: summary.workstation,
      sandbox: summary.sandbox,
    }
  } catch {
    return {
      ...resolved,
      workstation: null,
      sandbox: null,
    }
  }
}
