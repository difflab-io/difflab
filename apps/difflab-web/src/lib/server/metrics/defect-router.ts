import type { DefectBucketDelta, MetricsStore } from 'difflab-db'

// Constants -------------------------------------------------------------------
const REVERT_COMMIT_PATTERN = /This reverts commit ([0-9a-f]{7,40})/i
const FIXES_PR_PATTERN = /(?:fixes|caused by|reverts|regression from)\s+#(\d+)/i
const ISSUE_KEY_PATTERN = /\b([A-Z]{2,10}-\d+)\b/

// Types -----------------------------------------------------------------------
/** Normalized defect signal from a bug issue or revert/fix PR webhook. */
export type IncomingDefectEvent = {
  organizationId: string
  workspaceId?: string | null
  gitRemoteId?: string | null
  title: string
  body?: string | null
  commitMessage?: string | null
  reportedAt: string
}

/** Deterministic link match extracted without invoking an LLM. */
export type DeterministicDefectMatch = {
  matched: true
  method: 'revert_trailer' | 'explicit_pr_ref' | 'explicit_issue_ref'
  reference: string
}

/** Result of routing a defect through the hybrid deterministic + `autoblame` pipeline. */
export type DefectRouteResult =
  | { routed: 'deterministic'; match: DeterministicDefectMatch }
  | { routed: 'autoblame_fallback'; reason: string }

// API -------------------------------------------------------------------------
/** Parse revert trailers or explicit PR/issue references before spending LLM tokens on `autoblame`. */
export function matchDeterministicDefectLink(
  event: Pick<IncomingDefectEvent, 'title' | 'body' | 'commitMessage'>,
): DeterministicDefectMatch | null {
  const combined = [event.title, event.body ?? '', event.commitMessage ?? ''].join('\n')

  const revert = REVERT_COMMIT_PATTERN.exec(combined)
  if (revert?.[1]) {
    return { matched: true, method: 'revert_trailer', reference: revert[1] }
  }

  const prRef = FIXES_PR_PATTERN.exec(combined)
  if (prRef?.[1]) {
    return { matched: true, method: 'explicit_pr_ref', reference: `#${prRef[1]}` }
  }

  const issueKey = ISSUE_KEY_PATTERN.exec(combined)
  if (issueKey?.[1]) {
    return { matched: true, method: 'explicit_issue_ref', reference: issueKey[1] }
  }

  return null
}

/**
 * Route an incoming bug or revert event through the hybrid ADR 0006 Option 3A pipeline:
 * 1. Always increment `bugsTracked` in `metrics_rollups`.
 * 2. Run deterministic link check first (zero LLM cost).
 * 3. Fall back to `autoblame` flow dispatch when no explicit link exists.
 */
export async function routeDefectEvent(
  store: MetricsStore,
  event: IncomingDefectEvent,
  options?: {
    resolveOriginBucket?: (match: DeterministicDefectMatch) => Promise<DefectBucketDelta | null>
    dispatchAutoblame?: (event: IncomingDefectEvent) => Promise<void>
  },
): Promise<DefectRouteResult> {
  await store.recordBugEvent(event.organizationId, {
    workspaceId: event.workspaceId ?? null,
    gitRemoteId: event.gitRemoteId ?? null,
    reportedAt: event.reportedAt,
  })

  const match = matchDeterministicDefectLink(event)
  if (match && options?.resolveOriginBucket) {
    const delta = await options.resolveOriginBucket(match)
    if (delta) {
      await store.applyDefectDelta(event.organizationId, delta)
      return { routed: 'deterministic', match }
    }
  }

  if (options?.dispatchAutoblame) {
    await options.dispatchAutoblame(event)
  }
  return {
    routed: 'autoblame_fallback',
    reason: match
      ? 'Matched reference not resolved to a local flow run'
      : 'No explicit revert or PR link found',
  }
}
