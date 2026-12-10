import type { ArtifactKind } from 'difflab-db'
import { parseRepoRemote } from 'utils/client/gitx'
import {
  artifactSortKey,
  type UiArtifactFile,
  type UiArtifactItem,
  type UiArtifactRepoDisplay,
} from '$lib/components/index.js'
import { ArtifactService } from '../api/services/artifacts.js'
import { renderSafeMarkdown, renderSafeMarkdownBlocks } from '../markdown.js'
import type { ResolvedUiOwner, ResolvedUiWorkspace } from '../workspace/index.js'

// API -------------------------------------------------------------------------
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
      repoDisplay: buildRepoDisplay(item.repoSlug, null),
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
      repoDisplay: buildRepoDisplay(summary.repoSlug, workspaceKey),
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

// Helpers ---------------------------------------------------------------------
function buildRepoDisplay(
  rawRepoSlug: string,
  workspacePrefix: string | null,
): UiArtifactRepoDisplay | null {
  const slug = rawRepoSlug.trim()
  if (!slug) return null
  const parsed = parseRepoRemote(null, slug)
  return {
    workspacePrefix,
    forge: parsed.forge,
    displayName: parsed.displayName,
  }
}
