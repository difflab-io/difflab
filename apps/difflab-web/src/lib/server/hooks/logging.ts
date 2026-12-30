import type { Handle } from '@sveltejs/kit'
import {
  annotateWideEvent,
  REQUEST_ID_HEADER,
  resolveRequestId,
  runWithWideEvent,
} from 'utils/logx'
import { getWebRuntime, webLogger } from '../runtime.js'

// API -------------------------------------------------------------------------
/** SvelteKit hook that correlates `x-request-id`, emits a JSONL wide event, and echoes the header on responses. */
export const loggingHook: Handle = async ({ event, resolve }) => {
  const runtime = getWebRuntime()
  const requestId = resolveRequestId(event.request.headers)
  event.locals.mode = runtime.config.mode
  event.locals.authProvider = runtime.config.authProvider
  event.locals.session = null

  return await runWithWideEvent(
    webLogger,
    'difflab-web.request',
    {
      request_id: requestId,
      method: event.request.method,
      path: event.url.pathname,
      mode: runtime.config.mode,
      auth_provider: runtime.config.authProvider,
    },
    async () => {
      const response = await resolve(event)
      annotateWideEvent({ status: response.status })
      return withRequestIdHeader(response, requestId)
    },
  )
}

// Helpers ---------------------------------------------------------------------
function withRequestIdHeader(response: Response, requestId: string): Response {
  try {
    response.headers.set(REQUEST_ID_HEADER, requestId)
    return response
  } catch {
    const headers = new Headers(response.headers)
    headers.set(REQUEST_ID_HEADER, requestId)
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
}
