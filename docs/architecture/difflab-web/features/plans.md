# Plans

## Overview

The Plans feature displays Difflab specification and implementation plans (`PLAN.md` plus supporting notes and `logs.jsonl` with legacy `logs.txt` fallback) across `/[owner]/plans`, `/[owner]/[workspace]/plans`, and `/[owner]/plans/[slug]`. It composes `@difflab/ui` inbox, file viewer, and right-hand widget dock primitives around shared artifact view models.

## Design

### Layout

```text
+-------------------+------------------------------------+--------------+
| PlanListItem[]    | ArtifactHeader                     | WidgetMenu   |
| (InboxList)       | FileViewerTabs (PLAN.md, ...)      |  - Files     |
|                   | FileViewer (Prose/Mermaid/Code)    |  - Logs      |
+-------------------+------------------------------------+--------------+
```

### Behavior

- **Default:** Opens the primary `PLAN.md` file in `FileViewer` with `Files` and `Logs` widgets registered in the right dock.
- **Interaction:** Selecting a `PlanListItem` navigates to that plan's detail view; switching files in the `Files` widget or tab strip updates the active tab in `FileViewerService`.
- **Loading, empty, and error:** Displays `FileViewerSkeleton` while `files` resolves or during route navigation; shows `emptyMessage` when no plan is selected.
- **Accessibility:** Keyboard-navigable inbox list, tab bar, and collapsible widget dock inherited from `@difflab/ui` and Helical UI.

## Implementation

### Public API

Exported from `src/lib/components/plans/index.ts`:

| Component | Props |
| :-- | :-- |
| `PlanListItem` | `{ row: ArtifactInboxRow, selected: boolean, onSelect: () => void }` |
| `PlanDetail` | `{ detail: ArtifactDetailViewModel, emptyMessage: string, onOpenTab: (path: string) => void, onActivateTab: (path: string) => void, onCloseTab: (path: string) => void }` |

- **View Models:** Reuses `UiArtifactItem`, `UiArtifactFile`, `ArtifactInboxRow`, `ArtifactDetailViewModel`, and `progressLogsViewModel` (`ProgressLogsViewModel`) from `src/lib/components/artifacts/index.ts`.
- **Presenter / Service:** Plan routes instantiate `ArtifactDetailPresenter` (backed by `@difflab/ui`'s `FileViewerService` and `progressLogsViewModel`) to resolve streamed files, manage open document tabs, and project raw `logs.jsonl` / legacy `logs.txt` files into presentation-ready `LogsWidget` props.

### State and Data Flow

Route loaders resolve the list of plan artifacts (`UiArtifactItem[]`) and stream or resolve the selected plan's `UiArtifactFile[]` documents. Each plan route hydrates `ArtifactDetailPresenter`, which maps the resolved files and progress logs into `ArtifactDetailViewModel` and passes presentation props into `PlanDetail`, `FileExplorerWidget`, and `LogsWidget`.

### Styling and Responsiveness

Runs inside `AppShell flush={true}` with `@difflab/ui` `InboxLayout` so list, document canvas, and widget sidebar scroll independently.

### Maintainer Notes

- Primary file resolution prioritizes `PLAN.md` over nested supporting files and prioritizes sibling `logs.jsonl` over legacy `logs.txt` for the `Logs` widget.
