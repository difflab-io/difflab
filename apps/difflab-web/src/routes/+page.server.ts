import { redirect } from '@sveltejs/kit'
import { sanitizeReturnTo } from '$lib/server/auth/cli-login.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }) => {
  const errorMessage = url.searchParams.get('error')
  const returnTo = sanitizeReturnTo(url.searchParams.get('returnTo'))
  if (!errorMessage && locals.session) {
    const ownerHandle = await resolveDefaultOwnerHandle(locals.mode, locals.session.userId)
    if (ownerHandle) {
      throw redirect(302, returnTo ?? `/${encodeURIComponent(ownerHandle)}`)
    }
  }
  return {
    mode: locals.mode,
    authProvider: locals.authProvider,
    authenticated: locals.session !== null,
    ownerHandle: 'account',
    returnTo,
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
async function resolveDefaultOwnerHandle(
  mode: 'local' | 'cloud',
  userId: string | null,
): Promise<string | null> {
  if (mode === 'local') {
    return 'local'
  }
  const runtime = getWebRuntime()
  const db = await runtime.getDb()
  if (!userId) return null
  const organizations = await db.organizations.listOrganizationsForUser(userId)
  const defaultTeamOrg = organizations.find((org) => org.kind === 'org')
  if (defaultTeamOrg) return defaultTeamOrg.slug
  const personalOrg = organizations.find((org) => org.kind === 'personal')
  return personalOrg?.slug ?? null
}
