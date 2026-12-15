import { loadScopedMetricsPayload, parseMetricsRouteParams } from '$lib/server/metrics/loader.js'
import { resolveUiOwner } from '$lib/server/workspace/loader.js'
import type { LayoutServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: LayoutServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  const routeParams = parseMetricsRouteParams(url, { allowWorkspaceSlice: true })
  const loaded = await loadScopedMetricsPayload({
    session: locals.session,
    organizationId: resolved.organizationId,
    owner: params.owner,
    params: routeParams,
  })

  return {
    ...resolved,
    ...routeParams,
    metrics: loaded.metrics,
    harness: loaded.harness,
    model: loaded.model,
  }
}
