import { ArtifactService } from '$lib/server/api/services/artifacts.js'
import { resolveUiOwner } from '$lib/server/workspace/index.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals }) => {
  const resolved = await resolveUiOwner({
    owner: params.owner,
    session: locals.session,
  })
  const artifactService = new ArtifactService()
  const recentPlans: Array<{
    workspaceKey: string
    title: string
    repoSlug: string
    status: string | null
  }> = []
  const recentFlows: Array<{
    workspaceKey: string
    title: string
    repoSlug: string
    status: string | null
  }> = []
  const recentReviews: Array<{
    workspaceKey: string
    title: string
    repoSlug: string
    status: string | null
  }> = []

  for (const ws of resolved.workspaces) {
    const [plans, flows, reviews] = await Promise.all([
      artifactService.listForOrganization(resolved.organizationId, ws.key, { kind: 'plan' }),
      artifactService.listForOrganization(resolved.organizationId, ws.key, { kind: 'flow' }),
      artifactService.listForOrganization(resolved.organizationId, ws.key, { kind: 'review' }),
    ])
    if (plans[0]) {
      recentPlans.push({
        workspaceKey: ws.key,
        title: plans[0].title,
        repoSlug: plans[0].repoSlug,
        status: plans[0].status,
      })
    }
    if (flows[0]) {
      recentFlows.push({
        workspaceKey: ws.key,
        title: flows[0].title,
        repoSlug: flows[0].repoSlug,
        status: flows[0].status,
      })
    }
    if (reviews[0]) {
      recentReviews.push({
        workspaceKey: ws.key,
        title: reviews[0].title,
        repoSlug: reviews[0].repoSlug,
        status: reviews[0].status,
      })
    }
  }

  return {
    ...resolved,
    recentPlan: recentPlans[0] ?? null,
    recentFlow: recentFlows[0] ?? null,
    recentReview: recentReviews[0] ?? null,
  }
}
