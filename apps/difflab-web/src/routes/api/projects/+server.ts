import { json } from '@sveltejs/kit'
import { annotateWideEvent } from 'utils/logx'
import { handleApiError, parseJsonBody, requireApiSession } from '$lib/server/api/errors.js'
import { createProjectRequestSchema, toApiProject } from '$lib/server/api/schemas.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { RequestHandler } from './$types.js'

// API -------------------------------------------------------------------------
export const GET: RequestHandler = async ({ locals }) => {
  try {
    const session = requireApiSession(locals)
    const db = await getWebRuntime().getDb()
    const projects = await db.projects.listProjects({
      workspaceId: session.workspaceId,
      userId: session.userId,
    })
    return json({ projects: projects.map(toApiProject) })
  } catch (error) {
    return handleApiError(error)
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const session = requireApiSession(locals)
    const body = await parseJsonBody(request, createProjectRequestSchema)
    annotateWideEvent({ project_key: body.key })
    const db = await getWebRuntime().getDb()
    const project = await db.projects.createProject(body.key, body.name, body.repositoryUrls, {
      workspaceId: session.workspaceId,
      userId: session.userId,
    })
    return json({ project: toApiProject(project) }, { status: 201 })
  } catch (error) {
    return handleApiError(error)
  }
}
