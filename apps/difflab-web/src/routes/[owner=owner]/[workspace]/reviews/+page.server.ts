import {
  loadArtifactDetailFiles,
  resolveSelectedArtifactItem,
} from '$lib/server/artifacts/index.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ parent, url }) => {
  const layout = await parent()
  const selected = resolveSelectedArtifactItem(layout.items, undefined, url)
  return {
    selected,
    files: loadArtifactDetailFiles({
      organizationId: layout.organizationId,
      workspaceKey: layout.workspaceKey,
      kind: 'review',
      selected,
    }),
  }
}
