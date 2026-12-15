# Reviews

## Overview

The Reviews feature displays code-review artifacts (`REVIEW.md` and revision history files) across `/[owner]/reviews`, `/[owner]/[workspace]/reviews`, and `/[owner]/reviews/[slug]`. It pairs the shared `@difflab/ui` split inbox layout with a read-only document viewer and `Files` explorer dock.

## Design

### Layout

```text
+-------------------+------------------------------------+--------------+
| ReviewListItem[]  | ArtifactHeader                     | WidgetMenu   |
| (InboxList)       | FileViewerTabs (REVIEW.md, ...)    |  - Files     |
|                   | FileViewer (Prose/Mermaid/Code)    |              |
+-------------------+------------------------------------+--------------+
```

### Behavior

- **Default:** Opens `REVIEW.md` (preferring root review files over `revisions/*`) in `FileViewer` with the `Files` widget registered in the right dock.
- **Interaction:** Selecting a `ReviewListItem` navigates to that review; choosing any revision or supporting file in `FileExplorerWidget` opens or focuses its tab.
- **Loading, empty, and error:** Renders `FileViewerSkeleton` while files stream or routes transition, and renders `emptyMessage` when no review is selected.
- **Accessibility:** Inherits keyboard navigation, focus management, and semantic landmarks from `@difflab/ui` and Helical UI.

## Implementation

### Public API

Exported from `src/lib/components/reviews/index.ts`:

| Component | Props |
| :-- | :-- |
| `ReviewListItem` | `{ row: ArtifactInboxRow, selected: boolean, onSelect: () => void }` |
| `ReviewDetail` | `{ selected: UiArtifactItem \| null, files: ReadonlyArray<UiArtifactFile> \| Promise<ReadonlyArray<UiArtifactFile>>, emptyMessage: string }` |

- **View Models:** Reuses `UiArtifactItem`, `UiArtifactFile`, and `ArtifactInboxRow` from `src/lib/components/artifacts/index.ts`.
- **Presenter / Service:** Uses `@difflab/ui`'s `FileViewerService` for tab and active-file state.

### State and Data Flow

Server loaders supply review artifact lists and file contents; `ReviewDetail` resolves `files` (supporting both eager arrays and streamed Promises) and mounts `FileViewer`, `FileViewerTabs`, and `FileExplorerWidget`.

### Styling and Responsiveness

Runs inside `AppShell flush={true}` and `InboxLayout` with independent pane scroll containers.

### Maintainer Notes

- Unlike Plans and Flows, `ReviewDetail` registers only the `Files` widget in the right dock (no `Logs` widget).
