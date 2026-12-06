import { error, redirect } from '@sveltejs/kit'
import type { ArtifactKind, WorkspaceWithRemotes } from 'difflab-db'
import type {
  ShellAccountOption,
  ShellWorkspaceOption,
  UiArtifactFile,
  UiArtifactItem,
} from '@difflab/ui'
import { ArtifactService } from './api/services/artifacts.js'
import type { AuthenticatedSession } from './auth/index.js'
import { renderSafeMarkdown } from './markdown.js'
import { getWebRuntime } from './runtime.js'

// Types -----------------------------------------------------------------------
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
      owner: profile.handle,
      organizationId: 'local',
      workspace,
      accounts: [],
      workspaces: workspaces.map((w) => ({
        key: w.key,
        name: w.name,
        visibility: w.visibility,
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
    .map((w) => ({ key: w.key, name: w.name, visibility: w.visibility }))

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
  const summaries = await artifactService.listForOrganization(
    resolved.organizationId,
    resolved.workspace.key,
    {
      kind,
      createdByUserId: authorFilter === 'mine' && resolved.userId ? resolved.userId : undefined,
    },
  )

  const basePath = `/${encodeURIComponent(resolved.owner)}/${encodeURIComponent(resolved.workspace.key)}/${sectionPath}`
  const authorQuery = resolved.mode === 'cloud' ? `author=${authorFilter}` : ''

  const items: UiArtifactItem[] = summaries.map((item) => {
    const params = new URLSearchParams()
    if (authorQuery) params.set('author', authorFilter)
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

  let files: UiArtifactFile[] = []
  if (selected) {
    const detail = await artifactService.getDetailForOrganization(resolved.organizationId, {
      workspaceKey: resolved.workspace.key,
      kind,
      repoSlug: selected.repoSlug,
      slug: selected.slug,
      createdByUserId: selected.createdByUserId ?? undefined,
    })
    if (detail) {
      files = detail.files.map((file) => ({
        relativePath: file.relativePath,
        rawText: file.content,
        html: file.relativePath.endsWith('.md') ? renderSafeMarkdown(file.content) : undefined,
      }))
    }
  }

  return {
    authorFilter,
    mineHref: `${basePath}?author=mine`,
    allHref: `${basePath}?author=all`,
    items,
    selectedId: selected?.id ?? null,
    selectedTitle: selected?.title ?? null,
    selectedStatus: selected?.status ?? null,
    selectedRepoSlug: selected?.repoSlug ?? null,
    files,
  }
}
