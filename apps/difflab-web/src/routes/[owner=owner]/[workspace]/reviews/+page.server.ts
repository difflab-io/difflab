import { loadArtifactPageData, resolveUiWorkspace } from '$lib/server/ui-loader.js'
import type { PageServerLoad } from './$types.js'

export const load: PageServerLoad = async ({ params, locals, url, isDataRequest }) => {
  const resolved = await resolveUiWorkspace({
    owner: params.owner,
    workspaceKey: params.workspace,
    session: locals.session,
  })
  return await loadArtifactPageData({
    resolved,
    kind: 'review',
    defaultFilter: 'mine',
    url,
    sectionPath: 'reviews',
    streamDetail: isDataRequest,
  })
}
