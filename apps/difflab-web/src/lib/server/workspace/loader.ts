import { error, redirect } from '@sveltejs/kit'
import type { WorkspaceWithRemotes } from 'difflab-db'
import type { ShellAccountOption, ShellWorkspaceOption } from '$lib/components/index.js'
import type { AuthenticatedSession } from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'

// Types -----------------------------------------------------------------------
/** Resolved read-only org/account shell context for `/[owner=owner]/*` routes. */
export type ResolvedUiOwner = {
  readonly mode: 'local' | 'cloud'
  readonly owner: string
  readonly ownerName: string
  readonly organizationId: string
  readonly accounts: ShellAccountOption[]
  readonly workspaces: ShellWorkspaceOption[]
  readonly userLabel: string | null
  readonly userId: string | null
}

/** Resolved read-only workspace shell context for `/[owner=owner]/[workspace]/*` routes. */
export type ResolvedUiWorkspace = {
  readonly mode: 'local' | 'cloud'
  readonly owner: string
  readonly organizationId: string
  readonly workspace: WorkspaceWithRemotes
  readonly accounts: ShellAccountOption[]
  readonly workspaces: ShellWorkspaceOption[]
  readonly userLabel: string | null
  readonly userId: string | null
}

// API -------------------------------------------------------------------------
/** Resolve org/account ownership, accessible workspaces, and navigation options for `/[owner=owner]` pages. */
export async function resolveUiOwner(input: {
  owner: string
  session: AuthenticatedSession | null
}): Promise<ResolvedUiOwner> {
  const runtime = getWebRuntime()
  const db = await runtime.getDb()

  if (runtime.config.mode === 'local') {
    const profile = await db.localProfile.ensureLocalProfile()
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: 'local',
      userId: null,
    })
    return {
      mode: 'local',
      owner: 'local',
      ownerName: profile.displayName,
      organizationId: 'local',
      accounts: [],
      workspaces: workspaces.map((w) => ({
        key: w.key,
        name: w.name,
        visibility: w.visibility,
        icon: w.icon ?? null,
        color: w.color ?? null,
      })),
      userLabel: profile.displayName,
      userId: null,
    }
  }

  const org = await db.organizations.getOrganizationBySlug(input.owner)
  if (!org) {
    if (!input.session) throw redirect(302, '/')
    throw error(404, `Account not found: ${input.owner}`)
  }

  const isMember = input.session?.userId
    ? Boolean(await db.organizations.getMemberRole(org.id, input.session.userId))
    : input.session?.via === 'bearer' &&
      (input.session.organizationId === org.id || input.session.organizationId === org.slug)

  const allWorkspaces = await db.workspaces.listWorkspaces({
    organizationId: org.id,
    userId: input.session?.userId ?? null,
  })
  const visibleWorkspaces = isMember
    ? allWorkspaces
    : allWorkspaces.filter((w) => w.visibility === 'public')

  if (!isMember && visibleWorkspaces.length === 0) {
    if (!input.session) throw redirect(302, '/')
    throw error(404, `Account not found: ${input.owner}`)
  }

  const accounts: ShellAccountOption[] = input.session?.userId
    ? (await db.organizations.listOrganizationsForUser(input.session.userId)).map((item) => ({
        slug: item.slug,
        name: item.name,
        kind: item.kind,
      }))
    : [{ slug: org.slug, name: org.name, kind: org.kind }]

  return {
    mode: 'cloud',
    owner: org.slug,
    ownerName: org.name,
    organizationId: org.id,
    accounts,
    workspaces: visibleWorkspaces.map((w) => ({
      key: w.key,
      name: w.name,
      visibility: w.visibility,
      icon: w.icon ?? null,
      color: w.color ?? null,
    })),
    userLabel: input.session?.name || input.session?.email || null,
    userId: input.session?.userId ?? null,
  }
}

/** Resolve workspace ownership, visibility gating, and navigation options for SSR pages. */
export async function resolveUiWorkspace(input: {
  owner: string
  workspaceKey: string
  session: AuthenticatedSession | null
}): Promise<ResolvedUiWorkspace> {
  const runtime = getWebRuntime()
  const db = await runtime.getDb()

  if (runtime.config.mode === 'local') {
    const profile = await db.localProfile.ensureLocalProfile()
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: 'local',
      userId: null,
    })
    const normalizedKey = input.workspaceKey.trim().toUpperCase()
    const workspace = workspaces.find((w) => w.key === normalizedKey)
    if (!workspace) {
      throw error(404, `Workspace not found: ${input.workspaceKey}`)
    }
    return {
      mode: 'local',
      owner: 'local',
      organizationId: 'local',
      workspace,
      accounts: [],
      workspaces: workspaces.map((w) => ({
        key: w.key,
        name: w.name,
        visibility: w.visibility,
        icon: w.icon ?? null,
        color: w.color ?? null,
      })),
      userLabel: profile.displayName,
      userId: null,
    }
  }

  const found = await db.workspaces.getWorkspaceByHandle(input.owner, input.workspaceKey)
  if (!found) {
    if (!input.session) {
      throw redirect(302, '/')
    }
    throw error(404, `Workspace not found: ${input.owner}/${input.workspaceKey}`)
  }

  if (found.workspace.visibility !== 'public') {
    if (!input.session) {
      throw redirect(302, '/')
    }
    if (input.session.userId) {
      const role = await db.organizations.getMemberRole(found.organization.id, input.session.userId)
      if (!role) {
        throw error(404, `Workspace not found: ${input.owner}/${input.workspaceKey}`)
      }
    } else if (
      input.session.via === 'bearer' &&
      input.session.organizationId !== found.organization.id &&
      input.session.organizationId !== found.organization.slug
    ) {
      throw error(404, `Workspace not found: ${input.owner}/${input.workspaceKey}`)
    }
  }

  const accounts: ShellAccountOption[] = input.session?.userId
    ? await Promise.all(
        (await db.organizations.listOrganizationsForUser(input.session.userId)).map(async (org) => {
          const orgWorkspaces = await db.workspaces.listWorkspaces({
            organizationId: org.id,
            userId: input.session?.userId ?? null,
          })
          return {
            slug: org.slug,
            name: org.name,
            kind: org.kind,
            defaultWorkspaceKey: orgWorkspaces[0]?.key ?? null,
          }
        }),
      )
    : [
        {
          slug: found.organization.slug,
          name: found.organization.name,
          kind: found.organization.kind,
          defaultWorkspaceKey: found.workspace.key,
        },
      ]

  const workspaces = (
    await db.workspaces.listWorkspaces({
      organizationId: found.organization.id,
      userId: input.session?.userId ?? null,
    })
  )
    .filter((w) => w.visibility === 'public' || Boolean(input.session))
    .map((w) => ({
      key: w.key,
      name: w.name,
      visibility: w.visibility,
      icon: w.icon ?? null,
      color: w.color ?? null,
    }))

  return {
    mode: 'cloud',
    owner: found.organization.slug,
    organizationId: found.organization.id,
    workspace: found.workspace,
    accounts,
    workspaces,
    userLabel: input.session?.name || input.session?.email || null,
    userId: input.session?.userId ?? null,
  }
}
