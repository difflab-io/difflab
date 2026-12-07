import { loadOwnerArtifactPageData, resolveUiOwner } from '$lib/server/ui-loader.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals, url, isDataRequest }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  const pageData = await loadOwnerArtifactPageData({
    resolved,
    kind: 'flow',
    defaultFilter: 'mine',
    url,
    sectionPath: 'flows',
    streamDetail: isDataRequest,
  })
  return { ...resolved, ...pageData }
}
