import { redirect } from '@sveltejs/kit'
import { createAppLogger } from 'utils/logx'
import { MetricsService } from '$lib/server/api/services/metrics/index.js'
import { resolveUiWorkspace } from '$lib/server/workspace/loader.js'
import type { PageServerLoad } from './$types.js'

// Constants -------------------------------------------------------------------
const logger = createAppLogger(['web', 'metrics'])

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ params, locals, url }) => {
  const resolved = await resolveUiWorkspace({
    owner: params.owner,
    workspaceKey: params.workspace,
    session: locals.session,
  })
  const workspaceKey = resolved.workspace.key
  const granularityParam = url.searchParams.get('granularity')
  const granularity: 'week' | 'month' | 'year' =
    granularityParam === 'week' || granularityParam === 'year' ? granularityParam : 'month'
  const tabParam = url.searchParams.get('tab')
  if (tabParam === 'history' || tabParam === 'work') {
    const nextUrl = new URL(url)
    nextUrl.searchParams.set('tab', 'data')
    redirect(302, `${nextUrl.pathname}${nextUrl.search}`)
  }
  const tab: 'analytics' | 'data' = tabParam === 'data' ? 'data' : 'analytics'
  const sliceParam = url.searchParams.get('slice')
  const initialSlice: 'off' | 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model' =
    tabParam === 'flows' || sliceParam === 'flow'
      ? 'flow'
      : sliceParam === 'repo' ||
          sliceParam === 'ownership' ||
          sliceParam === 'harness' ||
          sliceParam === 'model'
        ? sliceParam
        : 'off'
  const initialRunId = url.searchParams.get('run')
  const initialWorkKey = url.searchParams.get('work')
  const ownerTypeParam = url.searchParams.get('ownerType')
  const ownerType: 'user' | 'team' | undefined =
    ownerTypeParam === 'user' || ownerTypeParam === 'team' ? ownerTypeParam : undefined
  const executorParam = url.searchParams.get('executorType')
  const executorType: 'human' | 'bot' | undefined =
    executorParam === 'human' || executorParam === 'bot' ? executorParam : undefined
  const mineParam = url.searchParams.get('mine')
  const mine = mineParam === 'true' || mineParam === '1'
  const harness = url.searchParams.get('harness') ?? undefined
  const model = url.searchParams.get('model') ?? undefined
  const repoFilter = url.searchParams.get('repoFilter') ?? undefined
  const currentYear = new Date().getUTCFullYear()
  const defaultYearStart = `${currentYear}-01-01`
  const defaultYearEnd = `${currentYear}-12-31`
  const from = url.searchParams.get('from') ?? defaultYearStart
  const to = url.searchParams.get('to') ?? defaultYearEnd

  if (!locals.session) {
    return {
      ...resolved,
      workspaceKey,
      metrics: null,
      repoFilter: repoFilter ?? null,
      granularity,
      tab,
      initialSlice,
      initialRunId,
      initialWorkKey,
      ownerType: ownerType ?? null,
      executorType: executorType ?? null,
      mine,
      harness: harness ?? null,
      model: model ?? null,
      from,
      to,
    }
  }

  try {
    const service = new MetricsService()
    const metrics = await service.queryMetrics(locals.session, {
      workspaceKey,
      repoFilter,
      ownerType,
      executorType,
      mine: mine || undefined,
      harness,
      model,
      granularity,
      from,
      to,
    })
    return {
      ...resolved,
      workspaceKey,
      metrics,
      repoFilter: repoFilter ?? null,
      granularity,
      tab,
      initialSlice,
      initialRunId,
      initialWorkKey,
      ownerType: ownerType ?? null,
      executorType: executorType ?? null,
      mine,
      harness: metrics.scope.harness,
      model: metrics.scope.model,
      from,
      to,
    }
  } catch (err) {
    logger
      .withError(err)
      .withMetadata({ owner: params.owner, workspaceKey })
      .error('Failed to load workspace metrics')
    return {
      ...resolved,
      workspaceKey,
      metrics: null,
      repoFilter: repoFilter ?? null,
      granularity,
      tab,
      initialSlice,
      initialRunId,
      initialWorkKey,
      ownerType: ownerType ?? null,
      executorType: executorType ?? null,
      mine,
      harness: harness ?? null,
      model: model ?? null,
      from,
      to,
    }
  }
}
