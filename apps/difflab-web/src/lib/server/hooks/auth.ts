import { building } from '$app/environment'
import type { Handle } from '@sveltejs/kit'
import { svelteKitHandler } from 'better-auth/svelte-kit'
import { annotateWideEvent } from 'utils/logx'
import { DifflabWebAuthError } from '../../../errors.js'
import { getWebRuntime } from '../runtime.js'

// API -------------------------------------------------------------------------
/** SvelteKit hook that resolves request authentication for non-Hono routes and delegates Better Auth callbacks. */
export const authHook: Handle = async ({ event, resolve }) => {
  const isHonoApiPath =
    event.url.pathname.startsWith('/api/') && !event.url.pathname.startsWith('/api/auth/')
  if (isHonoApiPath) {
    return await resolve(event)
  }

  const runtime = getWebRuntime()
  try {
    event.locals.session = await runtime.authProvider.resolveRequest(event.request)
  } catch (error) {
    if (error instanceof DifflabWebAuthError) {
      annotateWideEvent({ status: error.status, error: error.message })
      return Response.json({ error: error.message }, { status: error.status })
    }
    throw error
  }

  const response = runtime.authProvider.betterAuth
    ? await svelteKitHandler({
        event,
        resolve,
        auth: runtime.authProvider.betterAuth,
        building,
      })
    : await resolve(event)
  annotateWideEvent({ authenticated: event.locals.session !== null })
  return response
}
