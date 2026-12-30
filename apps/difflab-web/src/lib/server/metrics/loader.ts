import { redirect } from '@sveltejs/kit'
import { createAppLogger } from 'utils/logx'
import type { AuthenticatedSession } from '../auth/index.js'
import { MetricsService, type MetricsApiPayload } from '../api/services/metrics/index.js'

// Constants -------------------------------------------------------------------
const logger = createAppLogger(['difflab', 'web', 'metrics'])

// Types -----------------------------------------------------------------------
/** Normalized query parameters shared by org- and workspace-scoped metrics layouts. */
export type MetricsRouteParams = {
  readonly granularity: 'week' | 'month' | 'year'
  readonly initialSlice: 'off' | 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model'
  readonly initialRunId: string | null
  readonly initialWorkKey: string | null
  readonly ownerType: 'user' | 'team' | null
  readonly executorType: 'human' | 'bot' | null
  readonly mine: boolean
  readonly harness: string | null
  readonly model: string | null
  readonly repoFilter: string | null
  readonly from: string
  readonly to: string
}

// API -------------------------------------------------------------------------
/** Parse metrics route URL search parameters with safe defaults. */
export function parseMetricsRouteParams(
  url: URL,
  options?: { allowWorkspaceSlice?: boolean },
): MetricsRouteParams {
  const granularityParam = url.searchParams.get('granularity')
  const granularity: 'week' | 'month' | 'year' =
    granularityParam === 'week' || granularityParam === 'year' ? granularityParam : 'month'
  const tabParam = url.searchParams.get('tab')
  const sliceParam = url.searchParams.get('slice')
  const initialSlice: MetricsRouteParams['initialSlice'] =
    tabParam === 'flows' || sliceParam === 'flow'
      ? 'flow'
      : sliceParam === 'workspace' && options?.allowWorkspaceSlice
        ? 'workspace'
        : sliceParam === 'repo' ||
            sliceParam === 'ownership' ||
            sliceParam === 'harness' ||
            sliceParam === 'model'
          ? sliceParam
          : 'off'
  const ownerTypeParam = url.searchParams.get('ownerType')
  const ownerType: 'user' | 'team' | null =
    ownerTypeParam === 'user' || ownerTypeParam === 'team' ? ownerTypeParam : null
  const executorParam = url.searchParams.get('executorType')
  const executorType: 'human' | 'bot' | null =
    executorParam === 'human' || executorParam === 'bot' ? executorParam : null
  const mineParam = url.searchParams.get('mine')
  const mine = mineParam === 'true' || mineParam === '1'
  const currentYear = new Date().getUTCFullYear()

  return {
    granularity,
    initialSlice,
    initialRunId: url.searchParams.get('run'),
    initialWorkKey: url.searchParams.get('work'),
    ownerType,
    executorType,
    mine,
    harness: url.searchParams.get('harness') ?? null,
    model: url.searchParams.get('model') ?? null,
    repoFilter: url.searchParams.get('repoFilter') ?? null,
    from: url.searchParams.get('from') ?? `${currentYear}-01-01`,
    to: url.searchParams.get('to') ?? `${currentYear}-12-31`,
  }
}

/** Redirect `/metrics` (including legacy `?tab=data|history|work`) to `/metrics/analytics` or `/metrics/data`. */
export function redirectMetricsIndexToSubroute(url: URL): never {
  const tabParam = url.searchParams.get('tab')
  const targetTab =
    tabParam === 'data' || tabParam === 'history' || tabParam === 'work' ? 'data' : 'analytics'
  const nextParams = new URLSearchParams(url.searchParams)
  nextParams.delete('tab')
  const basePath = url.pathname.replace(/\/+$/, '')
  const qs = nextParams.toString()
  redirect(302, qs ? `${basePath}/${targetTab}?${qs}` : `${basePath}/${targetTab}`)
}

/** Query scoped metrics for a SvelteKit metrics layout loader, returning `null` on missing session or query failure. */
export async function loadScopedMetricsPayload(input: {
  session: AuthenticatedSession | null
  organizationId?: string
  owner: string
  workspaceKey?: string | null
  params: MetricsRouteParams
}): Promise<{
  metrics: MetricsApiPayload | null
  harness: string | null
  model: string | null
}> {
  const { session, organizationId, owner, workspaceKey = null, params } = input
  if (!session) {
    return { metrics: null, harness: params.harness, model: params.model }
  }

  try {
    const service = new MetricsService()
    const metrics = await service.queryMetrics(session, {
      organizationId,
      owner,
      workspaceKey: workspaceKey ?? undefined,
      repoFilter: params.repoFilter ?? undefined,
      ownerType: params.ownerType ?? undefined,
      executorType: params.executorType ?? undefined,
      mine: params.mine || undefined,
      harness: params.harness ?? undefined,
      model: params.model ?? undefined,
      granularity: params.granularity,
      from: params.from,
      to: params.to,
    })
    return {
      metrics,
      harness: metrics.scope.harness,
      model: metrics.scope.model,
    }
  } catch (err) {
    logger
      .withError(err)
      .withMetadata({ owner, workspaceKey })
      .error('Failed to load scoped metrics')
    return { metrics: null, harness: params.harness, model: params.model }
  }
}
