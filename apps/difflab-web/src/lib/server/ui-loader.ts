import { error, redirect } from '@sveltejs/kit'
import type { ArtifactKind, WorkspaceWithRemotes } from 'difflab-db'
import {
  artifactSortKey,
  type ShellAccountOption,
  type ShellWorkspaceOption,
  type UiArtifactFile,
  type UiArtifactItem,
} from '$lib/components/index.js'
import { ArtifactService } from './api/services/artifacts.js'
import type { AuthenticatedSession } from './auth/index.js'
import { renderSafeMarkdown, renderSafeMarkdownBlocks } from './markdown.js'
import { getWebRuntime } from './runtime.js'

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

/** Load filtered, YYMMDD-sorted Inbox list items for a workspace Plans, Flows, or Reviews layout. */
export async function loadArtifactListData(input: {
  resolved: ResolvedUiWorkspace
  kind: ArtifactKind
  defaultFilter: 'mine' | 'all'
  url: URL
  sectionPath: 'plans' | 'flows' | 'reviews'
}) {
  const { resolved, kind, defaultFilter, url, sectionPath } = input
  const rawAuthor = url.searchParams.get('author')?.toLowerCase()
  const authorFilter: 'mine' | 'all' =
    resolved.mode === 'local'
      ? 'all'
      : rawAuthor === 'all'
        ? 'all'
        : rawAuthor === 'mine' || rawAuthor === 'me'
          ? 'mine'
          : resolved.userId
            ? defaultFilter
            : 'all'

  const filterRepo = url.searchParams.get('repoFilter')?.trim() || undefined
  const artifactService = new ArtifactService()
  const summaries = await artifactService.listForOrganization(
    resolved.organizationId,
    resolved.workspace.key,
    {
      kind,
      repoSlug: filterRepo,
      createdByUserId: authorFilter === 'mine' && resolved.userId ? resolved.userId : undefined,
    },
  )
  summaries.sort((a, b) =>
    artifactSortKey(b.slug, b.updatedAt).localeCompare(artifactSortKey(a.slug, a.updatedAt)),
  )

  const basePath = `/${encodeURIComponent(resolved.owner)}/${encodeURIComponent(resolved.workspace.key)}/${sectionPath}`
  const authorQuery = resolved.mode === 'cloud' ? `author=${authorFilter}` : ''

  const items: UiArtifactItem[] = summaries.map((item) => {
    const params = new URLSearchParams()
    if (authorQuery) params.set('author', authorFilter)
    if (filterRepo) params.set('repoFilter', filterRepo)
    params.set('repo', item.repoSlug)
    if (item.createdByUserId) params.set('ownerUser', item.createdByUserId)
    return {
      id: item.id,
      kind: item.kind,
      workspaceKey: resolved.workspace.key,
      repoSlug: item.repoSlug,
      rawRepoSlug: item.repoSlug,
      slug: item.slug,
      title: item.title,
      status: item.status,
      createdByUserId: item.createdByUserId,
      updatedAt: item.updatedAt,
      href: `${basePath}/${encodeURIComponent(item.slug)}?${params.toString()}`,
    }
  })

  const mineParams = new URLSearchParams({ author: 'mine' })
  const allParams = new URLSearchParams({ author: 'all' })
  if (filterRepo) {
    mineParams.set('repoFilter', filterRepo)
    allParams.set('repoFilter', filterRepo)
  }

  return {
    mode: resolved.mode,
    organizationId: resolved.organizationId,
    workspaceKey: resolved.workspace.key,
    authorFilter,
    mineHref: `${basePath}?${mineParams.toString()}`,
    allHref: `${basePath}?${allParams.toString()}`,
    items,
  }
}

