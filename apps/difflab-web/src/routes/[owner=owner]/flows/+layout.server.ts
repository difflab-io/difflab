import { loadOwnerArtifactListData } from '$lib/server/artifacts/index.js'
import { resolveUiOwner } from '$lib/server/workspace/index.js'
import type { LayoutServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: LayoutServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiOwner({ owner: params.owner, session: locals.session })
  const listData = await loadOwnerArtifactListData({
    resolved,
    kind: 'flow',
    defaultFilter: 'mine',
    url,
    sectionPath: 'flows',
  })
  return { ...resolved, ...listData }
}
