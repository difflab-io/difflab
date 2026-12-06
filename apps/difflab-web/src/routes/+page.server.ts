import { redirect } from '@sveltejs/kit'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }) => {
  const errorMessage = url.searchParams.get('error')
  let ownerHandle = 'local'
  if (!errorMessage && locals.session) {
    const resolved = await resolveRootState(locals.mode, locals.session.userId)
    if (resolved.defaultPath) {
      throw redirect(302, resolved.defaultPath)
    }
    ownerHandle = resolved.ownerHandle
  }
  return {
    mode: locals.mode,
    authProvider: locals.authProvider,
    authenticated: locals.session !== null,
    ownerHandle,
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
async function resolveRootState(
  mode: 'local' | 'cloud',
  userId: string | null,
): Promise<{ defaultPath: string | null; ownerHandle: string }> {
  const runtime = getWebRuntime()
  const db = await runtime.getDb()
  if (mode === 'local') {
    const profile = await db.localProfile.ensureLocalProfile()
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: 'local',
      userId: null,
    })
    return {
      defaultPath: workspaces[0] ? `/${profile.handle}/${workspaces[0].key}` : null,
      ownerHandle: profile.handle,
    }
  }
  if (!userId) return { defaultPath: null, ownerHandle: 'account' }
  const organizations = await db.organizations.listOrganizationsForUser(userId)
  for (const org of organizations) {
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: org.id,
      userId,
    })
    if (workspaces[0]) {
      return { defaultPath: `/${org.slug}/${workspaces[0].key}`, ownerHandle: org.slug }
    }
  }
  return { defaultPath: null, ownerHandle: organizations[0]?.slug ?? 'account' }
}
