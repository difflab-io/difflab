import { loadOwnerArtifactListData, resolveUiOwner } from '$lib/server/ui-loader.js'
import type { LayoutServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: LayoutServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  const listData = await loadOwnerArtifactListData({
    resolved,
    kind: 'review',
    defaultFilter: 'mine',
    url,
    sectionPath: 'reviews',
  })
  return { ...resolved, ...listData }
}
