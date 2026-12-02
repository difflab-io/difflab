import { json } from '@sveltejs/kit'
import { buildOpenApiDocument } from '$lib/server/api/openapi.js'
import type { RequestHandler } from './$types.js'

// API -------------------------------------------------------------------------
export const GET: RequestHandler = async () => {
  return json(buildOpenApiDocument(), {
    headers: {
      'cache-control': 'public, max-age=60',
    },
  })
}
