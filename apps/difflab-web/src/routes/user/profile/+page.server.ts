import type { ShellAccountOption, ShellWorkspaceOption } from '$lib/components/index.js'
import { ArtifactService } from '$lib/server/api/services/artifacts.js'
import { getWebRuntime } from '$lib/server/runtime.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = async ({ locals, url }) => {
  const runtime = getWebRuntime()
  const db = await runtime.getDb()
  const artifactService = new ArtifactService()

  let owner = locals.mode === 'local' ? 'local' : 'account'
  let activeOrganizationId =
    locals.mode === 'local' ? 'local' : (locals.session?.organizationId ?? null)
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
      activeOrganizationId = defaultOrg.id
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

  let indexedArtifacts = 0
  let lastSyncedAt: string | null = null
  if (activeOrganizationId && workspaces.length > 0) {
    const allLists = await Promise.all(
      workspaces.map((ws) =>
        artifactService.listForOrganization(activeOrganizationId!, ws.key, {}),
      ),
    )
    const flat = allLists.flat()
    indexedArtifacts = flat.length
    for (const item of flat) {
      if (item.updatedAt && (!lastSyncedAt || item.updatedAt > lastSyncedAt)) {
        lastSyncedAt = item.updatedAt
      }
    }
  }

  const storageConfig = runtime.config.storage
  const storageBackend =
    locals.mode === 'local' ? 'local-fs' : (storageConfig?.provider ?? 'unconfigured')
  const storageTarget =
    locals.mode === 'local'
      ? runtime.config.paths.root
      : storageConfig?.provider === 's3'
        ? `s3://${storageConfig.s3.bucket}`
        : storageConfig?.provider === 'gcs'
          ? `gs://${storageConfig.gcs.bucket}`
          : null

  return {
    mode: locals.mode,
    authProvider: locals.authProvider,
    authenticated: locals.session !== null,
    owner,
    accounts,
    workspaces,
    userLabel,
    syncStatus: {
      mode: locals.mode,
      storageBackend,
      storageTarget,
      workspaceCount: workspaces.length,
      indexedArtifacts,
      lastSyncedAt,
    },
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
