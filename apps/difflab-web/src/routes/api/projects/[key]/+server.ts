import { json } from '@sveltejs/kit'
import { annotateWideEvent } from 'utils/logx'
import { handleApiError, requireApiSession } from '$lib/server/api/errors.js'
import { toApiProject } from '$lib/server/api/schemas.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { RequestHandler } from './$types.js'

// API -------------------------------------------------------------------------
export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const session = requireApiSession(locals)
    annotateWideEvent({ project_key: params.key })
    const db = await getWebRuntime().getDb()
    const project = await db.projects.getProjectById(params.key, {
      workspaceId: session.workspaceId,
      userId: session.userId,
    })
    return json({ project: toApiProject(project) })
  } catch (error) {
    return handleApiError(error)
  }
}
