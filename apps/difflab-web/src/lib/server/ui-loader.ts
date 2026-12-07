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

/** Load sidebar list items and optional selected artifact detail for a Plans, Flows, or Reviews page. */
export async function loadArtifactPageData(input: {
  resolved: ResolvedUiWorkspace
  kind: ArtifactKind
  defaultFilter: 'mine' | 'all'
  url: URL
  sectionPath: 'plans' | 'flows' | 'reviews'
  streamDetail?: boolean
}) {
  const { resolved, kind, defaultFilter, url, sectionPath, streamDetail = false } = input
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
    params.set('slug', item.slug)
    if (item.createdByUserId) params.set('ownerUser', item.createdByUserId)
    return {
      id: item.id,
      kind: item.kind,
      repoSlug: item.repoSlug,
      slug: item.slug,
      title: item.title,
      status: item.status,
      createdByUserId: item.createdByUserId,
      updatedAt: item.updatedAt,
      href: `${basePath}?${params.toString()}`,
    }
  })

  const requestedRepo = url.searchParams.get('repo')
  const requestedSlug = url.searchParams.get('slug')
  const requestedOwner = url.searchParams.get('ownerUser') || undefined

  const selected =
    (requestedRepo && requestedSlug
      ? items.find(
          (item) =>
            item.repoSlug === requestedRepo &&
            item.slug === requestedSlug &&
            (!requestedOwner || item.createdByUserId === requestedOwner),
        )
      : items[0]) ?? null

  const loadFiles = async (): Promise<UiArtifactFile[]> => {
    if (!selected) return []
    const detail = await artifactService.getDetailForOrganization(resolved.organizationId, {
      workspaceKey: resolved.workspace.key,
      kind,
      repoSlug: selected.repoSlug,
      slug: selected.slug,
      createdByUserId: selected.createdByUserId ?? undefined,
    })
    if (!detail) return []
    return detail.files.map((file) => ({
      relativePath: file.relativePath,
      rawText: file.content,
      html: file.relativePath.endsWith('.md') ? renderSafeMarkdown(file.content) : undefined,
      blocks: file.relativePath.endsWith('.md')
        ? renderSafeMarkdownBlocks(file.content)
        : undefined,
    }))
  }

  const files: UiArtifactFile[] | Promise<UiArtifactFile[]> = streamDetail
    ? loadFiles()
    : await loadFiles()

  const mineParams = new URLSearchParams({ author: 'mine' })
  const allParams = new URLSearchParams({ author: 'all' })
  if (filterRepo) {
    mineParams.set('repoFilter', filterRepo)
    allParams.set('repoFilter', filterRepo)
  }

  return {
    authorFilter,
    mineHref: `${basePath}?${mineParams.toString()}`,
    allHref: `${basePath}?${allParams.toString()}`,
    items,
    selectedId: selected?.id ?? null,
    selectedTitle: selected?.title ?? null,
    selectedStatus: selected?.status ?? null,
    selectedRepoSlug: selected?.repoSlug ?? null,
    files,
  }
}

/** Load org-wide Plans, Flows, or Reviews aggregated across all accessible workspaces under an owner. */
export async function loadOwnerArtifactPageData(input: {
  resolved: ResolvedUiOwner
  kind: ArtifactKind
  defaultFilter: 'mine' | 'all'
  url: URL
  sectionPath: 'plans' | 'flows' | 'reviews'
  streamDetail?: boolean
}) {
  const { resolved, kind, defaultFilter, url, sectionPath, streamDetail = false } = input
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
  const items: Array<UiArtifactItem & { workspaceKey: string }> = allEntries.map(
    ({ workspaceKey, summary }) => {
      const params = new URLSearchParams()
      if (resolved.mode === 'cloud') params.set('author', authorFilter)
      params.set('ws', workspaceKey)
      params.set('repo', summary.repoSlug)
      params.set('slug', summary.slug)
      if (summary.createdByUserId) params.set('ownerUser', summary.createdByUserId)
      return {
        id: summary.id,
        workspaceKey,
        kind: summary.kind,
        repoSlug: `${workspaceKey} / ${summary.repoSlug}`,
        slug: summary.slug,
        title: summary.title,
        status: summary.status,
        createdByUserId: summary.createdByUserId,
        updatedAt: summary.updatedAt,
        href: `${basePath}?${params.toString()}`,
      }
    },
  )

  const requestedWs = url.searchParams.get('ws')
  const requestedRepo = url.searchParams.get('repo')
  const requestedSlug = url.searchParams.get('slug')
  const requestedOwner = url.searchParams.get('ownerUser') || undefined

  const selectedEntry =
    (requestedWs && requestedRepo && requestedSlug
      ? allEntries.find(
          (entry) =>
            entry.workspaceKey === requestedWs &&
            entry.summary.repoSlug === requestedRepo &&
            entry.summary.slug === requestedSlug &&
            (!requestedOwner || entry.summary.createdByUserId === requestedOwner),
        )
      : allEntries[0]) ?? null

  const loadFiles = async (): Promise<UiArtifactFile[]> => {
    if (!selectedEntry) return []
    const detail = await artifactService.getDetailForOrganization(resolved.organizationId, {
      workspaceKey: selectedEntry.workspaceKey,
      kind,
      repoSlug: selectedEntry.summary.repoSlug,
      slug: selectedEntry.summary.slug,
      createdByUserId: selectedEntry.summary.createdByUserId ?? undefined,
    })
    if (!detail) return []
    return detail.files.map((file) => ({
      relativePath: file.relativePath,
      rawText: file.content,
      html: file.relativePath.endsWith('.md') ? renderSafeMarkdown(file.content) : undefined,
      blocks: file.relativePath.endsWith('.md')
        ? renderSafeMarkdownBlocks(file.content)
        : undefined,
    }))
  }

  const files: UiArtifactFile[] | Promise<UiArtifactFile[]> = streamDetail
    ? loadFiles()
    : await loadFiles()

  return {
    authorFilter,
    mineHref: `${basePath}?author=mine`,
    allHref: `${basePath}?author=all`,
    items,
    selectedId: selectedEntry?.summary.id ?? null,
    selectedTitle: selectedEntry?.summary.title ?? null,
    selectedStatus: selectedEntry?.summary.status ?? null,
    selectedRepoSlug: selectedEntry
      ? `${selectedEntry.workspaceKey} / ${selectedEntry.summary.repoSlug}`
      : null,
    files,
  }
}
