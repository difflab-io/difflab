import type { InboxGroup, InboxItem } from '@difflab/ui'
import { artifactSortKey, formatArtifactDate } from './date.js'
import type { UiArtifactItem } from './types.js'

// Types -----------------------------------------------------------------------
/** Inbox-compatible row carrying the full `UiArtifactItem` payload. */
export type ArtifactInboxRow = InboxItem & {
  readonly artifact: UiArtifactItem
}

// API -------------------------------------------------------------------------
/** Partition artifact items into Active and Completed inbox groups with formatted subtitles. */
export function groupArtifactItems(
  items: readonly UiArtifactItem[],
): InboxGroup<ArtifactInboxRow>[] {
  const toRow = (item: UiArtifactItem, status: string): ArtifactInboxRow => {
    const dateLabel = formatArtifactDate(item.slug, item.updatedAt)
    const repo = item.repoDisplay
    const repoLabel = repo
      ? repo.workspacePrefix
        ? `${repo.workspacePrefix} · ${repo.displayName}`
        : repo.displayName
      : item.repoSlug
    return {
      id: item.id,
      title: item.title,
      subtitle: dateLabel ? `${dateLabel} · ${repoLabel}` : repoLabel,
      status,
      href: item.href,
      sortKey: artifactSortKey(item.slug, item.updatedAt),
      artifact: item,
    }
  }

  const active = items
    .filter((item) => (item.status ?? '').toLowerCase() !== 'completed')
    .map((item) => toRow(item, item.status ?? 'draft'))
  const completed = items
    .filter((item) => (item.status ?? '').toLowerCase() === 'completed')
    .map((item) => toRow(item, 'completed'))

  return [
    { id: 'active', label: 'Active', items: active },
    { id: 'completed', label: 'Completed', items: completed },
  ]
}

/** Resolve the currently selected artifact ID from route params and query filters. */
export function resolveSelectedArtifactId(
  items: readonly UiArtifactItem[],
  slug: string | undefined,
  searchParams: URLSearchParams,
): string | null {
  if (!slug) return items[0]?.id ?? null
  const repo = searchParams.get('repo')
  const ws = searchParams.get('ws')
  const ownerUser = searchParams.get('ownerUser')
  const matched = items.find(
    (item) =>
      item.slug === slug &&
      (!ws || item.workspaceKey === ws) &&
      (!repo || (item.rawRepoSlug ?? item.repoSlug) === repo) &&
      (!ownerUser || item.createdByUserId === ownerUser),
  )
  return matched?.id ?? null
}
