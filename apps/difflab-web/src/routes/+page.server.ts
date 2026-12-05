import { redirect } from '@sveltejs/kit'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }) => {
  const errorMessage = url.searchParams.get('error')
  if (!errorMessage && locals.session) {
    const target = await resolveDefaultWorkspacePath(locals.mode, locals.session.userId)
    if (target) {
      throw redirect(302, target)
    }
  }
  return {
    mode: locals.mode,
    authProvider: locals.authProvider,
    authenticated: locals.session !== null,
    user: locals.session
      ? {
          id: locals.session.userId,
          email: locals.session.email ?? null,
          name: locals.session.name ?? null,
          organizationId: locals.session.organizationId,
          via: locals.session.via,
        }
      : null,
    errorMessage,
  }
}

// Helpers ---------------------------------------------------------------------
async function resolveDefaultWorkspacePath(
  mode: 'local' | 'cloud',
  userId: string | null,
): Promise<string | null> {
  const runtime = getWebRuntime()
  const db = await runtime.getDb()
  if (mode === 'local') {
    const profile = await db.localProfile.ensureLocalProfile()
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: 'local',
      userId: null,
    })
    return workspaces[0] ? `/${profile.handle}/${workspaces[0].key}` : null
  }
  if (!userId) return null
  const organizations = await db.organizations.listOrganizationsForUser(userId)
  for (const org of organizations) {
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: org.id,
      userId,
    })
    if (workspaces[0]) {
      return `/${org.slug}/${workspaces[0].key}`
    }
  }
  return null
}
