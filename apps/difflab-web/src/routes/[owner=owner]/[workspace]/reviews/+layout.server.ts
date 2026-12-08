import { loadArtifactListData, resolveUiWorkspace } from '$lib/server/ui-loader.js'
import type { LayoutServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: LayoutServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiWorkspace({
    owner: params.owner,
    workspaceKey: params.workspace,
    session: locals.session,
  })
  return await loadArtifactListData({
    resolved,
    kind: 'review',
    defaultFilter: 'mine',
    url,
    sectionPath: 'reviews',
  })
}
