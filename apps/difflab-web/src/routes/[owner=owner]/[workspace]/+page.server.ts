import { ArtifactService } from '$lib/server/api/services/artifacts.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ parent, url }) => {
  const layout = await parent()
  const repoFilter = url.searchParams.get('repoFilter')?.trim() || null
  const artifactService = new ArtifactService()
  const [plans, flows, reviews] = await Promise.all([
    artifactService.listForOrganization(layout.organizationId, layout.workspace.key, {
      kind: 'plan',
      repoSlug: repoFilter ?? undefined,
    }),
    artifactService.listForOrganization(layout.organizationId, layout.workspace.key, {
      kind: 'flow',
      repoSlug: repoFilter ?? undefined,
    }),
    artifactService.listForOrganization(layout.organizationId, layout.workspace.key, {
      kind: 'review',
      repoSlug: repoFilter ?? undefined,
    }),
  ])

  const countActive = (items: ReadonlyArray<{ status?: string | null }>) =>
    items.filter((item) => (item.status ?? '').toLowerCase() !== 'completed').length

  return {
    repoFilter,
    planCount: plans.length,
    activePlanCount: countActive(plans),
    flowCount: flows.length,
    activeFlowCount: countActive(flows),
    reviewCount: reviews.length,
    activeReviewCount: countActive(reviews),
    recentPlan: plans[0] ?? null,
    recentFlow: flows[0] ?? null,
    recentReview: reviews[0] ?? null,
  }
}
