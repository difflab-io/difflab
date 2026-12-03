import { building } from '$app/environment'
import type { Handle, ServerInit } from '@sveltejs/kit'
import { svelteKitHandler } from 'better-auth/svelte-kit'
import { annotateWideEvent, runWithWideEvent } from 'utils/logx'
import { DifflabWebAuthError } from './errors.js'
import { ensureWebStartupReady, getWebRuntime, webLogger } from '$lib/server/runtime.js'

// API -------------------------------------------------------------------------
export const init: ServerInit = async () => {
  if (building) return
  try {
    await ensureWebStartupReady()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    webLogger.withMetadata({ error: message }).error('difflab-web.startup.failed')
    console.error(message)
    throw error
  }
}

export const handle: Handle = async ({ event, resolve }) => {
  const runtime = getWebRuntime()
  event.locals.mode = runtime.config.mode
  event.locals.authProvider = runtime.config.authProvider
  event.locals.session = null

  const isHonoApiPath =
    event.url.pathname.startsWith('/api/') && !event.url.pathname.startsWith('/api/auth/')

  return await runWithWideEvent(
    webLogger,
    'difflab-web.request',
    {
      method: event.request.method,
      path: event.url.pathname,
      mode: runtime.config.mode,
      auth_provider: runtime.config.authProvider,
    },
    async () => {
      if (!isHonoApiPath) {
        try {
          event.locals.session = await runtime.authProvider.resolveRequest(event.request)
        } catch (error) {
          if (error instanceof DifflabWebAuthError) {
            annotateWideEvent({ status: error.status, error: error.message })
            return Response.json({ error: error.message }, { status: error.status })
          }
          throw error
        }
      }

      const response =
        !isHonoApiPath && runtime.authProvider.betterAuth
          ? await svelteKitHandler({
              event,
              resolve,
              auth: runtime.authProvider.betterAuth,
              building,
            })
          : await resolve(event)
      annotateWideEvent({
        status: response.status,
        ...(isHonoApiPath ? {} : { authenticated: event.locals.session !== null }),
      })
      return response
    },
  )
}
