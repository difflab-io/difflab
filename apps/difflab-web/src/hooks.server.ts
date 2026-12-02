import { building } from '$app/environment'
import type { Handle, ServerInit } from '@sveltejs/kit'
import { svelteKitHandler } from 'better-auth/svelte-kit'
import { annotateWideEvent, runWithWideEvent } from 'utils/logx'
import { DifflabWebAuthError } from './errors.js'
import { apiErrorResponse } from '$lib/server/api/errors.js'
import {
  API_VERSION,
  ensureWebStartupReady,
  getWebRuntime,
  RETIRING_API_VERSIONS,
  SUPPORTED_API_VERSIONS,
  webLogger,
} from '$lib/server/runtime.js'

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

  const isApiPath = event.url.pathname.startsWith('/api/')
  let negotiatedApiVersion = API_VERSION
  if (isApiPath) {
    const requestedApiVersion = event.request.headers.get('x-difflab-api-version')?.trim()
    if (requestedApiVersion) {
      if (!(SUPPORTED_API_VERSIONS as readonly string[]).includes(requestedApiVersion)) {
        return upgradeRequiredResponse(
          `Unsupported API version: ${requestedApiVersion}`,
          runtime.minClientVersion,
          runtime.latestClientVersion,
        )
      }
      negotiatedApiVersion = requestedApiVersion
    }
    const clientVersion = event.request.headers.get('x-difflab-client-version')?.trim()
    if (clientVersion && compareSemver(clientVersion, runtime.minClientVersion) < 0) {
      return upgradeRequiredResponse(
        `Client version ${clientVersion} is below minimum supported ${runtime.minClientVersion}`,
        runtime.minClientVersion,
        runtime.latestClientVersion,
      )
    }
  }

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
      try {
        event.locals.session = await runtime.authProvider.resolveRequest(event.request)
      } catch (error) {
        if (error instanceof DifflabWebAuthError) {
          const code = error.status === 401 ? 'unauthenticated' : 'invalid_argument'
          annotateWideEvent({ status: error.status, error_code: code, error: error.message })
          const res = apiErrorResponse(error.status, code, error.message)
          if (isApiPath) {
            attachVersionHeaders(res, negotiatedApiVersion, runtime.latestClientVersion)
          }
          return res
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
      if (isApiPath) {
        attachVersionHeaders(response, negotiatedApiVersion, runtime.latestClientVersion)
      }
      annotateWideEvent({
        status: response.status,
        authenticated: event.locals.session !== null,
        workspace: event.locals.session?.workspaceId ?? null,
      })
      return response
    },
  )
}

// Helpers ---------------------------------------------------------------------
function attachVersionHeaders(
  response: Response,
  apiVersion: string,
  latestClientVersion: string,
): void {
  response.headers.set('x-difflab-api-version', apiVersion)
  response.headers.set('x-difflab-latest-client-version', latestClientVersion)
  const retiring = RETIRING_API_VERSIONS[apiVersion]
  if (retiring) {
    response.headers.set('deprecation', retiring.deprecation)
    response.headers.set('sunset', retiring.sunset)
  }
}

function upgradeRequiredResponse(
  message: string,
  minClientVersion: string,
  latestClientVersion: string,
): Response {
  const response = apiErrorResponse(426, 'upgrade_required', message, {
    minClientVersion,
    supportedApiVersions: [...SUPPORTED_API_VERSIONS],
    latestClientVersion,
    upgradeCommand: 'npm install -g @difflab/difflab-cli@latest',
  })
  attachVersionHeaders(response, API_VERSION, latestClientVersion)
  return response
}

function compareSemver(a: string, b: string): number {
  const partsA = a
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const partsB = b
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}
