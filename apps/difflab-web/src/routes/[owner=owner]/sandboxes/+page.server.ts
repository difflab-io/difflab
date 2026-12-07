import { SandboxService } from '$lib/server/sandboxes/service.js'
import { resolveUiOwner } from '$lib/server/ui-loader.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  if (resolved.mode !== 'cloud' || !locals.session?.userId) {
    return {
      ...resolved,
      workstation: null,
      sandbox: null,
      vaultSecrets: [],
    }
  }

  try {
    const service = new SandboxService()
    const summary = await service.getOrgSandboxSummary(locals.session, resolved.owner)
    return {
      ...resolved,
      workstation: summary.workstation,
      sandbox: summary.sandbox,
      vaultSecrets: summary.vaultSecrets,
    }
  } catch {
    return {
      ...resolved,
      workstation: null,
      sandbox: null,
      vaultSecrets: [],
    }
  }
}
