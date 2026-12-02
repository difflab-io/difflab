import { json } from '@sveltejs/kit'
import { annotateWideEvent } from 'utils/logx'
import { handleApiError, parseJsonBody, requireApiSession } from '$lib/server/api/errors.js'
import { linkRepositoryRequestSchema, toApiRepository } from '$lib/server/api/schemas.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { RequestHandler } from './$types.js'

// API -------------------------------------------------------------------------
export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const session = requireApiSession(locals)
    const body = await parseJsonBody(request, linkRepositoryRequestSchema)
    annotateWideEvent({ project_key: params.key })
    const db = await getWebRuntime().getDb()
    const gitRemote = await db.gitRemotes.linkGitRemoteToProject(params.key, body.remoteUrl, {
      workspaceId: session.workspaceId,
      userId: session.userId,
    })
    return json({ repository: toApiRepository(gitRemote) })
  } catch (error) {
    return handleApiError(error)
  }
}
