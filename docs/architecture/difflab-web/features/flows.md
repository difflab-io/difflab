# Flows

## Overview

The Flows feature displays workflow execution artifacts (`FLOW.md`, linked step outputs, and `logs.jsonl` with legacy `logs.txt` fallback) across `/[owner]/flows`, `/[owner]/[workspace]/flows`, and `/[owner]/flows/[slug]`. It mirrors the three-pane inbox layout used by Plans, prioritizing `FLOW.md` and exposing both `Logs` and `Files` widgets.

## Design

### Layout

```text
+-------------------+------------------------------------+--------------+
| FlowListItem[]    | ArtifactHeader                     | WidgetMenu   |
| (InboxList)       | FileViewerTabs (FLOW.md, ...)      |  - Logs      |
|                   | FileViewer (Prose/Mermaid/Code)    |  - Files     |
+-------------------+------------------------------------+--------------+
```

### Behavior

- **Default:** Opens `FLOW.md` as the primary document and registers `Logs` and `Files` in the right widget dock.
- **Interaction:** Selecting a `FlowListItem` loads that flow run; clicking files or logs in the widget dock opens them in `FileViewerTabs`.
- **Loading, empty, and error:** Displays `FileViewerSkeleton` while `files` resolves or during navigation; displays `emptyMessage` when no flow run is selected.
- **Accessibility:** Inherits keyboard navigation, focus traps, and ARIA tab semantics from `@difflab/ui` and Helical UI.

## Implementation

### Public API

Exported from `src/lib/components/flows/index.ts`:

| Component | Props |
| :-- | :-- |
| `FlowListItem` | `{ row: ArtifactInboxRow, selected: boolean, onSelect: () => void }` |
| `FlowDetail` | `{ detail: ArtifactDetailViewModel, emptyMessage: string, onOpenTab: (path: string) => void, onActivateTab: (path: string) => void, onCloseTab: (path: string) => void }` |

- **View Models:** Reuses `UiArtifactItem`, `UiArtifactFile`, `ArtifactInboxRow`, `ArtifactDetailViewModel`, and `progressLogsViewModel` (`ProgressLogsViewModel`) from `src/lib/components/artifacts/index.ts`.
- **Presenter / Service:** Flow routes instantiate `ArtifactDetailPresenter` (backed by `@difflab/ui`'s `FileViewerService` and `progressLogsViewModel`) to coordinate open tabs, active file state, and `LogsWidget` entry projection.

### State and Data Flow

Server loaders return flow `UiArtifactItem[]` entries and `UiArtifactFile[]` payloads (eager or streamed Promise). Each flow route hydrates `ArtifactDetailPresenter`, which resolves primary `FLOW.md`, prioritizes sibling `logs.jsonl` over legacy `logs.txt`, maps log entries through `progressLogsViewModel`, and passes presentation-ready props into `FlowDetail`, `FileViewer`, and `LogsWidget`.

### Styling and Responsiveness

Mounted inside `AppShell flush={true}` and `InboxLayout` with independent pane scrolling.

### Maintainer Notes

- `Logs` is listed ahead of `Files` in `FlowDetail`'s widget dock because execution logs are the primary diagnostic surface for workflow runs.
