import { json } from '@sveltejs/kit'
import { API_VERSION, getWebRuntime, SUPPORTED_API_VERSIONS } from '$lib/server/runtime.js'
import type { RequestHandler } from './$types.js'

// API -------------------------------------------------------------------------
export const GET: RequestHandler = async ({ locals }) => {
  const runtime = getWebRuntime()
  const session = locals.session
  return json(
    {
      ok: true,
      mode: locals.mode,
      authProvider: locals.authProvider,
      apiVersion: API_VERSION,
      supportedApiVersions: [...SUPPORTED_API_VERSIONS],
      minClientVersion: runtime.minClientVersion,
      latestClientVersion: runtime.latestClientVersion,
      auth: {
        authenticated: session !== null,
        user: session
          ? {
              id: session.userId,
              email: session.email ?? null,
              name: session.name ?? null,
              workspaceId: session.workspaceId,
              via: session.via,
            }
          : null,
      },
    },
    {
      headers: {
        'cache-control': 'no-store',
      },
    },
  )
}
