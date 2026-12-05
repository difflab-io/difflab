import type { Context, Next } from 'hono'
import { annotateWideEvent } from 'utils/logx'
import type { ApiEnv } from '../types.js'

// API -------------------------------------------------------------------------
/** Annotate the active request wide event with negotiated API version, auth state, and timing. */
export async function loggingMiddleware(c: Context<ApiEnv>, next: Next): Promise<void> {
  const startedAt = performance.now()
  try {
    await next()
  } finally {
    const session = c.get('session') ?? null
    annotateWideEvent({
      api_version: c.get('apiVersion') ?? null,
      authenticated: session !== null,
      organization: session?.organizationId ?? null,
      duration_ms: Math.round(performance.now() - startedAt),
    })
  }
}
