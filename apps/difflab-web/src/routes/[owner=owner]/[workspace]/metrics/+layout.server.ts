import { loadScopedMetricsPayload, parseMetricsRouteParams } from '$lib/server/metrics/loader.js'
import { resolveUiWorkspace } from '$lib/server/workspace/loader.js'
import type { LayoutServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: LayoutServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiWorkspace({
    owner: params.owner,
    workspaceKey: params.workspace,
    session: locals.session,
  })
  const workspaceKey = resolved.workspace.key
  const routeParams = parseMetricsRouteParams(url, { allowWorkspaceSlice: false })
  const loaded = await loadScopedMetricsPayload({
    session: locals.session,
    organizationId: resolved.organizationId,
    owner: params.owner,
    workspaceKey,
    params: routeParams,
  })

  return {
    ...resolved,
    ...routeParams,
    workspaceKey,
    metrics: loaded.metrics,
    harness: loaded.harness,
    model: loaded.model,
  }
}
