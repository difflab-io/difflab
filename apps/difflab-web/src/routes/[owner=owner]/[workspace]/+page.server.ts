import { ArtifactService } from '$lib/server/api/services/artifacts.js'
import type { PageServerLoad } from './$types.js'

export const load: PageServerLoad = async ({ parent }) => {
  const layout = await parent()
  const artifactService = new ArtifactService()
  const [plans, flows, reviews] = await Promise.all([
    artifactService.listForOrganization(layout.organizationId, layout.workspace.key, {
      kind: 'plan',
    }),
    artifactService.listForOrganization(layout.organizationId, layout.workspace.key, {
      kind: 'flow',
    }),
    artifactService.listForOrganization(layout.organizationId, layout.workspace.key, {
      kind: 'review',
    }),
  ])

  return {
    recentPlan: plans[0] ?? null,
    recentFlow: flows[0] ?? null,
    recentReview: reviews[0] ?? null,
  }
}
