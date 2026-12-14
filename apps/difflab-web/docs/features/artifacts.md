# Artifacts (Shared)

## Overview

The `artifacts` module supplies shared view models, list-grouping/selection helpers, date formatting, and presentation headers reused across the Plans, Reviews, and Flows inbox features.

## Design

### Layout

```text
+-------------------------------------------------------+
| [ForgeIcon] workspace / repo   [Status] [Extra Badge] |
| Artifact Title                                        |
| slug · formatted date                                 |
+-------------------------------------------------------+
```

### Behavior

- **Default:** `ArtifactHeader` renders repository forge badge, title, slug, and status badge; `AuthorFilterPills` renders `Mine` / `All` toggles when `mode === 'cloud'`.
- **Interaction:** `AuthorFilterPills` navigates via server-rendered `mineHref` and `allHref` links; `groupArtifactItems` orders rows by active status and timestamp for inbox lists.
- **Loading, empty, and error:** Missing `repoDisplay` or `status` fields omit their optional chips cleanly without breaking alignment.
- **Accessibility:** Uses semantic `<header>` landmarks and anchor controls with clear active states.

## Implementation

### Public API

Exported from `src/lib/components/artifacts/index.ts`:

#### Components

| Component | Props |
| :-- | :-- |
| `ArtifactHeader` | `{ item: UiArtifactItem, extraBadge?: string \| null }` |
| `AuthorFilterPills` | `{ mode: 'local' \| 'cloud', authorFilter: 'mine' \| 'all', mineHref: string, allHref: string }` |

#### View Models & Helpers

```ts
export type UiArtifactRepoDisplay = {
  readonly workspacePrefix: string | null
  readonly forge: GitForgeKind
  readonly displayName: string
}

export type UiArtifactItem = {
  readonly id: string
  readonly kind: 'plan' | 'flow' | 'review' | 'explore' | 'blame' | 'rootcause'
  readonly repoSlug: string
  readonly rawRepoSlug?: string
  readonly workspaceKey?: string
  readonly repoDisplay: UiArtifactRepoDisplay | null
  readonly slug: string
  readonly title: string
  readonly status: string | null
  readonly createdByUserId: string | null
  readonly updatedAt: string
  readonly href: string
}

export type UiMarkdownBlock = FileViewerMarkdownBlock
export type UiArtifactFile = FileViewerDocument

export function artifactSortKey(item: Pick<UiArtifactItem, 'slug' | 'updatedAt'>): string
export function formatArtifactDate(iso: string): string
export function parseSlugDateIso(slug: string): string | null
export function groupArtifactItems(
  items: readonly UiArtifactItem[],
  options?: { filter?: 'all' | 'active'; sort?: 'newest' | 'oldest' },
): ArtifactInboxRow[]
export function resolveSelectedArtifactId(
  items: readonly UiArtifactItem[],
  selectedSlug: string | null,
): string | null
```

- **`artifactViewStyles`** — Shared style tokens (`src/lib/components/artifacts/styles.ts`).

### State and Data Flow

All helpers are pure functions transforming server-loaded `UiArtifactItem` arrays into inbox rows (`ArtifactInboxRow`) and resolved selection IDs. No network requests or global stores live in this module.

### Styling and Responsiveness

Composes `@cloudvoyant/helical-svelte` `Badge` / `HStack` and `@difflab/ui` `ForgeIcon` / `inboxStyles` for uniform typography across Plans, Reviews, and Flows.

### Maintainer Notes

- `date.test.ts` covers slug-date extraction and artifact sort ordering.