/** Load org-wide Plans, Flows, or Reviews list aggregated across all accessible workspaces under an owner. */
export async function loadOwnerArtifactListData(input: {
  resolved: ResolvedUiOwner
  kind: ArtifactKind
  defaultFilter: 'mine' | 'all'
  url: URL
  sectionPath: 'plans' | 'flows' | 'reviews'
}) {
  const { resolved, kind, defaultFilter, url, sectionPath } = input
  const rawAuthor = url.searchParams.get('author')?.toLowerCase()
  const authorFilter: 'mine' | 'all' =
    resolved.mode === 'local'
      ? 'all'
      : rawAuthor === 'all'
        ? 'all'
        : rawAuthor === 'mine' || rawAuthor === 'me'
          ? 'mine'
          : resolved.userId
            ? defaultFilter
            : 'all'

  const artifactService = new ArtifactService()
  const allEntries: Array<{
    workspaceKey: string
    summary: Awaited<ReturnType<ArtifactService['listForOrganization']>>[number]
  }> = []

  for (const ws of resolved.workspaces) {
    const summaries = await artifactService.listForOrganization(resolved.organizationId, ws.key, {
      kind,
      createdByUserId: authorFilter === 'mine' && resolved.userId ? resolved.userId : undefined,
    })
    for (const summary of summaries) {
      allEntries.push({ workspaceKey: ws.key, summary })
    }
  }

  allEntries.sort((a, b) =>
    artifactSortKey(b.summary.slug, b.summary.updatedAt).localeCompare(
      artifactSortKey(a.summary.slug, a.summary.updatedAt),
    ),
  )

  const basePath = `/${encodeURIComponent(resolved.owner)}/${sectionPath}`
  const items: UiArtifactItem[] = allEntries.map(({ workspaceKey, summary }) => {
    const params = new URLSearchParams()
    if (resolved.mode === 'cloud') params.set('author', authorFilter)
    params.set('ws', workspaceKey)
    params.set('repo', summary.repoSlug)
    if (summary.createdByUserId) params.set('ownerUser', summary.createdByUserId)
    return {
      id: summary.id,
      workspaceKey,
      kind: summary.kind,
      repoSlug: `${workspaceKey} / ${summary.repoSlug}`,
      rawRepoSlug: summary.repoSlug,
      slug: summary.slug,
      title: summary.title,
      status: summary.status,
      createdByUserId: summary.createdByUserId,
      updatedAt: summary.updatedAt,
      href: `${basePath}/${encodeURIComponent(summary.slug)}?${params.toString()}`,
    }
  })

  return {
    authorFilter,
    mineHref: `${basePath}?author=mine`,
    allHref: `${basePath}?author=all`,
    items,
  }
}

/** Resolve the active artifact item for a child detail route (`[slug]`) or default index route. */
export function resolveSelectedArtifactItem(
  items: readonly UiArtifactItem[],
  slug: string | undefined,
  url: URL,
): UiArtifactItem | null {
  if (!slug) return items[0] ?? null
  const requestedWs = url.searchParams.get('ws')
  const requestedRepo = url.searchParams.get('repo')
  const requestedOwner = url.searchParams.get('ownerUser') || undefined
  return (
    items.find(
      (item) =>
        item.slug === slug &&
        (!requestedWs || item.workspaceKey === requestedWs) &&
        (!requestedRepo || (item.rawRepoSlug ?? item.repoSlug) === requestedRepo) &&
        (!requestedOwner || item.createdByUserId === requestedOwner),
    ) ?? null
  )
}

/** Load and render all files for one selected artifact. */
export async function loadArtifactDetailFiles(input: {
  organizationId: string
  workspaceKey?: string
  kind: ArtifactKind
  selected: UiArtifactItem | null
}): Promise<UiArtifactFile[]> {
  const { organizationId, workspaceKey, kind, selected } = input
  if (!selected) return []
  const targetWorkspaceKey = selected.workspaceKey ?? workspaceKey
  if (!targetWorkspaceKey) return []
  const artifactService = new ArtifactService()
  const detail = await artifactService.getDetailForOrganization(organizationId, {
    workspaceKey: targetWorkspaceKey,
    kind,
    repoSlug: selected.rawRepoSlug ?? selected.repoSlug,
    slug: selected.slug,
    createdByUserId: selected.createdByUserId ?? undefined,
  })
  if (!detail) return []
  return detail.files.map((file) => ({
    relativePath: file.relativePath,
    rawText: file.content,
    html: file.relativePath.endsWith('.md') ? renderSafeMarkdown(file.content) : undefined,
    blocks: file.relativePath.endsWith('.md') ? renderSafeMarkdownBlocks(file.content) : undefined,
  }))
}
