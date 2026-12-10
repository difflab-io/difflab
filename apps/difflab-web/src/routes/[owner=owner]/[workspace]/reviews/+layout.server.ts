import { loadArtifactListData } from '$lib/server/artifacts/index.js'
import type { LayoutServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: LayoutServerLoad = async ({ parent, url }) => {
  const resolved = await parent()
  return await loadArtifactListData({
    resolved,
    kind: 'review',
    defaultFilter: 'mine',
    url,
    sectionPath: 'reviews',
  })
}
