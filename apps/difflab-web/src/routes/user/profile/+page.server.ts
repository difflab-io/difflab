import type { ShellAccountOption, ShellWorkspaceOption } from '@difflab/ui'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }) => {
  const runtime = getWebRuntime()
  const db = await runtime.getDb()

  let owner = locals.mode === 'local' ? 'local' : 'account'
  let accounts: ShellAccountOption[] = []
  let workspaces: ShellWorkspaceOption[] = []
  let userLabel: string | null = locals.session?.name || locals.session?.email || null

  if (locals.mode === 'local') {
    const profile = await db.localProfile.ensureLocalProfile()
    const list = await db.workspaces.listWorkspaces({
      organizationId: 'local',
      userId: null,
    })
    userLabel = profile.displayName
    workspaces = list.map((w) => ({
      key: w.key,
      name: w.name,
      visibility: w.visibility,
      icon: w.icon ?? null,
      color: w.color ?? null,
    }))
  } else if (locals.session?.userId) {
    const orgs = await db.organizations.listOrganizationsForUser(locals.session.userId)
    accounts = orgs.map((org) => ({
      slug: org.slug,
      name: org.name,
      kind: org.kind,
    }))
    const defaultOrg = orgs.find((org) => org.kind === 'org') ?? orgs[0] ?? null
    if (defaultOrg) {
      owner = defaultOrg.slug
      const list = await db.workspaces.listWorkspaces({
        organizationId: defaultOrg.id,
        userId: locals.session.userId,
      })
      workspaces = list.map((w) => ({
        key: w.key,
        name: w.name,
        visibility: w.visibility,
        icon: w.icon ?? null,
        color: w.color ?? null,
      }))
    }
  }

  return {
    mode: locals.mode,
    authProvider: locals.authProvider,
    authenticated: locals.session !== null,
    owner,
    accounts,
    workspaces,
    userLabel,
    user: locals.session
      ? {
          id: locals.session.userId,
          email: locals.session.email ?? null,
          name: locals.session.name ?? null,
          organizationId: locals.session.organizationId,
          via: locals.session.via,
        }
      : null,
    errorMessage: url.searchParams.get('error'),
  }
}
