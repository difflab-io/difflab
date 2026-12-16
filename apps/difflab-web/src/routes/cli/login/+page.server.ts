import { redirect } from '@sveltejs/kit'
import { resolveCliLogin, type CliLoginPageData } from '$lib/server/auth/cli-login.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }): Promise<CliLoginPageData> => {
  const runtime = getWebRuntime()
  const result = await resolveCliLogin({
    mode: locals.mode,
    authProvider: locals.authProvider,
    session: locals.session,
    url,
    oidcSessionSecret: runtime.config.oidc?.sessionSecret ?? null,
    listOrganizationsForUser: async (userId) => {
      const db = await runtime.getDb()
      return await db.organizations.listOrganizationsForUser(userId)
    },
  })

  if (result.kind === 'redirect') {
    throw redirect(302, result.location)
  }
  return result.data
}
