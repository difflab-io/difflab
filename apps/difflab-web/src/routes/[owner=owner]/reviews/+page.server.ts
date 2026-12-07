import { loadOwnerArtifactPageData, resolveUiOwner } from '$lib/server/ui-loader.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals, url, isDataRequest }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  const pageData = await loadOwnerArtifactPageData({
    resolved,
    kind: 'review',
    defaultFilter: 'mine',
    url,
    sectionPath: 'reviews',
    streamDetail: isDataRequest,
  })
  return { ...resolved, ...pageData }
}
