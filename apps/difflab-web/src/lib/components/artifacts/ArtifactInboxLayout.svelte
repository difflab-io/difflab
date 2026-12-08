<script lang="ts">
  import { page } from '$app/state'
  import { HStack } from '@cloudvoyant/helical-svelte'
  import { Inbox, inboxStyles, type InboxGroup } from '@difflab/ui'
  import { artifactSortKey, formatArtifactDate } from './date.js'
  import { formatRepoDisplay } from './repo-display.js'
  import type { ArtifactInboxLayoutProps, UiArtifactItem } from './types.js'

  let {
    heading,
    mode,
    authorFilter,
    mineHref,
    allHref,
    items,
    emptyMessage,
    children,
  }: ArtifactInboxLayoutProps = $props()

  const selectedId = $derived.by((): string | null => {
    const slug = page.params.slug
    if (!slug) return items[0]?.id ?? null
    const repo = page.url.searchParams.get('repo')
    const ws = page.url.searchParams.get('ws')
    const ownerUser = page.url.searchParams.get('ownerUser')
    const matched = items.find(
      (item) =>
        item.slug === slug &&
        (!ws || item.workspaceKey === ws) &&
        (!repo || (item.rawRepoSlug ?? item.repoSlug) === repo) &&
        (!ownerUser || item.createdByUserId === ownerUser),
    )
    return matched?.id ?? null
  })

  function toInboxItem(item: UiArtifactItem, status: string) {
    const dateLabel = formatArtifactDate(item.slug, item.updatedAt)
    const repo = formatRepoDisplay(item.repoSlug)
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
    }
  }

  const groups = $derived.by((): InboxGroup[] => {
    const active = items
      .filter((item) => (item.status ?? '').toLowerCase() !== 'completed')
      .map((item) => toInboxItem(item, item.status ?? 'draft'))
    const completed = items
      .filter((item) => (item.status ?? '').toLowerCase() === 'completed')
      .map((item) => toInboxItem(item, 'completed'))
    return [
      { id: 'active', label: 'Active', items: active },
      { id: 'completed', label: 'Completed', items: completed },
    ]
  })
</script>

<Inbox {heading} {groups} {selectedId} {emptyMessage}>
  {#snippet listToolbarActions()}
    {#if mode === 'cloud'}
      <HStack class="ml-1 gap-0.5 border-l border-border pl-1.5" data-testid="author-filter">
        <a
          href={mineHref}
          class={inboxStyles.filterPill({ active: authorFilter === 'mine' })}
          aria-current={authorFilter === 'mine' ? 'true' : undefined}
        >
          Mine
        </a>
        <a
          href={allHref}
          class={inboxStyles.filterPill({ active: authorFilter === 'all' })}
          aria-current={authorFilter === 'all' ? 'true' : undefined}
        >
          All
        </a>
      </HStack>
    {/if}
  {/snippet}

  {@render children()}
</Inbox>
